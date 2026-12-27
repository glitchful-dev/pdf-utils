import { squareTo, type Quad, type Size } from './geometry';

/** Pixels as a canvas gives them: red, green, blue, alpha. */
export type Raster = { width: number; height: number; data: Uint8ClampedArray };

/** Cuts the page out of the picture and lays it flat. `corners` are in pixels of the picture. */
export function flatten(picture: Raster, corners: Quad, { width, height }: Size): Raster {
  const { data: from, width: w, height: h } = picture;
  const to = new Uint8ClampedArray(width * height * 4);
  const [a, b, c, d, e, f, g, i] = squareTo(corners);
  const maxX = w - 1.001;
  const maxY = h - 1.001;
  for (let y = 0, at = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    // Along a row, all three parts of the projection grow by a fixed step.
    let sx = b * v + c + (a * 0.5) / width;
    let sy = e * v + f + (d * 0.5) / width;
    let sw = i * v + 1 + (g * 0.5) / width;
    const dx = a / width;
    const dy = d / width;
    const dw = g / width;
    for (let x = 0; x < width; x++, at += 4, sx += dx, sy += dy, sw += dw) {
      let px = sx / sw - 0.5;
      let py = sy / sw - 0.5;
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
