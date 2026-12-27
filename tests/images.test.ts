import { PDFDocument } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { imagesToPdf, layout, orientationMatrix } from '../src/lib/images';
import { jpegOrientation, stripJpegMetadata } from '../src/lib/jpeg';
import { dump, fixture } from './helpers';

const noDecode = async (): Promise<Uint8Array> => {
  throw new Error('cannot decode');
};
const png = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
);
const latin1 = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);

describe('images to PDF', () => {
  it('reads the camera orientation and turns the page to match', async () => {
    const bytes = fixture('phone.jpg');
    expect(jpegOrientation(bytes)).toBe(6);
    const doc = await PDFDocument.load(await imagesToPdf([{ name: 'p', bytes }], { pageSize: 'image', margin: false }, noDecode));
    const { width, height } = doc.getPage(0).getSize();
    expect(width / height).toBeCloseTo(40 / 60);
  });

  it('leaves camera details and location out', async () => {
    const bytes = fixture('phone.jpg');
    expect(latin1(bytes)).toContain('SecretCamera');
    const clean = stripJpegMetadata(bytes);
    expect(latin1(clean)).not.toContain('SecretCamera');
    expect(jpegOrientation(clean)).toBe(1);
    expect([...clean.slice(-2)]).toEqual([0xff, 0xd9]);
    const out = await imagesToPdf([{ name: 'p', bytes }], { pageSize: 'a4', margin: true }, noDecode);
    expect(latin1(out)).not.toContain('SecretCamera');
  });

  it('drops a second image hidden after the first', () => {
    const bytes = fixture('phone.jpg');
    expect(stripJpegMetadata(new Uint8Array([...bytes, ...bytes]))).toEqual(stripJpegMetadata(bytes));
  });

  it('makes one page per image, in order, and asks the browser for other formats', async () => {
    const webp = new TextEncoder().encode('RIFF....WEBP');
    const out = await imagesToPdf(
      [{ name: 'a.png', bytes: png }, { name: 'b.jpg', bytes: fixture('phone.jpg') }, { name: 'c.webp', bytes: webp }],
      { pageSize: 'letter', margin: false },
      async () => png,
    );
    expect((await PDFDocument.load(out)).getPageCount()).toBe(3);
    expect((await dump(out)).match(/\/DCTDecode/g)).toHaveLength(1);
  });

  it('names the image it can’t read', async () => {
    const run = imagesToPdf([{ name: 'notes.heic', bytes: new Uint8Array(9) }], { pageSize: 'a4', margin: false }, noDecode);
    await expect(run).rejects.toMatchObject({ code: 'image', message: expect.stringContaining('notes.heic') });
  });

  it('fits images inside the margins and turns the page for wide ones', () => {
    const wide = layout(4000, 3000, { pageSize: 'a4', margin: true });
    expect(wide.page[0]).toBeGreaterThan(wide.page[1]);
    expect(wide.x).toBeGreaterThanOrEqual(36);
    expect(wide.y).toBeCloseTo(36);
    expect(wide.w / wide.h).toBeCloseTo(4 / 3);
  });

  it('keeps the image inside its box for every orientation', () => {
    for (let o = 1; o <= 8; o++) {
      const [a, b, c, d, e, f] = orientationMatrix(o, 10, 20, 30, 40);
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => `${a * u + c * v + e},${b * u + d * v + f}`);
      expect(corners.sort()).toEqual(['10,20', '10,60', '40,20', '40,60']);
    }
  });
});
