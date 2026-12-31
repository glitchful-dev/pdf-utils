import { follow, type Bend } from './bend';
import { squareTo, type Quad, type Size } from './geometry';

/** Pixels as a canvas gives them: red, green, blue, alpha. */
export type Raster = { width: number; height: number; data: Uint8ClampedArray };

/**
 * The colour of the paper along each edge of a picture, for what lies beyond: the brightest of what is near. Whatever
 * is printed there would otherwise run on as stripes.
 */
function paperAlong({ data, width, height }: Raster): Uint8ClampedArray[] {
  const edge = (length: number, at: (along: number, deep: number) => number) => {
    const reach = Math.max(8, Math.round(Math.max(width, height) / 60));
    const spots = Math.ceil(length / reach);
    // The brightest spot of each stretch, then an even course between them.
    const best = Array.from({ length: spots }, (_, i) => {
      let top = [0, 0, 0];
      for (let along = i * reach; along < Math.min(length, (i + 1) * reach); along += 2) {
        for (let deep = 1; deep < reach; deep += 3) {
          const p = at(along, deep) * 4;
          if (data[p] + data[p + 1] + data[p + 2] > top[0] + top[1] + top[2]) top = [data[p], data[p + 1], data[p + 2]];
        }
      }
      return top;
    });
    const out = new Uint8ClampedArray(length * 4);
    for (let along = 0; along < length; along++) {
      const place = Math.min(spots - 1, Math.max(0, along / reach - 0.5));
      const [a, b] = [best[Math.floor(place)], best[Math.ceil(place)]];
      for (let c = 0; c < 3; c++) out[along * 4 + c] = a[c] + (b[c] - a[c]) * (place % 1);
    }
    return out;
  };
  const row = (y: number) => y * width;
  return [
    edge(height, (y, deep) => row(y) + Math.min(width - 1, deep)),
    edge(width, (x, deep) => row(Math.min(height - 1, deep)) + x),
    edge(height, (y, deep) => row(y) + Math.max(0, width - 1 - deep)),
    edge(width, (x, deep) => row(Math.max(0, height - 1 - deep)) + x),
  ];
}

/**
 * Cuts the page out of the picture and lays it flat, with the bend taken out of it if there is one. `corners` are in
 * pixels of the picture, and may lie outside of it.
 */
export function flatten(picture: Raster, corners: Quad, { width, height }: Size, bend: Bend | null = null): Raster {
  const { data: from, width: w, height: h } = picture;
  const to = new Uint8ClampedArray(width * height * 4);
  const [a, b, c, d, e, f, g, i] = squareTo(corners);
  const maxX = w - 1.001;
  const maxY = h - 1.001;
  const beyond = bend || corners.some((p) => p.x < -1 || p.y < -1 || p.x > w + 1 || p.y > h + 1) ? paperAlong(picture) : null;
  const shifts = bend && follow(bend, { width, height });
  for (let y = 0, at = 0; y < height; y++) {
    const shift = shifts?.(y);
    const v = (y + 0.5) / height;
    // Along a row, all three parts of the projection grow by a fixed step.
    let sx = b * v + c + (a * 0.5) / width;
    let sy = e * v + f + (d * 0.5) / width;
    let sw = i * v + 1 + (g * 0.5) / width;
    const dx = a / width;
    const dy = d / width;
    const dw = g / width;
    for (let x = 0; x < width; x++, at += 4, sx += dx, sy += dy, sw += dw) {
      let px: number;
      let py: number;
      if (shift) {
        const right = shift.right[x];
        const down = shift.down[x];
        const deep = sw + g * right + i * down;
        px = (sx + a * right + b * down) / deep - 0.5;
        py = (sy + d * right + e * down) / deep - 0.5;
      } else {
        px = sx / sw - 0.5;
        py = sy / sw - 0.5;
      }
      if (beyond) {
        // How far outside it is on each side: left, top, right, bottom.
        const out = Math.max(-px, -py, px - w, py - h);
        if (out > 1) {
          const side = out === -px ? 0 : out === -py ? 1 : out === px - w ? 2 : 3;
          const along = side % 2 ? Math.min(w - 1, Math.max(0, px | 0)) : Math.min(h - 1, Math.max(0, py | 0));
          to[at] = beyond[side][along * 4];
          to[at + 1] = beyond[side][along * 4 + 1];
          to[at + 2] = beyond[side][along * 4 + 2];
          to[at + 3] = 255;
          continue;
        }
      }
      px = px < 0 ? 0 : px > maxX ? maxX : px;
      py = py < 0 ? 0 : py > maxY ? maxY : py;
      const x0 = px | 0;
      const y0 = py | 0;
      const fx = px - x0;
      const fy = py - y0;
      const p = (y0 * w + x0) * 4;
      const q = p + w * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      to[at] = from[p] * w00 + from[p + 4] * w10 + from[q] * w01 + from[q + 4] * w11;
      to[at + 1] = from[p + 1] * w00 + from[p + 5] * w10 + from[q + 1] * w01 + from[q + 5] * w11;
      to[at + 2] = from[p + 2] * w00 + from[p + 6] * w10 + from[q + 2] * w01 + from[q + 6] * w11;
      to[at + 3] = 255;
    }
  }
  return { width, height, data: to };
}
