-- ============================================================================
-- Migración: modelo de datos de artistas y salas (entidades de primera clase)
-- Rediseño: Live Now pasa de agregador plano de eventos a plataforma musical
-- con entidades `artists`, `event_artists` (N:M) y `artist_follows` por `artist_id`.
--
-- Aplicar con: scripts/push-migration.sh --file supabase/migrations/20261215000001_artists_event_artists.sql
-- ============================================================================

-- ─── Extensión pg_trgm para búsqueda difusiva (ILIKE con gin_trgm_ops) ──────
create extension if not exists pg_trgm;

-- ─── Tabla canónica de artistas ──────────────────────────────────────────────
create table if not exists public.artists (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  normalized_name text not null unique,
  image_url text,
  bio text,
  genres text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create index if not exists idx_artists_normalized_name
  on public.artists using btree (normalized_name);
create index if not exists idx_artists_name_trgm
  on public.artists using gin (name gin_trgm_ops);

-- ─── Tabla intermedia evento <-> artista (relación N:M) ──────────────────────
create table if not exists public.event_artists (
  event_id uuid not null
    references public.events(id) on delete cascade,
  artist_id uuid not null
    references public.artists(id) on delete cascade,
  role text not null default 'headliner'
    check (role in ('headliner', 'support', 'guest')),
  "order" integer not null default 0,
  created_at timestamptz default now(),
  primary key (event_id, artist_id)
);

create index if not exists idx_event_artists_artist_id
  on public.event_artists (artist_id);
create index if not exists idx_event_artists_event_id
  on public.event_artists (event_id);

-- ─── Migración de artist_follows: vincular por artist_id (FK) ────────────────
-- Se añade la columna artist_id como clave foránea a artists.
-- La columna artist_name (texto plano) se mantiene como fallback durante la
-- transición dual-write; no se borra para no romper follows existentes.
alter table public.artist_follows
  add column if not exists artist_id uuid
    references public.artists(id) on delete set null;

create index if not exists idx_artist_follows_artist_id
  on public.artist_follows (artist_id);
create index if not exists idx_artist_follows_user_artist
  on public.artist_follows (user_id, artist_id);

-- ─── Row Level Security ──────────────────────────────────────────────────────
-- artists y event_artists: lectura pública (cualquiera puede descubrir artistas/salas).
alter table public.artists enable row level security;
alter table public.event_artists enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'artists'
      and policyname = 'Artists are publicly readable'
  ) then
    create policy "Artists are publicly readable"
      on public.artists for select
      using (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'event_artists'
      and policyname = 'Event artists are publicly readable'
  ) then
    create policy "Event artists are publicly readable"
      on public.event_artists for select
      using (true);
  end if;
end
$$;

-- Nota: artist_follows ya tenía RLS propia (migración 20261018120000). Se asume
-- que las políticas existentes sobre user_id siguen aplicando; la nueva columna
-- artist_id no las altera. Si faltan políticas, añadirlas tras verificar el
-- estado actual con `supabase migration list` en el dashboard.
-- ============================================================================
