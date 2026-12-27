import { degrees, PDFArray, PDFDocument, PDFName, PDFPageLeaf, PDFPageTree, PDFRef } from '@cantoo/pdf-lib';
import { copyPages, writeBookmarks } from './copy';
import { PdfError } from './errors';
import { openPdf, type PdfInput } from './open';

export type Progress = (done: number, total: number) => void;

/** One page of the result: which source page, and how far to turn it clockwise. */
export type PageEdit = { index: number; rotate: number };

const save = (doc: PDFDocument) => doc.save({ updateFieldAppearances: false, addDefaultPage: false });

export async function mergePdfs(inputs: PdfInput[], onProgress?: Progress): Promise<Uint8Array> {
  const merged = await PDFDocument.create();
  const bookmarks = [];
  for (let i = 0; i < inputs.length; i++) {
    onProgress?.(i, inputs.length);
    const src = await openPdf(inputs[i]);
    bookmarks.push(...copyPages(merged, src, src.getPageIndices()).bookmarks);
  }
  writeBookmarks(merged, bookmarks);
  onProgress?.(inputs.length, inputs.length);
  return save(merged);
}

/**
 * Writes the listed pages, in order. With every page still there the document is edited in place,
 * so tags and attachments survive too; otherwise the pages go to a fresh file, so that
 * nothing of a removed page is left behind.
 */
export async function arrangePages(input: PdfInput, pages: PageEdit[]): Promise<Uint8Array> {
  if (!pages.length) throw new PdfError('no-pages', 'Keep at least one page.');
  const src = await openPdf(input);
  const all = new Set(pages.map((p) => p.index)).size === src.getPageCount() && pages.length === src.getPageCount();
  if (!all) return extract(src, pages);

  pages.forEach(({ index, rotate }) => turn(src, index, rotate));
  if (pages.some((p, i) => p.index !== i)) reorder(src, pages.map((p) => p.index));
  return save(src);
}

/** Cuts the listed pages into files of `size` pages. */
export async function splitPages(
  input: PdfInput,
  pages: PageEdit[],
  size: number,
  onProgress?: Progress,
): Promise<Uint8Array[]> {
  const src = await openPdf(input);
  const parts: Uint8Array[] = [];
  const total = Math.ceil(pages.length / size);
  for (let i = 0; i < total; i++) {
    onProgress?.(i, total);
    parts.push(await extract(src, pages.slice(i * size, (i + 1) * size)));
  }
  onProgress?.(total, total);
  return parts;
}

async function extract(src: PDFDocument, pages: PageEdit[]): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  const title = src.getTitle();
  if (title) out.setTitle(title);
  const copied = copyPages(out, src, pages.map((p) => p.index));
  pages.forEach(({ rotate }, i) => turn(out, i, rotate));
  writeBookmarks(out, copied.bookmarks);
  return save(out);
}

function turn(doc: PDFDocument, index: number, by: number) {
  if (by % 360 === 0) return;
  const page = doc.getPage(index);
  page.setRotation(degrees((((page.getRotation().angle + by) % 360) + 360) % 360));
}

/** Replaces the page tree with a flat one in the new order. */
function reorder(doc: PDFDocument, order: number[]) {
  const { context, catalog } = doc;
  const pages = doc.getPages();
  const oldTree: PDFRef[] = [];
  catalog.Pages().traverse((node, ref) => {
    if (node instanceof PDFPageTree) oldTree.push(ref);
  });
  const root = catalog.get(PDFName.of('Pages'));
  if (root instanceof PDFRef) oldTree.push(root);

  for (const { node } of pages) {
    for (const entry of PDFPageLeaf.InheritableEntries) {
      const key = PDFName.of(entry);
      const value = node.getInheritableAttribute(key);
      if (!node.get(key) && value) node.set(key, value);
    }
  }
  const tree = PDFPageTree.withContext(context);
  const treeRef = context.register(tree);
  const kids = tree.lookup(PDFName.of('Kids'), PDFArray);
  for (const index of order) {
    kids.push(pages[index].ref);
    pages[index].node.setParent(treeRef);
  }
  tree.set(PDFName.of('Count'), context.obj(order.length));
  catalog.set(PDFName.of('Pages'), treeRef);
  oldTree.forEach((ref) => context.delete(ref));
}

/** Saves a copy that opens without a password. */
export async function removePassword(input: PdfInput): Promise<Uint8Array> {
  return save(await openPdf(input));
}

/** Saves a copy encrypted with AES-256. The password opens it with full rights. */
export async function addPassword(input: PdfInput, newPassword: string): Promise<Uint8Array> {
  if (!newPassword) throw new PdfError('unknown', 'Type a password first.');
  const doc = await openPdf(input);
  const options = { userPassword: newPassword, ownerPassword: newPassword };
  try {
    doc.encrypt(options);
  } catch {
    // PDF/A, an archive format, forbids encryption. The encrypted copy can't be PDF/A, so drop the claim.
    const metadata = doc.catalog.get(PDFName.of('Metadata'));
    doc.catalog.delete(PDFName.of('Metadata'));
    if (metadata instanceof PDFRef) doc.context.delete(metadata);
    doc.encrypt(options);
  }
  return save(doc);
}
