import { PDFDocument, PDFRawStream } from '@cantoo/pdf-lib';
import { expect, it } from 'vitest';
import { resolveLengths } from '../src/lib/lengths';
import { openPdf } from '../src/lib/open';

const file = (length: string, extra = '') =>
  new TextEncoder().encode(
    `%PDF-1.4\n1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type/Pages/Kids[3 0 R]/Count 1>>\nendobj\n` +
      `3 0 obj\n<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Contents 4 0 R>>\nendobj\n` +
      `4 0 obj\n<</Length ${length}>>\nstream\n0 0 5 5 re f\n\nendstream\nendobj\n${extra}trailer\n<</Root 1 0 R/Size 6>>\n%%EOF`,
  );
const contents = async (bytes: Uint8Array) => {
  const doc: PDFDocument = await openPdf({ bytes });
  const stream = doc.context.enumerateIndirectObjects().find(([, o]) => o instanceof PDFRawStream)![1] as PDFRawStream;
  return new TextDecoder().decode(stream.contents);
};

it('keeps the last byte of a stream whose length is in another object', async () => {
  expect(await contents(file('5 0 R', '5 0 obj\n13\nendobj\n'))).toBe('0 0 5 5 re f\n');
});

it('moves nothing, and leaves files alone that need no help', () => {
  const indirect = file('5 0 R', '5 0 obj\n13\nendobj\n');
  expect(resolveLengths(indirect)).toHaveLength(indirect.length);
  const direct = file('13');
  expect(resolveLengths(direct)).toBe(direct);
});

it('still opens files whose length object is wrong, missing or too long to fit', async () => {
  for (const extra of ['5 0 obj\n999\nendobj\n', '', '5 0 obj\n1234567\nendobj\n']) {
    expect(await contents(file('5 0 R', extra))).toContain('0 0 5 5 re f');
  }
});
