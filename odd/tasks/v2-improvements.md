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
- **S7 — Ícono de Ajustes simétrico:** "Finalmente el ícono de Ajustes se ve un poco raro porque los dientes del engrane no son iguales. Ajusta o cámbialo por un engrane circular y con todos los dientes igual de proporcionados."
- **S8 — Enum 1–7 para sesiones semanales en Metas:** "En el apartado Metas, al elegir sesiones semanales, también deberíamos incluir un enum de 1 a 7"
- **S9 — Selector de hora/minuto y claridad en Shutdown Time:** "En el apartado Modos, cuando ingreso a uno de los modos del día, tengo 2 inpus en la primera fila: Uno que corresponde al nombre y otro que tiene formato de hora, no entiendo para qué es ese input. Si tiene un propósito debe ser claro para el usuario, de lo contrario mejor eliminarlo" + "Seguimos en los bloques de tiempo porque los inputs de hora son solo texto ¿No podemos agregar inputs para elegir horas como en algunas apps donde se desliza entre las 24 horas en un input y entre los 60 minutos en otro?." Confirmed: mantener Shutdown Time con etiqueta y explicación clara; usar doble `<select>` (`00–23`, y `24` donde aplica fin de día, + `00, 05… 55`).
- **S10 — Editar bloques de tiempo en Modos de día:** "En el mismo apartado, no se pueden editar los bloques de tiempo. Debemos permitir que se modifique porque el usuario podría querer modificar el horario o con qué meta está enlazado."
- **S11 — Timeline interactivo 24h con drag & resize (+5/-5 min) en Modos de día:** "De hecho, creo que sería mucho más fácil e intuitivo que los bloques se puedan arrastrar entre las horas del día y estirar o achicar para definir los horarios sin que se solapen. ¿Se puede hacer esto con canvas? no hace falta que los tiempos sean exactos, con que se pueda estirar o achicar de +5min o -5min estaría genial." Confirmed: vistas nativas Exact (NO `<canvas>`), solo en Modos de día, manteniendo lista accesible abajo.
- **S12 — Reordenar Add Template Block arriba de Template Blocks:** "En el apartado Modes, cambiemos el orden de la sección Template Blocks  debe ir despuès de la sección Add Template Block."
- **S13 — Catálogo global de actividades (bloques de tiempo) con Área + switch Descanso:** "Para facilitar el uso de los bloques de tiempo posríamos contar con un CRUD que permita agregar el título, área y la meta vinculada, dejando solamente las horas para editar y la posibilidad de moverlo y redimencionarlo." Confirmed: catálogo global de actividades en `Modes` (`block_templates`), usando Área del CRUD de `Goals` + switch "Es descanso" (`is_rest`) en reemplazo de la categoría fija; dentro de cada Modo de día solo se elige una actividad del catálogo y se editan/mueven/redimensionan sus horas.
- **S14 — Vista desktop en 2 columnas para Goals:** "En el apartado Goals, en la vista desktop quizás podamos acomodar las secciones en 2 columnas verticales. Esto es solo una sugerencia, evalúa si se verá mejor y más intuitivo para el usuario." Confirmed: 2 columnas (~2/3 Metas, ~1/3 Áreas) en desktop, apilándose en 1 columna en móvil.

## Tasks

- [x] **T1** — `S3, S4`: SQLite v2 incremental migration, Postgres migration (`goal_areas`, `goals.area_id`, `goal_milestones.due_date`, soft-delete trigger), sync codec & seed updates · Route: inline · Risk: item 1 & item 3 · Commit: `89a3b35`
- [x] **T2** — `S1`: Mandatory login gate, remove self-signup, session-gated loaders/mutations, login-only seeding, docs · Route: inline · Risk: item 2 · Commit: `f226e8c`
- [x] **T3** — `S2`: New 5th tab "Settings" consolidating Theme, Language, Account/Sync; clean Today header & Modes · Route: inline · Risk: none · Commit: `f226e8c`
- [x] **T4** — `S3`: Goal Areas CRUD (create, rename, delete) with active+archived referential protection & dynamic goal form select · Route: inline · Risk: item 1 & item 3 · Commit: `83c2047`
- [x] **T5** — `S4`: Milestone optional `due_date` (native date picker) & edit sheet (title, date, clear date) · Route: inline · Risk: none · Commit: `d9ff00c`
- [x] **T6** — `S5, S6`: Shared overlap validator in Day Modes + Today (including Move time slot), Habits `select` 1–7 & edit sheet · Route: inline · Risk: item 3 · Commit: `ba0f6d8`
- [x] **T7** — `S1–S6`: Update `app.test.contract`, run `bun test`, `bun exact.mjs forma check .`, `bun exact.mjs verify web`, `bun run build`, and independent high-risk verifier · Route: inline + independent verifier · Risk: verification gate · Commit: `f5e1530`, `8cd71b4`, `ba83615`
- [x] **T8** — `S7`: Symmetrical circular settings gear SVG (`assets/icons/settings.svg`, `icon.settings` in `app.forma`, `tab-settings` in `app.contract`) · Route: inline · Risk: none · Commit: `23ed488`
- [x] **T9** — `S8`: Goals weekly sessions `1..7` select enum and repo/data validation · Route: inline · Risk: none · Commit: `1e6b049`
- [x] **T10** — `S9`: Shared dual-select `TimeSelect` (5-min steps) across Modes & Today + clear Shutdown Time label/help · Route: inline · Risk: item 3 · Commit: `ef36a8e`
- [x] **T11** — `S10`: Edit Day Mode template blocks (`updateModeBlock`, `EditModeBlockSheet`, route & mutation) · Route: inline · Risk: item 3 · Commit: `491cb74`
- [x] **T12** — `S11`: Interactive 24h drag & resize timeline in Day Modes with 5-min snap & non-overlap helpers · Route: inline · Risk: item 3 · Commit: `2d05c48`
- [x] **T13** — `S7–S11`: Update `app.test.contract`, full verification, independent read-only audit of `ba83615..HEAD`, and Cloudflare Workers deploy · Route: inline + independent verifier · Risk: verification gate · Commit: `d9fd00e`
- [x] **T14** — `S13`: SQLite v3, Postgres migration (`block_templates`, `mode_blocks.template_id`, soft-delete triggers), seed, repo CRUD & sync · Route: inline · Risk: item 1 & item 3 · Commit: `0bc3fc8`
- [x] **T15** — `S13`: Activity Catalog CRUD in `ModesScreen` & `EditBlockTemplateSheet` + Goals area protection update · Route: inline · Risk: item 3 · Commit: `3c83876`
- [x] **T16** — `S12, S13`: Reorder Add Template Block above Template Blocks & make `EditModeBlockSheet` hours-only · Route: inline · Risk: item 3 · Commit: `00dc897`
- [x] **T17** — `S14`: Arrange Goals and Areas into 2-column desktop Bento layout · Route: inline · Risk: none · Commit: `4908363`
- [x] **T18** — `S12–S14`: Update `app.test.contract`, full verification suite, and independent read-only audit of `d9fd00e..HEAD` · Route: inline + independent verifier · Risk: verification gate · Commit: (pending)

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
- **L5 (v2.1 UX & Timeline request, verbatim):**
  "Muy bien, la app va quedando mejor, sin embargo necesita algunas mejoras:
  - En el apartado Metas, al elegir sesiones semanales, también deberíamos incluir un enum de 1 a 7
  - En el apartado Modos, cuando ingreso a uno de los modos del día, tengo 2 inpus en la primera fila: Uno que corresponde al nombre y otro que tiene formato de hora, no entiendo para qué es ese input. Si tiene un propósito debe ser claro para el usuario, de lo contrario mejor eliminarlo
  - En el mismo apartado, no se pueden editar los bloques de tiempo. Debemos permitir que se modifique porque el usuario podría querer modificar el horario o con qué meta está enlazado.
  - Seguimos en los bloques de tiempo porque los inputs de hora son solo texto ¿No podemos agregar inputs para elegir horas como en algunas apps donde se desliza entre las 24 horas en un input y entre los 60 minutos en otro?. De hecho, creo que sería mucho más fácil e intuitivo que los bloques se puedan arrastrar entre las horas del día y estirar o achicar para definir los horarios sin que se solapen. ¿Se puede hacer esto con canvas? no hace falta que los tiempos sean exactos, con que se pueda estirar o achicar de +5min o -5min estaría genial.
  - Finalmente el ícono de Ajustes se ve un poco raro porque los dientes del engrane no son iguales. Ajusta o cámbialo por un engrane circular y con todos los dientes igual de proporcionados."
- **L6 (v2.1 confirmed decisions & authorization):** Keep Shutdown Time with visible label + explanation; build interactive 24h timeline with native Exact views (NOT `<canvas>`) in Day Modes only; use dual `<select>` (hours `00–23` + minutes `00, 05… 55`). User authorized implementation and Cloudflare Workers deploy upon completion: "Arranca con la implementaci'on y al terminar despliega en Cloudflare Workers".
- **L7 (v2.1 verification & audit evidence):**
  - Commits: T8 `23ed488`, T9 `1e6b049`, T10 `ef36a8e`, T11 `491cb74`, T12 `2d05c48`.
  - `bun test`: 53 pass, 0 fail (2,751 expects across 5 files).
  - `bun exact.mjs forma check .`: 19 tokens, 0 errors.
  - `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_KEY=anon-key bun exact.mjs verify web`: `verify: clean in 52.6 s; tests: 12 passed, 0 failed; check/tree --ax/reload/largest text size (53px, 26 screens): no findings; contract verify: done; 0 findings`.
  - `bun run build`: exit 0, `0 warnings`, emitted `dist/app-CKIpLYvT.js` (`173504 B`) with `.env.local` inlined.
  - Independent read-only verifier (`b75d5160`): **S7 PASS**, **S8 PASS**, **S9 PASS**, **S10 PASS**, **S11 PASS** — zero blockers. Minor non-blocking notes: Android visual spot-check for negative `viewBox` `min-y` on `settings.svg`, duplicate `tl-block-${b.title}` testIds if two blocks share a title, `inlineError` displayed below timeline in `mode-blocks-card`, drag actions don't check `busy` (DB validation still blocks overlap), and 4px center grab strip at 5-min minimum duration.
  - Cloudflare deploy: Version ID `3bb5d668-78b2-4866-8096-6f55f25a1652` at `https://kaizen-flow.chuckvlix.workers.dev` (`/health` HTTP 200, `/` serving `app-CKIpLYvT.js`).
- **L8 (v2.2 UX & Activity Catalog request, verbatim):**
  "La app va quedando genial, pero se me ocurrieron algunas ideas para mejorar la experiencia del usuario:
  - En el apartado Modes, cambiemos el orden de la sección Template Blocks  debe ir despuès de la sección Add Template Block.
  - Para facilitar el uso de los bloques de tiempo posríamos contar con un CRUD que permita agregar el título, área y la meta vinculada, dejando solamente las horas para editar y la posibilidad de moverlo y redimencionarlo.
  - En el apartado Goals, en la vista desktop quizás podamos acomodar las secciones en 2 columnas verticales. Esto es solo una sugerencia, evalúa si se verá mejor y más intuitivo para el usuario.
  Revisa estas sugerencias y hazme las preguntas que consideres necesarias antes de comenzar a planificar."
- **L9 (v2.2 confirmed decisions & authorization):** Selected global Activity Catalog in `Modes` (title + area + optional goal; inside Day Modes only pick activity and adjust/move/resize hours), Area from `Goals` CRUD + `is_rest` switch ("Es descanso") replacing fixed category, and 2-column desktop `Goals` layout. User authorized implementation: "Arranca con la implementación". Do NOT push git or deploy before user runs `supabase db push` for v3 migration.
- **L10 (v2.2 verification & audit evidence):**
  - Commits: T14 `0bc3fc8`, T15 `3c83876`, T16 `00dc897`, T17 `4908363`.
  - Fixed 4 `verify web` findings found on first run: timeline hour label contrast (`text.muted` → `text.secondary`), hour label clipping (`line-height=1` → `1.25`), `TimeSelect` wrap at 53px Dynamic Type (`flex-wrap="wrap" max-width="100%" min-width=0`), and E2E drag staying inside viewport (`drag 0 100`).
  - `bun test`: 58 pass, 0 fail (2,798 expects across 5 files).
  - `bun exact.mjs forma check .`: 19 tokens, 0 errors.
  - `SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_KEY=anon-key bun exact.mjs verify web`: `verify: clean in 55.0 s; tests: 12 passed, 0 failed; check/tree --ax/reload/largest text size (53px, 26 screens): no findings; contract verify: done; 0 findings`.
  - `bun run build`: exit 0, `0 warnings`, emitted `dist/app-CMSTUji3.js` (`181985 B`).
  - Independent read-only verifier (`e260c362`): **S12 PASS**, **S13 PASS**, **S14 PASS** — zero blockers. Applied Note 2 SQL backfill hardening (`and g.deleted_at is null` and `coalesce(nullif(btrim(mb.title), ''), 'Activity')`) in `20261225123000_v3_block_templates.sql`.
