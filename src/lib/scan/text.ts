import type { Point } from './geometry';

/** The baseline is the line the letters stand on. */
export type Word = { text: string; x0: number; x1: number };
export type Line = { words: Word[]; baseline: [Point, Point]; height: number };

/** Text read from a picture of the page, in pixels of that picture. It may have been turned to the right for reading. */
export type PageText = { width: number; lines: Line[]; turns?: number };

type Box = { x0: number; y0: number; x1: number; y1: number };

/** The parts used here of what Tesseract returns. */
export type RawLine = {
  baseline: Box;
  bbox: Box;
  rowAttributes?: { rowHeight: number };
  words: { text: string; confidence: number; bbox: Box }[];
};

/** Below this, a "word" is more often a stain, a stamp or a line of a table. */
const SURE = 45;

/** Keeps the words that were read with some confidence, in lines from top to bottom. */
export function toPageText(raw: RawLine[], width: number): PageText {
  const lines: Line[] = [];
  for (const { words: all, baseline, bbox, rowAttributes } of raw) {
    const words = all
      .map(({ text, confidence, bbox: box }) => ({ text: text.trim(), confidence, x0: box.x0, x1: box.x1 }))
      .filter((word) => word.confidence >= SURE && word.x1 > word.x0 && word.text)
      .map(({ text, x0, x1 }) => ({ text, x0, x1 }));
    // Lone marks around the edges are specks, not text.
    if (!words.some((word) => /[\p{L}\p{N}]/u.test(word.text))) continue;
    lines.push({
      words,
      baseline: [
        { x: baseline.x0, y: baseline.y0 },
        { x: baseline.x1, y: baseline.y1 },
      ],
      height: rowAttributes?.rowHeight || bbox.y1 - bbox.y0,
    });
  }
  return { width, lines };
}

/** How sure the reading is: the average confidence of its words by length, or 0 with too little to go by. */
export function readingScore(raw: RawLine[]): number {
  let letters = 0;
  let sum = 0;
  for (const { words } of raw) {
    for (const { text, confidence } of words) {
      const n = (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
      if (n < 2) continue;
      letters += n;
      sum += n * confidence;
    }
  }
  return letters < 12 ? 0 : sum / letters;
}
