/*
 * A stream's /Length may point to another object ("/Length 12 0 R"). pdf-lib doesn't follow that: it
 * looks for the end of the stream instead, and takes a last byte that looks like a line break for
 * padding. The lost byte breaks checksums, and in an encrypted file it breaks the stream's last block.
 * So the number is written in place of the reference first, padded to the same width so that no
 * offset in the file changes. pdf-lib still checks it, and falls back to searching if it is wrong.
 */

const isSpace = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0;
const isDigit = (c: number) => c >= 0x30 && c <= 0x39;

const LENGTH = [...'/Length'].map((c) => c.charCodeAt(0));
const OBJ = [...'obj'].map((c) => c.charCodeAt(0));
const ENDOBJ = [...'endobj'].map((c) => c.charCodeAt(0));

const matches = (b: Uint8Array, at: number, word: number[]) => word.every((c, i) => b[at + i] === c);

/** Reads the number at or after `at`, past white space. */
function readNumber(b: Uint8Array, at: number): { value: number; start: number; end: number } | null {
  while (isSpace(b[at]) && at < b.length) at++;
  const start = at;
  let value = 0;
  while (isDigit(b[at]) && at - start < 12) value = value * 10 + b[at++] - 0x30;
  return at > start ? { value, start, end: at } : null;
}

/** Reads the number that ends just before `at`, past white space. */
function readNumberBefore(b: Uint8Array, at: number): { value: number; start: number } | null {
  while (at > 0 && isSpace(b[at - 1])) at--;
  const end = at;
  while (at > 0 && isDigit(b[at - 1]) && end - at < 12) at--;
  return at < end ? { value: readNumber(b, at)!.value, start: at } : null;
}

export function resolveLengths(bytes: Uint8Array): Uint8Array {
  const refs: { object: number; start: number; end: number }[] = [];
  const wanted = new Set<number>();
  for (let i = bytes.indexOf(0x2f); i >= 0; i = bytes.indexOf(0x2f, i + 1)) {
    if (!matches(bytes, i, LENGTH)) continue;
    const object = readNumber(bytes, i + LENGTH.length);
    const generation = object && readNumber(bytes, object.end);
    if (!object || !generation || generation.start === object.end) continue;
    let r = generation.end;
    while (isSpace(bytes[r])) r++;
    if (bytes[r] !== 0x52) continue; // R
    refs.push({ object: object.value, start: object.start, end: r + 1 });
    wanted.add(object.value);
  }
  if (!refs.length) return bytes;

  const lengths = new Map<number, number>();
  for (let i = bytes.indexOf(0x6f); i >= 0; i = bytes.indexOf(0x6f, i + 1)) {
    if (!matches(bytes, i, OBJ)) continue;
    const generation = readNumberBefore(bytes, i);
    const object = generation && readNumberBefore(bytes, generation.start);
    if (!object || !wanted.has(object.value)) continue;
    const length = readNumber(bytes, i + 3);
    if (!length) continue;
    let end = length.end;
    while (isSpace(bytes[end])) end++;
    if (matches(bytes, end, ENDOBJ)) lengths.set(object.value, length.value);
  }

  const out = bytes.slice();
  for (const { object, start, end } of refs) {
    const text = lengths.get(object)?.toString();
    if (text === undefined || text.length > end - start) continue;
    for (let i = start; i < end; i++) out[i] = i - start < text.length ? text.charCodeAt(i - start) : 0x20;
  }
  return out;
}
