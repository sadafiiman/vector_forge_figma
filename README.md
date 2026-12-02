# Vector Forge

**Turn a sheet of AI-rendered 3D illustrations into separate, fully editable SVG files.**

Vector Forge takes one reference image containing many 3D objects, finds each
object, keys out the background, and rebuilds every illustration as its own
standalone, transparent, vector-only SVG — with named layers you can select and
edit in Figma. It is not a tracing toy: it uses two complementary reconstruction
engines and keeps whichever one matches the original pixels best, object by
object.

> Reference run: the supplied 12-object finance sheet becomes 12 SVGs — each a
> small set of **smooth, gradient-filled shapes you can actually edit in Figma**
> (23 shapes per illustration, 160 fitted gradients, 2.7 MB total) at a
> **mean MAE of 4.67 / 255**. See [`output/reference/`](output/reference/) for
> the generated files, the ZIP and the comparison report.

> 🇮🇷 **راهنمای گام‌به‌گام فارسی:** [`docs/TUTORIAL.fa.md`](docs/TUTORIAL.fa.md)

---

## Why it looks like the render

Most "image → SVG" tools either trace thousands of tiny flat shading fragments
(impossible to edit) or posterise the image to a handful of blocky colours
(which destroys the soft studio light of a 3D render). Vector Forge has **two
engines** and lets you choose the trade-off:

| Engine | How it works | Output |
|--------|--------------|--------|
| **Gradient regions** *(default)* | k-means palette in **Lab** space → disjoint regions → smooth **sub-pixel** outlines → a **fitted linear gradient** per region | ~20–30 smooth shapes per icon — built for Figma |
| **Layered trace** | Colour-cluster tracing with a tuned background matte; every shading step becomes its own path | Crisp edges and fine detail, but hundreds of paths |
| **Hybrid** | Runs both, renders each candidate, keeps the closer match by MAE/SSIM/coverage | Best pixels; picks trace for detail-heavy objects |

The default **`editable`** preset uses the gradient engine: the safe's curved
side face becomes one gradient shape instead of a stack of flat bands, and the
whole icon stays a couple dozen selectable vectors. Switch the preset to
**Balanced/High/Maximum** (hybrid) when you want maximum pixel fidelity and do
not mind the extra paths.

A light median pre-filter and contour smoothing remove JPEG noise and the
pixel-grid staircase, so the outlines are curves a designer can reshape.

The pipeline never embeds a raster: the output is `<path>` geometry with flat or
gradient fills, grouped into semantic layers.

---

## Quick start

```bash
# 1. Install (Node 20.11+)
npm install

# 2. Build the web client
npm run build

# 3. Run
npm start
# → http://127.0.0.1:8787
```

Development mode (API + Vite dev server with hot reload):

```bash
npm run dev      # API on :8787, UI on :5173
```

Headless run over the bundled reference sheet (no browser needed):

```bash
npm run demo                     # uses samples/reference.jpg
npm run demo -- path/to/sheet.png
```

`npm run demo` prints the per-object table and writes the SVGs, previews,
`sprite.svg`, `comparison.png`, `report.html`, `manifest.json` and `export.zip`
into `./data/<project-id>/`.

---

## Using the app

1. **Drop** a reference sheet (PNG / JPG / JPEG / WebP / AVIF) onto the hero, or
   pick an existing project from the top bar.
2. The sheet is analysed automatically: the plate colour is measured, objects are
   detected (any number of them — 12 is not special), named, segmented and
   vectorised. Progress, stage and a full log stream in real time.
3. **Sheet & boxes** shows the detection overlay. Drag a box to move it, drag a
   corner to resize, or press **Add object** and draw a new one — the affected
   object is re-segmented and rebuilt on its own.
4. **Objects** shows every result: preview, engine badge, quality verdict, path
   count, MAE. Rename inline, regenerate with the current settings, or open the
   **comparison** view (side-by-side, opacity overlay, and a difference mode).
5. **Export** a single SVG, the whole ZIP, a sprite sheet, a preview PNG or the
   full quality report.

### Figma

Drag files from `svg/` (or extract the ZIP) onto your canvas. Each file imports
as a layer named after the object, with nested children grouped by role:
`layer-surface-highlight`, `layer-surface-mid`, `layer-accent-mid`,
`layer-accent-deep`, and so on. Every shading shape, gradient and accent is an
independent, editable vector — recolour, delete or restyle them freely.

---

## Reference pipeline

```
upload ─▶ decode ─▶ background/plate ─▶ hysteresis mask ─▶ connected components
        ─▶ order (reading order) ─▶ name (profile / vision provider)
        ─▶ per object: segment (transparent matte) ─▶ reconstruct (hybrid)
        ─▶ validate (render + MAE/SSIM/detail) ─▶ refine if needed ─▶ export
```

1. **Image analysis** — decode (EXIF-aware, capped at `MAX_DECODE_DIM`), measure
   the plate colour from the border, estimate a threshold from the border noise.
2. **Object segmentation** — a *hysteresis* foreground mask (strong colour
   seeds grown through weak pixels) keeps white faces that sit within a couple of
   levels of a white plate attached to their object, and fills enclosed holes.
   A small dilation bridges the parts of one illustration; wide gutters between
   illustrations stay separate. Components are filtered by area and sorted into
   reading order.
3. **Naming** — a bundled *reference profile* recognises the supplied sheet by a
   16 × 16 fingerprint and applies the curated names; similar sheets are matched
   against class centroids. Any OpenAI-compatible vision endpoint can be plugged
   in (`NAMER=openai`) and overrides the local result. Names are always editable.
4. **Matte and crop** — each object is cropped with padding; the mask-derived
   silhouette is closed and hole-filled, the boundary is snapped to the
   half-coverage contour, and rim pixels borrow the nearest interior colour so
   the outline does not glow on a dark background.
5. **Vector reconstruction** — the selected engine (`quantized`, `contour` or
   `hybrid`) builds the shapes; every candidate is rendered at native crop
   resolution and scored, and the closer one wins. A refined pass runs only when
   the first result is weak, so the default finishes in a single pass per object.
6. **Export** — SVGs, sprite sheet, previews, a ZIP and a comparison report.

### Quality metrics

For every object the app renders its SVG on the measured plate colour at the
exact source crop size and reports:

* **MAE** — mean absolute error per channel (lower is better),
* **SSIM** — block-wise structural similarity (higher is better),
* **detail** — reproduced high-frequency energy relative to the source (`1×` = parity),
* **coverage** — share of source foreground the vector still covers,
* **verdict** — excellent / good / fair / needs-review.

---

## Architecture

```
shared/types.ts              domain model shared by server and client
server/
  index.ts                   express app, media route, SPA host
  config.ts                  env-driven configuration
  storage.ts                 project store (JSON + files on disk)
  logger.ts                  per-project log/progress event bus
  routes/projects.ts         REST + SSE API
  pipeline/
    image.ts                 decode, plate estimation, colour maths
    detect.ts                hysteresis mask, components, ordering, fingerprint
    segment.ts               transparent matte, edge decontamination, hole fill
    vectorize.ts             layered trace engine (VTracer)
    quantize.ts              gradient-region engine (Lab k-means + marching squares)
    svg.ts                   path parsing, role grouping, SVG assembly
    quality.ts               SVG rendering, MAE/SSIM/detail, scoring
    naming.ts                profile + vision-provider naming
    run.ts                   the orchestrator (progress, refinement, saving)
    export.ts                SVG/ZIP/sprite/preview/report generation
  vision via naming.ts       provider abstraction (local profile / OpenAI-compatible)
src/                         React + Vite client (uploader, workspace, gallery…)
tests/                       pipeline + API tests
scripts/                     demo runner, profile builder
assets/profiles/             bundled reference profile
output/reference/            generated 12 SVGs, ZIP and comparison report
```

Concerns are kept apart: the HTTP layer never touches pixels, the reconstruction
engines never touch the filesystem, and export is independent of both.

---

## API

| Method | Route | Purpose |
|--------|-------|---------|
| `GET` | `/api/projects/health` | service + configuration info |
| `GET` | `/api/projects` | list projects |
| `POST` | `/api/projects` | upload a sheet (`multipart`, field `image`) |
| `GET` | `/api/projects/:id` | project state, objects, progress, logs |
| `DELETE` | `/api/projects/:id` | delete a project and its files |
| `POST` | `/api/projects/:id/run` | start a run asynchronously |
| `POST` | `/api/projects/:id/run-sync` | run and wait (used by tests) |
| `PATCH` | `/api/projects/:id/objects/:oid` | rename / move an object box |
| `POST` | `/api/projects/:id/objects` | add a manual box |
| `DELETE` | `/api/projects/:id/objects/:oid` | remove an object |
| `POST` | `/api/projects/:id/objects/:oid/regenerate` | rebuild one object |
| `POST` | `/api/projects/:id/objects/:oid/resegment` | re-key then rebuild |
| `GET` | `/api/projects/:id/objects/:oid/svg` | the SVG (`?download=1`) |
| `GET` | `/api/projects/:id/export/zip` | ZIP of every SVG + report |
| `GET` | `/api/projects/:id/export/sprite.svg` | combined sprite sheet |
| `GET` | `/api/projects/:id/export/preview.png` | sprite render (`?theme=light\|dark`) |
| `GET` | `/api/projects/:id/export/comparison.png` | three-up comparison sheet |
| `GET` | `/api/projects/:id/export/report.html` | browsable quality report |
| `GET` | `/api/projects/:id/events` | Server-Sent Events for logs/progress |
| `GET` | `/media/...` | generated assets (extension-allow-listed) |

---

## Configuration

Copy `.env.example` to `.env`. Everything is optional.

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` / `HOST` | `8787` / `127.0.0.1` | API bind address |
| `DATA_DIR` | `./data` | where projects and outputs are written |
| `MAX_UPLOAD_MB` | `30` | upload size limit |
| `MAX_DECODE_DIM` | `2600` | longest edge the sheet is decoded at |
| `MAX_OBJECTS` | `48` | safety cap on objects per sheet |
| `MAX_REFINE` | `2` | extra refinement passes per object |
| `WORKERS` | `cpu-1` (≤4) | parallel object reconstruction |
| `NAMER` | `auto` | `auto` \| `heuristic` \| `openai` \| `off` |
| `OPENAI_API_KEY` | – | enables the vision naming provider |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | any OpenAI-compatible endpoint |
| `OPENAI_MODEL` | `gpt-4o-mini` | vision model id |

The AI provider is abstracted behind `Namer`; the local profile matcher is the
always-available fallback, and the app works fully offline.

---

## Tests

```bash
npm test                 # pipeline + API suites
npm run typecheck        # strict TypeScript
```

* `tests/pipeline.test.ts` — detects exactly 12 objects on the reference sheet,
  checks reading order and the plate colour, keys a crop with a transparent
  matte, verifies both engines emit vector-only SVGs (no `<image>`, no `base64`),
  and asserts the reconstruction stays under a similarity budget.
* `tests/api.test.ts` — uploads the reference over HTTP, runs the whole pipeline,
  checks all 12 objects are ready and named, validates every served SVG, the ZIP
  (12+ entries), the sprite, the preview and the report, then exercises rename,
  manual box edits and deletion.

The tests use a throwaway `DATA_DIR`, so they never touch your projects.

---

## Honest limitations

* **Editability vs pixels is a real trade-off.** The default `editable` preset
  turns each icon into ~20–30 smooth, gradient-filled shapes — great to edit,
  but it simplifies the very finest texture (e.g. the key's fingerprint becomes
  dashes). The `Balanced/High/Maximum` presets keep far more detail as hundreds
  of paths. Pick per project.
* **Smooth gradients** are approximated per region by a fitted linear gradient;
  a complex multi-directional ramp (or true gradient meshes) may still show mild
  banding. It is not a raytracer.
* **Region boundaries** come from a colour palette, so on an extremely
  low-contrast ramp the edge can wobble by a pixel. Raise **Contour smoothing**
  or palette size, or use the trace engine.
* **Auto-naming** is exact for the bundled reference profile and best-effort
  (nearest-centroid) otherwise. Configure a vision provider for robust naming of
  arbitrary sheets, or just rename inline — names are metadata, never baked into
  the artwork.
* **Very large sheets** are decoded at `MAX_DECODE_DIM` (2600 px longest edge);
  the output stays vector and scales cleanly, but detail finer than the decode
  resolution cannot be invented.
* The first run takes roughly 6 s per object at the default preset. The
  `compact` preset is the fastest; `High/Maximum` (hybrid) are the slowest
  because both engines run and are validated.

---

## Attribution

Built by the author with AI assistance under direct human direction: the
architecture, the two-engine strategy, the hysteresis keying, the quality budget
and the visual review of every output were specified and checked by a human; the
implementation was written with the assistant. The reference profile ships the
labels for the supplied sheet; no third-party icon set is used to fake the
artwork.
