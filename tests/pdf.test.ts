import { PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { inspectPdf } from '../src/lib/open';
import { addPassword, arrangePages, mergePdfs, removePassword, splitPages } from '../src/lib/pdf';
import { dump, fixture, link, makePdf, outline, pdfText, read } from './helpers';

const pages = (...indices: number[]) => indices.map((index) => ({ index, rotate: 0 }));
/** pdf-lib writes text as hex codes. */
const hex = (text: string) => Buffer.from(text).toString('hex').toUpperCase();

describe('opening files', () => {
  it('counts pages', async () => {
    expect(await inspectPdf({ bytes: await makePdf('A', 3) })).toEqual({ pageCount: 3, encrypted: false, locked: false });
  });

  it('refuses files that are not PDFs', async () => {
    await expect(inspectPdf({ bytes: new Uint8Array() })).rejects.toMatchObject({ code: 'not-pdf', message: 'The file is empty.' });
    await expect(inspectPdf({ bytes: new TextEncoder().encode('<html>404</html>') })).rejects.toMatchObject({ code: 'not-pdf' });
  });

  it('refuses cut-off files at any length instead of losing pages', async () => {
    const whole = await makePdf('A', 4);
    for (let part = 1; part < 20; part++) {
      const bytes = whole.slice(0, Math.floor((whole.length * part) / 20));
      const result = await inspectPdf({ bytes }).catch((error) => error);
      // Near the end only the index is gone and every page is still there.
      if (result.pageCount !== undefined) expect(result.pageCount, `${part * 5}%`).toBe(4);
      else expect(result, `${part * 5}%`).toMatchObject({ code: 'damaged' });
    }
  });

  it('refuses a file with a page missing', async () => {
    const bytes = await makePdf('A', 3, (doc, [, second]) => void doc.context.delete(second.ref));
    await expect(inspectPdf({ bytes })).rejects.toMatchObject({ code: 'damaged' });
  });

  it('opens a file whose cross-reference table is gone', async () => {
    const whole = await makePdf('A', 3);
    const at = Buffer.from(whole).lastIndexOf('xref\n0');
    const bytes = whole.slice(0, at);
    expect((await inspectPdf({ bytes })).pageCount).toBe(3);
  });

  it.each(['rc4-40', 'rc4-128', 'aes-128', 'aes-256'])('knows a %s file is locked and opens it with either password', async (name) => {
    const bytes = fixture(`${name}.pdf`);
    const user = name === 'aes-256' ? 'sécret' : 'secret';
    expect(await inspectPdf({ bytes })).toEqual({ pageCount: 0, encrypted: true, locked: true });
    await expect(inspectPdf({ bytes, password: 'nope' })).rejects.toMatchObject({ code: 'wrong-password' });
    for (const password of [user, 'owner']) {
      expect(await inspectPdf({ bytes, password })).toEqual({ pageCount: 3, encrypted: true, locked: false });
    }
  });

  it('opens restricted files that need no password', async () => {
    expect(await inspectPdf({ bytes: fixture('restricted.pdf') })).toEqual({ pageCount: 3, encrypted: true, locked: false });
  });
});

describe('merge', () => {
  it('joins files in order', async () => {
    const out = await mergePdfs([{ bytes: await makePdf('A', 2) }, { bytes: await makePdf('B', 1) }, { bytes: await makePdf('C', 2) }]);
    expect((await read(out)).text).toEqual(['A 1', 'A 2', 'B 1', 'C 1', 'C 2']);
  });

  it('includes encrypted files as readable pages', async () => {
    const out = await mergePdfs([
      { bytes: await makePdf('A', 1) },
      { bytes: fixture('aes-256.pdf'), password: 'sécret' },
      { bytes: fixture('restricted.pdf') },
    ]);
    const text = ['Locked page 1', 'Locked page 2', 'Locked page 3'];
    expect((await read(out)).text).toEqual(['A 1', ...text, ...text]);
  });

  it('stops on a locked file rather than writing blank pages', async () => {
    await expect(mergePdfs([{ bytes: await makePdf('A', 1) }, { bytes: fixture('aes-128.pdf') }])).rejects.toMatchObject({ code: 'locked' });
  });

  it('keeps links and bookmarks pointing at the right pages', async () => {
    const make = (label: string) =>
      makePdf(label, 3, (doc, [a, b, c]) => {
        link(doc, a, [c.ref, 'Fit']);
        link(doc, b, pdfText('start'));
        doc.catalog.set(PDFName.of('Names'), doc.context.obj({ Dests: { Names: [pdfText('start'), [a.ref, 'Fit']] } }));
        outline(doc, [{ title: `${label} intro`, page: a, children: [{ title: 'Detail', page: b }] }, { title: 'End', page: c }]);
      });
    const out = await read(await mergePdfs([{ bytes: await make('A') }, { bytes: await make('B') }]));
    expect(out.links).toEqual([[3], [1], [], [6], [4], []]);
    expect(out.bookmarks).toEqual(['A intro > 1', '  Detail > 2', 'End > 3', 'B intro > 4', '  Detail > 5', 'End > 6']);
  });

  it('does not copy linked pages twice', async () => {
    const bytes = await makePdf('A', 3, (doc, [a, b, c]) => {
      link(doc, a, [b.ref, 'Fit']);
      link(doc, a, [c.ref, 'Fit']);
    });
    const text = await dump(await mergePdfs([{ bytes }, { bytes: await makePdf('B', 1) }]));
    expect(text.match(/\/Type \/Page\b(?!s)/g)).toHaveLength(4);
  });

  it('keeps form fields apart when two files use the same names', async () => {
    const form = (value: string) =>
      makePdf(value, 1, (doc, [page]) => {
        const field = doc.getForm().createTextField('name');
        field.setText(value);
        field.addToPage(page);
      });
    const out = await read(await mergePdfs([{ bytes: await form('Ada') }, { bytes: await form('Grace') }]));
    expect(out.fields).toEqual({ name: 'Ada', name_2: 'Grace' });
  });

  it('keeps hidden layers hidden', async () => {
    const layered = await makePdf('A', 1, (doc) => {
      const layer = doc.context.register(doc.context.obj({ Type: 'OCG', Name: pdfText('Draft') }));
      doc.catalog.set(PDFName.of('OCProperties'), doc.context.obj({ OCGs: [layer], D: { OFF: [layer] } }));
    });
    const doc = await PDFDocument.load(await mergePdfs([{ bytes: layered }, { bytes: layered }]));
    const text = doc.catalog.lookup(PDFName.of('OCProperties'))!.toString();
    expect(text.match(/\/OFF \[ \d+ 0 R \d+ 0 R \]/)).toBeTruthy();
  });

  it('reports progress', async () => {
    const seen: string[] = [];
    const bytes = await makePdf('A', 1);
    await mergePdfs([{ bytes }, { bytes }], (done, total) => seen.push(`${done}/${total}`));
    expect(seen).toEqual(['0/2', '1/2', '2/2']);
  });
});

describe('arrange', () => {
  it('reorders and rotates in place, keeping bookmarks', async () => {
    const bytes = await makePdf('A', 3, (doc, [a, , c]) => {
      c.setRotation({ type: 'degrees', angle: 270 } as never);
      outline(doc, [{ title: 'First', page: a }]);
    });
    const out = await read(
      await arrangePages({ bytes }, [
        { index: 2, rotate: 180 },
        { index: 0, rotate: 90 },
        { index: 1, rotate: 0 },
      ]),
    );
    expect(out.text).toEqual(['A 3', 'A 1', 'A 2']);
    expect(out.rotation).toEqual([90, 90, 0]);
    expect(out.bookmarks).toEqual(['First > 2']);
  });

  it('keeps sizes that pages inherit from the page tree', async () => {
    const bytes = await makePdf('A', 2, (doc, list) => {
      doc.catalog.Pages().set(PDFName.of('MediaBox'), doc.context.obj([0, 0, 111, 222]));
      list.forEach((page) => page.node.delete(PDFName.of('MediaBox')));
    });
    for (const order of [pages(1, 0), pages(1)]) {
      const doc = await PDFDocument.load(await arrangePages({ bytes }, order));
      expect(doc.getPage(0).getSize()).toEqual({ width: 111, height: 222 });
    }
  });

  it('leaves nothing of a removed page in the file', async () => {
    const bytes = await makePdf('Page', 3, (doc, [a, b, c]) => {
      link(doc, a, [b.ref, 'Fit']);
      link(doc, a, [c.ref, 'Fit']);
      outline(doc, [{ title: 'Public', page: a }, { title: 'Confidential', page: b }, { title: 'Appendix', page: c }]);
      const form = doc.getForm();
      const secret = form.createTextField('person.salary');
      secret.setText('123456');
      secret.addToPage(b);
      const open = form.createTextField('person.name');
      open.setText('Ada');
      open.addToPage(a);
    });
    expect(await dump(bytes)).toContain(hex('Page 2'));
    const out = await arrangePages({ bytes }, pages(0, 2));
    const result = await read(out);
    expect(result.text).toEqual(['Page 1', 'Page 3']);
    expect(result.links[0]).toEqual([null, 2]);
    expect(result.bookmarks).toEqual(['Public > 1', 'Appendix > 2']);
    expect(result.fields).toMatchObject({ 'person.name': 'Ada' });
    const text = await dump(out);
    expect(text).toContain(hex('Page 1'));
    for (const gone of [hex('Page 2'), 'salary', hex('salary'), '123456', hex('123456'), 'Confidential']) expect(text).not.toContain(gone);
    expect(text.toUpperCase()).not.toContain(Buffer.from('Confidential', 'utf16le').swap16().toString('hex').toUpperCase());
  });

  it('refuses to save no pages', async () => {
    await expect(arrangePages({ bytes: await makePdf('A', 1) }, [])).rejects.toMatchObject({ code: 'no-pages' });
  });

  it('splits into parts, each with its own links', async () => {
    const bytes = await makePdf('A', 5, (doc, list) => {
      link(doc, list[0], [list[1].ref, 'Fit']);
      link(doc, list[2], [list[3].ref, 'Fit']);
      link(doc, list[3], [list[0].ref, 'Fit']);
    });
    const parts = await Promise.all((await splitPages({ bytes }, pages(0, 1, 2, 3, 4), 2)).map((p) => read(p)));
    expect(parts.map((p) => p.text)).toEqual([['A 1', 'A 2'], ['A 3', 'A 4'], ['A 5']]);
    expect(parts.map((p) => p.links)).toEqual([[[2], []], [[2], [null]], [[]]]);
  });
});

describe('passwords', () => {
  it('adds one that is needed to open the file', async () => {
    const out = await addPassword({ bytes: await makePdf('A', 2) }, 'pässword 1');
    expect(await inspectPdf({ bytes: out })).toMatchObject({ locked: true });
    await expect(read(out)).rejects.toThrow(/password/i);
    await expect(read(out, 'wrong')).rejects.toThrow(/password/i);
    expect((await read(out, 'pässword 1')).text).toEqual(['A 1', 'A 2']);
  });

  it('encrypts files that claim PDF/A', async () => {
    const xmp = '<x><pdfaid:part>2</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></x>';
    const bytes = await makePdf('A', 1, (doc) => {
      doc.catalog.set(PDFName.of('Metadata'), doc.context.register(doc.context.stream(xmp, { Type: 'Metadata', Subtype: 'XML' })));
    });
    expect((await read(await addPassword({ bytes }, 'x'), 'x')).text).toEqual(['A 1']);
  });

  it.each([['aes-256', 'sécret'], ['aes-128', 'secret'], ['rc4-128', 'secret'], ['rc4-40', 'secret'], ['restricted', undefined]])(
    'removes it from a %s file',
    async (name, password) => {
      const out = await removePassword({ bytes: fixture(`${name}.pdf`), password });
      expect(await inspectPdf({ bytes: out })).toEqual({ pageCount: 3, encrypted: false, locked: false });
      expect((await read(out)).text).toEqual(['Locked page 1', 'Locked page 2', 'Locked page 3']);
    },
  );
});
