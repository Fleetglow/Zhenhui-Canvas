# Mace Canvas (猫猫画布) — Project Handover

> Handover doc for the next developer (Codex). Written 2026-07-06.
> This project is an infinite-canvas node-graph tool for AI image creation (think ComfyUI, but more intuitive). Frontend-only MVP is mostly working; backend is a stub.

---

## 1. What this is

A web-based infinite canvas where users build AI image-generation workflows as a **node graph**:

- **Text node** → prompt input (optionally reverse-generated from an image)
- **Generation node** → calls an OpenAI-compatible image API, shows result on the node
- **Image node** → uploaded/previewed image, usable as downstream input

Connections wire Text → Generation → Image. MVP scope is **image only** (video later). Target API is **any OpenAI-compatible endpoint** (configurable baseURL/key/model).

Figma design: fileKey `Z7YKAHsxlsBKkGxscb8PeT`. UI must match Figma 100%.

---

## 2. Tech stack & how to run

| Layer | Tech |
|-------|------|
| Frontend | **PixiJS v8** (WebGL) + **Vite 5**, plain JS (no framework) |
| UI shell | HTML/CSS overlay (`index.html`); PixiJS only renders the canvas |
| Backend | **Python FastAPI** (stub only — mock responses) |
| Design tokens | Figma Variables exported to `.tokens.json` → `design-tokens.js/css` |

Run frontend:
```bash
cd mace-canvas/frontend
npm install
npm run dev        # currently runs on http://localhost:3004 (3000/3003 were occupied)
```
Run backend (not required for current frontend, which mocks nothing yet):
```bash
cd mace-canvas/backend
pip install fastapi uvicorn
python main.py      # :8000
```
Regenerate design tokens after editing Figma variables:
```bash
npm run tokens      # runs scripts/build-tokens.mjs
```

---

## 3. Directory & module map

```
mace-canvas/
├── frontend/
│   ├── index.html              # UI shell: canvas-container, toolbar, context-menu, minimap DOM
│   ├── public/icons/           # SVG icons, MUST be English filenames (see Gotchas)
│   ├── scripts/build-tokens.mjs# Figma .tokens.json → design-tokens.js/css
│   └── src/
│       ├── main.js             # PixiJS init, zoom/pan, node drag, minimap render+interaction, menu
│       ├── NodeManager.js      # Node creation, rendering, selection, drag (PixiJS)
│       ├── ConnectionManager.js# Connection lines (bezier) + draw-drag logic — NOT wired to UI yet
│       ├── Canvas.js           # Unused stub (2D canvas wrapper, leftover) — safe to delete
│       ├── QuadTree.js         # Spatial index — implemented, NOT integrated into render loop
│       ├── ViewportCulling.js  # Culling helper — implemented, NOT integrated
│       ├── design-tokens.js/.css/.dark.css/.radius.css  # Auto-generated, do not hand-edit
├── backend/
│   └── main.py                 # FastAPI stub: /api/health, /api/generate(mock), /api/image-to-text(mock), /api/config
└── docs/
    └── HANDOVER.md             # this file
```

### Module responsibilities
- **`main.js`** — owns `state` (app, world container, scale, position, managers). Handles wheel-zoom, pan, node drag, minimap, context menu, resize. This is the orchestrator.
- **`NodeManager.js`** — builds each node as a `PIXI.Container` (bg graphics + content + connection points + label). Holds `this.nodes` Map. Drag logic lives here but is driven by `main.js` pointermove (see coordinate convention).
- **`ConnectionManager.js`** — has `createConnection`, `redrawConnection`, `startDrawConnection`/`updateDrawingConnection`/`finishDrawConnection`. **These are implemented but never called from UI events** — that's the biggest missing piece.

---

## 4. What is DONE

- [x] Infinite canvas: grid, wheel-zoom (2%–1000%, zoom-to-cursor), pan (middle-drag or Alt+left-drag), window resize
- [x] Nodes: create via right-click menu or double-click empty space (3 types: text / generation / image)
- [x] Node rendering matches Figma (white card, 12px radius, 300×200, connection points, type label)
- [x] Node drag (coordinate bug fixed — see Gotchas)
- [x] Node select / deselect
- [x] Minimap: HTML-div nodes, global-overview mode, click/drag to pan viewport
- [x] Connection **data model + drawing**: `ConnectionManager` can draw bezier links and a temp drag-line
- [x] Design-token pipeline from Figma

## 5. What is NOT done (prioritized)

**P0 — make the graph actually connectable**
1. **Wire up connection dragging.** In `NodeManager.drawConnectionPoints`, output/input points have `eventMode='static'` but no pointer handlers. Need:
   - `pointerdown` on an output point → `connectionManager.startDrawConnection(nodeId)`
   - `pointermove` on canvas → `connectionManager.updateDrawingConnection(worldX, worldY)` (compute world coords like node drag does)
   - `pointerup` on an input point → `connectionManager.finishDrawConnection(targetNodeId)`
   - `pointerup` elsewhere → `connectionManager.cancelDrawConnection()`
   - Re-draw connections when either endpoint node moves (`NodeManager.updateDrag` should call `connectionManager.redraw()` for affected connections).

**P1 — node functionality**
2. **Text node editing:** double-click opens a text editor (HTML `<textarea>` overlaid on the node, or a PixiJS text-input). Store into `node.data.text`.
3. **Generation node:** on "生成" button click → POST to backend `/api/generate` with prompt + apiConfig → render returned image onto the node (and auto-become an output the image node can consume).
4. **Image node:** double-click → file picker → load image → display. Generated outputs should also be droppable as image nodes.
5. **Translate / Optimize-prompt buttons** on text node (call an LLM endpoint — backend stub exists but is mock).

**P2 — backend & persistence**
6. **Real backend:** replace mock `/api/generate` with actual OpenAI-compatible call (baseURL/key/model from request or saved config). Support streaming/progress.
7. **Save/Load graph:** serialize `nodes` + `connections` to JSON (localStorage or backend). Currently nothing persists.
8. **Integrate QuadTree + ViewportCulling** into the render loop for large graphs (files exist but are dead code).
9. **Preview node** real behavior (container for organizing images).
10. **Dark mode** (tokens-dark.css exists; need a theme toggle + apply).

---

## 6. CRITICAL conventions (read before touching code)

### 6.1 PixiJS v8 API (easy to get wrong)
- Init: `const app = new PIXI.Application(); await app.init({...})` — NOT `Application.init()` static.
- Fill/stroke: `g.setFillStyle({color, alpha}); g.fill();` and `g.setStrokeStyle({width, color, alpha}); g.stroke();`
  - Do **NOT** use `g.fill({color})` or `g.lineStyle()` — removed in v8.
  - Dashed stroke: `setStrokeStyle({ dashPattern: [4,4] })`.
- Rounded rect with per-corner radius: `g.roundRect(x, y, w, h, [tl, tr, br, bl])`.
- Text: `new PIXI.Text({ text, style: { fontSize, fill, ... } })`.
- Load icon textures: `await PIXI.Assets.load('/icons/xxx.svg')`.

### 6.2 Coordinate systems — THE most important gotcha
There are three coordinate spaces. **Everything node-related must use WORLD coordinates.**
- **Screen** = DOM pixels relative to canvas top-left (`e.clientX - rect.left`).
- **Stage** = PixiJS `e.global` (already includes world transform).
- **World** = canvas logical coords, what `node.container.position` uses.

Converting Screen → World:
```js
const rect = canvas.getBoundingClientRect();
const wx = (e.clientX - rect.left - state.position.x) / state.scale;
const wy = (e.clientY - rect.top  - state.position.y) / state.scale;
```
Converting a PixiJS event → World (inside a container `pointerdown`):
```js
const world = e.getLocalPosition(this.state.world);
```

**Why this matters:** a previous bug had `NodeManager.startDrag` reading `e.global` (stage) while `main.js` `updateDrag` received world coords → after zoom, clicking a node teleported it. Keep both ends in WORLD space. There is exactly one drag path:
- `NodeManager.bindEvents` `pointerdown` → `e.getLocalPosition(world)` → `startDrag(id, node.x, node.y, world.x, world.y)`
- `main.js` `pointermove` → computes world `(wx,wy)` → `nodeManager.updateDrag(wx, wy)`
- `updateDrag` does `newPos = nodeStart + (pointerNow - pointerStart)` — all world.

### 6.3 UI layering
- `index.html` `#ui-overlay` holds all HTML UI (toolbar, context-menu, minimap). It sits **above** the PixiJS canvas.
- PixiJS canvas is in `#canvas-container` (absolute, full screen).
- Node cards are drawn in PixiJS (not DOM), so their "buttons" (生成/模板库/etc.) are currently non-interactive text — wire them via `container.on('pointerdown')` on the button graphic, or overlay HTML later.

### 6.4 Design tokens
- Colors in `NodeManager.js` come from `design-tokens.js` via `t('Colors.Mauve.6')` etc. **Do not hardcode hex in node graphics** — pull from tokens.
- To change a color: edit Figma Variables → re-export `.tokens.json` to `frontend/` → `npm run tokens`. Never hand-edit `design-tokens.*`.
- Border radius: panels 12px, menu items 8px, icon buttons circular, node title bar top corners only.

---

## 7. Known issues / TODOs
- Connection lines don't render on screen yet (manager exists, UI not wired) — see §5 P0.
- Node "buttons" are decorative; no click handlers.
- `Canvas.js`, `QuadTree.js`, `ViewportCulling.js` are currently unused.
- No persistence; refresh loses the graph.
- Backend endpoints are mock only.

---

## 8. Suggested first task for Codex
**Implement connection dragging (§5 P0).** It's the highest-value, most-contained next step and makes the tool actually usable as a graph. The `ConnectionManager` already has all the drawing logic — you only need to:
1. Add `pointerdown` on output points in `NodeManager.drawConnectionPoints` → `startDrawConnection`.
2. In `main.js` `pointermove`, when `connectionManager.drawingConnection` is active, call `updateDrawingConnection(worldX, worldY)`.
3. Add `pointerup` on input points → `finishDrawConnection(nodeId)`; canvas `pointerup` → `cancelDrawConnection`.
4. In `NodeManager.updateDrag`, after moving, call `state.connectionManager.redraw()` for connections touching that node (or just `redraw()` all — fine for MVP).

After that, text editing + generation API are the natural P1.

---

## 9. Environment notes
- Dev port may differ (3004 seen). Check `npm run dev` output.
- Icons MUST be English filenames in `public/icons/` (Chinese filenames 404 under Vite on Windows).
- The operator (user) prefers native-JS + Canvas/WebGL for performance with many nodes — keep that constraint; do not introduce a heavy framework without asking.
