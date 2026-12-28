/**
 * Extrae el/los nombre(s) de artista a partir del título de un evento.
 * Versión multi-artista del pipeline de ingesta (sin dependencias de React/UI).
 *
 * Reglas de extracción (orden de prioridad):
 *   1. Fragmento entre comillas (título real del acto/artista)
 *   2. Primer segmento por separador estructural (·, –, —, -, :, |, (, [, ,)
 *   3. Fallback: título recortado
 *
 * Dentro de cada segmento se detectan varios artistas separados por ` + ` o
 * ` & `. El primero se asigna como `headliner`; el resto como `support`.
 *
 * Pura → testeable sin dependencias externas.
 */
export const MAX_NAME_LENGTH = 60;

export interface ArtistCandidate {
  name: string;
  role: 'headliner' | 'support' | 'guest';
  order: number;
}

const EVENT_PREFIXES = [
  'festa presentació', 'concert coral', 'xerrada musical', 'espectacle familiar',
  'jam session', 'stand-up', 'concert', 'espectacle', 'spectacle', 'xerrada',
  'charla', 'conferència', 'conferencia', 'recital', 'taller', 'workshop',
  'activitat', 'actuació', 'actuación', 'gala', 'festa', 'festival',
  'presentació', 'presentación', 'musical', 'òpera', 'opera', 'teatre',
  'teatro', 'dansa', 'circ',
].sort((a, b) => b.length - a.length);

// Conectores entre el tipo de evento y el artista. 'de' NO está aquí: en
// nombres propios españoles ('De La Torre') 'de' es parte del nombre, no un
// conector. Quitarlo evita que el ingest genere un artista distinto al que
// sugiere la app (`suggestArtistName` no incluye 'de').
const CONNECTOR_PREFIXES = ['homenatge a', 'homenaje a', 'tribut a'];

const QUOTE_CHARS = ['"', "'", '“', '‘', '«'];
const CLOSER_CHARS = ['"', "'", '”', '’', '»'];

const STRUCTURAL_SEPARATORS = [' · ', ' – ', ' — ', ' - ', ': ', ' | ', '(', '[', ', '];

// Dentro de comillas no se parte por `, `: evita trocear nombres compuestos
// («Earth, Wind & Fire»).
const QUOTED_SEPARATORS = STRUCTURAL_SEPARATORS.slice(0, -1);

const MULTI_ARTIST_SEPARATORS = [' + ', ' & '];

function cleanupName(value: string): string {
  return value
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“‘««\s]+/, '')
    .replace(/[<>"'”’»*.,;:!?…\s]+$/, '')
    .trim();
}

function stripLeadingPrefixes(text: string, prefixes: string[]): string {
  let out = text;
  for (let guard = 0; guard < 3; guard += 1) {
    const lower = out.toLowerCase();
    const hit = prefixes.find((p) => {
      if (!lower.startsWith(p)) return false;
      const next = lower.charAt(p.length);
      return next === '' || !/[a-zà-ÿ]/.test(next);
    });
    if (!hit) break;
    out = out.slice(hit.length).replace(/^[\s\-–—·:|[（(]+/, '');
    if (out.length < 2) {
      out = text;
      break;
    }
  }
  return out;
}

function extractQuoted(text: string): string | null {
  for (const open of QUOTE_CHARS) {
    const start = text.indexOf(open);
    if (start === -1) continue;
    const same = text.indexOf(open, start + 1);
    if (same > start + 1) {
      const inner = text.slice(start + 1, same).trim();
      if (inner.length >= 2) return inner;
    }
    let last = -1;
    for (let i = start + 1; i < text.length; i += 1) {
      if (CLOSER_CHARS.includes(text[i])) last = i;
    }
    if (last > start + 1) {
      const inner = text.slice(start + 1, last).trim();
      if (inner.length >= 2) return inner;
    }
  }
  return null;
}

/**
 * Separa un segmento en todos los artistas listados («A + B & C»), eligiendo
 * siempre el separador más temprano para no perder mezclas de `+` y `&`.
 */
function splitMultiArtist(value: string): string[] {
  let bestIdx = -1;
  let bestSep = '';
  for (const sep of MULTI_ARTIST_SEPARATORS) {
    const idx = value.indexOf(sep);
    if (idx > 0 && (bestIdx === -1 || idx < bestIdx)) {
      bestIdx = idx;
      bestSep = sep;
    }
  }
  if (bestIdx === -1) return [cleanupName(value)];
  const head = cleanupName(value.slice(0, bestIdx));
  const tail = cleanupName(value.slice(bestIdx + bestSep.length));
  const rest = splitMultiArtist(tail);
  return [head, ...rest].filter(Boolean);
}

function candidatesFromSegment(segment: string, baseOrder: number): ArtistCandidate[] {
  const names = splitMultiArtist(segment)
    .map((n) => n.slice(0, MAX_NAME_LENGTH))
    .filter((n) => n.length >= 2);
  return names.map((name, i) => ({
    name,
    role: i === 0 ? 'headliner' : 'support',
    order: baseOrder + i,
  }));
}

/**
 * Extrae el/los artista(s) del título de un evento.
 * Devuelve un array ordenado: primero el `headliner` (order 0), luego los
 * `support` (order 1, 2, …). Devuelve `[]` si no se extrae ningún nombre válido.
 */
export function extractArtists(title: string): ArtistCandidate[] {
  const clean = cleanupName(title);
  if (clean.length < 2) return [];

  const withoutPrefix = stripLeadingPrefixes(
    stripLeadingPrefixes(clean, EVENT_PREFIXES),
    CONNECTOR_PREFIXES,
  );

  // 1) Fragmento entrecomillado
  const quoted = extractQuoted(withoutPrefix);
  if (quoted) {
    let segment = quoted;
    for (const sep of QUOTED_SEPARATORS) {
      const idx = segment.indexOf(sep);
      if (idx > 0) {
        segment = segment.slice(0, idx);
        break;
      }
    }
    const cands = candidatesFromSegment(segment, 0);
    if (cands.length > 0) return cands;
  }

  // 2) Primer segmento por separador estructural
  for (const sep of STRUCTURAL_SEPARATORS) {
    const idx = withoutPrefix.indexOf(sep);
    if (idx > 0) {
      const cands = candidatesFromSegment(withoutPrefix.slice(0, idx), 0);
      if (cands.length > 0) return cands;
    }
  }

  // 3) Fallback: todo el título como un artista
  return candidatesFromSegment(withoutPrefix, 0);
}

/**
 * Nombre del artista principal (headliner), para compatibilidad hacia atrás.
 * Devuelve `null` si no se puede extraer un nombre válido.
 */
export function extractArtistName(title: string): string | null {
  const cands = extractArtists(title);
  return cands[0]?.name ?? null;
}
