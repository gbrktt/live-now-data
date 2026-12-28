/**
 * Adaptador base para festivales de música (fuente canónica de ingesta).
 *
 * Diseñado para reutilizarse con cualquier festival (Inverfest, Sónar,
 * Primavera Sound, …). Lee eventos desde una fuente configurable:
 *   · URL JSON pública (API del festival, JSON estático en CDN, …)
 *   · Archivo CSV local o remoto (como las agendas municipales)
 *   · Archivo JSON local (dataset offline, pruebas)
 *
 * Sin paginación por defecto (patrón municipal): descarga el fichero entero y
 * filtra por la ventana temporal del scope. Las fuentes que paginen pueden
 * sobrescribir `fetchScopeBatch`.
 *
 * Sin URL configurada → modo vacío (0 llamadas, no rompe la corrida).
 */

import type {
  EventSourceAdapter,
  IngestScope,
  RawEventBatch,
  SourceCode,
} from '../types.ts';
import { decodeCsvBytes, toRecords } from './csv.ts';

export interface FestivalAdapterOptions {
  source: SourceCode;
  dataUrl?: string;
  fetchFn?: typeof fetch;
  cacheTtlSeconds?: number;
  csvSeparator?: string;
  maxEvents?: number;
  cityFilter?: string;
}

interface CacheEntry {
  at: number;
  text: string;
}

function isJsonStart(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function extractJsonArray(text: string): unknown[] {
  const trimmed = text.trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      for (const key of ['events', 'data', 'results', 'items']) {
        if (Array.isArray(record[key])) return record[key];
      }
    }
    return [parsed];
  } catch {
    return [];
  }
}

export class FestivalAdapter implements EventSourceAdapter {
  readonly source: SourceCode;
  private readonly dataUrl: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly cacheTtlMs: number;
  private readonly csvSeparator: string;
  private readonly maxEvents: number;
  private readonly cityFilter: string | undefined;
  private cache: CacheEntry | null = null;

  constructor(opts: FestivalAdapterOptions) {
    this.source = opts.source;
    this.dataUrl = opts.dataUrl;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.cacheTtlMs = (opts.cacheTtlSeconds ?? 900) * 1000;
    this.csvSeparator = opts.csvSeparator ?? ',';
    this.maxEvents = opts.maxEvents ?? 0;
    this.cityFilter = opts.cityFilter;
  }

  async fetchScopeBatch(
    scope: IngestScope,
    page: number,
    _size: number = 200
  ): Promise<RawEventBatch> {
    if (page > 0) {
      return { events: [], pageNumber: page, totalPages: 0, totalElements: 0 };
    }
    if (!this.dataUrl) {
      return { events: [], pageNumber: 0, totalPages: 1, totalElements: 0 };
    }

    const text = await this.load();
    const from = this.parseBoundary(scope.params['from']);
    const to = this.parseBoundary(scope.params['to']);

    let rawEvents: unknown[];
    if (isJsonStart(text)) {
      rawEvents = extractJsonArray(text);
    } else {
      rawEvents = toRecords(text, Number.POSITIVE_INFINITY, this.csvSeparator);
    }

    const events = rawEvents.filter((row) => {
      const rec = typeof row === 'object' && row !== null
        ? (row as Record<string, unknown>)
        : {};
      const startMs = this.startEpochMs(rec);
      if (startMs === null) return false;
      if (from !== null && startMs < from) return false;
      if (to !== null && startMs >= to) return false;
      if (this.cityFilter) {
        const city = String(
          rec['city'] ?? rec['ciudad'] ?? rec['localidad'] ?? ''
        );
        if (city.toLowerCase() !== this.cityFilter.toLowerCase()) return false;
      }
      return true;
    });

    const limited = this.maxEvents > 0 ? events.slice(0, this.maxEvents) : events;

    return {
      events: limited,
      pageNumber: 0,
      totalPages: 1,
      totalElements: events.length,
    };
  }

  private startEpochMs(row: Record<string, unknown>): number | null {
    const dateFields = [
      'fecha', 'date', 'start_date', 'fecha_inicio', 'startDate',
      'start', 'inicio', 'dia', 'day',
    ];
    const timeFields = [
      'hora', 'time', 'start_time', 'hora_inicio', 'startTime',
      'inicio', 'start',
    ];

    let dateStr = '';
    for (const f of dateFields) {
      const v = row[f];
      if (typeof v === 'string' && v.trim()) {
        dateStr = v.trim();
        break;
      }
    }
    if (!dateStr) return null;

    let timeStr = '12:00';
    for (const f of timeFields) {
      const v = row[f];
      if (typeof v === 'string' && v.trim()) {
        timeStr = v.trim();
        break;
      }
    }

    const iso = Date.parse(dateStr);
    if (!Number.isNaN(iso)) return iso;

    const datePart = dateStr.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return null;
    const naive = Date.parse(`${datePart}T${timeStr}:00`);
    return Number.isNaN(naive) ? null : naive;
  }

  private parseBoundary(value: string | undefined): number | null {
    if (!value) return null;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }

  private async load(): Promise<string> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < this.cacheTtlMs) return this.cache.text;

    const doFetch = this.fetchFn;
    const res = await doFetch(this.dataUrl!, {
      headers: { Accept: 'application/json, text/csv' },
    });
    if (!res.ok) throw new Error(`Festival ${this.source} HTTP ${res.status}`);
    const contentType = res.headers.get('content-type') ?? '';
    const arrayBuffer = await res.arrayBuffer();
    const text = contentType.includes('application/json')
      ? new TextDecoder().decode(arrayBuffer)
      : decodeCsvBytes(arrayBuffer);
    this.cache = { at: now, text };
    return text;
  }
}