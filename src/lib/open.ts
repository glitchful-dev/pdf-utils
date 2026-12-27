import {
  EncryptedPDFError,
  ParseSpeeds,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNull,
  PDFPageLeaf,
  PDFPageTree,
  PDFRef,
} from '@cantoo/pdf-lib';
import { PdfError } from './errors';
import { resolveLengths } from './lengths';

export type PdfInput = { bytes: Uint8Array; password?: string };

export type PdfInfo = {
  pageCount: number;
  /** The file is encrypted, whether or not it needs a password to open. */
  encrypted: boolean;
  /** It can't be opened without a password. */
  locked: boolean;
};

const DAMAGED = 'The file is damaged. Download or export it again, then try the new copy.';

function hasPdfHeader(bytes: Uint8Array): boolean {
  // The header may be preceded by junk; readers accept it within the first 1024 bytes.
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  return head.includes('%PDF-');
}

const load = (bytes: Uint8Array, password?: string) =>
  PDFDocument.load(bytes, {
    password,
    parseSpeed: ParseSpeeds.Fastest,
    updateMetadata: false,
    preserveXFA: true,
  });

/**
 * Opens a PDF for editing. Encrypted files come back decrypted: with the given password, or with
 * the empty one for files that open freely but restrict printing or copying.
 */
export async function openPdf({ bytes: original, password }: PdfInput): Promise<PDFDocument & { wasEncrypted?: boolean }> {
  const bytes = resolveLengths(original);
  if (!hasPdfHeader(bytes)) {
    throw new PdfError('not-pdf', bytes.length ? 'This is not a PDF, whatever its name says.' : 'The file is empty.');
  }
  let doc: PDFDocument & { wasEncrypted?: boolean };
  try {
    doc = await load(bytes);
  } catch (error) {
    if (!(error instanceof EncryptedPDFError)) throw new PdfError('damaged', DAMAGED);
    try {
      doc = await load(bytes, password ?? '');
    } catch (inner) {
      const message = inner instanceof Error ? inner.message : '';
      if (message === 'NEEDS PASSWORD') throw new PdfError('locked', 'The file needs a password to open.');
      if (message === 'Password incorrect') {
        throw password
          ? new PdfError('wrong-password', 'That password doesn’t open this file. Check capitals and try again.')
          : new PdfError('locked', 'The file needs a password to open.');
      }
      throw new PdfError('damaged', DAMAGED);
    }
    doc.wasEncrypted = true;
  }
  checkPages(doc);
  return doc;
}

/**
 * pdf-lib reads what it can from a cut-off file, so missing pages would silently vanish from the
 * result. Walk the page tree and refuse files whose pages, or page contents, are not there.
 */
function checkPages(doc: PDFDocument) {
  const { context } = doc;
  const missing = (value: unknown) =>
    value instanceof PDFRef && (context.lookup(value) === undefined || context.lookup(value) === PDFNull);
  let count = 0;
  const seen = new Set<unknown>();
  const walk = (node: PDFPageTree) => {
    if (seen.has(node)) throw new Error('cycle in the page tree');
    seen.add(node);
    const kids = node.lookup(PDFName.of('Kids'), PDFArray);
    for (const kid of kids.asArray()) {
      const child = context.lookup(kid);
      if (child instanceof PDFPageTree) walk(child);
      else if (child instanceof PDFPageLeaf) {
        const contents = child.get(PDFName.of('Contents'));
        if (missing(contents)) throw new Error('page contents missing');
        const parts = context.lookup(contents);
        if (parts instanceof PDFArray && parts.asArray().some(missing)) throw new Error('page contents missing');
        child.lookup(PDFName.of('Annots'));
        count++;
      } else throw new Error('page missing');
    }
  };
  try {
    walk(doc.catalog.Pages());
    if (count > 0 && doc.getPageCount() !== count) throw new Error('page count mismatch');
    doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
  } catch {
    throw new PdfError('damaged', DAMAGED);
  }
  if (count === 0) throw new PdfError('no-pages', 'The PDF has no pages.');
}

/** What the app needs to know about a file before doing anything with it. Never throws for locked files. */
export async function inspectPdf(input: PdfInput): Promise<PdfInfo> {
  try {
    const doc = await openPdf(input);
    return { pageCount: doc.getPageCount(), encrypted: !!doc.wasEncrypted, locked: false };
  } catch (error) {
    if (error instanceof PdfError && error.code === 'locked') return { pageCount: 0, encrypted: true, locked: true };
    throw error;
  }
}
