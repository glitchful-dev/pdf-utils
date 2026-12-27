import { Alert, Button, ProgressBar } from '@glitchful-dev/ds-ui';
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

  const run = useCallback(async ({ job, label, failed, name, note, type }: Request) => {
    controller.current?.abort();
    const mine = new AbortController();
    controller.current = mine;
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
    } catch (error) {
      if (mine.signal.aborted) {
        if (controller.current === mine) setState({ status: 'idle' });
        return;
      }
      setState({ status: 'failed', title: failed, message: error instanceof Error ? error.message : String(error) });
    }
  }, []);

  return { state, busy: state.status === 'busy', run, cancel, reset };
}

export function JobStatus({ job }: { job: ReturnType<typeof useJob> }) {
  const { state, cancel, reset } = job;
  switch (state.status) {
    case 'idle':
      return null;
    case 'busy':
      return (
        <div className="job">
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
        <Alert tone="success" title={`Saved ${state.name}`} onDismiss={reset}>
          {state.note}
        </Alert>
      );
    case 'failed':
      return (
        <Alert tone="danger" title={state.title} onDismiss={reset}>
          {state.message}
        </Alert>
      );
  }
}
