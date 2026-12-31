# Kaizen Flow Web (`apps/web`)

Lightweight web frontend built with **Preact**, **Vite**, and **TypeScript**, consuming the shared Rust core via `crates/kaizen-wasm`.

## Phase 3 Plan

- Scaffold Preact + Vite + TypeScript app targeting `apps/web/dist/`.
- Wire `crates/kaizen-wasm` (`wasm-bindgen`) with browser-side local persistence (SQLite-WASM/OPFS or IndexedDB) and browser `fetch` transport.
- Reuse shared icons, fonts, and bilingual strings from `shared/assets/` and `shared/strings/`.
- Serve static output through the root Cloudflare Worker (`cloudflare.config.ts`, `infra/worker/index.ts`).
