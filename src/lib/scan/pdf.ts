import { PDFDocument, PDFName, PDFString, type PDFContext, type PDFRef } from '@cantoo/pdf-lib';
import { layout } from '../images';
import type { Progress } from '../pdf';
import { snapRatio, type Point } from './geometry';
import type { Line, PageText } from './text';

/** A flattened page: an ordinary picture, or one bit per pixel (1 is white, rows padded to bytes), compressed by zlib. */
export type ScanImage = { width: number; height: number } & ({ jpeg: Uint8Array } | { png: Uint8Array } | { bits: Uint8Array });

export type ScanPage = { image: ScanImage; text?: PageText };
export type Paper = 'auto' | 'a4' | 'letter';
export type ScanPdfOptions = { paper: Paper; title: string };

const LETTER = 8.5 / 11;

/** Where the image goes on its sheet, in points. */
function place({ width, height }: ScanImage, paper: Paper) {
  const upright = snapRatio(Math.min(width, height) / Math.max(width, height));
  const pageSize = paper !== 'auto' ? paper : Math.abs(upright - LETTER) < 1e-6 ? 'letter' : 'image';
  return layout(width, height, { pageSize, margin: false });
}

const n = (value: number) => String(+value.toFixed(3));
const hex = (code: number) => code.toString(16).padStart(4, '0');

/**
 * The font of the invisible text: every letter is a blank half as wide as it is tall. What a letter means is
 * in its character map, so any language works without carrying a real font around. The blank has an outline
 * without any area, because Chrome's viewer skips a letter that has none when it stands alone, and "v Praze"
 * would become "Praze".
 */
const BLANK_FONT =
  'AAEAAAAJAIAAAwAQY21hcAAMAHMAAAEgAAAANGdseWYK1CX9AAABXAAAABhoZWFkYQpEyAAAAJwAAAA2aGhlYQXdAfYAAADUAAAAJGhtdHgB9AAAAAABGAAAAAZsb2NhAAwAAAAAAVQAAAAGbWF4cAAEAAUAAAD4AAAAIG5hbWUCsQ6SAAABdAAAAEJwb3N0AAMAAAAAAbgAAAAgAAEAAAABAAAH7dkzXw889QADA+gAAAAAAAAAAAAAAAAAAAAAAAAAAAH0A+gAAAADAAIAAAAAAAAAAQAAA+gAAAAAAfQAAAAAAfQAAQAAAAAAAAAAAAAAAAAAAAEAAQAAAAIAAwABAAAAAAACAAAAAAAAAAAAAAAAAAAAAAH0AAAAAAAAAAAAAgAAAAMAAAAUAAMAAQAAABQABAAgAAAABAAEAAEAAAAg//8AAAAg////4QABAAAAAAAAAAAADAAAAAEAAAAAAfQD6AACAAAxAQMB9PoD6P4MAAAAAwAqAAMAAQQJAAEACgAAAAMAAQQJAAIADgAKAAMAAQQJAAYACgAAAEIAbABhAG4AawBSAGUAZwB1AGwAYQByAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';

class InvisibleFont {
  readonly ref: PDFRef;
  private readonly codes = new Map<string, number>();

  constructor(private readonly context: PDFContext) {
    this.ref = context.nextRef();
  }

  encode(text: string): string {
    let out = '';
    for (const char of text) {
      let code = this.codes.get(char);
      if (!code) this.codes.set(char, (code = this.codes.size + 1));
      out += hex(code);
    }
    return `<${out}>`;
  }

  /** Writes the font, once every letter it needs is known. */
  finish() {
    if (!this.codes.size) return;
    const { context } = this;
    const file = Uint8Array.from(atob(BLANK_FONT), (c) => c.charCodeAt(0));
    const descriptor = context.register(
      context.obj({
        Type: 'FontDescriptor',
        FontName: 'Blank',
        FontFile2: context.register(context.flateStream(file, { Length1: file.length })),
        FontBBox: [0, 0, 500, 1000],
        Flags: 4,
        Ascent: 1000,
        Descent: 0,
        CapHeight: 1000,
        ItalicAngle: 0,
        StemV: 80,
      }),
    );
    // Every code draws glyph 1, the blank.
    const glyphs = new Uint8Array(2 * (this.codes.size + 1)).map((_, i) => i % 2);
    const base = context.obj({
      Type: 'Font',
      Subtype: 'CIDFontType2',
      BaseFont: 'Blank',
      FontDescriptor: descriptor,
      DW: 500,
      CIDToGIDMap: context.register(context.flateStream(glyphs)),
    });
    base.set(PDFName.of('CIDSystemInfo'), context.obj({ Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 }));
    context.assign(
      this.ref,
      context.obj({
        Type: 'Font',
        Subtype: 'Type0',
        BaseFont: 'Blank',
        Encoding: 'Identity-H',
        DescendantFonts: [context.register(base)],
        ToUnicode: context.register(context.flateStream(this.characterMap())),
      }),
    );
  }

  private characterMap(): string {
    const pairs = [...this.codes].map(([char, code]) => `<${hex(code)}> <${[...Array(char.length)].map((_, i) => hex(char.charCodeAt(i))).join('')}>`);
    const blocks: string[] = [];
    for (let i = 0; i < pairs.length; i += 100) {
      const block = pairs.slice(i, i + 100);
      blocks.push(`${block.length} beginbfchar\n${block.join('\n')}\nendbfchar`);
    }
    return [
      '/CIDInit /ProcSet findresource begin',
      '12 dict begin',
      'begincmap',
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
      '/CMapName /Blank-UCS def',
      '/CMapType 2 def',
      '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange',
      ...blocks,
      'endcmap',
      'CMapName currentdict /CMap defineresource pop',
      'end\nend',
    ].join('\n');
  }
}

/**
 * Text that can be selected and searched but not seen, laid over the picture of itself. Letters stay
 * level even where the baseline tilts a little: many readers break a slanted line into loose words.
 */
function textLayer(lines: Line[], font: InvisibleFont, toPoints: (p: Point) => Point, scale: number): string {
  const out = ['BT', '3 Tr'];
  for (const { words, baseline, height } of lines) {
    const [from, to] = baseline;
    const slope = to.x === from.x ? 0 : (to.y - from.y) / (to.x - from.x);
    const size = Math.max(1, height * scale);
    out.push(`/T ${n(size)} Tf`);
    const show = (text: string, width: number) => {
      const natural = [...text].length * 0.5 * size;
      out.push(`${n(Math.max(1, (100 * width * scale) / natural))} Tz ${font.encode(text)} Tj`);
    };
    words.forEach(({ text, x0, x1 }, i) => {
      if (!text) return;
      const at = toPoints({ x: x0, y: from.y + slope * ((x0 + x1) / 2 - from.x) });
      out.push(`1 0 0 1 ${n(at.x)} ${n(at.y)} Tm`);
      show(text, x1 - x0);
      // The space fills the gap exactly; readers tell words apart by where letters are.
      if (i < words.length - 1) show(' ', words[i + 1].x0 - x1);
    });
  }
  out.push('ET');
  return out.join('\n');
}

export async function scansToPdf(pages: ScanPage[], { paper, title }: ScanPdfOptions, onProgress?: Progress): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const { context } = doc;
  const font = new InvisibleFont(context);
  for (let i = 0; i < pages.length; i++) {
    onProgress?.(i, pages.length);
    const { image, text } = pages[i];
    const { page: size, x, y, w, h } = place(image, paper);
    const page = doc.addPage(size);

    let ref: PDFRef;
    if ('bits' in image) {
      const { width, height, bits } = image;
      const dict = { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 1, Filter: 'FlateDecode' };
      ref = context.register(context.stream(bits, dict));
    } else {
      const embedded = 'jpeg' in image ? await doc.embedJpg(image.jpeg) : await doc.embedPng(image.png);
      await embedded.embed();
      ref = embedded.ref;
    }
    page.node.setXObject(PDFName.of('Page'), ref);
    const content = [`q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(y)} cm /Page Do Q`];

    if (text?.lines.length) {
      page.node.setFontDictionary(PDFName.of('T'), font.ref);
      // Text that was read from the page the other way round is laid the way it was read, and turned with it.
      const turns = text.turns ?? 0;
      const [across, tall] = turns % 2 ? [h, w] : [w, h];
      const scale = across / text.width;
      const back = [[1, 0, 0, 1, x, y], [0, 1, -1, 0, x + w, y], [-1, 0, 0, -1, x + w, y + h], [0, -1, 1, 0, x, y + h]][turns];
      content.push(`q ${back.map(n).join(' ')} cm`, textLayer(text.lines, font, (p) => ({ x: p.x * scale, y: tall - p.y * scale }), scale), 'Q');
    }
    page.node.addContentStream(context.register(context.flateStream(content.join('\n'))));
  }
  font.finish();
  onProgress?.(pages.length, pages.length);
  return doc.save();
}
