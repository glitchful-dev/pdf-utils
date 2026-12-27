/** Parses "1-3, 8, 12-" into zero-based page indices. Throws a message for the person who typed it. */
export function parseRanges(text: string, count: number): number[] {
  const found = new Set<number>();
  for (const raw of text.split(/[,;]/)) {
    const part = raw.trim();
    if (!part) continue;
    const match = /^(\d+)?\s*([-–—])?\s*(\d+)?$/.exec(part);
    if (!match || (!match[1] && !match[3])) throw new Error(`“${part}” is not a page. Use numbers and ranges, like 1-3, 8.`);
    const from = match[1] ? Number(match[1]) : 1;
    const to = match[2] ? (match[3] ? Number(match[3]) : count) : from;
    if (!match[2] && match[3]) throw new Error(`Put a comma between pages, like 1, 3.`);
    const [low, high] = from <= to ? [from, to] : [to, from];
    if (low < 1 || high > count) throw new Error(count === 1 ? 'There is only page 1.' : `Use pages from 1 to ${count}.`);
    for (let page = low; page <= high; page++) found.add(page - 1);
  }
  return [...found].sort((a, b) => a - b);
}
