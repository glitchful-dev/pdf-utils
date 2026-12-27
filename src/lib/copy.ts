import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFObject,
  PDFObjectCopier,
  PDFPage,
  PDFPageLeaf,
  PDFRef,
  PDFString,
} from '@cantoo/pdf-lib';

/*
 * Copies pages between documents. pdf-lib's own `copyPages` follows links from a copied page to the
 * page they point at, and brings that page along as a hidden object. So a page someone removed would
 * still be inside the file they send. It also breaks links, and drops bookmarks and form fields.
 * Here, only what the chosen pages use is copied, and links, bookmarks and fields keep working.
 */

const N = (name: string) => PDFName.of(name);

/** A bookmark read from a source document, with its target as [page, ...view]. */
type Bookmark = {
  title: PDFObject;
  open: boolean;
  style: [PDFName, PDFObject][];
  dest?: { page: PDFRef; view: PDFObject[] };
  children: Bookmark[];
};

export type Copied = { pages: PDFPage[]; bookmarks: Bookmark[] };

function text(object: PDFObject | undefined): string | undefined {
  if (object instanceof PDFString || object instanceof PDFHexString) return object.decodeText();
  if (object instanceof PDFName) return object.decodeText();
  return undefined;
}

/** Every named destination in the document, from both the old dictionary and the name tree. */
function namedDests(doc: PDFDocument): Map<string, PDFObject> {
  const found = new Map<string, PDFObject>();
  const { context, catalog } = doc;
  const old = context.lookup(catalog.get(N('Dests')));
  if (old instanceof PDFDict) for (const [key, value] of old.entries()) found.set(key.decodeText(), value);

  const names = context.lookup(catalog.get(N('Names')));
  const seen = new Set<PDFObject>();
  const walk = (value: PDFObject | undefined) => {
    const node = context.lookup(value);
    if (!(node instanceof PDFDict) || seen.has(node)) return;
    seen.add(node);
    const pairs = context.lookup(node.get(N('Names')));
    if (pairs instanceof PDFArray) {
      for (let i = 0; i + 1 < pairs.size(); i += 2) {
        const key = text(context.lookup(pairs.get(i)));
        if (key !== undefined) found.set(key, pairs.get(i + 1));
      }
    }
    const kids = context.lookup(node.get(N('Kids')));
    if (kids instanceof PDFArray) kids.asArray().forEach(walk);
  };
  if (names instanceof PDFDict) walk(names.get(N('Dests')));
  return found;
}

/** Turns any form of destination into an explicit [page, ...view] array. */
function explicitDest(doc: PDFDocument, names: Map<string, PDFObject>, value: PDFObject | undefined): PDFArray | undefined {
  let dest = doc.context.lookup(value);
  const name = text(dest);
  if (name !== undefined) dest = doc.context.lookup(names.get(name));
  if (dest instanceof PDFDict) dest = doc.context.lookup(dest.get(N('D')));
  return dest instanceof PDFArray && dest.size() > 0 ? dest : undefined;
}

/** The destination of a link or bookmark: its /Dest, or the /D of a GoTo action. */
function targetOf(doc: PDFDocument, names: Map<string, PDFObject>, dict: PDFDict): PDFArray | undefined {
  if (dict.has(N('Dest'))) return explicitDest(doc, names, dict.get(N('Dest')));
  const action = doc.context.lookup(dict.get(N('A')));
  if (action instanceof PDFDict && action.get(N('S')) === N('GoTo')) return explicitDest(doc, names, action.get(N('D')));
  return undefined;
}

function annotations(doc: PDFDocument, page: PDFPageLeaf): { ref: PDFObject; dict: PDFDict }[] {
  const annots = doc.context.lookup(page.get(N('Annots')));
  if (!(annots instanceof PDFArray)) return [];
  return annots.asArray().flatMap((ref) => {
    const dict = doc.context.lookup(ref);
    return dict instanceof PDFDict ? [{ ref, dict }] : [];
  });
}

function readBookmarks(doc: PDFDocument, names: Map<string, PDFObject>): Bookmark[] {
  const { context } = doc;
  const seen = new Set<PDFObject>();
  const level = (first: PDFObject | undefined): Bookmark[] => {
    const out: Bookmark[] = [];
    let item = context.lookup(first);
    while (item instanceof PDFDict && !seen.has(item)) {
      seen.add(item);
      const dest = targetOf(doc, names, item);
      const page = dest?.get(0);
      const count = context.lookup(item.get(N('Count')));
      out.push({
        title: context.lookup(item.get(N('Title'))) ?? PDFString.of(''),
        open: count instanceof PDFNumber && count.asNumber() > 0,
        style: (['C', 'F'] as const).flatMap((key) => {
          const value = context.lookup((item as PDFDict).get(N(key)));
          return value ? [[N(key), value] as [PDFName, PDFObject]] : [];
        }),
        dest: dest && page instanceof PDFRef ? { page, view: dest.asArray().slice(1) } : undefined,
        children: level(item.get(N('First'))),
      });
      item = context.lookup(item.get(N('Next')));
    }
    return out;
  };
  const root = context.lookup(doc.catalog.get(N('Outlines')));
  return root instanceof PDFDict ? level(root.get(N('First'))) : [];
}

/** Keeps bookmarks that lead to a copied page; a heading survives while something under it does. */
function translateBookmarks(items: Bookmark[], map: Map<PDFRef, PDFRef>, copy: (o: PDFObject) => PDFObject): Bookmark[] {
  return items.flatMap((item) => {
    const children = translateBookmarks(item.children, map, copy);
    const page = item.dest && map.get(item.dest.page);
    if (!page && !children.length) return [];
    return [
      {
        title: copy(item.title),
        open: item.open,
        style: item.style.map(([key, value]) => [key, copy(value)] as [PDFName, PDFObject]),
        dest: page ? { page, view: item.dest!.view.map(copy) } : children[0].dest,
        children,
      },
    ];
  });
}

/** Copies `indices` of `src` to the end of `dest`, in that order. `src` is left as it was. */
export function copyPages(dest: PDFDocument, src: PDFDocument, indices: number[]): Copied {
  const srcPages = src.getPages();
  const kept = new Set(indices);
  const names = namedDests(src);

  for (const index of kept) {
    for (const { dict } of annotations(src, srcPages[index].node)) {
      if (dict.get(N('Subtype')) !== N('Link')) continue;
      const target = targetOf(src, names, dict);
      if (!target) continue;
      dict.delete(N('A'));
      dict.set(N('Dest'), target);
    }
  }

  // Blank out what must not come along, so that references to it copy as null.
  const hidden = new Map<PDFRef, PDFObject>();
  const hide = (ref: PDFObject) => {
    if (!(ref instanceof PDFRef) || hidden.has(ref)) return;
    const object = src.context.lookup(ref);
    if (!object) return;
    hidden.set(ref, object);
    src.context.assign(ref, PDFNull);
  };
  const keptAnnots = new Set<PDFObject>();
  for (const index of kept) for (const { ref } of annotations(src, srcPages[index].node)) keptAnnots.add(ref);
  srcPages.forEach((page, index) => {
    if (kept.has(index)) return;
    for (const { ref } of annotations(src, page.node)) if (!keptAnnots.has(ref)) hide(ref);
    hide(page.ref);
  });
  const parentTree = src.context.lookup(src.catalog.get(N('StructTreeRoot')));
  if (parentTree) hide(src.catalog.get(N('StructTreeRoot'))!);

  try {
    const copier = PDFObjectCopier.for(src.context, dest.context);
    const map = new Map<PDFRef, PDFRef>();
    const pages = indices.map((index) => {
      const { ref } = srcPages[index];
      const newRef = copier.copy(ref);
      map.set(ref, newRef);
      const leaf = dest.context.lookup(newRef) as PDFPageLeaf;
      leaf.delete(N('StructParents'));
      return dest.addPage(PDFPage.of(leaf, newRef, dest));
    });
    for (const page of pages) {
      for (const { dict } of annotations(dest, page.node)) {
        const target = dest.context.lookup(dict.get(N('Dest')));
        if (target instanceof PDFArray && dest.context.lookup(target.get(0)) === PDFNull) dict.delete(N('Dest'));
      }
    }
    copyForm(dest, src, pages, copier);
    copyLayers(dest, src, copier);
    const bookmarks = translateBookmarks(readBookmarks(src, names), map, (o) => copier.copy(o));
    return { pages, bookmarks };
  } finally {
    for (const [ref, object] of hidden) src.context.assign(ref, object);
  }
}

/** Registers the form fields that came along with the pages, and removes those that lost all their boxes. */
function copyForm(dest: PDFDocument, src: PDFDocument, pages: PDFPage[], copier: PDFObjectCopier) {
  const { context } = dest;
  const srcForm = src.context.lookup(src.catalog.get(N('AcroForm')));
  if (!(srcForm instanceof PDFDict)) return;

  const roots = new Set<PDFRef>();
  for (const page of pages) {
    for (const { ref, dict } of annotations(dest, page.node)) {
      if (dict.get(N('Subtype')) !== N('Widget') || !(ref instanceof PDFRef)) continue;
      let top = ref;
      const seen = new Set<PDFRef>([ref]);
      for (;;) {
        const parent = (context.lookup(top) as PDFDict).get(N('Parent'));
        if (!(parent instanceof PDFRef) || seen.has(parent) || !(context.lookup(parent) instanceof PDFDict)) break;
        seen.add(parent);
        top = parent;
      }
      roots.add(top);
    }
  }
  if (!roots.size) return;

  const prune = (ref: PDFObject, seen: Set<PDFObject>): boolean => {
    const node = context.lookup(ref);
    if (!(node instanceof PDFDict) || seen.has(node)) return false;
    seen.add(node);
    const kids = context.lookup(node.get(N('Kids')));
    if (!(kids instanceof PDFArray)) return true;
    const alive = kids.asArray().filter((kid) => {
      const keep = prune(kid, seen);
      if (!keep && kid instanceof PDFRef) context.delete(kid);
      return keep;
    });
    node.set(N('Kids'), context.obj(alive));
    return alive.length > 0;
  };

  const existing = context.lookup(dest.catalog.get(N('AcroForm')));
  const form = existing instanceof PDFDict ? existing : context.obj({ Fields: [] });
  if (form !== existing) dest.catalog.set(N('AcroForm'), context.register(form));
  const fields = form.lookup(N('Fields'), PDFArray);

  // Two fields with one name are one field: typing in one would fill the other. Rename on a clash.
  const taken = new Set(fields.asArray().map((ref) => text(context.lookup(ref, PDFDict).get(N('T')))));
  for (const ref of roots) {
    prune(ref, new Set());
    const field = context.lookup(ref, PDFDict);
    const name = text(context.lookup(field.get(N('T'))));
    if (name !== undefined && taken.has(name)) {
      let n = 2;
      while (taken.has(`${name}_${n}`)) n++;
      field.set(N('T'), PDFHexString.fromText(`${name}_${n}`));
      taken.add(`${name}_${n}`);
    } else taken.add(name);
    fields.push(ref);
  }

  if (!form.has(N('DA')) && srcForm.has(N('DA'))) form.set(N('DA'), copier.copy(srcForm.get(N('DA'))!));
  if (src.context.lookup(srcForm.get(N('NeedAppearances'))) === PDFBool.True) form.set(N('NeedAppearances'), PDFBool.True);
  const resources = src.context.lookup(srcForm.get(N('DR')));
  if (resources instanceof PDFDict) {
    const copied = copier.copy(resources);
    const mine = context.lookup(form.get(N('DR')));
    if (!(mine instanceof PDFDict)) form.set(N('DR'), copied);
    else {
      for (const [kind, value] of copied.entries()) {
        const theirs = context.lookup(value);
        const ours = context.lookup(mine.get(kind));
        if (!ours) mine.set(kind, value);
        else if (ours instanceof PDFDict && theirs instanceof PDFDict) {
          for (const [key, entry] of theirs.entries()) if (!ours.has(key)) ours.set(key, entry);
        }
      }
    }
  }
}

/** Brings the layer settings along; without them, layers the author turned off would show. */
function copyLayers(dest: PDFDocument, src: PDFDocument, copier: PDFObjectCopier) {
  const { context } = dest;
  const theirs = src.context.lookup(src.catalog.get(N('OCProperties')));
  if (!(theirs instanceof PDFDict)) return;
  const copied = copier.copy(theirs);
  const ours = context.lookup(dest.catalog.get(N('OCProperties')));
  if (!(ours instanceof PDFDict)) {
    dest.catalog.set(N('OCProperties'), copied);
    return;
  }
  const append = (to: PDFDict, from: PDFDict, key: string) => {
    const more = context.lookup(from.get(N(key)));
    if (!(more instanceof PDFArray)) return;
    const mine = context.lookup(to.get(N(key)));
    to.set(N(key), context.obj([...(mine instanceof PDFArray ? mine.asArray() : []), ...more.asArray()]));
  };
  append(ours, copied, 'OCGs');
  const to = context.lookup(ours.get(N('D')));
  const from = context.lookup(copied.get(N('D')));
  if (to instanceof PDFDict && from instanceof PDFDict) {
    for (const key of ['ON', 'OFF', 'Order', 'Locked', 'AS', 'RBGroups']) append(to, from, key);
  }
}

/** Writes the collected bookmarks as the document's outline. */
export function writeBookmarks(doc: PDFDocument, bookmarks: Bookmark[]) {
  if (!bookmarks.length) return;
  const { context } = doc;
  /** Returns how many entries show below `parent` when it is open. */
  const level = (items: Bookmark[], parent: PDFDict, parentRef: PDFRef): number => {
    const refs = items.map(() => context.nextRef());
    let visible = items.length;
    items.forEach((item, i) => {
      const dict = context.obj({ Parent: parentRef }) as PDFDict;
      dict.set(N('Title'), item.title);
      for (const [key, value] of item.style) dict.set(key, value);
      if (item.dest) dict.set(N('Dest'), context.obj([item.dest.page, ...item.dest.view]));
      if (i > 0) dict.set(N('Prev'), refs[i - 1]);
      if (i < refs.length - 1) dict.set(N('Next'), refs[i + 1]);
      if (item.children.length) {
        const below = level(item.children, dict, refs[i]);
        dict.set(N('Count'), PDFNumber.of(item.open ? below : -below));
        if (item.open) visible += below;
      }
      context.assign(refs[i], dict);
    });
    parent.set(N('First'), refs[0]);
    parent.set(N('Last'), refs[refs.length - 1]);
    return visible;
  };
  const root = context.obj({ Type: 'Outlines' }) as PDFDict;
  const rootRef = context.register(root);
  root.set(N('Count'), PDFNumber.of(level(bookmarks, root, rootRef)));
  doc.catalog.set(N('Outlines'), rootRef);
}
