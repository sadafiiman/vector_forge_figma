# Reference run — 3D finance illustration sheet

Output of Vector Forge on `samples/reference.jpg` (1454 × 1096), the supplied
12-object reference sheet. Produced with the default **balanced / hybrid**
settings.

| # | Object | File | Engine | Paths | Gradients | MAE ↓ | Detail | Verdict |
|---|--------|------|--------|------:|----------:|------:|-------:|---------|
| 1 | calculator | `svg/1-calculator.svg` | gradient regions | 21 | 26 | 4.06 | 0.83× | excellent |
| 2 | percent | `svg/2-percent.svg` | layered trace | 857 | – | 3.53 | 0.79× | excellent |
| 3 | bitcoin-document | `svg/3-bitcoin-document.svg` | layered trace | 1019 | – | 6.16 | 1.00× | good |
| 4 | safe | `svg/4-safe.svg` | gradient regions | 21 | 14 | 4.99 | 0.85× | excellent |
| 5 | shield-growth | `svg/5-shield-growth.svg` | gradient regions | 21 | 30 | 3.39 | 0.88× | excellent |
| 6 | key | `svg/6-key.svg` | layered trace | 912 | – | 3.34 | 0.78× | excellent |
| 7 | banknotes | `svg/7-banknotes.svg` | layered trace | 1083 | – | 3.70 | 0.88× | excellent |
| 8 | credit-card | `svg/8-credit-card.svg` | layered trace | 402 | – | 3.55 | 0.87× | excellent |
| 9 | padlock-dial | `svg/9-padlock-dial.svg` | layered trace | 862 | – | 6.01 | 0.71× | good |
| 10 | pie-chart | `svg/10-pie-chart.svg` | gradient regions | 21 | 20 | 4.54 | 0.88× | excellent |
| 11 | bank | `svg/11-bank.svg` | layered trace | 1018 | – | 3.36 | 0.93× | excellent |
| 12 | dollar-coin | `svg/12-dollar-coin.svg` | gradient regions | 21 | 28 | 3.56 | 0.89× | excellent |

**Mean MAE 4.18 / 255 · mean SSIM 0.922 · 6,258 paths total · 12/12 objects.**

Numbers are the application's own measurements: the SVG is rendered at the
source crop resolution on the exact plate colour and compared against the
original pixels (mean absolute error per channel, and reproduced high-frequency
detail relative to the source).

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

Every file is genuine vector geometry: `<path>` elements with `<g>` groups named
by role (`layer-surface-highlight`, `layer-accent-mid`, …) and either flat fills
or fitted `<linearGradient>` fills for smooth 3D light. There is no `<image>`, no
`base64`, and no external reference — `grep -L` for `base64` over `svg/` returns
every file. Drag any of them into Figma and each shading shape is selectable.

Regenerate this folder at any time with:

```bash
npm run demo          # writes to ./data/<project>/ (svgs, previews, zip, report)
```
