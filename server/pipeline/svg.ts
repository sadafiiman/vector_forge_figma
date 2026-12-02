import type { LayerInfo } from '../../shared/types';

export type Role = LayerInfo['role'];

export const ROLE_ORDER: Role[] = [
  'surface-deep',
  'surface-dark',
  'accent-deep',
  'surface-mid',
  'accent-mid',
  'surface-light',
  'accent-light',
  'surface-highlight',
];

export interface ParsedPath {
  d: string;
  fill: string;
  /** Attributes other than fill/d, preserved verbatim. */
  extra: string;
  /** Optional `<linearGradient>` definition when `fill` is a `url(#…)`. */
  gradient?: string;
}

export function parseHexToRgb(input: string): [number, number, number] | null {
  const value = input.trim().toLowerCase();
  const hex = value.startsWith('#') ? value.slice(1) : value;
  if (/^[0-9a-f]{6}$/.test(hex)) {
    return [Number.parseInt(hex.slice(0, 2), 16), Number.parseInt(hex.slice(2, 4), 16), Number.parseInt(hex.slice(4, 6), 16)];
  }
  if (/^[0-9a-f]{3}$/.test(hex)) {
    return [Number.parseInt(hex[0] + hex[0], 16), Number.parseInt(hex[1] + hex[1], 16), Number.parseInt(hex[2] + hex[2], 16)];
  }
  const rgb = value.match(/rgba?\(([^)]+)\)/);
  if (rgb) {
    const parts = rgb[1].split(',').map((p) => Number.parseFloat(p.trim()));
    if (parts.length >= 3) return [parts[0], parts[1], parts[2]];
  }
  return null;
}

export function classifyRole(fill: string): Role {
  const rgb = parseHexToRgb(fill);
  if (!rgb) return 'surface-mid';
  const [r, g, b] = rgb.map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  if (s > 0.12 && h > 200 && h < 335) {
    if (l > 0.82) return 'accent-light';
    if (l > 0.6) return 'accent-mid';
    return 'accent-deep';
  }
  if (l > 0.93) return 'surface-highlight';
  if (l > 0.85) return 'surface-light';
  if (l > 0.72) return 'surface-mid';
  if (l > 0.5) return 'surface-dark';
  return 'surface-deep';
}

/** Parse the `<path>` elements out of a VTracer document, in paint order. */
export function parsePaths(svg: string): ParsedPath[] {
  const paths: ParsedPath[] = [];
  const re = /<path\b([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(svg))) {
    const attrs = match[1];
    const dMatch = attrs.match(/\bd="([^"]*)"/);
    if (!dMatch) continue;
    const fillMatch = attrs.match(/\bfill="([^"]*)"/);
    const extra = attrs
      .replace(/\bd="[^"]*"/, '')
      .replace(/\bfill="[^"]*"/, '')
      .trim();
    paths.push({ d: dMatch[1], fill: fillMatch ? fillMatch[1] : '#000000', extra });
  }
  return paths;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'object'
  );
}

export interface AssembleInput {
  paths: ParsedPath[];
  tracedWidth: number;
  tracedHeight: number;
  displayWidth: number;
  displayHeight: number;
  slug: string;
  title: string;
  description?: string;
  minify?: boolean;
  lighting?: { strength: number; silhouette: string } | null;
}

export interface AssembleResult {
  svg: string;
  layers: LayerInfo[];
  pathCount: number;
}

/**
 * Build the final SVG: group the traced colour regions into named, semantic
 * layers (highlights / surfaces / accents) while preserving paint order, then
 * write a standalone transparent document.
 */
export function assembleSvg(input: AssembleInput): AssembleResult {
  const {
    paths,
    tracedWidth,
    tracedHeight,
    displayWidth,
    displayHeight,
    slug,
    title,
    description,
    minify = true,
    lighting = null,
  } = input;

  const byRole = new Map<Role, ParsedPath[]>();
  const firstSeen: Role[] = [];
  let counter = 0;
  for (const path of paths) {
    const role = classifyRole(path.fill);
    if (!byRole.has(role)) {
      byRole.set(role, []);
      firstSeen.push(role);
    }
    byRole.get(role)!.push(path);
    counter += 1;
  }

  const layers: LayerInfo[] = [];
  const body: string[] = [];
  const defs: string[] = [];
  const seenDefs = new Set<string>();
  for (const role of firstSeen) {
    const items = byRole.get(role)!;
    const id = `layer-${role}`;
    const colors = new Map<string, number>();
    const inner: string[] = [];
    items.forEach((p, i) => {
      const pathId = `${slug}-${role}-${String(i + 1).padStart(4, '0')}`;
      const extra = p.extra ? ` ${p.extra}` : '';
      inner.push(`<path id="${pathId}" d="${p.d}" fill="${p.fill}"${extra}/>`);
      if (p.gradient && !seenDefs.has(p.gradient)) {
        seenDefs.add(p.gradient);
        defs.push(p.gradient);
      }
      const key = p.fill.toLowerCase();
      colors.set(key, (colors.get(key) ?? 0) + 1);
    });
    const dominant = [...colors.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '#cccccc';
    layers.push({ id, role, paths: items.length, color: dominant });
    body.push(`<g id="${id}" data-role="${role}">\n${inner.join('\n')}\n</g>`);
  }

  let lightingMarkup = '';
  if (lighting && lighting.strength > 0 && lighting.silhouette) {
    const s = Math.max(0, Math.min(1, lighting.strength));
    defs.push(
      `<linearGradient id="lighting" x1="0%" y1="0%" x2="100%" y2="100%">` +
        `<stop offset="0%" stop-color="#ffffff" stop-opacity="${(0.55 * s).toFixed(3)}"/>` +
        `<stop offset="46%" stop-color="#ffffff" stop-opacity="0"/>` +
        `<stop offset="100%" stop-color="#5a3fae" stop-opacity="${(0.4 * s).toFixed(3)}"/>` +
        `</linearGradient>`,
    );
    lightingMarkup = `<path id="${slug}-lighting" d="${lighting.silhouette}" fill="url(#lighting)" data-role="lighting"/>`;
  }

  const header =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(displayWidth)}" height="${Math.round(displayHeight)}" ` +
    `viewBox="0 0 ${tracedWidth} ${tracedHeight}" role="img" aria-label="${escapeXml(title)}">\n` +
    `<title>${escapeXml(title)}</title>\n` +
    (description ? `<desc>${escapeXml(description)}</desc>\n` : '');
  const defsMarkup = defs.length ? `<defs>${defs.join('')}</defs>\n` : '';
  let svg =
    header +
    defsMarkup +
    `<g id="${slug}" data-name="${escapeXml(title)}">\n` +
    (lightingMarkup ? `${lightingMarkup}\n` : '') +
    `${body.join('\n')}\n</g>\n</svg>\n`;

  if (minify) svg = svg.replace(/>\s+</g, '><').replace(/\n+/g, '');
  return { svg, layers, pathCount: paths.length };
}

/** Remove paths painted with the reserved transparent key. */
export function stripKeyPaths(svg: string, key: { r: number; g: number; b: number }): { svg: string; removed: number } {
  const hex = '#' + [key.r, key.g, key.b].map((v) => v.toString(16).padStart(2, '0')).join('');
  let removed = 0;
  const out = svg.replace(/<path\b[^>]*\/?>/g, (tag) => {
    const match = tag.match(/fill="([^"]+)"/);
    if (match && match[1].toLowerCase() === hex) {
      removed += 1;
      return '';
    }
    return tag;
  });
  return { svg: out, removed };
}

/** Extract the inner markup of a VTracer document (drops its <svg> wrapper). */
export function innerSvg(svg: string): string {
  return svg
    .replace(/<\?xml[^>]*\?>\s*/, '')
    .replace(/<!--[\s\S]*?-->\s*/, '')
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .trim();
}
