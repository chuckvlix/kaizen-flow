# Kaizen Flow v2 Improvements — Feature Logbook
Branch: `feat/v2-improvements` · Base: `main` (`2cc298e`) · Delivery strategy: `ask-on-risk` · Forecast: ~1400 authored lines
Test runners: `bun test` · `bun exact.mjs verify` · `bun run build` · Engram mirror: pending (`unknown_project` for `kaizen-flow`)

## Specs

- **S1 — Login obligatorio para usuarios autorizados:** "Necesitamos un login para que solamente los usuarios autorizados puedan ingresar a esta App, no debe estar disponible para todo el mundo. Además cada usuario autorizado podrá configurar sus metas y horarios a medida." Confirmed: alta controlada desde Supabase (quitar "Crear cuenta" de la app, permitir uso offline con sesión guardada una vez logueado; desactivar signup público en Supabase Dashboard).
- **S2 — Apartado de Configuraciones:** "Podemos llevar las opciones de idioma, tema (claro, oscuro) y otras opciones similares a un apartado de configuraciones." Confirmed: nuevo 5.º tab "Configuración" / "Settings" con Tema, Idioma y Cuenta/Sync (quitándolos de Modes y del header de Today).
- **S3 — CRUD de Áreas en Metas con integridad referencial:** "En el apartado de metas, podemos incluir un CRUD para que el usuario pueda crear sus propias áreas. Estas áreas deberán tener una relación con metas para que no permita eliminar áreas que corresponden a metas específicas." Confirmed: solo nombre, 4 áreas iniciales editables por usuario (`Work`, `Study`, `Exercise`, `Personal`), impedir borrar si tiene metas activas o archivadas asociadas (`deleted_at IS NULL`).
- **S4 — Plazo tentativo y edición en hitos (milestones):** "Al establecer una meta, tenemos la opción de usar hitos o pasos ordenados. Sin embargo, cada hito o paso necesitará un plazo tentativo o una fecha de vencimiento aproximada." Confirmed: fecha opcional con selector nativo (`YYYY-MM-DD`) + permitir editar título y fecha (y limpiar fecha) de hitos existentes.
- **S5 — Bloques sin solapamiento:** "En el apartado Modos, en Modos de día, puedo agregar bloques que se solapan entre si, lo cual no es recomendable. Cada bloque debería ser solo para una actividad." Confirmed: en Modos de día Y también en Today (ad-hoc, reprogramar, mover a otra fecha), rechazando el cambio con mensaje de conflicto y permitiendo bloques contiguos (`09:00–10:00` y `10:00–11:00`).
- **S6 — Hábitos con select 1–7 y edición:** "En el mismo apartado, en la sección de hábitos, el segundo input no queda muy claro que corresponde a los días, sugiero que el input sea un select para elegir entre 1 y 7 y tampoco se puede editar." Confirmed: `select` explícito de `1` a `7` días/semana + flujo de edición de título y días/semana para hábitos existentes.

## Tasks

- [x] **T1** — `S3, S4`: SQLite v2 incremental migration, Postgres migration (`goal_areas`, `goals.area_id`, `goal_milestones.due_date`, soft-delete trigger), sync codec & seed updates · Route: inline · Risk: item 1 & item 3 · Commit: `89a3b35`
- [x] **T2** — `S1`: Mandatory login gate, remove self-signup, session-gated loaders/mutations, login-only seeding, docs · Route: inline · Risk: item 2 · Commit: `f226e8c`
- [x] **T3** — `S2`: New 5th tab "Settings" consolidating Theme, Language, Account/Sync; clean Today header & Modes · Route: inline · Risk: none · Commit: `f226e8c`
- [x] **T4** — `S3`: Goal Areas CRUD (create, rename, delete) with active+archived referential protection & dynamic goal form select · Route: inline · Risk: item 1 & item 3 · Commit: `83c2047`
- [x] **T5** — `S4`: Milestone optional `due_date` (native date picker) & edit sheet (title, date, clear date) · Route: inline · Risk: none · Commit: `d9ff00c`
- [x] **T6** — `S5, S6`: Shared overlap validator in Day Modes + Today (including Move time slot), Habits `select` 1–7 & edit sheet · Route: inline · Risk: item 3 · Commit: `ba0f6d8`
- [x] **T7** — `S1–S6`: Update `app.test.contract`, run `bun test`, `bun exact.mjs forma check .`, `bun exact.mjs verify web`, `bun run build`, and independent high-risk verifier · Route: inline + independent verifier · Risk: verification gate · Commit: (pending commit)

## Log

- **L1 (Original request, verbatim):**
  "A continuación mencionaré las posibles mejoras que identifiqué para esta App. Antes de comenzar a planificar, por favor revísalas y hazme las preguntas que consideres necesarias para entender mejor el propósito de estos cambios.
  - Necesitamos un login para que solamente los usuarios autorizados puedan ingresar a esta App, no debe estar disponible para todo el mundo. Además cada usuario autorizado podrá configurar sus metas y horarios a medida.
  - Podemos llevar las opciones de idioma, tema (claro, oscuro) y otras opciones similares a un apartado de configuraciones.
  - En el apartado de metas, podemos incluir un CRUD para que el usuario pueda crear sus propias áreas. Estas áreas deberán tener una relación con metas para que no permita eliminar áreas que corresponden a metas específicas.
  - Al establecer una meta, tenemos la opción de usar hitos o pasos ordenados. Sin embargo, cada hito o paso necesitará un plazo tentativo o una fecha de vencimiento aproximada.
  - En el apartado Modos, en Modos de día, puedo agregar bloques que se solapan entre si, lo cual no es recomendable. Cada bloque debería ser solo para una actividad.
  - En el mismo apartado, en la sección de hábitos, el segundo input no queda muy claro que corresponde a los días, sugiero que el input sea un select para elegir entre 1 y 7 y tampoco se puede editar."
- **L2 (Confirmed decisions & authorization):** User selected all 5 recommended options (Supabase-managed users without in-app signup + offline session; 5th Settings tab; name-only editable areas blocking delete for active & archived goals; optional native `YYYY-MM-DD` due date + edit milestones; overlap prevention in Day Modes + Today allowing adjacent blocks) and authorized implementation: "Perfecto, arranca la implementación".
- **L3 (Verification evidence):**
  - `bun test`: 47 pass, 0 fail (2,713 expects across 5 files).
  - `bun exact.mjs forma check .`: 19 tokens, 0 errors.
  - `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_KEY=anon-key bun exact.mjs verify web`: `verify: clean in 47.3 s; tests: 12 passed, 0 failed; check: no findings; tree --ax: no findings; reload: no findings; largest text size (53px, 26 screens): nothing spills; contract verify: done; 0 findings`. (Loopback override needed because local `.env.local` points at the production Supabase origin.)
  - `bun run build`: exit 0 (`app.js 193420 B, app.css 37674 B, 0 warnings`).
- **L4 (Independent audit & correction batch):**
  - Read-only verifier (`af39f03c`) passed `S2`, `S4`, `S5`, `S6` and flagged 3 blockers (`S1` offline fallback schedule stamped with `user_id` escaping `pruneUntouchedSeedRows`; `S1` cross-account local DB exposure after ended refresh token + failed login sync; `S3` duplicate `goal_areas` on v1→v2 upgrade) + 1 trigger-ordering note (`goal_areas_prevent_used_delete` ran before `goal_areas_sync_before_write`).
  - Fixes applied: `getOrCreateDaySchedule` keeps fallback rows unowned when `!ownerUserId && guestPristine === '1'`; `signInAccount` offline fallback clears prior owner DB when `previousOwner && previousOwner !== s.user.id`; `applyRemoteTableRows` reconciles non-deleted `goal_areas` by case-insensitive trimmed `name` (re-linking `goals.area_id` and preserving newer local name/casing); renamed Postgres soft-delete guard trigger to `goal_areas_z_prevent_used_delete`. Added 3 regression tests in `tests/sync.test.ts`.
  - Re-verification: `bun test` (50 pass, 0 fail), `bun exact.mjs forma check .` (0 errors), `verify web` (`verify: clean; 12 passed, 0 failed; check/tree --ax/reload/largest text size: 0 findings`), `bun run build` (exit 0, 0 warnings).
