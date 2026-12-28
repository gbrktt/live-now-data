// Lote Ingesta-XX (2026-12-23): tests normalizador Inverfest (WordPress REST API).
// Valido: `npm test` (Definición de Done, .clinerules/30-validation.md).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { InverfestNormalizer } from "../src/normalize/inverfest.ts";

describe("InverfestNormalizer", () => {
  const normalizer = new InverfestNormalizer();

  const sampleRaw = {
    id: 155,
    date: "2026-11-17T20:37:00",
    slug: "marwan-2027-01-21",
    status: "publish",
    link: "https://inverfest.com/conciertos/marwan-2027-01-21/",
    title: { rendered: "Marwán" },
    content: { rendered: "<p>Marwán en directo en Inverfest.</p>" },
    _embedded: {
      "wp:term": [
        [{ id: 2, name: "Madrid", slug: "madrid", taxonomy: "ciudad" }],
        [{ id: 11, name: "Teatro Circo Price", slug: "teatro-circo-price", taxonomy: "sede" }],
        [{ id: 19, name: "Pop", slug: "pop", taxonomy: "genero" }],
        [{ id: 133, name: "Marwán", slug: "marwan", taxonomy: "artista" }],
        [{ id: 3, name: "2027", slug: "2027", taxonomy: "edicion" }]
      ]
    }
  };

  it("normaliza un evento completo de la API de WordPress", () => {
    const canon = normalizer.toCanonical(sampleRaw);
    assert.ok(canon);
    assert.equal(canon.source, "inverfest");
    assert.equal(canon.sourceEventId, "155");
    assert.equal(canon.title, "Marwán");
    assert.equal(canon.genre, "pop");
    assert.equal(canon.venue.name, "Teatro Circo Price");
    assert.equal(canon.venue.city, "Madrid");
    assert.equal(canon.venue.lat, 40.4102);
    assert.equal(canon.venue.lng, -3.7011);
    assert.equal(canon.externalUrl, "https://inverfest.com/conciertos/marwan-2027-01-21/");
    assert.equal(canon.occurrences.length, 1);
    assert.equal(canon.occurrences[0].startsAt, "2027-01-21T19:00:00.000Z");
  });

  it("devuelve null si falta id o título", () => {
    assert.equal(normalizer.toCanonical({ ...sampleRaw, id: undefined }), null);
    assert.equal(normalizer.toCanonical({ ...sampleRaw, title: {} }), null);
  });

  it("devuelve null si no se puede extraer fecha del slug", () => {
    assert.equal(normalizer.toCanonical({ ...sampleRaw, slug: "sin-fecha" }), null);
  });
});
