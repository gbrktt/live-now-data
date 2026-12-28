import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dedupeById, SupabaseWriter } from '../src/persist/supabase.ts';
import type { CanonicalEvent, CanonicalVenue } from '../src/types.ts';

// Regresión del fallo medido 2026-10-05 en live-now-ingest:
// «ON CONFLICT DO UPDATE command cannot affect row a second time»
// cuando el mismo id aparece dos veces en un lote de upsert.
describe('dedupeById', () => {
  it('elimina filas con el mismo id, quedándose con la última', () => {
    const rows = dedupeById([
      { id: 'a', title: 'viejo' },
      { id: 'b', title: 'único' },
      { id: 'a', title: 'nuevo' },
    ]);
    assert.equal(rows.length, 2);
    assert.equal(
      rows.find((r) => r['id'] === 'a')?.['title'],
      'nuevo'
    );
  });

  it('deja intacto un lote sin duplicados', () => {
    const rows = dedupeById([{ id: 'a' }, { id: 'b' }]);
    assert.equal(rows.length, 2);
  });
});

/**
 * Regresión 2026-12-28 · FK 23503 en CI (run 52347407247, paso T3 ticketmaster):
 * el batch de `event_artists` (umbral 100 LINKS) se llenaba antes que el de
 * `events` (umbral 100 EVENTOS), porque cada evento aporta 1..N links vía
 * extractArtists. `flushEventArtists()` lanzaba el upsert a `event_artists`
 * con `event_id` aún no persistidos → Postgres: «Key (event_id)=(720b7c38-…)
 * is not present in table "events"» (event_artists_event_id_fkey).
 *
 * El writer debe volcar las filas padre (venues/events/instances + artists)
 * SIEMPRE antes que los links, reproduciendo el patrón con que `flushRows()`
 * ya volcaba venues antes que events.
 */
describe('SupabaseWriter · orden de flush (contrato FK event_artists)', () => {
  it('flushEventArtists vuelca events, instances y artists antes que event_artists', async () => {
    // 75 eventos × 2 artistas = 150 links: el umbral de 100 links se cruza
    // con 50 eventos en el buffer → antes del fix, el upsert a event_artists
    // salía antes que los 75 eventos.
    const writer = new SupabaseWriter({
      url: 'http://127.0.0.1:1',
      serviceRoleKey: 'test',
      now: new Date('2026-12-28T12:00:00Z'),
    });

    const calls: string[] = [];
    const fakeClient = {
      from: (table: string) => {
        const builder: Record<string, unknown> = {};
        builder.upsert = async () => {
          calls.push(table);
          return { error: null, data: [] };
        };
        builder.select = () => builder;
        builder.eq = () => builder;
        builder.in = () => builder;
        builder.gte = () => builder;
        builder.lt = () => builder;
        return builder;
      },
    };
    (writer as unknown as { client: unknown }).client = fakeClient;

    const venue: CanonicalVenue = {
      source: 'ticketmaster',
      sourceVenueId: 'v1',
      name: 'Sala Test',
      lat: 40.41,
      lng: -3.7,
      address: null,
      city: 'Madrid',
      noiseLevel: null,
      timezone: 'Europe/Madrid',
      externalUrl: null,
    };

    // En la práctica nunca es null: el id se deriva deterministicamente de la
    // clave (deterministicUuid), el cache no se invalida dentro de la corrida.
    const venueId = (await writer.upsertVenue(venue))!;

    const makeEvent = (i: number): CanonicalEvent => ({
      source: 'ticketmaster',
      sourceEventId: `e${i}`,
      title: `Headliner ${i} + Support ${i}`,
      genre: 'pop',
      priceFrom: null,
      priceTo: null,
      description: null,
      externalUrl: null,
      images: [],
      isActive: true,
      metadata: null,
      venue,
      occurrences: [
        { sourceInstanceId: `e${i}`, startsAt: '2026-12-29T20:00:00Z', endsAt: null },
      ],
    });

    for (let i = 1; i <= 75; i += 1) {
      await writer.upsertEventWithInstances(makeEvent(i), venueId);
    }
    await writer.flush();

    // 150 links con umbral 100 → dos upserts a event_artists.
    assert.equal(
      calls.filter((t) => t === 'event_artists').length,
      2,
      '150 links con umbral 100 → dos upserts a event_artists'
    );

    // Contrato de regresión: NINGÚN upsert a event_artists puede salir antes
    // de que sus padres (events, instances, artists) hayan sido volcados al
    // menos una vez. Fue exactamente lo que faltó en el run 52347407247:
    // los 100 links del evento 50 salieron con 25 eventos aún pendientes
    // en buffer → FK 23503 sobre event_artists_event_id_fkey.
    for (const i of calls.map((t, idx) => (t === 'event_artists' ? idx : -1)).filter((idx) => idx >= 0)) {
      const before = calls.slice(0, i);
      for (const parent of ['events', 'event_instances', 'artists']) {
        assert.ok(
          before.includes(parent),
          `antes de upsertar event_artists (pos. ${i}) debe haberse volcado ${parent}`
        );
      }
    }

    // Contrato duro: el primero de los upserts a links no puede salir sin que ya
    // estén volcados los 4 padres. Además, la cadena venues → events →
    // event_instances debe conservar su orden relativo (sin el fix, el
    // upsert era directo: ['artists', 'event_artists', …] y Postgres lo
    // reventaba con la FK event_artists_event_id_fkey).
    const firstLinkIdx = calls.indexOf('event_artists');
    assert.notEqual(firstLinkIdx, -1, 'event_artists debe haberse volcado');
    const beforeFirstLink = calls.slice(0, firstLinkIdx);
    for (const parent of ['venues', 'events', 'event_instances', 'artists']) {
      assert.ok(
        beforeFirstLink.includes(parent),
        `antes del primer upsert a event_artists debe haberse volcado ${parent}`
      );
    }
    const parentPositions = ['venues', 'events', 'event_instances'].map((t) =>
      beforeFirstLink.indexOf(t),
    );
    assert.deepEqual(
      [...parentPositions].sort((a, b) => a - b),
      parentPositions,
      'la cadena padre se volca en orden venues → events → event_instances'
    );
  });
});
