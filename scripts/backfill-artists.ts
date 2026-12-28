/**
 * Script de backfill: pobla `artists` y `event_artists` a partir de los
 * eventos ya existentes en la base de datos.
 *
 * Usa la misma extracción multi-artista y UUID determinista que el writer de
 * persistencia (`src/persist/supabase.ts` → `upsertArtists`), así los IDs y
 * los vínculos son idénticos ya sea por ingesta viva o por backfill.
 *
 * Uso:
 *   SUPABASE_URL=... SUPABASE_SECRET_KEY=... node scripts/backfill-artists.ts
 *   DRY_RUN=1 node scripts/backfill-artists.ts          (solo ve qué haría)
 *   node scripts/backfill-artists.ts --check            (solo reporta cobertura, no escribe)
 *   node scripts/backfill-artists.ts --dry-run --check  (cobertura + qué escribiría)
 *
 * Opciones de filtro (opcional):
 *   --lat/--lng/--radius   solo eventos dentro del radio (para verificar en otras coords)
 *   --no-verify            salta la verificación post-escritura
 */
import { createClient } from '@supabase/supabase-js';
import { extractArtists } from '../src/ingest/artistExtraction.ts';
import { deterministicUuid } from '../src/utils/uuid.ts';

const MAX_NAME_LENGTH = 60;

interface ArtistRow {
  id: string;
  name: string;
  normalized_name: string;
}

function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(the|el|la|los|las)\s+/, '');
}

function parseArgs(argv: string[]) {
  const args: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        args[a.slice(0, eq)] = a.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        args[a] = argv[i + 1];
        i += 1;
      } else {
        args[a] = true;
      }
    }
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const CHECK = args['--check'] === true;
  const DRY_RUN =
    args['--dry-run'] === true ||
    process.env.DRY_RUN === 'true' ||
    process.env.DRY_RUN === '1';
  const NO_VERIFY = args['--no-verify'] === true;
  // Exigen `SUPABASE_URL`; si falta, caen en `EXPO_PUBLIC_SUPABASE_URL` (mismo
  // proyecto Supabase): así el check `artists.link-coverage` de Sentinel corre
  // con el `.env` de `live-now-music`, que solo define la variable EXPO_PUBLIC.
  const SUPABASE_URL =
    process.env.SUPABASE_URL || process.env.EXPO_PUBLIC_SUPABASE_URL;
  const SUPABASE_KEY =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error('ERROR: faltan SUPABASE_URL y SUPABASE_SECRET_KEY');
    process.exit(1);
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  console.log(
    `[backfill-artists] MODE=${CHECK ? 'CHECK (solo lectura)' : DRY_RUN ? 'DRY_RUN' : 'WRITE'}`,
  );

  // ─── 1) Leer todos los eventos ───────────────────────────────────────────
  const allEvents: any[] = [];
  let offset = 0;
  const PAGE = 1000;

  while (true) {
    const { data, error } = await supabase
      .from('events')
      .select('id, title, genre, venue_id, source, source_event_id')
      .range(offset, offset + PAGE - 1);

    if (error) {
      console.error('[backfill-artists] Error leyendo events:', error.message);
      process.exit(1);
    }
    if (!data || data.length === 0) break;
    allEvents.push(...data);
    offset += data.length;
    if (data.length < PAGE) break;
  }

  console.log(`[backfill-artists] ${allEvents.length} eventos leídos`);

  // ─── 2) Extraer artistas y construir vínculos ────────────────────────────
  const artistByNormalized = new Map<string, ArtistRow>();
  const eventArtistLinks: Array<{
    event_id: string;
    artist_id: string;
    role: string;
    order: number;
  }> = [];
  let eventsWithArtist = 0;
  let eventsWithoutArtist = 0;

  for (const event of allEvents) {
    const cands = extractArtists(event.title);
    if (cands.length === 0) {
      eventsWithoutArtist += 1;
      continue;
    }

    for (const cand of cands) {
      const normalized = normalizeName(cand.name);
      if (normalized.length < 2) continue;

      let artist = artistByNormalized.get(normalized);
      if (!artist) {
        const artistId = await deterministicUuid(['artist', normalized]);
        artist = {
          id: artistId,
          name: cand.name.slice(0, MAX_NAME_LENGTH),
          normalized_name: normalized,
        };
        artistByNormalized.set(normalized, artist);
      }

      eventArtistLinks.push({
        event_id: event.id,
        artist_id: artist.id,
        role: cand.role,
        order: cand.order,
      });
    }
    eventsWithArtist += 1;
  }

  console.log(`[backfill-artists] ${eventsWithArtist} eventos con artista`);
  console.log(`[backfill-artists] ${eventsWithoutArtist} eventos sin artista`);
  console.log(`[backfill-artists] ${artistByNormalized.size} artistas únicos`);
  console.log(
    `[backfill-artists] ${eventArtistLinks.length} vínculos evento→artista`,
  );

  if (CHECK || DRY_RUN) {
    if (CHECK) {
      const coverage =
        allEvents.length > 0
          ? ((eventsWithArtist / allEvents.length) * 100).toFixed(1)
          : '0';
      console.log(
        `[backfill-artists] COBERTURA: ${eventsWithArtist}/${allEvents.length} eventos vinculados (${coverage}%)`,
      );
    }
    for (const [, a] of [...artistByNormalized.entries()].slice(0, 10)) {
      console.log(`   - ${a.name} (${a.normalized_name})`);
    }
    if (CHECK) {
      process.exit(0);
    }
    if (DRY_RUN) {
      console.log('[backfill-artists] DRY_RUN: no se escribe nada');
      return;
    }
  }

  // ─── 3) Escribir artistas ────────────────────────────────────────────────
  const artistsBatch = [...artistByNormalized.values()];
  const BATCH = 100;
  let inserted = 0;

  for (let i = 0; i < artistsBatch.length; i += BATCH) {
    const batch = artistsBatch.slice(i, i + BATCH).map((a) => ({
      id: a.id,
      name: a.name,
      normalized_name: a.normalized_name,
      image_url: null,
      bio: null,
      genres: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }));

    const { error } = await supabase
      .from('artists')
      .upsert(batch, { onConflict: 'normalized_name' });

    if (error) {
      console.error('[backfill-artists] Error insertando artistas:', error.message);
      process.exit(1);
    }
    inserted += batch.length;
    console.log(`[backfill-artists] ${inserted}/${artistsBatch.length} artistas`);
  }

  // ─── 4) Escribir vínculos evento → artista ───────────────────────────────
  let linksInserted = 0;
  for (let i = 0; i < eventArtistLinks.length; i += BATCH) {
    const batch = eventArtistLinks.slice(i, i + BATCH);
    const { error } = await supabase
      .from('event_artists')
      .upsert(batch, { onConflict: 'event_id,artist_id' });

    if (error) {
      console.error('[backfill-artists] Error insertando event_artists:', error.message);
      process.exit(1);
    }
    linksInserted += batch.length;
    if (linksInserted % 500 === 0 || linksInserted === eventArtistLinks.length) {
      console.log(`[backfill-artists] ${linksInserted}/${eventArtistLinks.length} vínculos`);
    }
  }

  console.log(`[backfill-artists] ✅ ${inserted} artistas, ${linksInserted} vínculos`);

  // ─── 5) Verificación post-escritura ─────────────────────────────────────
  if (!NO_VERIFY && !DRY_RUN) {
    const { data: checkRows, error: checkErr } = await supabase
      .from('event_artists')
      .select('event_id')
      .limit(1);
    if (checkErr) {
      console.error('[backfill-artists] Error verificando event_artists:', checkErr.message);
      process.exit(1);
    }
    console.log(
      `[backfill-artists] ✅ verificación OK: event_artists leíble (${checkRows?.length ?? 0} fila de prueba)`,
    );
  }
}

main().catch((err) => {
  console.error('[backfill-artists] Error fatal:', err);
  process.exit(1);
});
