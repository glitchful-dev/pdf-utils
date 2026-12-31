import type { Bend } from './bend';
import type { Look } from './clean';
import type { Quad } from './geometry';

/** A picture as taken, kept so that corners can be moved later. */
export type Photo = { bytes: ArrayBuffer; type: string; width: number; height: number };

/** A finished page. `bits` is one bit per pixel, compressed, see `ScanImage`. */
export type Sheet = { kind: 'jpeg' | 'png' | 'bits'; bytes: ArrayBuffer; width: number; height: number };

/**
 * What makes a sheet out of a photo. `turns` are quarter turns to the right. `set` says that a person put the corners
 * where they are. `bend` is how the page bends before it is turned, null for not at all; without it, that is found out.
 */
export type Finish = { quad: Quad; turns: number; look: Look; set?: boolean; bend?: Bend | null };

export type Finished = {
  sheet: Sheet;
  /** Small JPEG for the screen. */
  thumb: ArrayBuffer;
  /** The page as text recognition likes it, whatever its look. */
  legible?: ArrayBuffer;
  /** What was taken out of the page, to do the same when it gets another look or is turned. */
  bend: Bend | null;
};
