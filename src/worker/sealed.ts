/**
 * Starts a worker that lives under this page's content security policy, which forbids connections to
 * other sites (see vite.config.ts). A worker loaded straight from its URL would not: it takes its
 * policy from response headers, which GitHub Pages can't set. One made from a blob inherits ours.
 */
export function sealedWorker(url: string): Worker {
  const source = `import ${JSON.stringify(new URL(url, location.href).href)};`;
  const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const worker = new Worker(blobUrl, { type: 'module' });
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  return worker;
}
