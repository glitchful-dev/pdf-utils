import type { Raster } from './flatten';
import { area, distance, isConvex, type Point, type Quad } from './geometry';

type Side = { point: Point; along: Point; support: number };

/** One colour channel at any point of the picture. The middle of its first pixel is at a half. */
function sample({ data, width, height }: Raster, px: number, py: number, channel: number): number {
  const x = px - 0.5;
  const y = py - 0.5;
  const x0 = Math.min(width - 2, Math.max(0, Math.floor(x)));
  const y0 = Math.min(height - 2, Math.max(0, Math.floor(y)));
  const fx = Math.min(1, Math.max(0, x - x0));
  const fy = Math.min(1, Math.max(0, y - y0));
  const i = (y0 * width + x0) * 4 + channel;
  const j = i + width * 4;
  return (data[i] * (1 - fx) + data[i + 4] * fx) * (1 - fy) + (data[j] * (1 - fx) + data[j + 4] * fx) * fy;
}

/** Finds the page's real edge near the line from `a` to `b`, by looking across it in many places. */
export function findSide(image: Raster, a: Point, b: Point, reach: number): Side | null {
  const length = distance(a, b);
  if (length < 20) return null;
  const along = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
  const out = { x: along.y, y: -along.x }; // Corners run clockwise, so this points away from the page.
  const cuts = 48;
  const wide = Math.ceil(reach);
  const steps = 2 * wide + 1;
  const found: { at: number; off: number; weight: number }[] = [];
  const reds = new Float32Array(steps + 4);
  const greens = new Float32Array(steps + 4);
  const blues = new Float32Array(steps + 4);
  let visible = 0;
  // In colour, because a dark blue header on a dark brown desk is no edge at all in shades of grey.
  const step = (s: number) => {
    const across = (c: Float32Array) => Math.abs(c[s] + c[s + 1] - c[s - 1] - c[s - 2]);
    return Math.max(across(reds), across(greens), across(blues));
  };

  for (let i = 0; i < cuts; i++) {
    const at = length * (0.06 + (0.88 * (i + 0.5)) / cuts);
    const x = a.x + along.x * at;
    const y = a.y + along.y * at;
    // What lies outside of the photo speaks neither for nor against an edge.
    if (x < 0 || y < 0 || x > image.width || y > image.height) continue;
    visible++;
    for (let s = 0; s < steps + 4; s++) {
      const off = s - wide - 2;
      const px = x + out.x * off;
      const py = y + out.y * off;
      const inside = px >= 0.5 && py >= 0.5 && px <= image.width - 0.5 && py <= image.height - 0.5;
      reds[s] = inside ? sample(image, px, py, 0) : NaN;
      greens[s] = inside ? sample(image, px, py, 1) : NaN;
      blues[s] = inside ? sample(image, px, py, 2) : NaN;
    }
    // Every clear step in colour is a candidate; the line that most of them share is the edge.
    for (let s = 3; s < steps + 1; s++) {
      const here = step(s);
      const before = step(s - 1);
      const after = step(s + 1);
      if (!(here > 10) || !(here >= before) || !(here > after)) continue;
      const shift = (0.5 * (before - after)) / (before - 2 * here + after);
      found.push({ at, off: s - wide - 2.5 + shift, weight: Math.min(here, 80) });
    }
  }
  if (visible < cuts / 4 || found.length < visible / 3) return null;

  // Try lines through pairs of candidates and keep the one with the most weight close to it.
  let best = { score: 0, slope: 0, base: 0 };
  const groups = new Map<number, typeof found>();
  for (const f of found) groups.set(f.at, [...(groups.get(f.at) ?? []), f]);
  const columns = [...groups.values()];
  const near = 1.6;
  const tries = 260;
  for (let t = 0; t < tries; t++) {
    const ca = columns[(t * 7) % columns.length];
    const cb = columns[(t * 7 + 1 + ((t * 13) % (columns.length - 1))) % columns.length];
    const p = ca[t % ca.length];
    const q = cb[(t >> 2) % cb.length];
    if (Math.abs(p.at - q.at) < length * 0.25) continue;
    const slope = (q.off - p.off) / (q.at - p.at);
    if (Math.abs(slope) > 0.09) continue;
    const base = p.off - slope * p.at;
    let score = 0;
    for (const column of columns) {
      let top = 0;
      for (const f of column) if (Math.abs(f.off - base - slope * f.at) < near) top = Math.max(top, 14 + f.weight);
      score += top;
    }
    // Between equals, stay close to where the page was seen.
    score *= 1 - (0.35 * Math.abs(base + (slope * length) / 2)) / wide;
    if (score > best.score) best = { score, slope, base };
  }
  if (!best.score) return null;

  let { slope, base } = best;
  let support = 0;
  for (let round = 0; round < 3; round++) {
    let n = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    support = 0;
    for (const column of columns) {
      let closest: (typeof found)[number] | null = null;
      for (const f of column) {
        const miss = Math.abs(f.off - base - slope * f.at);
        if (miss < near && (!closest || miss < Math.abs(closest.off - base - slope * closest.at))) closest = f;
      }
      if (!closest) continue;
      const w = closest.weight;
      n += w;
      sx += w * closest.at;
      sy += w * closest.off;
      sxx += w * closest.at * closest.at;
      sxy += w * closest.at * closest.off;
      support++;
    }
    const det = n * sxx - sx * sx;
    if (support < 6 || !det) return null;
    slope = (n * sxy - sx * sy) / det;
    base = (sy - slope * sx) / n;
  }
  const point = { x: a.x + out.x * base, y: a.y + out.y * base };
  return { point, along: { x: along.x + out.x * slope, y: along.y + out.y * slope }, support: support / visible };
}

function meet(p: Side, q: Side): Point | null {
  const det = p.along.x * q.along.y - p.along.y * q.along.x;
  if (Math.abs(det) < 1e-6) return null;
  const t = ((q.point.x - p.point.x) * q.along.y - (q.point.y - p.point.y) * q.along.x) / det;
  return { x: p.point.x + p.along.x * t, y: p.point.y + p.along.y * t };
}

/**
 * Moves a roughly right outline onto the page's edges. Sides that can't be made out stay where they were.
 * `reach` is how far off the outline may be, as a share of its size. Returns how much of it lies on an edge, in all and
 * for each side.
 */
export function refine(image: Raster, rough: Quad, reach = 0.01): { quad: Quad; support: number; sides: number[] } {
  const size = Math.sqrt(Math.abs(area(rough)));
  const sides = rough.map((p, i): Side => {
    const q = rough[(i + 1) % 4];
    const length = distance(p, q) || 1;
    const found = findSide(image, p, q, Math.max(4, size * reach));
    return found && found.support > 0.6 ? found : { point: p, along: { x: (q.x - p.x) / length, y: (q.y - p.y) / length }, support: found?.support ?? 0 };
  });
  const supports = sides.map((side) => side.support);
  const support = supports.reduce((sum, one) => sum + one, 0) / 4;
  const corners = rough.map((p, i) => {
    const corner = meet(sides[(i + 3) % 4], sides[i]);
    return corner && distance(corner, p) < size * reach * 2.5 ? corner : p;
  }) as Quad;
  return { quad: isConvex(corners) ? corners : rough, support, sides: supports };
}
