/** Reads JPEG structure just enough to place photos upright and to leave private details out. */

type Segment = { marker: number; start: number; end: number };

/** Header segments and scans in order, stopping at the end of the first image. */
function* segments(b: Uint8Array): Generator<Segment> {
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd9) {
      yield { marker, start: i, end: i + 2 };
      return;
    }
    let end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
    if (marker === 0xda) {
      // Compressed data follows; 0xFF there is always followed by 0x00 or a restart marker.
      while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && (b[end + 1] < 0xd0 || b[end + 1] > 0xd7))) end++;
      if (end + 1 >= b.length) end = b.length;
    }
    yield { marker, start: i, end: Math.min(end, b.length) };
    i = end;
  }
  if (i + 2 <= b.length && b[i] === 0xff && b[i + 1] === 0xd9) yield { marker: 0xd9, start: i, end: i + 2 };
}

const startsWith = (b: Uint8Array, at: number, text: string) =>
  [...text].every((char, i) => b[at + i] === char.charCodeAt(0));

export const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8;
export const isPng = (b: Uint8Array) => b[0] === 0x89 && startsWith(b, 1, 'PNG');

/** EXIF orientation, 1 to 8. 1 means upright. */
export function jpegOrientation(b: Uint8Array): number {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (const { marker, start, end } of segments(b)) {
    if (marker === 0xda) break;
    if (marker !== 0xe1 || !startsWith(b, start + 4, 'Exif\0\0')) continue;
    const tiff = start + 10;
    if (tiff + 8 > end) return 1;
    const little = b[tiff] === 0x49;
    const dir = tiff + view.getUint32(tiff + 4, little);
    if (dir + 2 > end) return 1;
    const count = view.getUint16(dir, little);
    for (let n = 0; n < count; n++) {
      const entry = dir + 2 + n * 12;
      if (entry + 12 > end) return 1;
      if (view.getUint16(entry, little) === 0x0112) {
        const value = view.getUint16(entry + 8, little);
        return value >= 1 && value <= 8 ? value : 1;
      }
    }
  }
  return 1;
}

/**
 * Drops EXIF (location, camera, time), XMP, IPTC, comments and any second image after the first.
 * Colour profiles stay, and the picture itself is not recompressed.
 */
export function stripJpegMetadata(b: Uint8Array): Uint8Array {
  const parts = [b.subarray(0, 2)];
  let ended = false;
  for (const { marker, start, end } of segments(b)) {
    const isPrivate =
      marker === 0xe1 || marker === 0xed || marker === 0xfe || (marker === 0xe2 && startsWith(b, start + 4, 'MPF\0'));
    if (!isPrivate) parts.push(b.subarray(start, end));
    if (marker === 0xd9) ended = true;
  }
  if (!ended) parts.push(new Uint8Array([0xff, 0xd9]));
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
