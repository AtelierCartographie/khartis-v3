---
name: browser-check
description: Verify or debug a Khartis change in the running app. Use when a change touches map rendering, WebGL, DuckDB WASM, persistence or the PWA, or when a bug has to be reproduced live, since jsdom tests cannot prove any of those. Sets the state up through the development agent API and keeps clicks and screenshots for the changed part.
---

# Check Khartis in the browser

Client tests mock DuckDB, so they prove neither WebGL rendering, nor the DuckDB worker, nor an IndexedDB restore. This skill holds what is specific to Khartis. Drive the browser with whichever browser tool the session provides. With agent-browser, `eval` runs the agent API: it awaits a returned promise (`eval "window.__khartis.whenIdle()"`) but refuses a top-level `await`, so chain several calls in an `async` function passed through `eval --stdin` with a quoted heredoc.

## Start

- `pnpm dev` serves `http://localhost:5176/` with the `COOP` and `COEP` headers DuckDB WASM requires. When `BASE_PATH` is set, use the prefixed URL.
- The first load downloads the DuckDB WASM bundle and the spatial extension. A wait there is not a hang.
- `window.__khartis`, the agent API, exists with `pnpm dev` only, a moment after the page loads (`agent-browser wait --fn "window.__khartis"`); `docs/API_AGENTS.md` describes every call. Call the object the app installed, never an `import()` of app modules from the console: it loads a second instance with empty stores.
- When agent-browser announces the page's WebMCP tools (`when_idle`, `read_state`, `load_project`…), `agent-browser webmcp invoke <tool> --params '<json>'` calls the same API with typed parameters, and a refusal keeps its message.
- Note `__khartis.moduleVersion`. If it changes during the check, a hot update swapped modules under the app: reload the page and set the state up again rather than reporting a regression.

## Order of a check

1. **Read.** `await __khartis.whenIdle()`, then `state()` and `errors()`. The errors already logged are the baseline: note the last `id`.
2. **Prepare by code.** `loadProject('/examples/<name>.kh')` for a styled map, `importFile('/tests-datasets/<format>/<file>')` or `pasteData(csv)` for data, then `joinToBasemap`, `createViz`, `updateViz`, `setBasemapStyle`, `setProjection`, `setLayerVisibility` or `moveLayer` as the scenario needs. Each action returns once the app is at rest, with what it created.
3. **Act on the part under test**, through the API, or through the interface after `goToStep('data' | 'visualizations' | 'styling')`. Snapshots and clicks belong to this part only.
4. **Verify in JSON.** `whenIdle()` after a click, then `state()` (join grading, render engine, classes and their counts, row counts) and the `errors()` entries past the baseline id.
5. **Look only at rendering.** A screenshot is for a change of rendering, and covers the map page only: `agent-browser screenshot .page-container <file>.png`. JSON does not show a layer that fails to draw.
6. **Persistence: a real cycle.** `whenIdle()` (it waits for the debounced save), keep `(await __khartis.state({ stores: true })).stores` in `sessionStorage`, reload, `whenIdle()`, compare. When the archive is concerned, also export the `.kh` and import it.

If `whenIdle()` reports `frames`, the page is hidden and draws nothing: show it or run headless. `maplibre` that never settles offline means tiles that cannot load.

## Pick the data

- Reference projects: the examples of `static/examples/` (`/examples/<file>.kh`) and `tests-datasets/projects/test-project.kh`. A project for a precise case (a join to check, an OpenStreetMap basemap, proportional symbols, patterns) is added when a bug calls for it, as test datasets are.
- Datasets: pick the one that targets the concern (join by name or code, GPS columns, CSV robustness, format readers, semiology). The table is in `docs/CONTRIBUER_ET_TESTER.md`, section "Jeux de données de test". Size the dataset to the bug: an oversized file can exhaust WASM memory and freeze the tab.

## What to prove

- Rendering: both engines, on a project the user can switch: one without a catalogue basemap, such as `/examples/etablissements-scolaires-brest-2026.kh` (`setBasemapStyle('blank-white')` then a tiled style, and `state().render.activeEngine`). Compare `state().render.layers` under both engines before taking a screenshot: a layer missing from one shows there. On a catalogue basemap the Habillage step offers no tiled basemap, and `setBasemapStyle` refuses one. Test more than one dataset format.
- Visualization behavior: several bundled examples and fixture formats, not a single project.
- Persistence: a real cycle of save, reload, `.kh` export, then import.
- No new entry in `errors()` once the scenario has run.

## When the app freezes

Follow the escalation in `docs/DEPANNAGE.md`, section "Interface figée": reload the page, run the PWA update check (Cmd/Ctrl + Alt + R), delete and recreate the project, and clear site data only as a last resort.

## Session hygiene

- Keep one browser session. Close it, and stop the dev server you started, when the check is done.
- Other sessions editing this working tree trigger hot updates that reset the UI mid-check, which `moduleVersion` reveals. Rebuild the test state instead of reporting a regression.
- A dev server, Vitest and a browser together can saturate the machine. Run them one at a time and stop a runaway process before continuing.
- Evidence is stale after any relevant edit: run the check again after the last change.
