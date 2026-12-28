// Lote Ingesta-XX (2026-12-23): adaptador Inverfest tests.
// Valido: `npm test` (Definición de Done, .clinerules/30-validation.md).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { InverfestAdapter } from "../src/adapters/inverfest.ts";

describe("InverfestAdapter.fetchScopeBatch", () => {
  it("sin URL → modo vacío, sin llamadas a la API", async () => {
    let called = false;
    const adapter = new InverfestAdapter({
      dataUrl: "",
      fetchFn: (() => {
        called = true;
        return Promise.resolve(new Response(null));
      }) as unknown as typeof fetch,
    });

    const batch = await adapter.fetchScopeBatch(
      { key: "inv-test", source: "inverfest", params: {} },
      0
    );

    assert.equal(called, false);
    assert.equal(batch.events.length, 0);
    assert.equal(batch.totalPages, 1);
    assert.equal(batch.totalElements, 0);
  });

  it("filtra por ciudad cuando cityFilter está activo", async () => {
    const eventsJson = JSON.stringify([
      {
        id: 1,
        slug: "concierto-madrid-2027-01-15",
        title: { rendered: "Madrid Event" },
        _embedded: {
          "wp:term": [
            [{ id: 1, name: "Madrid", taxonomy: "ciudad" }]
          ]
        }
      },
      {
        id: 2,
        slug: "concierto-bcn-2027-01-15",
        title: { rendered: "BCN Event" },
        _embedded: {
          "wp:term": [
            [{ id: 2, name: "Barcelona", taxonomy: "ciudad" }]
          ]
        }
      }
    ]);

    const adapter = new InverfestAdapter({
      dataUrl: "https://inverfest.com/wp-json/wp/v2/concierto",
      cityFilter: "Madrid",
      fetchFn: (async () => {
        return new Response(eventsJson, {
          status: 200,
          headers: { "content-type": "application/json", "x-wp-total": "2", "x-wp-totalpages": "1" },
        });
      }) as unknown as typeof fetch,
    });

    const batch = await adapter.fetchScopeBatch(
      { key: "inv-city", source: "inverfest", params: {} },
      0
    );

    assert.equal(batch.events.length, 1);
    assert.equal((batch.events[0] as Record<string, unknown>)["id"], 1);
  });

  it("paginación: página > 0 devuelve vacío", async () => {
    const adapter = new InverfestAdapter({
      dataUrl: "https://inverfest.com/wp-json/wp/v2/concierto",
      fetchFn: (async () => {
        return new Response("[]", { status: 200 });
      }) as unknown as typeof fetch,
    });

    const batch = await adapter.fetchScopeBatch(
      { key: "inv-paginated", source: "inverfest", params: {} },
      1
    );

    assert.equal(batch.events.length, 0);
    assert.equal(batch.pageNumber, 1);
    assert.equal(batch.totalPages, 0);
  });

  it("404 lanza error", async () => {
    const adapter = new InverfestAdapter({
      dataUrl: "https://inverfest.com/wp-json/wp/v2/concierto",
      fetchFn: (async () => {
        return new Response("not found", { status: 404, statusText: "Not Found" });
      }) as unknown as typeof fetch,
    });

    await assert.rejects(
      adapter.fetchScopeBatch(
        { key: "inv-404", source: "inverfest", params: {} },
        0
      ),
      /HTTP error: 404/
    );
  });
});
