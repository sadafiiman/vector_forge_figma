import fs from 'node:fs';
import path from 'node:path';
import archiver from 'archiver';
import sharp from 'sharp';
import type { Project, SceneObject } from '../../shared/types';
import { store } from '../storage';
import { renderSvgPng, renderSvgRgb } from './quality';
import { escapeXml } from './svg';

function readSvg(project: Project, object: SceneObject): string {
  if (!object.svg) return '';
  const file = path.join(store.projectDir(project.id), 'objects', object.id, 'object.svg');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  return '';
}

function innerOf(svg: string): string {
  return svg
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .trim();
}

function viewBoxOf(svg: string): [number, number] {
  const match = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/);
  if (!match) return [1, 1];
  return [Number.parseFloat(match[1]), Number.parseFloat(match[2])];
}

export interface SpriteLayout {
  width: number;
  height: number;
  columns: number;
  rows: number;
  cell: number;
  gap: number;
  placements: { object: SceneObject; x: number; y: number; scale: number; w: number; h: number }[];
}

export function layoutSprite(project: Project): SpriteLayout {
  const objects = project.objects.filter((o) => o.svg && o.status === 'ready');
  const count = Math.max(1, objects.length);
  const columns = Math.min(6, Math.max(1, Math.ceil(Math.sqrt(count))));
  const rows = Math.ceil(count / columns);
  const maxW = Math.max(80, ...objects.map((o) => o.svg?.width ?? 0));
  const maxH = Math.max(80, ...objects.map((o) => o.svg?.height ?? 0));
  const cell = Math.ceil(Math.max(maxW, maxH) * 1.08);
  const gap = Math.round(cell * 0.12);
  const width = columns * cell + (columns + 1) * gap;
  const height = rows * cell + (rows + 1) * gap;
  const placements = objects.map((object, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const w = object.svg?.width ?? cell;
    const h = object.svg?.height ?? cell;
    const x = gap + col * (cell + gap) + (cell - w) / 2;
    const y = gap + row * (cell + gap) + (cell - h) / 2;
    const [, vbWidth] = object.svg ? viewBoxOf(readSvg(project, object)) : [1, 1];
    const scale = vbWidth > 0 ? w / vbWidth : 1;
    return { object, x, y, scale, w, h };
  });
  return { width, height, columns, rows, cell, gap, placements };
}

export function buildSpriteSvg(project: Project): string {
  const layout = layoutSprite(project);
  const body = layout.placements
    .map((p) => {
      const svg = readSvg(project, p.object);
      const inner = innerOf(svg);
      const scale = p.scale.toFixed(6);
      return (
        `<g id="${escapeXml(p.object.slug)}" data-name="${escapeXml(p.object.name)}" ` +
        `transform="translate(${p.x.toFixed(2)} ${p.y.toFixed(2)}) scale(${scale})">\n${inner}\n</g>`
      );
    })
    .join('\n');
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}" role="img" aria-label="${escapeXml(project.name)} sprite sheet">\n` +
    `<title>${escapeXml(project.name)} — sprite sheet</title>\n` +
    `<g id="sprite">\n${body}\n</g>\n</svg>\n`
  );
}

export async function renderSpritePng(project: Project, background: 'light' | 'dark' | 'transparent', scale = 1): Promise<Buffer> {
  const svg = buildSpriteSvg(project);
  const layout = layoutSprite(project);
  const plate =
    background === 'transparent'
      ? ('transparent' as const)
      : background === 'dark'
        ? { r: 35, g: 35, b: 54 }
        : { r: 255, g: 255, b: 255 };
  try {
    return await renderSvgPng(svg, layout.width, layout.height, plate, scale);
  } catch {
    // Transparent requested but render failed — fall back to a flat preview.
    return sharp(Buffer.from(svg), { density: 96 }).png().toBuffer();
  }
}

export interface ComparisonTile {
  object: SceneObject;
  crop: Buffer | null;
  render: Buffer | null;
  diff: Buffer | null;
}

/** Build a three-up comparison (source crop · SVG render · difference). */
function plateRgb(project: Project): { r: number; g: number; b: number } {
  if (!project.background || project.background.transparent) return { r: 255, g: 255, b: 255 };
  return { r: project.background.rgb[0], g: project.background.rgb[1], b: project.background.rgb[2] };
}

export async function buildComparisonTiles(project: Project): Promise<ComparisonTile[]> {
  const tiles: ComparisonTile[] = [];
  const plate = plateRgb(project);
  for (const object of project.objects) {
    if (!object.svg) {
      tiles.push({ object, crop: null, render: null, diff: null });
      continue;
    }
    const dir = path.join(store.projectDir(project.id), 'objects', object.id);
    const cropFile = path.join(dir, 'crop.png');
    const svg = readSvg(project, object);
    const w = object.svg.width;
    const h = object.svg.height;
    const crop = fs.existsSync(cropFile) ? await sharp(cropFile).resize(w, h).png().toBuffer() : null;
    // Render on the *plate* colour so the comparison is a like-for-like diff.
    const rendered = await renderSvgRgb(svg, w, h, plate);
    const render = await sharp(rendered, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
    let diff: Buffer | null = null;
    if (crop) {
      const a = await sharp(crop).removeAlpha().raw().toBuffer();
      const out = Buffer.alloc(w * h * 3);
      for (let i = 0; i < w * h; i += 1) {
        for (let c = 0; c < 3; c += 1) {
          const delta = Math.min(255, Math.abs(a[i * 3 + c] - rendered[i * 3 + c]) * 2);
          out[i * 3 + c] = 255 - delta;
        }
      }
      diff = await sharp(out, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
    }
    tiles.push({ object, crop, render, diff });
  }
  return tiles;
}

export async function buildComparisonSheet(project: Project, scale = 1): Promise<Buffer> {
  const tiles = await buildComparisonTiles(project);
  const columns = 3;
  const cellW = Math.max(...tiles.map((t) => t.object.svg?.width ?? 200), 200);
  const cellH = Math.max(...tiles.map((t) => t.object.svg?.height ?? 200), 200);
  const gap = 16;
  const labelH = 26;
  const sheetW = columns * cellW + (columns + 1) * gap;
  const rowH = cellH + labelH;
  const sheetH = tiles.length * (rowH + gap) + gap;
  const composites: sharp.OverlayOptions[] = [];
  tiles.forEach((tile, row) => {
    const y = gap + row * (rowH + gap);
    const images = [tile.crop, tile.render, tile.diff];
    images.forEach((img, col) => {
      if (!img) return;
      const x = gap + col * (cellW + gap);
      composites.push({ input: img, left: x, top: y });
    });
  });
  const base = sharp({
    create: { width: sheetW, height: sheetH, channels: 3, background: '#f4f4f7' },
  });
  const composed = await base.composite(composites).png().toBuffer();
  if (scale === 1) return composed;
  return sharp(composed).resize(Math.round(sheetW * scale)).png().toBuffer();
}

export async function buildReportHtml(project: Project): Promise<string> {
  const tiles = await buildComparisonTiles(project);
  const rows = tiles
    .map((tile, i) => {
      const metrics = tile.object.metrics;
      const toData = (buf: Buffer | null) => (buf ? `data:image/png;base64,${buf.toString('base64')}` : '');
      return `<tr>
  <td class="num">${i + 1}</td>
  <td><b>${escapeXml(tile.object.name)}</b><div class="muted">${tile.object.bbox.w}×${tile.object.bbox.h}px · ${tile.object.svg?.pathCount ?? 0} paths</div></td>
  <td><img src="${toData(tile.crop)}" alt="source"></td>
  <td><img class="checker" src="${toData(tile.render)}" alt="vector"></td>
  <td><img src="${toData(tile.diff)}" alt="difference"></td>
  <td class="metrics">${metrics ? `MAE ${metrics.mae}<br>SSIM ${metrics.ssim}<br>detail ${metrics.detailRatio}×<br><span class="verdict ${metrics.verdict}">${metrics.verdict}</span>` : '—'}</td>
</tr>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${escapeXml(project.name)} — vector report</title>
<style>
  :root { color-scheme: light; }
  body { font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 32px; background: #f4f4f7; color: #17171f; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .muted { color: #6a6a78; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 14px; overflow: hidden; box-shadow: 0 12px 40px -24px rgba(20,20,40,.4); }
  th, td { padding: 12px; text-align: left; vertical-align: middle; border-bottom: 1px solid #ededf2; }
  th { background: #fafafd; font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: #6a6a78; }
  td img { width: 132px; height: 132px; object-fit: contain; display: block; }
  .checker { background-image: linear-gradient(45deg, #ececf1 25%, transparent 25%), linear-gradient(-45deg, #ececf1 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #ececf1 75%), linear-gradient(-45deg, transparent 75%, #ececf1 75%); background-size: 12px 12px; background-position: 0 0, 0 6px, 6px -6px, -6px 0; }
  .metrics { font-variant-numeric: tabular-nums; font-size: 12px; color: #44444f; }
  .num { color: #9a9aa8; font-variant-numeric: tabular-nums; }
  .verdict { display: inline-block; margin-top: 4px; padding: 1px 8px; border-radius: 999px; font-size: 11px; }
  .verdict.excellent { background: #e3f6e9; color: #1c7a3d; }
  .verdict.good { background: #e8f0ff; color: #2b5bbf; }
  .verdict.fair { background: #fff4dd; color: #946100; }
  .verdict.needs-review { background: #ffe8e8; color: #b42323; }
</style></head>
<body>
<h1>${escapeXml(project.name)}</h1>
<p class="muted">${tiles.length} objects · vector reconstruction report · generated ${new Date().toISOString()}</p>
<table>
  <thead><tr><th>#</th><th>Object</th><th>Source crop</th><th>SVG render</th><th>Difference</th><th>Quality</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
</body></html>`;
}

const EXPORT_README = `VECTOR FORGE EXPORT
===================

Each file in svg/ is a standalone, transparent SVG built from real vector
geometry — no embedded PNG/JPEG, no base64 raster data.

  svg/<name>.svg       one illustration, named layers, own viewBox
  preview/             light + dark renders of every SVG
  crops/               the original source crop for each object
  comparison.png       source crop · SVG render · difference
  report.html          full quality report (open in a browser)
  manifest.json        machine-readable summary of every object
  sprite.svg           all illustrations on one canvas

Figma: drag the files from svg/ onto your canvas. Each imports as a layer
named after the object, with its shading shapes grouped into semantic
children (highlights, surfaces, violet accents).
`;

export async function buildExportZip(project: Project, outFile: string): Promise<string> {
  const dir = store.projectDir(project.id);
  const svgDir = path.join(dir, 'svg');
  const previewDir = path.join(dir, 'preview');
  const cropDir = path.join(dir, 'crops');
  fs.mkdirSync(svgDir, { recursive: true });
  fs.mkdirSync(previewDir, { recursive: true });
  fs.mkdirSync(cropDir, { recursive: true });

  const manifest: Record<string, unknown> = {
    project: project.name,
    id: project.id,
    generatedAt: new Date().toISOString(),
    source: {
      filename: project.source.filename,
      width: project.source.width,
      height: project.source.height,
      background: project.background,
    },
    detection: project.detection,
    vector: project.vector,
    stats: project.stats,
    objects: [] as unknown[],
  };

  for (const object of project.objects) {
    const svg = readSvg(project, object);
    if (!svg) continue;
    fs.writeFileSync(path.join(svgDir, `${object.slug}.svg`), svg);
    const light = await renderSvgPng(svg, object.svg!.width, object.svg!.height, { r: 255, g: 255, b: 255 }, 2);
    fs.writeFileSync(path.join(previewDir, `${object.slug}-light.png`), light);
    const dark = await renderSvgPng(svg, object.svg!.width, object.svg!.height, { r: 35, g: 35, b: 54 }, 2);
    fs.writeFileSync(path.join(previewDir, `${object.slug}-dark.png`), dark);
    const cropFile = path.join(dir, 'objects', object.id, 'crop.png');
    if (fs.existsSync(cropFile)) fs.copyFileSync(cropFile, path.join(cropDir, `${object.slug}.png`));
    (manifest.objects as unknown[]).push({
      index: object.index + 1,
      name: object.name,
      file: `svg/${object.slug}.svg`,
      bbox: object.bbox,
      viewBox: object.svg!.viewBox,
      pathCount: object.svg!.pathCount,
      bytes: object.svg!.bytes,
      layers: object.svg!.layers,
      metrics: object.metrics,
    });
  }

  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const sheetPath = path.join(dir, 'comparison.png');
  fs.writeFileSync(sheetPath, await buildComparisonSheet(project));
  fs.writeFileSync(path.join(dir, 'report.html'), await buildReportHtml(project));
  fs.writeFileSync(path.join(dir, 'sprite.svg'), buildSpriteSvg(project));

  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(outFile);
    const archive = archiver('zip', { zlib: { level: 9 } });
    output.on('close', () => resolve());
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(svgDir, 'svg');
    archive.directory(previewDir, 'preview');
    archive.directory(cropDir, 'crops');
    archive.file(path.join(dir, 'manifest.json'), { name: 'manifest.json' });
    archive.file(sheetPath, { name: 'comparison.png' });
    archive.file(path.join(dir, 'report.html'), { name: 'report.html' });
    archive.file(path.join(dir, 'sprite.svg'), { name: 'sprite.svg' });
    archive.append(EXPORT_README, { name: 'README.txt' });
    void archive.finalize();
  });

  return outFile;
}
