import { Alert, Button, Dropzone, Field, PasswordInput } from '@glitchful-dev/ds-ui';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { baseName } from '../lib/format';
import type { PdfInfo } from '../lib/open';
import { PDF_TYPES, rejectedMessage } from '../ui/FileList';
import { OpenFile } from '../ui/OpenFile';
import { JobStatus, useJob } from '../ui/useJob';
import { inspectFile } from '../worker/client';

export function Password() {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<PdfInfo | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [fieldError, setFieldError] = useState<{ field: 'password' | 'repeat'; message: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const job = useJob();

  useEffect(() => {
    if (fieldError) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [fieldError]);

  const close = () => {
    job.cancel();
    job.reset();
    setFile(null);
    setInfo(null);
    setPassword('');
    setRepeat('');
    setFieldError(null);
  };

  const open = async ([next]: File[]) => {
    close();
    setError(null);
    setReading(true);
    try {
      setInfo(await inspectFile(next));
      setFile(next);
    } catch (reason) {
      setError(`“${next.name}” can’t be opened. ${(reason as Error).message}`);
    } finally {
      setReading(false);
    }
  };

  if (!file || !info) {
    return (
      <Dropzone
        accept={PDF_TYPES}
        disabled={reading}
        title="Drop a PDF here, or"
        hint="An open one gets a password. A locked one loses it, if you know it."
        error={error}
        onFiles={open}
        onReject={(files) => setError(files.some((f) => /\.pdf$/i.test(f.name)) ? 'Add one PDF at a time here.' : rejectedMessage(files, 'PDF'))}
      >
        {reading ? 'Reading the file…' : null}
      </Dropzone>
    );
  }

  const base = baseName(file.name);
  const typed = (set: (value: string) => void) => (event: { target: { value: string } }) => {
    set(event.target.value);
    setFieldError(null);
    job.reset();
  };

  const addPassword = (event: FormEvent) => {
    event.preventDefault();
    if (!password) return setFieldError({ field: 'password', message: 'Type a password for the file.' });
    if (repeat !== password) return setFieldError({ field: 'repeat', message: 'Type the same password again. These two differ.' });
    void job.run({
      job: { op: 'add-password', input: { file }, newPassword: password },
      label: 'Encrypting the PDF',
      failed: 'The password was not added',
      name: `${base}-locked.pdf`,
      note: 'It needs the password to open',
    });
  };

  const removePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (info.locked) {
      if (!password) return setFieldError({ field: 'password', message: 'Type the password for this file.' });
      try {
        setReading(true);
        await inspectFile(file, password);
      } catch (reason) {
        return setFieldError({ field: 'password', message: (reason as Error).message });
      } finally {
        setReading(false);
      }
    }
    void job.run({
      job: { op: 'remove-password', input: { file, password: password || undefined } },
      label: 'Removing the password',
      failed: 'The password was not removed',
      name: `${base}-unlocked.pdf`,
      note: 'It opens without a password',
    });
  };

  const busy = job.busy || reading;
  return (
    <>
      <OpenFile file={file} detail={info.locked ? 'Locked' : info.encrypted ? 'Restricted' : 'No password'} onClose={close} />
      {info.encrypted ? (
        <form ref={form} className="password-form" onSubmit={removePassword}>
          {info.locked ? (
            <Field label="Current password" error={fieldError?.message}>
              <PasswordInput autoComplete="off" value={password} disabled={busy} onChange={typed(setPassword)} />
            </Field>
          ) : (
            <Alert tone="info" title="This PDF opens freely but restricts what can be done with it">
              Printing, copying or editing may be blocked. The saved copy has no restrictions.
            </Alert>
          )}
          <div className="actions">
            <Button type="submit" variant="primary" size="lg" loading={busy}>
              {info.locked ? 'Save without password' : 'Save without restrictions'}
            </Button>
          </div>
        </form>
      ) : (
        <form ref={form} className="password-form" onSubmit={addPassword}>
          <Field
            label="New password"
            hint="There is no way to recover it, so keep it somewhere safe."
            error={fieldError?.field === 'password' ? fieldError.message : undefined}
          >
            <PasswordInput autoComplete="new-password" value={password} disabled={busy} onChange={typed(setPassword)} />
          </Field>
          <Field label="Repeat password" error={fieldError?.field === 'repeat' ? fieldError.message : undefined}>
            <PasswordInput autoComplete="new-password" value={repeat} disabled={busy} onChange={typed(setRepeat)} />
          </Field>
          <div className="actions">
            <Button type="submit" variant="primary" size="lg" loading={busy}>
              Save with password
            </Button>
            <p className="ds-muted">Encrypted with AES-256.</p>
          </div>
        </form>
      )}
      <JobStatus job={job} />
    </>
  );
}
