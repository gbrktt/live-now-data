-- ============================================================================
-- Migración: añadir image_url a venues
-- La entidad Venue en shared/events.ts ya espera image_url, pero la tabla no la tenía
-- ============================================================================

alter table public.venues
  add column if not exists image_url text;

-- Opcional: comentario para documentar el campo
comment on column public.venues.image_url is 'URL de la imagen representativa de la sala/recinto';