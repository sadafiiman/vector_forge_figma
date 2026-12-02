# Reference run — 3D finance illustration sheet

Output of Vector Forge on `samples/reference.jpg` (1454 × 1096), the supplied
12-object reference sheet, produced with the default **`editable`** preset
(gradient-region engine: k-means palette → smooth sub-pixel region outlines →
fitted gradients).

The point of this preset is Figma: every illustration is a small set of **named,
smooth, gradient-filled shapes** you can select and reshape — not hundreds of
flat pixel-fragments.

| # | Object | File | Paths | Gradients | MAE ↓ | Detail | Verdict |
|---|--------|------|------:|----------:|------:|-------:|---------|
| 1 | calculator | `svg/1-calculator.svg` | 23 | 12 | 5.02 | 1.16× | good |
| 2 | percent | `svg/2-percent.svg` | 23 | 12 | 4.16 | 0.89× | good |
| 3 | bitcoin-document | `svg/3-bitcoin-document.svg` | 23 | 13 | 5.70 | 0.91× | good |
| 4 | safe | `svg/4-safe.svg` | 23 | 10 | 5.28 | 0.83× | good |
| 5 | shield-growth | `svg/5-shield-growth.svg` | 23 | 15 | 3.45 | 0.85× | excellent |
| 6 | key | `svg/6-key.svg` | 23 | 12 | 4.60 | 0.67× | good |
| 7 | banknotes | `svg/7-banknotes.svg` | 23 | 13 | 4.42 | 0.69× | good |
| 8 | credit-card | `svg/8-credit-card.svg` | 23 | 13 | 3.79 | 0.81× | excellent |
| 9 | padlock-dial | `svg/9-padlock-dial.svg` | 23 | 13 | 5.92 | 0.60× | good |
| 10 | pie-chart | `svg/10-pie-chart.svg` | 23 | 15 | 4.52 | 0.98× | good |
| 11 | bank | `svg/11-bank.svg` | 23 | 18 | 5.48 | 1.19× | good |
| 12 | dollar-coin | `svg/12-dollar-coin.svg` | 23 | 14 | 3.74 | 1.02× | excellent |

**276 paths total (23 per object) · 160 fitted gradients · 2.7 MB of SVG ·
mean MAE 4.67 / 255 · mean SSIM 0.894.**

Numbers are the application's own measurements: the SVG is rendered at the source
crop resolution on the exact plate colour and compared against the original
pixels (mean absolute error per channel, and reproduced high-frequency detail
relative to the source).

> Want maximum pixel fidelity instead of editability? Switch the preset to
> **Balanced/High/Maximum** (or the **Hybrid** engine). Those fall back to
> layered tracing for detail-heavy objects and can reach ~1000 paths per icon
> with a lower MAE — closer pixels, far worse to edit.

## Contents

| Path | What it is |
|------|------------|
| `svg/*.svg` | The twelve standalone, transparent SVGs (one per object) |
| `preview/*-light.png`, `preview/*-dark.png` | Each SVG rendered on light and dark tiles |
| `crops/*.png` | The original crop for every object |
| `comparison.png` | source crop · SVG render · difference, for all twelve |
| `report.html` | The same comparison as a browsable HTML report |
| `sprite.svg` | All twelve on one canvas, each a named group |
| `preview-light.png`, `preview-dark.png` | The full sprite sheet rendered |
| `manifest.json` | Machine-readable summary (bboxes, layers, metrics, settings) |
| `vector-forge-reference.zip` | The complete export bundle, exactly as the app produces it |

## How to read the SVGs

Every file is genuine vector geometry: `<path>` elements grouped in `<g>` layers
named by role (`layer-surface-highlight`, `layer-accent-mid`, …) and filled with
either flat colours or fitted `<linearGradient>` definitions. There is no
`<image>`, no `base64`, and no external reference. Drag any file into Figma and
every shading shape is an independent, editable vector.

Regenerate this folder at any time with:

```bash
npm run demo          # writes to ./data/<project>/ (svgs, previews, zip, report)
```
