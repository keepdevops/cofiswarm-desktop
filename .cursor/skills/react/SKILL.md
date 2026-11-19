---
name: react
description: >-
  Edit the Cofiswarm Desktop React UI in UI (Vite + Vitest, Coordinator
  layout). Use when changing components, layouts, CSS, Workspace Prompt,
  Configure Agents, Message pathways, SwarmEditor, or when the user mentions
  React, the UI, buttons, screens, or localhost:3000.
---

# Cofiswarm Desktop React (`UI`)

## Layout

Default (and only registered) layout is **coordinator** (`?layout=coordinator`;
`?layout=default` maps here). There is no `/editor` dashboard builder, no
Brewlate/SwarmForge layout.

| Screen | File |
|---|---|
| Shell | `UI/src/layouts/coordinator/CoordinatorLayout.jsx` |
| Configure Agents | `ConfigureAgents.js`, `StackEngineSelect.js`, `AgentGraph.js` |
| Workspace Prompt | `Workspace.js`, `LivePathways.js`, `ResizableGraph.js` |
| Screen CSS | `coordinator-screens.css` (imported by `coordinator.css`) |
| Tokens | `UI/src/styles/tokens.css` |

Do not reintroduce a visual layout editor. Code replies use `SwarmEditor`
(CodeMirror). The roster is edited only in the Configure screen (`PUT /api/roster`).

## Header contract (do not undo)

**Configure Agents** title row: heading + pattern pill left; **Workspace Prompt →**
right. Stack engine is a **column**, left-aligned: label, then llama.cpp / vLLM /
MLX, then the help sentence (`flex-direction: column; align-items: flex-start`).

**Workspace Prompt** title row: heading + LIVE/OFFLINE pill left; **← Configure
Agents** right (`margin-left: auto`). LIVE/OFFLINE matches that button
(`min-width: 11.75rem; height: 36px`). OFFLINE is `#fff` / `font-weight: 800`
(light theme: `var(--color-text-body)`). Launch / Shutdown / New Prompt (and
Prompt History) sit on the **next row, left-justified**.

Buttons size to their labels at **36px** height. Title row uses
`justify-content: space-between`. Do not lock controls to a 240×36 box.

## CSS

- Prefer existing `--cf-*` and `--space-*` / `--btn-pad-md` tokens.
- Compound selectors (`.cf-screen.cf-workspace`) beat later `.cf-screen` shorthand.
- Global `header { margin-bottom: 20px }` is cancelled on `.cf-header`.
- Keep files near **250–300 lines**. Split before growing `AgentGraph.js` or
  `coordinator-screens.css` further.

## Data and names

- Product copy: Cofiswarm Desktop. Internals stay `MATRIX_*`. No `COFISWARM_*`,
  no ZeroMQ, no Go-lineage names.
- Backend ids: `llama` · `mlx` · `vllm` (never `llamacpp`). Default `llama`.
- The proxy model scan **is** what is on disk, even when empty (`configApi.js`).
  There is no static fallback: proxy down → `fetchModels` rejects. Downloadable
  models are `DATA/config/model-catalog.json` (scripts only, not the UI).

## Tests

From repo root:

```bash
npx vitest run TESTS/presentation/layouts/coordinator/<Name>
```

Tests live in `TESTS/presentation/` (mirroring `UI/src/`, gitignored, never committed);
never create a test file under `UI/`. Update `TESTS/presentation/layouts/coordinator/Workspace.session.test.js` (and LivePathways tests) when header or
pathway chips change. Do not wrap tests in ToastProvider unless the file
already does.

## Verify in the browser

After UI, layout, or CSS work, exercise the flow — do not stop at a screenshot.

1. Dev server: `BROWSER=none npm start` → http://localhost:3000/?layout=coordinator&theme=dark
2. Glass/browser: lock, snapshot, click the changed control, measure
   `getBoundingClientRect` when size/alignment matters, unlock.
3. Check Configure Agents **and** Workspace Prompt if the change is shared
   (tokens, `.cf-btn`, header spacing).
4. Empty Send stays disabled; wrap at ~879px must not clip labels.

## Do not

- Commit `hero-video/*`.
- Invent layouts, `/editor`, or blanket `pkill` UI copy.
- Leave `simulate` on in Workspace (LivePathways demo is tests-only).
