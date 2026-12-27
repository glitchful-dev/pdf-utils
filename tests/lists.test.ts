import { describe, expect, it } from 'vitest';
import { baseName, partName } from '../src/lib/format';
import { movePagesTo, nudgePages, removePages, rotatePages } from '../src/lib/pages';
import { parseRanges } from '../src/lib/ranges';

const list = (...ids: number[]) => ids.map((id) => ({ id, rotate: 0 }));
const ids = (pages: { id: number }[]) => pages.map((p) => p.id).join('');

describe('page ranges', () => {
  it('reads numbers, ranges and open ends', () => {
    expect(parseRanges('1-3, 8', 10)).toEqual([0, 1, 2, 7]);
    expect(parseRanges('9-, -2 , 5–4', 10)).toEqual([0, 1, 3, 4, 8, 9]);
    expect(parseRanges(' , ', 10)).toEqual([]);
  });

  it('says what is wrong', () => {
    expect(() => parseRanges('1-30', 10)).toThrow('Use pages from 1 to 10.');
    expect(() => parseRanges('0', 10)).toThrow('Use pages from 1 to 10.');
    expect(() => parseRanges('two', 10)).toThrow('not a page');
    expect(() => parseRanges('1 3', 10)).toThrow('comma');
    expect(() => parseRanges('-', 10)).toThrow('not a page');
  });
});

describe('page list', () => {
  it('nudges a selection as a block and stops at the edge', () => {
    expect(ids(nudgePages(list(1, 2, 3, 4), new Set([2, 3]), 1))).toBe('1423');
    expect(ids(nudgePages(list(1, 2, 3, 4), new Set([2, 3]), -1))).toBe('2314');
    expect(ids(nudgePages(list(1, 2, 3, 4), new Set([1, 3]), -1))).toBe('1324');
  });

  it('moves a selection to a place in the current order', () => {
    expect(ids(movePagesTo(list(1, 2, 3, 4), new Set([1, 2]), 4))).toBe('3412');
    expect(ids(movePagesTo(list(1, 2, 3, 4), new Set([4]), 0))).toBe('4123');
    expect(ids(movePagesTo(list(1, 2, 3, 4), new Set([1, 4]), 2))).toBe('2143');
  });

  it('rotates and removes', () => {
    expect(rotatePages(list(1, 2), new Set([2]), -90)[1].rotate).toBe(270);
    expect(ids(removePages(list(1, 2, 3), new Set([2])))).toBe('13');
  });
});

describe('names', () => {
  it('pads parts so they sort in order', () => {
    expect(partName('report', 0, 10, 120)).toBe('report 001-010.pdf');
    expect(partName('report', 11, 10, 111)).toBe('report 111.pdf');
    expect(baseName('a.b.pdf')).toBe('a.b');
    expect(baseName('.pdf')).toBe('.pdf');
  });
});
