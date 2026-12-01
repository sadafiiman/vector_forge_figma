/**
 * Run the full pipeline over the bundled reference sheet, without the UI.
 *
 *   npx tsx scripts/demo.ts [image]
 *
 * Artifacts land in the project's data folder (paths are printed at the end):
 * per-object SVGs, previews, comparison.png, report.html and export.zip.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../server/config';
import { store } from '../server/storage';
import { dhash } from '../server/pipeline/detect';
import { decodeImage } from '../server/pipeline/image';
import { runProject } from '../server/pipeline/run';
import { buildExportZip } from '../server/pipeline/export';

async function main() {
  const input = process.argv[2] ?? path.join(config.root, 'samples', 'reference.jpg');
  if (!fs.existsSync(input)) throw new Error(`Reference image not found: ${input}`);
  if (!fs.existsSync(config.dataDir)) fs.mkdirSync(config.dataDir, { recursive: true });

  const img = await decodeImage(input, { maxDim: config.maxDecodeDim });
  const project = store.create({
    name: path.basename(input, path.extname(input)),
    filename: path.basename(input),
    format: path.extname(input) === '.jpg' || path.extname(input) === '.jpeg' ? 'jpeg' : path.extname(input).slice(1),
    width: img.width,
    height: img.height,
    bytes: fs.statSync(input).size,
    dhash: dhash(img),
  });
  const ext = project.source.url.split('.').pop()!;
  fs.copyFileSync(input, path.join(store.projectDir(project.id), `source.${ext}`));

  const started = Date.now();
  await runProject(project.id, {});
  const fresh = store.get(project.id)!;

  console.log('\n──────────────────────────────────────────────');
  console.log(`project      ${fresh.id}`);
  console.log(`status       ${fresh.status}`);
  console.log(`objects      ${fresh.stats.readyCount}/${fresh.stats.objectCount}`);
  console.log(`paths        ${fresh.stats.totalPaths}`);
  console.log(`size         ${(fresh.stats.totalBytes / 1024).toFixed(0)} KB of SVG`);
  console.log(`mean MAE     ${fresh.stats.meanMae}`);
  console.log(`mean SSIM    ${fresh.stats.meanSsim}`);
  console.log(`detail       ${fresh.stats.meanDetail}×`);
  console.log(`duration     ${((Date.now() - started) / 1000).toFixed(1)}s`);
  const zip = path.join(store.projectDir(fresh.id), 'export.zip');
  if (!fs.existsSync(zip)) await buildExportZip(fresh, zip);
  console.log(`zip          ${zip}`);
  console.log(`report       ${path.join(store.projectDir(fresh.id), 'report.html')}`);
  console.log('──────────────────────────────────────────────\n');

  for (const object of fresh.objects) {
    const metrics = object.metrics;
    console.log(
      `${String(object.index + 1).padStart(2)}. ${object.name.padEnd(18)} ${String(object.svg?.pathCount ?? 0).padStart(5)} paths  ` +
        `${String(object.svg ? Math.round(object.svg.bytes / 1024) : 0).padStart(5)} KB  MAE ${String(metrics?.mae ?? '—').padStart(6)}  ` +
        `detail ${String(metrics?.detailRatio ?? '—').padStart(5)}  ${metrics?.verdict ?? ''}`,
    );
  }
  if (fresh.status === 'error') process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
