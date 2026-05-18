import { PdfMerger } from './tools/PdfMerger';

export function App() {
  return (
    <div className="app">
      <header>
        <h1>PDF Utils</h1>
        <p>Free, browser-only PDF tools. Your files never leave your device.</p>
      </header>
      <main>
        <PdfMerger />
      </main>
      <footer>
        <p>
          Open source on{' '}
          <a
            href="https://github.com/glitchful-dev/pdf-utils"
            target="_blank"
            rel="noreferrer"
          >
            GitHub
          </a>
          .
        </p>
      </footer>
    </div>
  );
}
