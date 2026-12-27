import { Alert, Button, clearToasts, ProgressBar } from '@glitchful-dev/ds-ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatBytes } from '../lib/format';
import { runJob } from '../worker/client';
import type { Job } from '../worker/pdf.worker';
import { download } from './download';

type State =
  | { status: 'idle' }
  | { status: 'busy'; label: string; progress?: { done: number; total: number } }
  | { status: 'saved'; name: string; note: string }
  | { status: 'failed'; title: string; message: string };

type Request = { job: Job; label: string; failed: string; name: string; note?: string; type?: string };

/** Runs a job that ends in a download, and holds what to show about it. */
export function useJob() {
  const [state, setState] = useState<State>({ status: 'idle' });
  const controller = useRef<AbortController | null>(null);

  const cancel = useCallback(() => controller.current?.abort(), []);
  const reset = useCallback(() => setState((s) => (s.status === 'busy' || s.status === 'idle' ? s : { status: 'idle' })), []);
  useEffect(() => cancel, [cancel]);

  /** Resolves to whether the file was saved. */
  const run = useCallback(async ({ job, label, failed, name, note, type }: Request): Promise<boolean> => {
    controller.current?.abort();
    const mine = new AbortController();
    controller.current = mine;
    clearToasts(); // On a phone they would cover the result.
    setState({ status: 'busy', label });
    try {
      const bytes = (await runJob(job, {
        signal: mine.signal,
        onProgress: (done, total) => {
          if (total > 1) setState({ status: 'busy', label, progress: { done, total } });
        },
      })) as Uint8Array;
      download(bytes, name, type);
      setState({ status: 'saved', name, note: [formatBytes(bytes.length), note].filter(Boolean).join('. ') });
      return true;
    } catch (error) {
      if (mine.signal.aborted) {
        if (controller.current === mine) setState({ status: 'idle' });
        return false;
      }
      setState({ status: 'failed', title: failed, message: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }, []);

  return { state, busy: state.status === 'busy', run, cancel, reset };
}

export function JobStatus({ job }: { job: ReturnType<typeof useJob> }) {
  const { state, cancel, reset } = job;
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
  }, [state.status]);
  switch (state.status) {
    case 'idle':
      return null;
    case 'busy':
      return (
        <div className="job" ref={box}>
          <div className="job__bar">
            <span role="status">{state.label}</span>
            <ProgressBar label={state.label} value={state.progress?.done} max={state.progress?.total} />
          </div>
          <Button size="sm" onClick={cancel}>
            Cancel
          </Button>
        </div>
      );
    case 'saved':
      return (
        <Alert ref={box} tone="success" title={`Saved ${state.name}`} onDismiss={reset}>
          {state.note}
        </Alert>
      );
    case 'failed':
      return (
        <Alert ref={box} tone="danger" title={state.title} onDismiss={reset}>
          {state.message}
        </Alert>
      );
  }
}
