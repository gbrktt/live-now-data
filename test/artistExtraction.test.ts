import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractArtists,
  extractArtistName,
  MAX_NAME_LENGTH,
  type ArtistCandidate,
} from '../src/ingest/artistExtraction.ts';

describe('extractArtistName (headliner, compat hacia atrás)', () => {
  it('extrae artista de título "Artista · Sala"', () => {
    assert.equal(extractArtistName('Rosalía · Teatro Real'), 'Rosalía');
  });

  it('extrae artista de título con comillas "Concert "Artista Name""', () => {
    assert.equal(extractArtistName('Concert "Rosalía"'), 'Rosalía');
  });

  it('extrae artista de título con prefijo de tipo de evento', () => {
    // 'de' NO es conector: se conserva en nombres propios ('de Rosalía').
    // Coincide con suggestArtistName de la app (sin 'de' en CONNECTOR_PREFIXES).
    assert.equal(extractArtistName('Concert de Rosalía'), 'de Rosalía');
  });

  it('no trunca "de" de nombres propios compuestos (De La Torre)', () => {
    assert.equal(extractArtistName('De La Torre en directo'), 'De La Torre en directo');
  });

  it('extrae primer artista de lista con " + "', () => {
    assert.equal(extractArtistName('Rosalía + Alejandro Sanz · Sala'), 'Rosalía');
  });

  it('extrae primer artista de lista con " & "', () => {
    assert.equal(extractArtistName('Rosalía & Alejandro Sanz · Sala'), 'Rosalía');
  });

  it('extrae artista de título con separador " - "', () => {
    assert.equal(extractArtistName('Concierto - Rosalía en directo'), 'Concierto');
  });

  it('extrae artista de título con separador ": "', () => {
    assert.equal(extractArtistName('Espectáculo: Rosalía en concierto'), 'Espectáculo');
  });

  it('devuelve null para título muy corto', () => {
    assert.equal(extractArtistName('A'), null);
    assert.equal(extractArtistName(''), null);
  });

  it('recorta título largo al MAX_NAME_LENGTH', () => {
    const longName = 'A'.repeat(100);
    const result = extractArtistName(longName);
    assert.equal(result?.length, MAX_NAME_LENGTH);
  });

  it('maneja título con prefijo en inglés', () => {
    assert.equal(extractArtistName('Concert Rosalía Tour'), 'Rosalía Tour');
  });

  it('maneja título con prefijo en catalán', () => {
    assert.equal(extractArtistName('Espectacle Rosalía'), 'Rosalía');
  });

  it('devuelve el título como fallback cuando no hay separadores', () => {
    assert.equal(extractArtistName('Concierto'), 'Concierto');
  });
});

describe('extractArtists (multi-artista con roles)', () => {
  function headliner(cands: ArtistCandidate[]): ArtistCandidate | undefined {
    return cands.find((c) => c.role === 'headliner');
  }

  function supports(cands: ArtistCandidate[]): ArtistCandidate[] {
    return cands.filter((c) => c.role === 'support');
  }

  it('un solo artista es headliner con order 0', () => {
    const cands = extractArtists('Rosalía · Teatro Real');
    assert.equal(cands.length, 1);
    assert.equal(headliner(cands)?.name, 'Rosalía');
    assert.equal(headliner(cands)?.order, 0);
    assert.equal(supports(cands).length, 0);
  });

  it('A + B → headliner A, support B', () => {
    const cands = extractArtists('Rosalía + Alejandro Sanz · Sala');
    assert.equal(headliner(cands)?.name, 'Rosalía');
    assert.deepEqual(supports(cands).map((c) => c.name), ['Alejandro Sanz']);
    assert.equal(supports(cands)[0]?.order, 1);
  });

  it('A & B → headliner A, support B', () => {
    const cands = extractArtists('Rosalía & Alejandro Sanz · Sala');
    assert.equal(headliner(cands)?.name, 'Rosalía');
    assert.deepEqual(supports(cands).map((c) => c.name), ['Alejandro Sanz']);
  });

  it('mezcla " + " y " & ": ordena por aparición', () => {
    const cands = extractArtists(
      'Rosalía + Alejandro Sanz & Manuel Carrasco · Sala',
    );
    assert.deepEqual(
      cands.map((c) => `${c.name}:${c.role}`),
      [
        'Rosalía:headliner',
        'Alejandro Sanz:support',
        'Manuel Carrasco:support',
      ],
    );
    assert.deepEqual(cands.map((c) => c.order), [0, 1, 2]);
  });

  it('título entre comillas con varios artistas', () => {
    const cands = extractArtists('Concert "Earth, Wind & Fire" · Sala');
    // La coma dentro de comillas NO separa (nombre compuesto), el `&` sí.
    assert.equal(headliner(cands)?.name, 'Earth, Wind');
    assert.deepEqual(supports(cands).map((c) => c.name), ['Fire']);
  });

  it('devuelve [] para título inválido', () => {
    assert.deepEqual(extractArtists('A'), []);
    assert.deepEqual(extractArtists(''), []);
  });

  it('headliner y supports respetan MAX_NAME_LENGTH', () => {
    const long = 'A'.repeat(100);
    const cands = extractArtists(`${long} + B`);
    assert.equal(headliner(cands)?.name.length, MAX_NAME_LENGTH);
  });
});
