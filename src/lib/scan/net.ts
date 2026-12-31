/** Smooth fields over a page, each kept as a net of points with a value: columns × rows of them, row by row. */

/**
 * Something a field should do: the sum of its values at these places, times these factors, is `value`, give or take
 * `give`. Wishes that don't fit in with the others count less and less, except for `firm` ones.
 */
export type Wish = { x: number[]; y: number[]; times: number[]; value: number; give: number; firm?: boolean };

/** What a field is made of: `loose` says how freely it bends from point to point along x and along y, `pull` how far it may stray from zero. */
export type Cloth = { columns: number; rows: number; loose: [number, number]; pull: number };

export const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

/** The four points around a place, which goes from 0 to 1 each way, and how much each of them counts there. */
function around(columns: number, rows: number, x: number, y: number) {
  const gx = clamp(x, 0, 1) * (columns - 1);
  const gy = clamp(y, 0, 1) * (rows - 1);
  const i = Math.min(columns - 2, Math.floor(gx));
  const j = Math.min(rows - 2, Math.floor(gy));
  const [fx, fy] = [gx - i, gy - j];
  const p = j * columns + i;
  return { points: [p, p + 1, p + columns, p + columns + 1], shares: [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy] };
}

export function valueAt(net: ArrayLike<number>, columns: number, rows: number, x: number, y: number): number {
  const { points, shares } = around(columns, rows, x, y);
  return points.reduce((sum, p, i) => sum + net[p] * shares[i], 0);
}

/** Rows become columns and the other way round. */
export function flip<T extends Float32Array | Float64Array>(net: T, columns: number, rows: number): T {
  const to = net.slice() as T;
  for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) to[i * rows + j] = net[j * columns + i];
  return to;
}

/** The smoothest field that does what is wished for, by least squares. */
export function settle(wishes: Wish[], { columns, rows, loose, pull }: Cloth, rounds: number) {
  const count = columns * rows;
  const band = 2 * columns + 3; // Points farther apart than this have nothing to do with each other.
  const net = new Float64Array(count);
  const terms = wishes.map(({ x, y, times }) => {
    const all = x.map((_, k) => around(columns, rows, x[k], y[k]));
    return { points: all.flatMap((a) => a.points), parts: all.flatMap((a, k) => a.shares.map((share) => share * times[k])) };
  });
  const miss = new Float64Array(wishes.length);
  for (let round = 0; round < rounds; round++) {
    const a = new Float64Array(count * band);
    const b = new Float64Array(count);
    const add = (points: number[], parts: number[], value: number, weight: number) => {
      for (let i = 0; i < points.length; i++) {
        b[points[i]] += weight * parts[i] * value;
        for (let j = 0; j < points.length; j++) if (points[j] >= points[i]) a[points[i] * band + points[j] - points[i]] += weight * parts[i] * parts[j];
      }
    };
    wishes.forEach(({ value, give, firm }, w) => {
      const doubt = firm ? 1 : 1 + (miss[w] / (2 * give)) ** 2;
      add(terms[w].points, terms[w].parts, value, 1 / (give * doubt) ** 2);
    });
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const p = j * columns + i;
        a[p * band] += 1 / pull ** 2;
        if (i > 0 && i < columns - 1) add([p - 1, p, p + 1], [1, -2, 1], 0, 1 / loose[0] ** 2);
        if (j > 0 && j < rows - 1) add([p - columns, p, p + columns], [1, -2, 1], 0, 1 / loose[1] ** 2);
      }
    }
    // Cholesky's way to solve it, inside the band.
    for (let i = 0; i < count; i++) {
      const root = Math.sqrt(a[i * band]);
      const reach = Math.min(band, count - i);
      for (let j = 0; j < reach; j++) a[i * band + j] /= root;
      b[i] /= root;
      for (let k = 1; k < reach; k++) {
        const f = a[i * band + k];
        if (!f) continue;
        for (let j = k; j < reach; j++) a[(i + k) * band + j - k] -= f * a[i * band + j];
        b[i + k] -= f * b[i];
      }
    }
    for (let i = count - 1; i >= 0; i--) {
      let sum = b[i];
      for (let k = 1; k < Math.min(band, count - i); k++) sum -= a[i * band + k] * net[i + k];
      net[i] = sum / a[i * band];
    }
    wishes.forEach(({ value }, w) => (miss[w] = terms[w].points.reduce((sum, p, i) => sum + terms[w].parts[i] * net[p], 0) - value));
  }
  return { net, miss };
}
