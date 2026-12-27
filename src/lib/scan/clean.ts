import type { Raster } from './flatten';

/** How a page looks in the end. */
export type Look = 'color' | 'gray' | 'bw' | 'photo';

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));
/** The value below which `share` of them lie. */
const ranked = (values: number[], share: number) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * share)];

/** A coarse picture of the page: one cell for some twenty pixels each way. */
type Grid = { columns: number; rows: number; cell: number; rgb: Float32Array };

/** What blank paper looks like across the page: the light, its colour and its shadows. */
type Paper = Grid & {
  /** How much of the page is blank paper. */
  share: number;
  /** The paper's common colour: its red, green and blue over its brightness. */
  tint: number[];
  /** How far the paper strays from its own brightness, cell by cell and in common, and how far creases take it. */
  grains: Float32Array;
  grain: number;
  creases: number;
  /** How bright common ink is, as a share of the paper's brightness. */
  ink: number;
  /** How much of the page has something brighter, or darker, on it than the paper. */
  brighter: number;
  darker: number;
};

/** Cells across the long side. Fine enough to follow the edge of a phone's own shadow. */
const CELLS = 160;

const lightOf = (rgb: Float32Array, at: number) => luma(rgb[at * 3], rgb[at * 3 + 1], rgb[at * 3 + 2]);

function findPaper({ data, width, height }: Raster): Paper {
  const cell = Math.max(7, Math.ceil(Math.max(width, height) / CELLS));
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const count = columns * rows;
  const rgb = new Float32Array(count * 3);
  const light = new Float32Array(count);
  const best = new Uint8Array(count);
  const worst = new Uint8Array(count);
  const spread = new Float32Array(count);
  const step = Math.max(1, Math.floor(cell / 8));
  const histogram = new Uint16Array(256);

  // Paper is the bright part of a cell, however much ink is on it.
  for (let at = 0; at < count; at++) {
    const x0 = (at % columns) * cell;
    const y0 = Math.floor(at / columns) * cell;
    const x1 = Math.min(width, x0 + cell);
    const y1 = Math.min(height, y0 + cell);
    histogram.fill(0);
    let seen = 0;
    for (let y = y0; y < y1; y += step) {
      for (let x = x0, p = (y * width + x) * 4; x < x1; x += step, p += step * 4, seen++) histogram[luma(data[p], data[p + 1], data[p + 2]) | 0]++;
    }
    let level = 255;
    let above = histogram[255];
    const down = (share: number) => {
      while (level > 0 && above < seen * share) above += histogram[--level];
      return level;
    };
    best[at] = down(0.04);
    const floor = down(0.35);
    worst[at] = down(0.94);
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    for (let y = y0; y < y1; y += step) {
      for (let x = x0, p = (y * width + x) * 4; x < x1; x += step, p += step * 4) {
        if (luma(data[p], data[p + 1], data[p + 2]) < floor) continue;
        r += data[p];
        g += data[p + 1];
        b += data[p + 2];
        n++;
      }
    }
    rgb[at * 3] = r / n;
    rgb[at * 3 + 1] = g / n;
    rgb[at * 3 + 2] = b / n;
    light[at] = Math.max(1, lightOf(rgb, at));
    spread[at] = (best[at] - floor) / light[at];
  }

  // Blank paper is even within a cell and has the page's common tint. Pictures and coloured areas do not.
  const bright = light.slice().sort()[Math.floor(count * 0.9)];
  const lit: number[] = [];
  for (let at = 0; at < count; at++) if (light[at] > bright * 0.7) lit.push(at);
  const common = [0, 1, 2].map((c) => ranked(lit.map((at) => rgb[at * 3 + c] / light[at]), 0.5));
  const even = clamp(ranked(lit.map((at) => spread[at]), 0.25) * 2.5, 0.06, 0.12);
  const off = (at: number, r: number, g: number, b: number) => {
    const p = at * 3;
    return Math.max(Math.abs(rgb[p] / light[at] - r), Math.abs(rgb[p + 1] / light[at] - g), Math.abs(rgb[p + 2] / light[at] - b));
  };
  const offFrom = (at: number, other: Float32Array, there: number) => {
    const l = Math.max(1, lightOf(other, there));
    return off(at, other[there * 3] / l, other[there * 3 + 1] / l, other[there * 3 + 2] / l);
  };

  // Light falls off gently, so what it falls on evenly hangs together. Such a region is all paper or none of it.
  const free = new Uint8Array(count);
  for (let at = 0; at < count; at++) free[at] = light[at] > bright * 0.12 && spread[at] < even && off(at, common[0], common[1], common[2]) < 0.16 ? 1 : 0;
  const regions: { cells: number[]; edge: boolean; weight: number }[] = [];
  for (let start = 0; start < count; start++) {
    if (!free[start]) continue;
    const cells = [start];
    free[start] = 0;
    let edge = false;
    let sum = 0;
    for (const at of cells) {
      const cx = at % columns;
      sum += light[at];
      if (cx === 0 || cx === columns - 1 || at < columns || at >= count - columns) edge = true;
      for (const next of [cx > 0 ? at - 1 : at, cx < columns - 1 ? at + 1 : at, at - columns, at + columns]) {
        if (!free[next] || Math.abs(light[next] - light[at]) > 0.12 * light[at]) continue;
        free[next] = 0;
        cells.push(next);
      }
    }
    regions.push({ cells, edge, weight: sum ** 2 / cells.length });
  }
  const known = new Uint8Array(count);
  const main = regions.reduce<(typeof regions)[number] | null>((most, r) => (r.weight > (most?.weight ?? 0) ? r : most), null);
  for (const at of main?.cells ?? []) known[at] = 1;
  const around = filled(rgb, known, columns, rows);
  for (const { cells, edge } of regions) {
    let ratio = 0;
    let tinted = 0;
    for (const at of cells) {
      ratio += light[at] / lightOf(around, at) / cells.length;
      tinted += offFrom(at, around, at) / cells.length;
    }
    // As bright as the paper around it, or in shadow. Shadows come in from outside the page, pictures do not.
    if ((ratio > 0.88 && tinted < 0.06) || (edge && ratio > 0.3 && cells.length > count * 0.004)) for (const at of cells) known[at] = 1;
  }

  // Among lines of print no cell is even, so there the paper is followed from cell to cell.
  const near = filled(rgb, known, columns, rows);
  const queue: number[] = [];
  for (let at = 0; at < count; at++) if (known[at]) queue.push(at);
  for (const at of queue) {
    const cx = at % columns;
    for (let y = -columns; y <= columns; y += columns) {
      for (let x = cx > 0 ? -1 : 0; x <= (cx < columns - 1 ? 1 : 0); x++) {
        const next = at + y + x;
        if (next < 0 || next >= count || known[next] || spread[next] > 0.2 || Math.abs(light[next] - light[at]) > 0.1 * light[at]) continue;
        const ratio = light[next] / lightOf(near, next);
        // The tint of a lamp or a window comes gradually and takes no light away. Print does neither.
        if (ratio < 0.6 || (offFrom(next, near, next) > 0.05 && (ratio < 0.9 || offFrom(next, rgb, at) > 0.03))) continue;
        known[next] = 1;
        queue.push(next);
      }
    }
  }

  const paper = smooth(filled(rgb, known, columns, rows, 24), columns, rows);
  let brighter = 0;
  let darker = 0;
  const spreads: number[] = [];
  const levels: number[] = [];
  const inks: number[] = [];
  for (let at = 0; at < count; at++) {
    const l = lightOf(paper, at);
    if (best[at] > l * 1.3) brighter++;
    if (worst[at] < l / 1.3) darker++;
    if (!known[at]) continue;
    spreads.push(spread[at]);
    levels.push(light[at] / l);
    if (worst[at] < light[at] * 0.88) inks.push(worst[at] / light[at]);
  }
  return {
    columns,
    rows,
    cell,
    rgb: paper,
    share: queue.length / count,
    tint: [0, 1, 2].map((c) => ranked(queue.map((at) => rgb[at * 3 + c] / light[at]), 0.5)),
    grains: spread.map((s) => s / 1.4),
    grain: queue.length ? ranked(spreads, 0.3) / 1.4 : 0,
    creases: queue.length ? 1 - ranked(levels, 0.05) : 0,
    ink: inks.length > count * 0.01 ? ranked(inks, 0.5) : 0.5,
    brighter: brighter / count,
    darker: darker / count,
  };
}

/** Carries the known cells into the gaps, ring by ring, and evens out what that made up. */
function filled(from: Float32Array, known: Uint8Array, columns: number, rows: number, rounds = 0): Float32Array {
  const rgb = from.slice();
  const made: number[] = [];
  const done = known.slice();
  const mean = (at: number) => {
    const cx = at % columns;
    let n = 0;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let y = Math.max(0, at - cx - columns); y <= Math.min((rows - 1) * columns, at - cx + columns); y += columns) {
      for (let x = Math.max(0, cx - 1); x <= Math.min(columns - 1, cx + 1); x++) {
        if (!done[y + x]) continue;
        const p = (y + x) * 3;
        r += rgb[p];
        g += rgb[p + 1];
        b += rgb[p + 2];
        n++;
      }
    }
    if (!n) return false;
    rgb[at * 3] = r / n;
    rgb[at * 3 + 1] = g / n;
    rgb[at * 3 + 2] = b / n;
    return true;
  };
  let gaps: number[] = [];
  for (let at = 0; at < done.length; at++) if (!done[at]) gaps.push(at);
  while (gaps.length && gaps.length < done.length) {
    const ring: number[] = [];
    const rest: number[] = [];
    for (const at of gaps) (mean(at) ? ring : rest).push(at);
    for (const at of ring) {
      done[at] = 1;
      made.push(at);
    }
    gaps = rest;
  }
  for (let i = 0; i < rounds; i++) made.forEach(mean);
  return rgb;
}

/** Softens the steps between cells, but not where a shadow has a hard edge. */
function smooth(rgb: Float32Array, columns: number, rows: number): Float32Array {
  const pass = (from: Float32Array, dx: number, dy: number) => {
    const to = from.slice();
    for (let y = dy; y < rows - dy; y++) {
      for (let x = dx; x < columns - dx; x++) {
        const at = y * columns + x;
        const before = at - dy * columns - dx;
        const after = at + dy * columns + dx;
        const l = lightOf(from, at);
        if (Math.max(Math.abs(lightOf(from, before) - l), Math.abs(lightOf(from, after) - l)) > 0.15 * l) continue;
        for (let c = 0; c < 3; c++) to[at * 3 + c] = (from[before * 3 + c] + 2 * from[at * 3 + c] + from[after * 3 + c]) / 4;
      }
    }
    return to;
  };
  return pass(pass(rgb, 1, 0), 0, 1);
}

/** Steps of brightness from black to paper white. More than 256, because shadows are brightened a lot. */
const STEPS = 1024;

/** Evens out the light, so that paper becomes `white` everywhere and colours lose the lamp's tint. */
function evenLight({ data, width, height }: Raster, { columns, rows, cell, rgb }: Grid, curve: Uint8ClampedArray, white = [1, 1, 1]) {
  const gain = new Float32Array(rgb.length);
  for (let i = 0; i < rgb.length; i++) gain[i] = (white[i % 3] * (STEPS - 1)) / Math.max(16, rgb[i]);
  // One more column at each end, so that every pixel lies between two.
  const row = new Float32Array((columns + 2) * 3);
  for (let y = 0; y < height; y++) {
    const gy = clamp((y + 0.5) / cell - 0.5, 0, rows - 1);
    const y0 = gy | 0;
    const y1 = Math.min(rows - 1, y0 + 1);
    const fy = gy - y0;
    for (let x = 0; x < columns + 2; x++) {
      const at = clamp(x - 1, 0, columns - 1);
      for (let c = 0; c < 3; c++) row[x * 3 + c] = gain[(y0 * columns + at) * 3 + c] * (1 - fy) + gain[(y1 * columns + at) * 3 + c] * fy;
    }
    // From the middle of one cell to the middle of the next, the light changes by a fixed step.
    for (let x = 0, p = y * width * 4, at = 0; at <= columns; at++) {
      const from = (at - 0.5) * cell;
      const to = Math.min(width, Math.ceil(from + cell - 0.5));
      const a = at * 3;
      const share = (x + 0.5 - from) / cell;
      const dr = (row[a + 3] - row[a]) / cell;
      const dg = (row[a + 4] - row[a + 1]) / cell;
      const db = (row[a + 5] - row[a + 2]) / cell;
      let r = row[a] + dr * cell * share;
      let g = row[a + 1] + dg * cell * share;
      let b = row[a + 2] + db * cell * share;
      for (; x < to; x++, p += 4, r += dr, g += dg, b += db) {
        data[p] = curve[Math.min(STEPS - 1, data[p] * r) | 0];
        data[p + 1] = curve[Math.min(STEPS - 1, data[p + 1] * g) | 0];
        data[p + 2] = curve[Math.min(STEPS - 1, data[p + 2] * b) | 0];
      }
    }
  }
}

/** From `black` to `white`, given as shares of paper white. A `depth` over 1 darkens what lies between. */
function curveOf(black: number, white: number, depth: number, steps = STEPS): Uint8ClampedArray {
  const curve = new Uint8ClampedArray(steps);
  for (let i = 0; i < steps; i++) curve[i] = 255 * clamp((i / (steps - 1) - black) / (white - black), 0, 1) ** depth;
  return curve;
}

/** Brightness below which only the darkest `share` of the page lies, from 0 to 1. With `paper`, compared to the paper there. */
function darkest({ data, width, height }: Raster, share: number, paper?: Grid): number {
  const histogram = new Uint32Array(256);
  let seen = 0;
  for (let y = 0; y < height; y += 4) {
    for (let x = y % 7, p = (y * width + x) * 4; x < width; x += 7, p += 28, seen++) {
      const l = luma(data[p], data[p + 1], data[p + 2]);
      const white = paper ? Math.max(16, lightOf(paper.rgb, ((y / paper.cell) | 0) * paper.columns + ((x / paper.cell) | 0))) : 255;
      histogram[Math.min(255, (255 * l) / white) | 0]++;
    }
  }
  let level = 0;
  for (let below = 0; level < 255 && (below += histogram[level]) < seen * share; level++);
  return level / 255;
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
  if (paper.share > 0.3 && paper.brighter < 0.06) {
    const white = 1 - clamp(Math.max(3 * paper.grain, Math.min(0.1, paper.creases)), 0.055, 0.12);
    const black = Math.min(0.3, darkest(page, 0.004, paper) * 0.75);
    // Pencil, and print that came out pale, gets back some of the strength it has on paper. Pictures have theirs.
    const most = 1 + 0.6 * clamp((paper.share - 0.3) / 0.4, 0.2, 1);
    const depth = clamp(Math.log(0.42) / Math.log((clamp(paper.ink, black + 0.05, white - 0.05) - black) / (white - black)), 1.1, most);
    // No lamp tints white paper this much, so what goes beyond it is the paper's own colour.
    const high = Math.max(...paper.tint);
    const own = look === 'color' ? Math.max(0, 1 - 0.45 / Math.max(0.01, high - Math.min(...paper.tint))) : 0;
    evenLight(page, paper, curveOf(black, white, depth), paper.tint.map((t) => 1 - own + (own * t) / high));
    sharpen(page, 0.5);
  } else {
    // Mostly picture, like a book cover, or light on dark: there is no paper to turn white, so only widen its range a little.
    const curve = curveOf(Math.min(0.16, darkest(page, 0.005)), clamp(darkest(page, 0.995), 0.6, 0.98), 1, 256);
    const { data } = page;
    for (let p = 0; p < data.length; p += 4) {
      data[p] = curve[data[p]];
      data[p + 1] = curve[data[p + 1]];
      data[p + 2] = curve[data[p + 2]];
    }
  }
  if (look === 'gray') toGray(page);
}

/** The brightness that best parts dark from light (Otsu). */
function parting(gray: Uint8Array): number {
  const histogram = new Float64Array(256);
  let all = 0;
  let sum = 0;
  for (let i = 0; i < gray.length; i += 7, all++) {
    histogram[gray[i]]++;
    sum += gray[i];
  }
  let most = 0;
  let level = 128;
  for (let v = 0, below = 0, dark = 0; v < 255; v++) {
    below += histogram[v];
    dark += histogram[v] * v;
    if (!below || below === all) continue;
    const apart = below * (all - below) * (dark / below - (sum - dark) / (all - below)) ** 2;
    if (apart > most) [most, level] = [apart, v];
  }
  return level;
}

/** How far below the paper around it a pixel must lie to be ink, for every cell. Below 0 where a hard shadow or a fold ends. */
function leastDrop({ columns, rows, rgb, grains, grain: common }: Paper): Float32Array {
  const least = new Float32Array(columns * rows);
  for (let at = 0; at < least.length; at++) {
    const cx = at % columns;
    let low = 255;
    let high = 1;
    let grain = common * 1.6; // Print too small to tell from grain must not raise it.
    for (let y = Math.max(0, at - cx - columns); y <= Math.min((rows - 1) * columns, at - cx + columns); y += columns) {
      for (let x = Math.max(0, cx - 1); x <= Math.min(columns - 1, cx + 1); x++) {
        const l = lightOf(rgb, y + x);
        low = Math.min(low, l);
        high = Math.max(high, l);
        grain = Math.min(grain, grains[y + x]);
      }
    }
    // The light can't be evened out to the pixel at a hard edge, so there only strong ink counts.
    least[at] = low < high * 0.78 ? -1 : clamp(7 * grain, 0.1, 0.4);
  }
  return least;
}

/** Ink or paper for every pixel, judged by its surroundings. Rows are padded to whole bytes; 1 is white. */
export function inkOnly(page: Raster): Uint8Array {
  const paper = findPaper(page);
  // A coloured ground with dark print on it does as paper here. A cover or a blackboard with light print does not.
  const inked = paper.share > 0.3 && (paper.brighter < 0.06 || paper.darker > paper.brighter);
  if (inked) evenLight(page, paper, curveOf(0, 1, 1));
  const { data, width, height } = page;
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) gray[i] = luma(data[p], data[p + 1], data[p + 2]);
  const part = inked ? 0 : parting(gray);
  const least = leastDrop(paper);
  const columnOf = new Uint16Array(width).map((_, x) => x / paper.cell);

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
    const cells = Math.floor(y / paper.cell) * paper.columns;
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
      const v = gray[i];
      if (inked && v > 242) {
        bits[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
        continue;
      }
      const n = tall * (Math.min(width - 1, x + radius) - Math.max(0, x - radius) + 1);
      const mean = sum / n;
      const variance = Math.max(0, square / n - mean * mean);
      const spread = Math.sqrt(variance);
      let threshold: number;
      if (inked) {
        // How far the ink around here lies below the paper, whether faint or strong. The line runs a little above halfway.
        const drop = Math.max(1, 252 - mean);
        const line = 252 - 0.45 * (drop + variance / drop);
        // Where nothing but grain stirs, grain must not count as ink.
        const k = least[cells + columnOf[x]];
        const bare = k < 0 ? 0.78 + spread / 580 : 1 - k * clamp(1 - (spread - 40 * k) / 48, 0, 1);
        // Inside a solid area the surroundings are ink as well, so what is plainly dark always counts.
        threshold = Math.max(140, Math.min(line, mean * bare));
      } else {
        // Light on dark or dark on light: what stands out decides, and elsewhere the page as a whole does.
        threshold = Math.abs(v - mean) > Math.max(10, 0.4 * spread) ? mean : part;
      }
      if (v > threshold) bits[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return bits;
}
