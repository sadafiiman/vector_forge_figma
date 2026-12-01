/**
 * Regenerate `assets/profiles/finance-3d-reference.json` from a reference sheet.
 *
 *   npx tsx scripts/build-profile.ts [image] [outfile]
 *
 * The profile stores the sheet's perceptual hash (for exact recognition) and a
 * nearest-centroid vocabulary derived from the labelled crops (for best-effort
 * naming of similar sheets when no vision provider is configured).
 */
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_DETECTION } from '../shared/types';
import { config } from '../server/config';
import { detectObjects, dhash, gridSignature } from '../server/pipeline/detect';
import { decodeImage } from '../server/pipeline/image';
import { buildContexts, describeObject } from '../server/pipeline/naming';

const LABELS = [
  'calculator',
  'percent',
  'bitcoin-document',
  'safe',
  'shield-growth',
  'key',
  'banknotes',
  'credit-card',
  'padlock-dial',
  'pie-chart',
  'bank',
  'dollar-coin',
];

async function main() {
  const input = process.argv[2] ?? path.join(config.root, 'samples', 'reference.jpg');
  const output = process.argv[3] ?? path.join(config.root, 'assets', 'profiles', 'finance-3d-reference.json');

  const img = await decodeImage(input, { maxDim: config.maxDecodeDim });
  const detection = detectObjects(img, DEFAULT_DETECTION, config.maxObjects);
  console.log(`detected ${detection.components.length} objects (threshold ${detection.threshold.toFixed(1)}, noise ${detection.noise.toFixed(2)})`);

  const labels =
    detection.components.length === LABELS.length
      ? LABELS
      : detection.components.map((_, i) => LABELS[i] ?? `object-${i + 1}`);

  const contexts = await buildContexts(img, detection.components, DEFAULT_DETECTION);
  const classes: { name: string; features: number[] }[] = [];
  for (let i = 0; i < contexts.length; i += 1) {
    const features = await describeObject(contexts[i].rgb, contexts[i].width, contexts[i].height);
    classes.push({ name: labels[i], features });
    console.log(`  ${String(i + 1).padStart(2)}. ${labels[i].padEnd(18)} ${detection.components[i].w}x${detection.components[i].h}`);
  }

  const profile = {
    id: 'finance-3d-reference',
    title: '3D finance illustrations (reference sheet)',
    source: path.basename(input),
    width: img.width,
    height: img.height,
    dhash: dhash(img),
    signature: gridSignature(img, 16),
    labels,
    notes:
      'Bundled profile: the perceptual hash recognises the reference sheet exactly; the class centroids give best-effort offline naming for similar 3D finance sheets. Override with NAMER=openai for a real vision provider.',
    classes,
  };

  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(profile, null, 2));
  console.log(`\nwrote ${output}`);
  console.log(`dhash ${profile.dhash}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
