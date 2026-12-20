/**
 * Adaptador de fuente: Bandsintown Public API v3 (segunda fuente comercial,
 * Ingesta-05).
 *
 * - Endpoint: GET https://rest.bandsintown.com/events
 * - Filtros que usa: `where` (coordenadas `lat,lng` o ciudad), `radius` (MILLAS),
 *   `date_from`/`date_to` (`YYYY-MM-DD`) y paginación `page`/`limit` (máx 100).
 * - Autenticación: app_id de public_api_v3. Se envía por cabecera
 *   `Authorization: Bearer {key}` (equivalente al query param `app_id`).
 * - Sin key configurada el adaptador no hace NINGUNA llamada y devuelve lote
 *   vacío: la fuente corre en "modo vacío" y no rompe la corrida (mismo criterio
 *   que el resto del sistema con credenciales ausentes).
 *
 * Mapeo de los params del scope (src/scopes.ts):
 *   · city    → `where`=latlong, `radius`=km→millas, `date_from`/`date_to`.
 *   · country → sin `latlong`: no hay modo "por país" en Bandsintown (el `where`
 *     es obligatorio y el `countryCode` español no lo acepta). Fallback: el
 *     centro del radio es un centro fijo (Madrid, la mayor aglomeración ES)
 *     con RADIO_EXPANDED_KM para cubrir Madrid+Barcelona en cada ventana; los
 *     scopes de ciudad (T1/hybrid) siguen siendo exactos.
 *   · `city`/`source`/`unit`/`countryCode` se omiten (no son parámetros de la API).
 */

import type {
  EventSourceAdapter,
  IngestScope,
  RawEventBatch,
  SourceCode,
} from '../types.ts';

const BASE_URL = 'https://rest.bandsintown.com/events';
const MILES_PER_KILOMETER = 0.621371;

/** Fallback geo para el modo `country` (Bandsintown no tiene barrido por país). */
const COUNTRY_FALLBACK_CENTER: { latlong: string; label: string } = {
  latlong: '40.4168,-3.7038',
  label: 'Madrid',
};
/** Radio (km) del fallback por país: alcanza Madrid y Barcelona. */
const COUNTRY_FALLBACK_RADIUS_KM = 120;

export interface BandsintownAdapterOptions {
  /** app_id de public_api_v3 (portal: bandsintown.com/developers/keys). */
  apiKey?: string;
  /** Mínimo ms entre llamadas (100ms → 10 req/s, bajo el límite de 50/10s). */
  minIntervalMs?: number;
  fetchFn?: typeof fetch;
}

/** Convierte una radio en km a millas (redondeo al alza a 2 decimales). */
export function kmToMiles(km: number): number {
  return Math.ceil(km * MILES_PER_KILOMETER * 100) / 100;
}

/** `2026-09-14T18:46:39.992Z` → `2026-09-14` (parámetros BY-DATE de la API). */
export function toBandsintownDay(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  if (!match) {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Fecha inválida para Bandsintown: "${value}"`);
    }
    return parsed.toISOString().slice(0, 10);
  }
  return match[1];
}

export class BandsintownAdapter implements EventSourceAdapter {
  readonly source: SourceCode = 'bandsintown';

  private readonly apiKey: string;
  private readonly minIntervalMs: number;
  private readonly fetchFn: typeof fetch;
  private lastCallMs = 0;

  constructor(opts: BandsintownAdapterOptions = {}) {
    this.apiKey = (opts.apiKey ?? '').trim();
    this.minIntervalMs = opts.minIntervalMs ?? 100;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  async fetchScopeBatch(
    scope: IngestScope,
    page: number,
    _size: number = 100
  ): Promise<RawEventBatch> {
    // Sin key: fuente en modo vacío (no llama a la API, no consume cuota).
    if (!this.apiKey) {
      return { events: [], pageNumber: page, totalPages: 1, totalElements: 0 };
    }

    const params = new URLSearchParams();
    params.set('app_id', this.apiKey);
    params.set('limit', '100'); // límite máximo de la API (ignora `size`).
    params.set('page', String(page));

    const { latlong } = scope.params;
    // Modo country (sin latlong): centro fijo + radio expandido (ver cabecera).
    const where = latlong ?? COUNTRY_FALLBACK_CENTER.latlong;
    params.set('where', where);

    const radiusRaw = scope.params['radius'];
    if (radiusRaw !== undefined) {
      const km = Number(radiusRaw);
      if (Number.isFinite(km) && km > 0) {
        params.set('radius', String(kmToMiles(km)));
      }
    } else if (!latlong) {
      params.set('radius', String(kmToMiles(COUNTRY_FALLBACK_RADIUS_KM)));
    }

    for (const key of ['startDateTime', 'endDateTime'] as const) {
      const value = scope.params[key];
      if (value !== undefined) {
        params.set(
          key === 'startDateTime' ? 'date_from' : 'date_to',
          toBandsintownDay(value)
        );
      }
    }

    const url = `${BASE_URL}?${params.toString()}`;
    await this.throttle();

    const doFetch = this.fetchFn;
    const res = await doFetch(url, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
    });

    if (res.status === 401 || res.status === 403) {
      throw new Error(
        'Bandsintown autenticación fallida: revisa BANDSINTOWN_API_KEY'
      );
    }
    if (res.status === 429) {
      throw new Error('Bandsintown rate limit (429): sube minIntervalMs');
    }
    if (!res.ok) {
      throw new Error(`Bandsintown HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      events?: unknown[];
      meta?: { total_pages?: number; total_entries?: number };
    };

    const events = Array.isArray(data.events) ? data.events : [];
    const totalPages = Math.max(
      1,
      Number(data.meta?.total_pages) || 1
    );

    return {
      events,
      pageNumber: page,
      totalPages,
      totalElements: data.meta?.total_entries ?? events.length,
    };
  }

  private async throttle(): Promise<void> {
    const elapsed = Date.now() - this.lastCallMs;
    if (elapsed < this.minIntervalMs) {
      await new Promise((resolve) =>
        setTimeout(resolve, this.minIntervalMs - elapsed)
      );
    }
    this.lastCallMs = Date.now();
  }
}