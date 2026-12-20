// Lote Ingesta-05 (2026-12-19): adaptador Bandsintown public_api_v3.
// Valido: `npm test` (Definición de Done, .clinerules/30-validation.md).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BandsintownAdapter,
  kmToMiles,
  toBandsintownDay,
} from '../src/adapters/bandsintown.ts';
import type { IngestScope } from '../src/types.ts';

/** Scope urbano típico (lo que emite buildScopes en modo `city`). */
function cityScope(overrides: Record<string, string> = {}): IngestScope {
  return {
    key: 'madrid-test',
    source: 'bandsintown',
    params: {
      city: 'madrid',
      countryCode: 'ES',
      latlong: '40.4168,-3.7038',
      radius: '50',
      startDateTime: '2026-09-14T18:46:39.992Z',
      endDateTime: '2026-10-24T18:46:39.992Z',
      ...overrides,
    },
  };
}

/** fetch falso: captura (url, headers) y devuelve un body configurable. */
function makeFetch(
  body: unknown,
  status: number = 200,
  onCall?: (url: string, init: RequestInit | undefined) => void
) {
  return {
    fn: (async (url: string, init?: RequestInit) => {
      onCall?.(url, init);
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      } as unknown as Response;
    }) as typeof fetch,
  };
}

describe('kmToMiles / toBandsintownDay', () => {
  it('convierte km a millas redondeando al alza', () => {
    assert.equal(kmToMiles(0), 0);
    // 50 km = 31.0685... → 31.07
    assert.equal(kmToMiles(50), 31.07);
    // 120 km = 74.564... → 74.57
    assert.equal(kmToMiles(120), 74.57);
  });

  it('extrae el día (YYYY-MM-DD) conservando el mes original', () => {
    assert.equal(toBandsintownDay('2026-09-14T18:46:39.992Z'), '2026-09-14');
    assert.equal(toBandsintownDay('2026-10-24T18:46:39.992Z'), '2026-10-24');
    // Con tz oeste la fecha local puede avanzar: se respeta el valor dado (09/14, no 09/15).
    assert.equal(toBandsintownDay('2026-09-15T02:00:00-08:00'), '2026-09-15');
  });

  it('lanza error con fecha inválida', () => {
    assert.throws(() => toBandsintownDay('no-es-fecha'));
  });
});

describe('BandsintownAdapter.fetchScopeBatch', () => {
  it('scope urbano: where/radius (km→mi) por local date y app_id', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};
    const { fn } = makeFetch(
      { events: [], meta: { total_pages: 1, total_entries: 0 } },
      200,
      (url, init) => {
        capturedUrl = url;
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      }
    );
    const adapter = new BandsintownAdapter({ apiKey: 'app-test-key', fetchFn: fn });
    const batch = await adapter.fetchScopeBatch(cityScope(), 0);

    assert.ok(capturedUrl.startsWith('https://rest.bandsintown.com/events?'));
    // Autenticación: app_id como query (compat) y Bearer en cabecera (v3).
    assert.ok(capturedUrl.includes('app_id=app-test-key'));
    assert.equal(capturedHeaders.Authorization, 'Bearer app-test-key');
    assert.equal(capturedHeaders.Accept, 'application/json');
    // Geo: `where` directo; el radio llega en millas (50 km → 31.07 mi).
    assert.ok(capturedUrl.includes('where=40.4168%2C-3.7038'));
    assert.ok(capturedUrl.includes('radius=31.07'));
    // Ventana: fechas locales (YYYY-MM-DD), no ISO.
    assert.ok(capturedUrl.includes('date_from=2026-09-14'));
    assert.ok(capturedUrl.includes('date_to=2026-10-24'));
    // Paginación y tamaño fijo (límite máximo de la API: 100).
    assert.ok(capturedUrl.includes('page=0'));
    assert.ok(capturedUrl.includes('limit=100'));
    // Parámetros del scope que la API no conoce → no se envían.
    assert.ok(!capturedUrl.includes('latlon='));
    assert.ok(!capturedUrl.includes('radius_km'));
    assert.ok(!capturedUrl.includes('countryCode='));
    assert.ok(!capturedUrl.includes('city='));
    assert.ok(!capturedUrl.includes('unit='));
    assert.deepEqual(batch.events, []);
    assert.equal(batch.pageNumber, 0);
    assert.equal(batch.totalPages, 1);
    assert.equal(batch.totalElements, 0);
  });

  it('scope de país (sin latlong/radius): centro fijo Madrid + radio expandido (120 km → mi)', async () => {
    let capturedUrl = '';
    const { fn } = makeFetch(
      { events: [], meta: { total_pages: 1 } },
      200,
      (url) => {
        capturedUrl = url;
      }
    );
    const adapter = new BandsintownAdapter({ apiKey: 'k', fetchFn: fn });
    // El modo country no trae radius: aplica COUNTRY_FALLBACK_RADIUS_KM (120).
    await adapter.fetchScopeBatch(
      {
        key: 'ES-2026-09-14--2026-10-24',
        source: 'bandsintown',
        params: {
          countryCode: 'ES',
          startDateTime: '2026-09-14T18:46:39.992Z',
          endDateTime: '2026-10-24T18:46:39.992Z',
        },
      },
      0
    );

    // `where` cae al centro fijo (Madrid) y el radio al expandido (120 km).
    assert.ok(capturedUrl.includes('where=40.4168%2C-3.7038'));
    assert.ok(capturedUrl.includes('radius=74.57'));
    assert.ok(capturedUrl.includes('date_from=2026-09-14'));
  });

  it('sin key: lote vacío SIN ninguna llamada a la API (modo vacío)', async () => {
    let calls = 0;
    const { fn } = makeFetch({}, 200, () => {
      calls += 1;
    });
    const adapter = new BandsintownAdapter({ fetchFn: fn });
    const batch = await adapter.fetchScopeBatch(cityScope(), 0);
    assert.equal(calls, 0);
    assert.deepEqual(batch, {
      events: [],
      pageNumber: 0,
      totalPages: 1,
      totalElements: 0,
    });
  });

  it('pagina con `page` (no offset) y expone los totales de `meta`', async () => {
    const urls: string[] = [];
    const { fn } = makeFetch(
      { events: [{ id: 'a' }], meta: { total_pages: 4, total_entries: 370 } },
      200,
      (url) => {
        urls.push(url);
      }
    );
    const adapter = new BandsintownAdapter({ apiKey: 'k', fetchFn: fn });
    const batch = await adapter.fetchScopeBatch(cityScope(), 3);
    assert.equal(urls.length, 1);
    assert.ok(urls[0].includes('page=3'));
    assert.equal(batch.pageNumber, 3);
    assert.equal(batch.totalPages, 4);
    assert.equal(batch.totalElements, 370);
    assert.deepEqual(batch.events, [{ id: 'a' }]);
  });

  it('respuesta sin `meta`/`events`: totales caen a los valores seguros', async () => {
    const { fn } = makeFetch({}, 200);
    const adapter = new BandsintownAdapter({ apiKey: 'k', fetchFn: fn });
    const batch = await adapter.fetchScopeBatch(cityScope(), 1);
    assert.deepEqual(batch.events, []);
    assert.equal(batch.totalPages, 1);
    assert.equal(batch.totalElements, 0);
  });

  it('401/403 → error de credenciales; 429 → rate limit; 500 → genérico', async () => {
    const cases: Array<[number, RegExp]> = [
      [401, /autenticaci/i],
      [403, /autenticaci/i],
      [429, /rate limit/i],
      [500, /HTTP 500/],
    ];
    for (const [status, pattern] of cases) {
      const { fn } = makeFetch({ error: 'x' }, status);
      const adapter = new BandsintownAdapter({ apiKey: 'k', fetchFn: fn });
      await assert.rejects(
        () => adapter.fetchScopeBatch(cityScope(), 0),
        pattern
      );
    }
  });

  // Regresión (2026-09-22, TM): en workerd, llamadas a fetch con `this`
  // vinculado dan "Illegal invocation". El adaptador debe llamarlo desnudo.
  it('invoca fetchFn sin vincular la instancia como `this`', async () => {
    let thisAtCall: unknown = 'not-called';
    const fakeFetch = function (this: unknown) {
      thisAtCall = this;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ events: [], meta: {} }),
      } as unknown as Response);
    } as unknown as typeof fetch;
    const adapter = new BandsintownAdapter({ apiKey: 'k', fetchFn: fakeFetch });
    await adapter.fetchScopeBatch(cityScope(), 0);
    assert.notStrictEqual(thisAtCall, adapter);
    assert.strictEqual(thisAtCall, undefined);
  });
});