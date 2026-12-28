# Snapshot de las migraciones de `live-now-api`

> Este directorio **no** contiene migraciones propias de `live-now-data`: es un **snapshot**
> (copia byte-a-byte) de `../live-now-api/supabase/migrations/*.sql`.

## Por qué existe

`test/data-model-contract.test.ts` valida que las migraciones de `live-now-api` declaran el
modelo de datos que `shared/events.ts` tipa (tablas `artists` / `event_artists`, FK de
`artist_follows`, columnas, RLS). Antes, el CI clonaba `live-now-api` en el runner con el
Secret `CROSS_REPO_TOKEN`; ese checkout fallaba en los runs de Dependabot (secret vacío de
hecho) y además **rompía el principio de Tier 1 hermético** (sin secretos):
`.clinerules/46-ci.md`. Desde el 2026-12-28 el CI usa este snapshot local y **no clona
`live-now-api`**.

## Mantenimiento (obligatorio)

Cuando cambies o añadas una migración `live-now-api/supabase/migrations/*.sql`:

1. Copiar el archivo al mismo nivel aquí (mismo nombre exacto, prefijo de fecha inmutable)
   y commitarlo **en el mismo PR de `live-now-data`** que valide el cambio (el test de
   contrato solo lo necesita si el change toca el modelo — p. ej. `artists`,
   `event_artists`, `artist_follows`, `venues`).
2. Verificar que cada archivo tocado es idéntico byte-a-byte:
   `md5 ~/Downloads/live-now-api/supabase/migrations/<fichero>.sql supabase/migrations/<fichero>.sql`
   (en Mac, ambas líneas de salida deben coincidir).
3. `cd ~/Downloads/live-now-data && npm test` — el test de contrato debe seguir en verde.

**Las migraciones ya aplicadas se copian como están, NO se editan in situ** (idempotencia +
no reescribir historial aplicado, regla 00-editing). Un cambio de estructura posterior a una
migración aplicada se expresa con una **migración nueva**, igual que en el repo origen.