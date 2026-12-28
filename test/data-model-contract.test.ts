import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SHARED_PATH = '../shared/events.ts';
// Snapshot local de las migraciones del repo `live-now-api` (privado). Ver
// supabase/migrations/README.md sobre cómo mantenerlo en sincronía: el Tier 1
// debe ser hermético (sin secretos), así que NO se clona live-now-api en CI.
const MIGRATIONS_PATH = './supabase/migrations';

describe('Contrato: modelo de datos de artistas', () => {
  it('shared/events.ts define la interfaz Artist con campos requeridos', () => {
    const shared = readFileSync(SHARED_PATH, 'utf8');
    assert.match(shared, /export interface Artist \{/);
    assert.match(shared, /id: string;/);
    assert.match(shared, /name: string;/);
    assert.match(shared, /normalized_name: string;/);
    assert.match(shared, /image_url\?/);
    assert.match(shared, /bio\?/);
    assert.match(shared, /genres\?/);
    assert.match(shared, /created_at\?/);
    assert.match(shared, /updated_at\?/);
  });

  it('shared/events.ts define la interfaz EventArtist (relación N:M)', () => {
    const shared = readFileSync(SHARED_PATH, 'utf8');
    assert.match(shared, /export interface EventArtist \{/);
    assert.match(shared, /event_id: string;/);
    assert.match(shared, /artist_id: string;/);
    assert.match(shared, /role\?/);
    assert.match(shared, /order\?/);
  });

  it('shared/events.ts define la interfaz ArtistFollow', () => {
    const shared = readFileSync(SHARED_PATH, 'utf8');
    assert.match(shared, /export interface ArtistFollow \{/);
    assert.match(shared, /id: string;/);
    assert.match(shared, /user_id: string;/);
    assert.match(shared, /artist_id: string \| null;/);
    assert.match(shared, /artist_name: string;/);
    assert.match(shared, /normalized_name: string;/);
  });

  it('Migración SQL crea la tabla artists con columnas esperadas', () => {
    const sql = readFileSync(`${MIGRATIONS_PATH}/20261215000001_artists_event_artists.sql`, 'utf8');
    assert.match(sql, /create table if not exists public\.artists/);
    assert.match(sql, /id uuid primary key/);
    assert.match(sql, /name text not null/);
    assert.match(sql, /normalized_name text not null/);
    assert.match(sql, /image_url text/);
    assert.match(sql, /bio text/);
    assert.match(sql, /genres text\[\]/);
  });

  it('Migración SQL crea la tabla event_artists con FKs', () => {
    const sql = readFileSync(`${MIGRATIONS_PATH}/20261215000001_artists_event_artists.sql`, 'utf8');
    assert.match(sql, /create table if not exists public\.event_artists/);
    assert.match(sql, /event_id uuid not null/);
    assert.match(sql, /artist_id uuid not null/);
    assert.match(sql, /references public\.events\(id\)/);
    assert.match(sql, /references public\.artists\(id\)/);
    assert.match(sql, /primary key \(event_id, artist_id\)/);
  });

  it('Migración SQL añade artist_id a artist_follows como FK', () => {
    const sql = readFileSync(`${MIGRATIONS_PATH}/20261215000001_artists_event_artists.sql`, 'utf8');
    assert.match(sql, /add column if not exists artist_id uuid/);
    assert.match(sql, /references public\.artists\(id\)/);
  });

  it('shared/events.ts define normalizeArtistName con reglas esperadas', () => {
    const shared = readFileSync(SHARED_PATH, 'utf8');
    assert.match(shared, /export function normalizeArtistName/);
    assert.match(shared, /normalize\('NFD'\)/);
    assert.match(shared, /replace\(.*\\u0300.*\\u036f.*/);
    assert.match(shared, /toLowerCase\(\)/);
    assert.match(shared, /replace\(.*the.*el.*la.*los.*las/);
  });

  it('Migración SQL habilita RLS en artists y event_artists', () => {
    const sql = readFileSync(`${MIGRATIONS_PATH}/20261215000001_artists_event_artists.sql`, 'utf8');
    assert.match(sql, /enable row level security/);
    assert.match(sql, /Artists are publicly readable/);
    assert.match(sql, /Event artists are publicly readable/);
  });

  it('Migración SQL añade image_url a venues', () => {
    const sql = readFileSync(`${MIGRATIONS_PATH}/20261217000001_add_image_url_to_venues.sql`, 'utf8');
    assert.match(sql, /alter table public\.venues/);
    assert.match(sql, /add column if not exists image_url text/);
  });
});

