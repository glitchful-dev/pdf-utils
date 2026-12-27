import type { Look } from './clean';
import type { Quad } from './geometry';

/** A picture as taken, kept so that corners can be moved later. */
export type Photo = { bytes: ArrayBuffer; type: string; width: number; height: number };

/** A finished page. `bits` is one bit per pixel, compressed, see `ScanImage`. */
export type Sheet = { kind: 'jpeg' | 'png' | 'bits'; bytes: ArrayBuffer; width: number; height: number };

/** What makes a sheet out of a photo. `turns` are quarter turns to the right. */
export type Finish = { quad: Quad; turns: number; look: Look };

export type Finished = {
  sheet: Sheet;
  /** Small JPEG for the screen. */
  thumb: ArrayBuffer;
  /** The page as text recognition likes it, whatever its look. */
  legible?: ArrayBuffer;
};
