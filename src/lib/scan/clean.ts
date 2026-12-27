import type { Raster } from './flatten';

/** How a page looks in the end. */
export type Look = 'color' | 'gray' | 'bw' | 'photo';

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** What blank paper looks like across the page, on a coarse grid: the light, its colour and its shadows. */
type Paper = { columns: number; rows: number; cell: number; rgb: Float32Array; share: number };

/** Cells across the long side. Fine enough to follow the edge of a hand's shadow. */
const CELLS = 90;

function findPaper({ data, width, height }: Raster): Paper {
  const cell = Math.max(8, Math.ceil(Math.max(width, height) / CELLS));
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const count = columns * rows;
  const rgb = new Float32Array(count * 3);
  const light = new Float32Array(count);
  const step = Math.max(1, Math.floor(cell / 12));
  const histogram = new Uint16Array(256);

  // Paper is the bright part of a cell, however much ink is on it.
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < columns; cx++) {
      const x1 = Math.min(width, (cx + 1) * cell);
      const y1 = Math.min(height, (cy + 1) * cell);
      histogram.fill(0);
      let seen = 0;
      for (let y = cy * cell; y < y1; y += step) {
        for (let x = cx * cell, p = (y * width + x) * 4; x < x1; x += step, p += step * 4) {
          histogram[luma(data[p], data[p + 1], data[p + 2]) | 0]++;
          seen++;
        }
      }
      let floor = 255;
      for (let above = 0; floor > 0 && (above += histogram[floor]) < seen * 0.35; floor--);
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = cy * cell; y < y1; y += step) {
        for (let x = cx * cell, p = (y * width + x) * 4; x < x1; x += step, p += step * 4) {
          if (luma(data[p], data[p + 1], data[p + 2]) < floor) continue;
          r += data[p];
          g += data[p + 1];
          b += data[p + 2];
          n++;
        }
      }
      const at = cy * columns + cx;
      rgb.set([r / n, g / n, b / n], at * 3);
      light[at] = luma(r, g, b) / n;
    }
  }

  // Pictures and coloured areas are not paper. Paper is the common tint, and as bright as what is near it.
  const sorted = light.slice().sort();
  const bright = sorted[Math.floor(count * 0.9)];
  const tint = [0, 1, 2].map((c) => {
    const shares: number[] = [];
    for (let i = 0; i < count; i++) if (light[i] > bright * 0.7) shares.push(rgb[i * 3 + c] / Math.max(1, light[i]));
    return shares.sort((x, y) => x - y)[shares.length >> 1] ?? 1;
  });
  const known = new Uint8Array(count);
  const reach = 5;
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < columns; cx++) {
      const at = cy * columns + cx;
      let near = 0;
      for (let y = Math.max(0, cy - reach); y <= Math.min(rows - 1, cy + reach); y++) {
        for (let x = Math.max(0, cx - reach); x <= Math.min(columns - 1, cx + reach); x++) near = Math.max(near, light[y * columns + x]);
      }
      const off = Math.max(...tint.map((t, c) => Math.abs(rgb[at * 3 + c] / Math.max(1, light[at]) - t)));
      known[at] = light[at] > bright * 0.22 && light[at] > near * 0.6 && off < 0.14 ? 1 : 0;
    }
  }
  const share = known.reduce((sum, k) => sum + k, 0) / count;

  // Carry the paper around them into the gaps, ring by ring, then smooth away the cell edges.
  let gaps = known.indexOf(0) >= 0 && share > 0;
  while (gaps) {
    gaps = false;
    const filled: number[] = [];
    for (let at = 0; at < count; at++) {
      if (known[at]) continue;
      const cx = at % columns;
      const cy = (at / columns) | 0;
      let n = 0;
      const sum = [0, 0, 0];
      for (let y = Math.max(0, cy - 1); y <= Math.min(rows - 1, cy + 1); y++) {
        for (let x = Math.max(0, cx - 1); x <= Math.min(columns - 1, cx + 1); x++) {
          const other = y * columns + x;
          if (known[other] !== 1) continue;
          for (let c = 0; c < 3; c++) sum[c] += rgb[other * 3 + c];
          n++;
        }
      }
      if (n) {
        rgb.set(sum.map((s) => s / n), at * 3);
        filled.push(at);
      } else gaps = true;
    }
    for (const at of filled) known[at] = 1;
  }
  return { columns, rows, cell, rgb: smooth(rgb, columns, rows), share };
}

function smooth(rgb: Float32Array, columns: number, rows: number): Float32Array {
  const pass = (from: Float32Array, dx: number, dy: number) => {
    const to = new Float32Array(from.length);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const here = y * columns + x;
        const before = Math.max(0, y - dy) * columns + Math.max(0, x - dx);
        const after = Math.min(rows - 1, y + dy) * columns + Math.min(columns - 1, x + dx);
        for (let c = 0; c < 3; c++) to[here * 3 + c] = (from[before * 3 + c] + 2 * from[here * 3 + c] + from[after * 3 + c]) / 4;
      }
    }
    return to;
  };
  return pass(pass(rgb, 1, 0), 0, 1);
}

/** Evens out the light, so that paper becomes white everywhere and colours lose the lamp's tint. */
function evenLight(page: Raster, paper: Paper) {
  const { data, width, height } = page;
  const { columns, rows, cell, rgb } = paper;
  const gain = new Float32Array(rgb.length);
  for (let i = 0; i < rgb.length; i++) gain[i] = 255 / Math.max(24, rgb[i]);
  const row = new Float32Array(columns * 3);
  for (let y = 0; y < height; y++) {
    const gy = Math.min(rows - 1, Math.max(0, (y + 0.5) / cell - 0.5));
    const y0 = Math.min(rows - 1, gy | 0);
    const y1 = Math.min(rows - 1, y0 + 1);
    const fy = gy - y0;
    for (let i = 0; i < row.length; i++) row[i] = gain[y0 * columns * 3 + i] * (1 - fy) + gain[y1 * columns * 3 + i] * fy;
    for (let x = 0, p = y * width * 4; x < width; x++, p += 4) {
      const gx = Math.min(columns - 1, Math.max(0, (x + 0.5) / cell - 0.5));
      const x0 = gx | 0;
      const a = x0 * 3;
      const b = Math.min(columns - 1, x0 + 1) * 3;
      const fx = gx - x0;
      data[p] *= row[a] * (1 - fx) + row[b] * fx;
      data[p + 1] *= row[a + 1] * (1 - fx) + row[b + 1] * fx;
      data[p + 2] *= row[a + 2] * (1 - fx) + row[b + 2] * fx;
    }
  }
}

/** Brightness below which only the darkest `share` of the page lies. */
function darkest({ data }: Raster, share: number): number {
  const histogram = new Uint32Array(256);
  let seen = 0;
  for (let p = 0; p < data.length; p += 28, seen++) histogram[luma(data[p], data[p + 1], data[p + 2]) | 0]++;
  let level = 0;
  for (let below = 0; level < 255 && (below += histogram[level]) < seen * share; level++);
  return level;
}

/** Stretches ink towards black and clears what is left of the paper's grain, without hard edges. */
function contrast(page: Raster, black: number, white: number) {
  const curve = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) {
    const t = Math.min(1, Math.max(0, (i - black) / (white - black)));
    curve[i] = 255 * (0.65 * t + 0.35 * t * t * (3 - 2 * t));
  }
  const { data } = page;
  for (let p = 0; p < data.length; p += 4) {
    data[p] = curve[data[p]];
    data[p + 1] = curve[data[p + 1]];
    data[p + 2] = curve[data[p + 2]];
  }
}

/** A light touch of sharpening against the softness of a phone's lens, on brightness only. */
function sharpen({ data, width, height }: Raster, amount: number) {
  let above = new Float32Array(width);
  let here = new Float32Array(width);
  let below = new Float32Array(width);
  const load = (y: number, into: Float32Array) => {
    for (let x = 0, p = y * width * 4; x < width; x++, p += 4) into[x] = luma(data[p], data[p + 1], data[p + 2]);
  };
  load(0, here);
  above.set(here);
  for (let y = 0; y < height; y++) {
    if (y + 1 < height) load(y + 1, below);
    for (let x = 1, p = (y * width + 1) * 4; x < width - 1; x++, p += 4) {
      const around = (above[x] + below[x] + here[x - 1] + here[x + 1]) / 4;
      const by = amount * (here[x] - around);
      data[p] += by;
      data[p + 1] += by;
      data[p + 2] += by;
    }
    [above, here, below] = [here, below, above];
  }
}

function toGray({ data }: Raster) {
  for (let p = 0; p < data.length; p += 4) data[p] = data[p + 1] = data[p + 2] = luma(data[p], data[p + 1], data[p + 2]);
}

/** Cleans a flat page in place. */
export function clean(page: Raster, look: Exclude<Look, 'bw'>) {
  if (look === 'photo') return;
  const paper = findPaper(page);
  // Mostly picture, like a book cover: there is no paper to turn white, so only widen its range a little.
  if (paper.share > 0.3) {
    evenLight(page, paper);
    contrast(page, Math.min(90, darkest(page, 0.004) * 0.8), 238);
    sharpen(page, 0.5);
  } else contrast(page, Math.min(40, darkest(page, 0.005)), 250);
  if (look === 'gray') toGray(page);
}

/** Ink or paper for every pixel, judged by its surroundings (Sauvola). Rows are padded to whole bytes; 1 is white. */
export function inkOnly(page: Raster): Uint8Array {
  evenLight(page, findPaper(page));
  const { data, width, height } = page;
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = luma(data[p], data[p + 1], data[p + 2]);

  const radius = Math.max(8, Math.round(Math.max(width, height) / 110));
  const stride = Math.ceil(width / 8);
  const bits = new Uint8Array(stride * height);
  const sums = new Float64Array(width);
  const squares = new Float64Array(width);
  const change = (y: number, sign: number) => {
    for (let x = 0, i = y * width; x < width; x++, i++) {
      const v = gray[i];
      sums[x] += sign * v;
      squares[x] += sign * v * v;
    }
  };
  for (let y = 0; y < Math.min(radius, height); y++) change(y, 1);
  for (let y = 0; y < height; y++) {
    if (y + radius < height) change(y + radius, 1);
    if (y - radius > 0) change(y - radius - 1, -1);
    const tall = Math.min(height - 1, y + radius) - Math.max(0, y - radius) + 1;
    let sum = 0;
    let square = 0;
    for (let x = 0; x < Math.min(radius, width); x++) {
      sum += sums[x];
      square += squares[x];
    }
    for (let x = 0, i = y * width; x < width; x++, i++) {
      if (x + radius < width) {
        sum += sums[x + radius];
        square += squares[x + radius];
      }
      if (x - radius > 0) {
        sum -= sums[x - radius - 1];
        square -= squares[x - radius - 1];
      }
      const n = tall * (Math.min(width - 1, x + radius) - Math.max(0, x - radius) + 1);
      const mean = sum / n;
      const spread = Math.sqrt(Math.max(0, square / n - mean * mean));
      // Inside a solid area the surroundings are ink as well, so what is plainly dark always counts.
      const threshold = Math.max(110, Math.min(mean * (1 + 0.22 * (spread / 128 - 1)), 225));
      if (gray[i] > threshold) bits[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return bits;
}
