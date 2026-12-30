/**
 * Unpacks numbers stored in half precision, which JavaScript can't read everywhere yet. The page finder's weights come
 * that way: half the download, and outlines that differ by a tenth of a percent.
 */
export function fromHalf(stored: Uint16Array): Float32Array<ArrayBuffer> {
  const bits = new Uint32Array(stored.length);
  for (let i = 0; i < stored.length; i++) {
    const h = stored[i];
    const sign = (h & 0x8000) << 16;
    const exponent = (h >> 10) & 31;
    let rest = h & 1023;
    if (exponent) {
      bits[i] = sign | ((exponent + 112) << 23) | (rest << 13);
    } else if (rest) {
      // Very small ones have no leading 1 of their own.
      let shift = 113;
      while (!(rest & 1024)) {
        rest <<= 1;
        shift--;
      }
      bits[i] = sign | (shift << 23) | ((rest & 1023) << 13);
    } else {
      bits[i] = sign;
    }
  }
  return new Float32Array(bits.buffer);
}
