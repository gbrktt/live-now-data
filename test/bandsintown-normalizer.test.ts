// Lote Ingesta-05 (2026-12-19): normalizador Bandsintown public_api_v3.
// Valido: `npm test` (Definición de Done, .clinerules/30-validation.md).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BandsintownNormalizer,
  bandsintownTitle,
  toBandsintownIso,
} from '../src/normalize/bandsintown.ts';
import type { CanonicalEvent } from '../src/types.ts';

/** Fixture realista de un evento de Bandsintown (payload acotado). */
function baseEvent(): Record<string, any> {
  return {
    id: 'bi_123456',
    lineup: ['Arctic Monkeys', 'Young Fathers'],
    url: 'https://www.bandsintown.com/e/123456',
    datetime: '2026-10-15T21:00:00.000+02:00',
    end_date: '2026-10-15T23:30:00.000+02:00',
    venue: {
      id: 'bi_venue_987',
      name: 'WiZink Center',
      latitude: '40.4483',
      longitude: '-3.6870',
      address: 'Av. De Pablo Iglesias 27',
      city: 'Madrid',
      state: 'Madrid',
      country: 'España',
      url: 'https://www.bandsintown.com/venue/987',
    },
    offers: [
      { type: 'ticket', is_on_sale: true, is_free: false, price: 45.0, currency: 'EUR' },
      { type: 'ticket', is_on_sale: true, is_free: false, price: 85.0, currency: 'EUR' },
    ],
    status: 'upcoming',
  };
}

const normalizer = new BandsintownNormalizer();
const normalize = (raw: unknown): CanonicalEvent | null =>
  (normalizer.toCanonical(raw) as CanonicalEvent | null);

describe('toBandsintownIso', () => {
  it('respeta el offset explícito (no lo reinterpreta como UTC)', () => {
    assert.equal(
      toBandsintownIso('2026-10-15T21:00:00.000+02:00'),
      '2026-10-15T19:00:00.000Z'
    );
    assert.equal(
      toBandsintownIso('2026-10-15T21:00:00Z'),
      '2026-10-15T21:00:00.000Z'
    );
    assert.equal(
      toBandsintownIso('2026-10-15T05:00:00-05:00'),
      '2026-10-15T10:00:00.000Z'
    );
  });

  it('interpreta como UTC una ISO sin offset (ambigüedad conocida)', () => {
    assert.equal(
      toBandsintownIso('2026-10-15T21:00:00'),
      '2026-10-15T21:00:00.000Z'
    );
    // La API a veces separa fecha y hora con espacio en vez de `T`.
    assert.equal(
      toBandsintownIso('2026-10-15 21:00:00'),
      '2026-10-15T21:00:00.000Z'
    );
  });

  it('devuelve null con fecha inexistente o inválida', () => {
    assert.equal(toBandsintownIso(undefined), null);
    assert.equal(toBandsintownIso(''), null);
    assert.equal(toBandsintownIso('no-fecha'), null);
    assert.equal(toBandsintownIso('2026-13-45T99:99:99'), null);
  });
});

describe('bandsintownTitle', () => {
  it('usa el headliner (lineup[0]) como título y hace trim', () => {
    assert.equal(bandsintownTitle(baseEvent()), 'Arctic Monkeys');
    assert.equal(
      bandsintownTitle({ lineup: ['  Head Act  ', 'Support'] }),
      'Head Act'
    );
  });

  it('se salta entradas de lineup no-string y vuelve a `name`', () => {
    assert.equal(
      bandsintownTitle({ name: 'Fallback Name', lineup: [null, 'Head'] }),
      'Head'
    );
    assert.equal(
      bandsintownTitle({ name: 'Fallback Name', lineup: [] }),
      'Fallback Name'
    );
    assert.equal(bandsintownTitle({}), null);
  });
});

describe('BandsintownNormalizer.toCanonical', () => {
  it('normaliza un evento completo (coords string→number, precios, lineup)', () => {
    const raw = baseEvent();
    const canon = normalize(raw);
    assert.ok(canon);
    assert.equal(canon.source, 'bandsintown');
    assert.equal(canon.sourceEventId, 'bi_123456');
    assert.equal(canon.title, 'Arctic Monkeys');
    // BI no publica género por evento: se deja en null (no se deriva del
    // nombre del artista, que daría falsos positivos).
    assert.equal(canon.genre, null);
    assert.equal(canon.priceFrom, 45);
    assert.equal(canon.priceTo, 85);
    assert.equal(canon.isActive, true);
    assert.equal(canon.externalUrl, 'https://www.bandsintown.com/e/123456');
    assert.equal(canon.occurrences.length, 1);
    assert.equal(canon.occurrences[0].sourceInstanceId, 'bi_123456');
    assert.equal(canon.occurrences[0].startsAt, '2026-10-15T19:00:00.000Z');
    assert.equal(canon.occurrences[0].endsAt, '2026-10-15T21:30:00.000Z');
    assert.equal(canon.venue.lat, 40.4483);
    assert.equal(canon.venue.lng, -3.687);
    assert.equal(canon.venue.name, 'WiZink Center');
    assert.equal(canon.venue.city, 'Madrid');
    assert.equal(canon.venue.sourceVenueId, 'bi_venue_987');
    const meta = canon.metadata as Record<string, unknown>;
    assert.equal(meta.onSale, true);
    assert.equal(meta.currency, 'EUR');
    assert.deepEqual(meta.artists, ['Arctic Monkeys', 'Young Fathers']);
    // Fiabilidad de fuente (ver SOURCE_RELIABILITY en ingest/dedupe.ts).
    assert.equal(canon.sourceReliability, 85);
  });

  it('estima endsAt (+3 h) cuando no viene end_date', () => {
    const raw = baseEvent();
    delete raw.end_date;
    const canon = normalize(raw);
    assert.ok(canon);
    assert.equal(
      (canon.occurrences[0].endsAt as string),
      '2026-10-15T22:00:00.000Z'
    );
  });

  it('sin offers no hay precios ni onSale', () => {
    const raw = baseEvent();
    delete raw.offers;
    const canon = normalize(raw);
    assert.ok(canon);
    assert.equal(canon.priceFrom, null);
    assert.equal(canon.priceTo, null);
    const meta = canon.metadata as Record<string, unknown>;
    assert.equal(meta.onSale, false);
    assert.equal(meta.currency, null);
    // offers no toca el lineup: artists es independiente (queda del fixture).
    assert.deepEqual(meta.artists, ['Arctic Monkeys', 'Young Fathers']);
  });

  it('lineup vacío y sin name → metadata.artists = null', () => {
    const raw = baseEvent();
    raw.lineup = [];
    raw.name = 'Solo Nombre'; // el título sigue viniendo del fallback name
    const canon = normalize(raw);
    assert.ok(canon);
    assert.equal(canon.title, 'Solo Nombre');
    const meta = canon.metadata as Record<string, unknown>;
    assert.equal(meta.artists, null);
  });

  it('ofertas sin precio numérico → null (no inventa precios)', () => {
    const raw = baseEvent();
    raw.offers = [{ type: 'ticket', is_on_sale: false }];
    const canon = normalize(raw);
    assert.ok(canon);
    assert.equal(canon.priceFrom, null);
    assert.equal(canon.priceTo, null);
  });

  it('status=canceled → isActive=false', () => {
    const raw = baseEvent();
    raw.status = 'canceled';
    const canon = normalize(raw);
    assert.ok(canon);
    assert.equal(canon.isActive, false);
  });

  it('sin `status` → isActive=true (la mayoría de payloads no lo traen)', () => {
    const raw = baseEvent();
    delete raw.status;
    const canon = normalize(raw);
    assert.ok(canon);
    assert.equal(canon.isActive, true);
  });

  it('venue sin id → sourceVenueId derivado del evento (bi-<id>)', () => {
    const raw = baseEvent();
    delete raw.venue.id;
    const canon = normalize(raw);
    assert.ok(canon);
    assert.equal(canon.venue.sourceVenueId, 'bi-bi_123456');
  });

  it('devuelve null sin id', () => {
    const raw = baseEvent();
    delete raw.id;
    assert.equal(normalize(raw), null);
  });

  it('devuelve null sin venue o venue sin coordenadas', () => {
    assert.equal(normalize({ ...baseEvent(), venue: undefined }), null);
    const sinLat = baseEvent();
    delete sinLat.venue.latitude;
    assert.equal(normalize(sinLat), null);
    const coordsTrash = baseEvent();
    coordsTrash.venue.longitude = 'no-parseable';
    assert.equal(normalize(coordsTrash), null);
  });

  it('devuelve null sin datetime utilizable', () => {
    assert.equal(normalize({ ...baseEvent(), datetime: '???' }), null);
    assert.equal(normalize({ ...baseEvent(), datetime: undefined }), null);
  });

  it('devuelve null sin título (lineup vacío y sin name)', () => {
    assert.equal(normalize({ ...baseEvent(), lineup: [] }), null);
  });

  it('devuelve null sin name de venue (paridad estricta TM)', () => {
    const raw = baseEvent();
    delete raw.venue.name;
    assert.equal(normalize(raw), null);
  });

  it('devuelve null para payloads que no son objetos', () => {
    assert.equal(normalize(null), null);
    assert.equal(normalize('nada'), null);
    assert.equal(normalize(42), null);
    assert.equal(normalize([]), null);
  });
});