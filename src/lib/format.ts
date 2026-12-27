export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** File name without its extension, for naming results after their source. */
export const baseName = (name: string) => name.replace(/\.[^.]+$/, '') || name;

/** "report 01-10.pdf", padded so that files sort in page order. */
export function partName(base: string, index: number, size: number, total: number): string {
  const width = String(total).length;
  const pad = (n: number) => String(n).padStart(width, '0');
  const first = index * size + 1;
  const last = Math.min((index + 1) * size, total);
  return `${base} ${first === last ? pad(first) : `${pad(first)}-${pad(last)}`}.pdf`;
}
