import { useCallback, useMemo, useRef, useState } from 'react';
import { PDFDocument } from 'pdf-lib';
import { formatBytes } from '../lib/format';

type PickedFile = {
  id: string;
  file: File;
};

function isPdf(file: File): boolean {
  if (file.type === 'application/pdf') return true;
  return file.name.toLowerCase().endsWith('.pdf');
}

let nextId = 0;
const makeId = () => `f${++nextId}`;

export function PdfMerger() {
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const totalBytes = useMemo(
    () => files.reduce((sum, f) => sum + f.file.size, 0),
    [files],
  );

  const addFiles = useCallback((incoming: FileList | File[]) => {
    setError(null);
    const accepted: PickedFile[] = [];
    const rejected: string[] = [];
    for (const file of Array.from(incoming)) {
      if (isPdf(file)) {
        accepted.push({ id: makeId(), file });
      } else {
        rejected.push(file.name);
      }
    }
    if (accepted.length) {
      setFiles((prev) => [...prev, ...accepted]);
    }
    if (rejected.length) {
      setError(`Skipped non-PDF file${rejected.length > 1 ? 's' : ''}: ${rejected.join(', ')}`);
    }
  }, []);

  const onInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) addFiles(e.target.files);
    e.target.value = '';
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
  };

  const removeFile = (id: string) => {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const move = (index: number, delta: -1 | 1) => {
    setFiles((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = prev.slice();
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const clearAll = () => {
    setFiles([]);
    setError(null);
  };

  const merge = async () => {
    if (files.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const merged = await PDFDocument.create();
      for (const { file } of files) {
        const bytes = await file.arrayBuffer();
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const pages = await merged.copyPages(src, src.getPageIndices());
        for (const page of pages) merged.addPage(page);
      }
      const out = await merged.save();
      // pdf-lib returns Uint8Array; wrap a fresh ArrayBuffer slice for Blob typings.
      const blob = new Blob([out.slice().buffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'merged.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      console.error(err);
      setError(
        err instanceof Error
          ? `Merge failed: ${err.message}`
          : 'Merge failed: unknown error',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="tool-card">
      <h2>Merge PDFs</h2>
      <p>Pick two or more PDFs and combine them into one. All processing happens locally in your browser.</p>

      {error && <div className="error">{error}</div>}

      <div
        className={`dropzone${dragging ? ' drag' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          onChange={onInputChange}
          hidden
        />
        <div className="dropzone-title">
          <strong>Click to choose PDF files</strong> or drag &amp; drop them here
        </div>
        <div className="dropzone-hint">You can add more files at any time before merging.</div>
      </div>

      <div className="stats" aria-live="polite">
        <div className="stat">
          <span className="stat-label">PDFs to merge</span>
          <span className="stat-value">{files.length}</span>
        </div>
        <div className="stat">
          <span className="stat-label">Total size</span>
          <span className="stat-value">{formatBytes(totalBytes)}</span>
        </div>
      </div>

      {files.length > 0 && (
        <ol className="file-list">
          {files.map((f, i) => (
            <li key={f.id}>
              <span className="file-index">{i + 1}.</span>
              <span className="file-name" title={f.file.name}>
                {f.file.name}
              </span>
              <span className="file-size">{formatBytes(f.file.size)}</span>
              <span className="file-actions">
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => move(i, -1)}
                  disabled={i === 0 || busy}
                  aria-label="Move up"
                  title="Move up"
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => move(i, 1)}
                  disabled={i === files.length - 1 || busy}
                  aria-label="Move down"
                  title="Move down"
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => removeFile(f.id)}
                  disabled={busy}
                  aria-label="Remove"
                  title="Remove"
                >
                  ×
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}

      <div className="actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={merge}
          disabled={files.length < 2 || busy}
        >
          {busy ? 'Merging…' : `Merge ${files.length || ''} PDFs`.trim()}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={clearAll}
          disabled={!files.length || busy}
        >
          Clear
        </button>
      </div>
    </section>
  );
}
