import type { Raster } from './flatten';
import type { Quad } from './geometry';

export type Found = { quad: Quad; score: number };

/** Finds the outline of a page in a picture. `careful` takes longer, for a photo rather than a live frame. */
export async function findPage(_picture: Raster, _careful: boolean): Promise<Found | null> {
  return null;
}
