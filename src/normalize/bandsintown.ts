/**
 * Normalizador Bandsintown: payload public_api_v3 → modelo canónico.
 *
 * Sin dependencias de red: recibe un objeto de evento crudo y devuelve un
 * `CanonicalEvent` (o null si no es normalizable: sin id, sin venue o venue
 * sin coordenadas). Todos los accesos son defensivos (misma filosofía que el
 * normalizador de Ticketmaster).
 *
 * Particularidades del payload respecto a Ticketmaster:
 *   · venue.`latitude`/`longitude` son STRINGS: se convierten a number.
 *   · `datetime` es un solo campo ISO (puede no tener offset; se interpreta
 *     como UTC). `end_date` casi nunca viene → `endsAt` se estima (+3 h).
 *   · No hay `classifications`/`priceRanges`: BI no publica género por evento
 *     → `genre` se deja en null (no se deriva del nombre del artista, que
 *     produciría falsos positivos). Los precios vienen en `offers[]`.
 *   · El título es `lineup[0]` (la API no trae `name` a nivel de evento).
 */

import type {
  CanonicalEvent,
  CanonicalOccurrence,
  CanonicalVenue,
  Normalizer,
} from '../types.ts';
import { sourceReliabilityFor } from '../ingest/dedupe.ts';

const DEFAULT_DURATION_HOURS = 3;
const MAX_PRICE_OFFERS = 50;

type JsonRecord = Record<string, unknown>;

function asRecord(v: unknown): JsonRecord | null {
  return typeof v === 'object' && v !== null ? (v as JsonRecord) : null;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

/** Acepta number o string numérico (venue.`latitude`/`longitude` llegan como string). */
function asNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * `datetime` de Bandsintown a ISO UTC. Con offset explícito se respeta; sin
 * offset se interpreta como UTC (la API publica en UTC la práctica totalidad
 * de sus eventos; el dedupe C2 compara la hora exacta, y BI tiene buena
 * precisión horaria).
 */
export function toBandsintownIso(value: unknown): string | null {
  const s = asString(value);
  if (!s) return null;

  const hasOffset =
    /Z$/i.test(s) || /([+-])(\d{2}):?(\d{2})$/.test(s.replace('.\d+Z', ''));

  // Ambiguo: sin offset → forzar UTC (el parser nativo lo tomaría como local).
  let parsed: Date;
  if (hasOffset) {
    parsed = new Date(s);
  } else {
    parsed = new Date(
      s.replace(' ', 'T').replace(/(\d{2}:\d{2}(?::\d{2})?)$/, '$1Z')
    );
  }
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/** Limpia una URL: sólo http(s) (la app la abre con Linking.openURL). */
function cleanUrl(v: unknown): string | null {
  const s = asString(v);
  return s && /^https?:\/\//i.test(s) ? s : null;
}

/** Pasa la lista de `offers` a [priceFrom, priceTo] + estado de venta. */
function priceRangeFromOffers(offers: unknown): {
  priceFrom: number | null;
  priceTo: number | null;
  onSale: boolean;
  currency: string | null;
} {
  if (!Array.isArray(offers) || offers.length === 0) {
    return { priceFrom: null, priceTo: null, onSale: false, currency: null };
  }
  const nums: number[] = [];
  let onSale = false;
  let currency: string | null = null;
  for (const o of offers.slice(0, MAX_PRICE_OFFERS)) {
    const rec = asRecord(o);
    const price = asNumber(rec?.['price']);
    if (price !== null && price >= 0) nums.push(price);
    if (rec?.['is_on_sale'] === true) onSale = true;
    if (!currency) currency = asString(rec?.['currency']);
  }
  if (nums.length === 0) {
    return { priceFrom: null, priceTo: null, onSale, currency };
  }
  return {
    priceFrom: Math.round(Math.min(...nums) * 100) / 100,
    priceTo: Math.round(Math.max(...nums) * 100) / 100,
    onSale,
    currency,
  };
}

/**
 * Título de un evento de Bandsintown: es `lineup[0]` (la API no trae `name`
 * a nivel de evento) con fallback a `name` si algún día lo añade.
 */
export function bandsintownTitle(raw: JsonRecord): string | null {
  const lineup = Array.isArray(raw['lineup'])
    ? (raw['lineup'] as unknown[])
    : [];
  const head = lineup.find((v) => typeof v === 'string' && v.trim().length > 0);
  if (typeof head === 'string' && head.trim().length > 0) return head.trim();
  return asString(raw['name']);
}

export class BandsintownNormalizer implements Normalizer<unknown> {
  toCanonical(value: unknown): CanonicalEvent | null {
    const raw = asRecord(value);
    if (!raw) return null;

    const id = asString(raw['id']);
    if (!id) return null;

    const venue = asRecord(raw['venue']);
    if (!venue) return null;

    const lat = asNumber(venue['latitude']);
    const lng = asNumber(venue['longitude']);
    if (lat === null || lng === null) return null;

    const startsAt = toBandsintownIso(raw['datetime']);
    if (!startsAt) return null;

    const endIso = toBandsintownIso(raw['end_date']);
    const endsAt =
      endIso ??
      new Date(
        new Date(startsAt).getTime() + DEFAULT_DURATION_HOURS * 3_600_000
      ).toISOString();

    const title = bandsintownTitle(raw);
    if (!title) return null;

    const { priceFrom, priceTo, onSale, currency } =
      priceRangeFromOffers(raw['offers']);

    // `lineup` es Array<String>: el resto son artistas invitados (auditoría).
    const lineup = Array.isArray(raw['lineup'])
      ? (raw['lineup'] as unknown[])
      : [];
    const artists = lineup
      .map((v) => asString(v))
      .filter((v): v is string => v !== null);

    const venueCanonical: CanonicalVenue = {
      source: 'bandsintown',
      sourceVenueId: asString(venue['id']) ?? `bi-${id}`,
      name: asString(venue['name']) ?? '',
      lat,
      lng,
      address: asString(venue['address']),
      city: asString(venue['city']),
      noiseLevel: null,
      timezone: null,
      externalUrl: cleanUrl(venue['url']),
    };

    if (!venueCanonical.name) return null;

    const metadata: Record<string, unknown> = {
      onSale,
      currency,
      vendor: asString(raw['vendor']),
      artists: artists.length === 0 ? null : artists,
    };

    const occurrence: CanonicalOccurrence = {
      sourceInstanceId: id,
      startsAt,
      endsAt,
    };

    return {
      source: 'bandsintown',
      sourceEventId: id,
      title,
      genre: null,
      priceFrom,
      priceTo,
      description: null,
      externalUrl: cleanUrl(raw['url']),
      images: [],
      isActive: asString(raw['status']) !== 'canceled',
      metadata,
      venue: venueCanonical,
      occurrences: [occurrence],
      sourceReliability: sourceReliabilityFor('bandsintown'),
    };
  }
}