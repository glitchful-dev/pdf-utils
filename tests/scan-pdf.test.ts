import { PDFDocument } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { scansToPdf, type ScanPage } from '../src/lib/scan/pdf';
import type { Line } from '../src/lib/scan/text';
import { dump, fixture, read } from './helpers';

const blank = (width: number, height: number, lines?: Line[]): ScanPage => ({
  image: { width, height, bits: new Uint8Array(Math.ceil(width / 8) * height).fill(0xff) },
  text: lines && { width, lines },
});
const line = (y: number, ...words: string[]): Line => ({
  baseline: [{ x: 100, y }, { x: 900, y: y + 8 }],
  height: 40,
  words: words.map((text, i) => ({ text, x0: 100 + i * 200, x1: 280 + i * 200 })),
});
const options = { paper: 'auto', title: 'Smlouva' } as const;

describe('scans to PDF', () => {
  it('makes one sheet per page, in the size of the paper it was', async () => {
    const out = await PDFDocument.load(await scansToPdf([blank(1000, 1414), blank(1700, 2200), blank(1414, 1000), blank(300, 1500)], options));
    const sizes = out.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]);
    expect(sizes).toEqual([[595, 842], [612, 792], [842, 595], [168, 842]]);
    expect(out.getTitle()).toBe('Smlouva');
  });

  it('fits every page on the chosen paper, turned for wide ones', async () => {
    const out = await PDFDocument.load(await scansToPdf([blank(300, 1500), blank(1600, 900)], { ...options, paper: 'a4' }));
    expect(out.getPages().map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())])).toEqual([[595, 842], [842, 595]]);
  });

  it('carries the recognised text, in Czech too', async () => {
    const pages = [
      blank(1000, 1414, [line(200, 'Příliš', 'žluťoučký', 'kůň'), line(300, 'úpěl', 'ďábelské', 'ódy')]),
      blank(1000, 1414, [line(200, 'Total', '€', '1,250.00')]),
    ];
    const { text } = await read(await scansToPdf(pages, options));
    expect(text).toEqual([expect.stringMatching(/^Příliš žluťoučký kůň ?úpěl ďábelské ódy$/), 'Total € 1,250.00']);
  });

  it('lays each word over its picture', async () => {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const out = await scansToPdf([blank(1000, 1414, [line(707, 'one', 'two')])], options);
    const page = await (await getDocument({ data: out, verbosity: 0 }).promise).getPage(1);
    const items = (await page.getTextContent()).items.filter((i) => 'str' in i && i.str.trim());
    const all = items.map((i) => ('str' in i ? i : null)!);
    const scale = 595.28 / 1000;
    expect(all[0].transform[4]).toBeCloseTo(100 * scale, 0);
    expect(all[0].transform[5]).toBeCloseTo(841.9 * (1 - 707.9 / 1414), 0);
    const end = all.at(-1)!;
    expect(end.transform[4] + end.width).toBeCloseTo(480 * scale, 0);
  });

  it('leaves the font out when there is no text', async () => {
    expect(await dump(await scansToPdf([blank(80, 100, [])], options))).not.toContain('/FontDescriptor');
  });

  it('keeps photos as they are', async () => {
    const jpeg = fixture('phone.jpg');
    const out = await scansToPdf([{ image: { width: 60, height: 40, jpeg } }], options);
    expect((await dump(out)).match(/\/DCTDecode/g)).toHaveLength(1);
  });
});
