import { readFileSync } from 'node:fs';
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, type PDFPage } from '@cantoo/pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

/** A PDF whose pages say "<label> 1", "<label> 2"… `extra` adds links, bookmarks and so on. */
export async function makePdf(label: string, count: number, extra?: (doc: PDFDocument, pages: PDFPage[]) => void | Promise<void>) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = Array.from({ length: count }, (_, i) => {
    const page = doc.addPage([200, 300]);
    page.drawText(`${label} ${i + 1}`, { x: 20, y: 100, size: 14, font });
    return page;
  });
  await extra?.(doc, pages);
  return doc.save({ useObjectStreams: false });
}

export function link(doc: PDFDocument, from: PDFPage, dest: unknown) {
  const annot = doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], Dest: dest as never });
  from.node.addAnnot(doc.context.register(annot));
}

export function outline(doc: PDFDocument, items: { title: string; page: PDFPage; children?: { title: string; page: PDFPage }[] }[]) {
  const { context } = doc;
  const root = context.nextRef();
  const build = (list: typeof items, parent: typeof root) => {
    const refs = list.map(() => context.nextRef());
    list.forEach((item, i) => {
      const dict = context.obj({ Parent: parent, Dest: [item.page.ref, 'Fit'] });
      dict.set(PDFName.of('Title'), PDFHexString.fromText(item.title));
      if (i > 0) dict.set(PDFName.of('Prev'), refs[i - 1]);
      if (i < refs.length - 1) dict.set(PDFName.of('Next'), refs[i + 1]);
      if (item.children) {
        const [first, last] = build(item.children, refs[i]);
        dict.set(PDFName.of('First'), first);
        dict.set(PDFName.of('Last'), last);
        dict.set(PDFName.of('Count'), context.obj(item.children.length));
      }
      context.assign(refs[i], dict);
    });
    return [refs[0], refs[refs.length - 1]];
  };
  const [First, Last] = build(items, root);
  context.assign(root, context.obj({ Type: 'Outlines', First, Last, Count: items.length }));
  doc.catalog.set(PDFName.of('Outlines'), root);
}

export const pdfText = (text: string) => PDFString.of(text);

export type Read = {
  text: string[];
  rotation: number[];
  /** Bookmarks as "title > page", indented by depth. */
  bookmarks: string[];
  /** For each page, the page numbers its links lead to (null when it leads nowhere). */
  links: (number | null)[][];
  fields: Record<string, unknown>;
};

/** Reads a result back with pdf.js, a different library from the one that wrote it. */
export async function read(bytes: Uint8Array, password?: string): Promise<Read> {
  const task = getDocument({ data: bytes.slice(), password, verbosity: 0 });
  const pdf = await task.promise;
  const pageOf = async (dest: unknown): Promise<number | null> => {
    const explicit = typeof dest === 'string' ? await pdf.getDestination(dest) : (dest as unknown[] | null);
    if (!explicit?.[0]) return null;
    return (await pdf.getPageIndex(explicit[0] as never)) + 1;
  };
  const out: Read = { text: [], rotation: [], bookmarks: [], links: [], fields: {} };
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    out.text.push(content.items.map((item) => ('str' in item ? item.str : '')).join(''));
    out.rotation.push(page.rotate);
    const links: (number | null)[] = [];
    for (const annot of await page.getAnnotations()) {
      if (annot.subtype === 'Link') links.push(await pageOf(annot.dest));
    }
    out.links.push(links);
  }
  const walk = async (items: Awaited<ReturnType<typeof pdf.getOutline>>, depth: number) => {
    for (const item of items ?? []) {
      out.bookmarks.push(`${'  '.repeat(depth)}${item.title} > ${await pageOf(item.dest)}`);
      await walk(item.items as never, depth + 1);
    }
  };
  await walk(await pdf.getOutline(), 0);
  for (const [name, list] of ((await pdf.getFieldObjects()) as unknown as Map<string, unknown>) ?? []) {
    out.fields[name] = (list as { value?: unknown }[]).find((f) => f.value !== undefined)?.value;
  }
  await task.destroy();
  return out;
}

/** Every string and stream in the file, decoded, to check that something is really gone. */
export async function dump(bytes: Uint8Array): Promise<string> {
  const { decodePDFRawStream, PDFRawStream } = await import('@cantoo/pdf-lib');
  const doc = await PDFDocument.load(bytes);
  return doc.context
    .enumerateIndirectObjects()
    .map(([, object]) => {
      if (!(object instanceof PDFRawStream)) return object.toString();
      try {
        return object.dict.toString() + new TextDecoder('latin1').decode(decodePDFRawStream(object).decode());
      } catch {
        return object.dict.toString();
      }
    })
    .join('\n');
}
