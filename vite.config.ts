import { createReadStream, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * The promise that files never leave the browser, enforced by the browser: the page may load its
 * own code and talk to its own origin, and nothing else. Workers inherit it (src/worker/sealed.ts).
 */
const policy = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

const contentSecurityPolicy = (): Plugin => ({
  name: 'content-security-policy',
  // Only in builds: the dev server needs inline scripts and a socket.
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
  ],
});

const require = createRequire(import.meta.url);
const folderOf = (name: string) => dirname(require.resolve(`${name}/package.json`));
/** For packages that hide their package.json. */
const folderAround = (name: string) => dirname(dirname(require.resolve(name)));

/** Serves files of installed packages from this site, under `at`, for code that asks for them when it needs them. */
const staticFiles = (at: string, list: () => Record<string, string>): Plugin => ({
  name: `static-files:${at}`,
  configureServer(server) {
    const files = list();
    server.middlewares.use(`/${at}`, (req, res, next) => {
      const file = files[decodeURIComponent((req.url ?? '').split('?')[0]).slice(1)];
      if (!file) return next();
      if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
      if (file.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript');
      createReadStream(file).pipe(res);
    });
  },
  generateBundle() {
    for (const [name, file] of Object.entries(list())) this.emitFile({ type: 'asset', fileName: `${at}/${name}`, source: readFileSync(file) });
  },
});

/** Fonts, character maps and image decoders that pdf.js asks for when a page needs them. */
const pdfjsAssets = () =>
  staticFiles('pdfjs', () => {
    const root = folderOf('pdfjs-dist');
    const names = ['cmaps', 'standard_fonts', 'wasm', 'iccs'].flatMap((folder) => readdirSync(join(root, folder)).map((name) => `${folder}/${name}`));
    // quickjs runs scripts inside PDFs; previews don't.
    return Object.fromEntries(names.filter((name) => !name.includes('/quickjs')).map((name) => [name, join(root, name)]));
  });

/** Licences of what finds pages and of what draws the code for phones, which end up in bundles without them. */
const licences = () =>
  staticFiles('licenses', () => ({ 'scanic.txt': join(folderAround('scanic'), 'LICENSE'), 'uqr.txt': join(folderAround('uqr'), 'LICENSE') }));

/** Text recognition: its worker, one engine per kind of processor, and the languages. */
const ocrAssets = () =>
  staticFiles('ocr', () => {
    const engines = readdirSync(folderOf('tesseract.js-core')).filter((name) => name.endsWith('-lstm.wasm.js'));
    return {
      'worker.min.js': join(folderOf('tesseract.js'), 'dist/worker.min.js'),
      'worker.min.js.LICENSE.txt': join(folderOf('tesseract.js'), 'dist/worker.min.js.LICENSE.txt'),
      'LICENSE': join(folderOf('tesseract.js-core'), 'LICENSE'),
      ...Object.fromEntries(engines.map((name) => [name, join(folderOf('tesseract.js-core'), name)])),
      ...Object.fromEntries(
        ['ces', 'eng'].map((code) => [`${code}.traineddata.gz`, join(folderOf(`@tesseract.js-data/${code}`), `4.0.0_best_int/${code}.traineddata.gz`)]),
      ),
    };
  });

export default defineConfig({
  plugins: [react(), contentSecurityPolicy(), pdfjsAssets(), ocrAssets(), licences()],
  base: '/',
  worker: { format: 'es' },
});
