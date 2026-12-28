/**
 * Script de Backfill para poblar la tabla `artists` con todos los artistas
 * huérfanos que están referenciados en `event_artists` pero faltan en `artists`.
 */
import { createClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import { resolve } from 'path';

dotenv.config({ path: resolve(__dirname, '../.dev.vars') });

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  console.error('ERROR: Faltan SUPABASE_URL o SUPABASE_SECRET_KEY en .dev.vars');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { persistSession: false },
});

function normalizeArtistName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(the|el|la|los|las)\s+/, '');
}

async function runBackfill() {
  console.log('🔍 Iniciando backfill de artistas huérfanos...');

  // 1. Obtener todos los artist_id únicos de event_artists
  const { data: links, error: linksError } = await supabase
    .from('event_artists')
    .select('artist_id, event_id');

  if (linksError) {
    console.error('Error al leer event_artists:', linksError.message);
    process.exit(1);
  }

  const uniqueArtistIds = [...new Set((links ?? []).map((l: any) => l.artist_id).filter(Boolean))];
  console.log(`📊 Encontrados ${uniqueArtistIds.length} IDs únicos en event_artists.`);

  let createdCount = 0;
  let skippedCount = 0;

  for (const artistId of uniqueArtistIds) {
    // Comprobar si ya existe en artists
    const { data: existing } = await supabase
      .from('artists')
      .select('id')
      .eq('id', artistId)
      .maybeSingle();

    if (existing) {
      skippedCount++;
      continue;
    }

    // Buscar eventos vinculados para sugerir un nombre
    const eventIds = (links ?? []).filter((l: any) => l.artist_id === artistId).map((l: any) => l.event_id);
    const { data: events } = await supabase
      .from('events')
      .select('title')
      .in('id', eventIds.slice(0, 3));

    const suggestedName =
      events && events.length > 0
        ? events[0].title.replace(/\d{4}-\d{2}-\d{2}.*$/, '').trim()
        : 'Artista';

    const normalized = normalizeArtistName(suggestedName);

    const { error: insertError } = await supabase
      .from('artists')
      .insert({
        id: artistId,
        name: suggestedName,
        normalized_name: normalized,
        image_url: null,
        bio: null,
        genres: null,
      });

    if (insertError) {
      console.error(`❌ Error insertando artista ${artistId} (${suggestedName}):`, insertError.message);
    } else {
      console.log(`✅ Creado artista huérfano: ${suggestedName} (${artistId})`);
      createdCount++;
    }
  }

  console.log(`\n🎉 Backfill completado: ${createdCount} artistas creados, ${skippedCount} ya existían.`);
}

runBackfill().catch((err) => {
  console.error('Error fatal en backfill:', err);
  process.exit(1);
});
