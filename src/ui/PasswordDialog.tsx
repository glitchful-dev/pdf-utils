import { Button, Dialog, Field, PasswordInput } from '@glitchful-dev/ds-ui';
import { useId, useState, type FormEvent } from 'react';

type Props = {
  /** File to unlock; the dialog is open while there is one. */
  file: File | null;
  onClose: () => void;
  /** Tries the password. Resolves to an error message, or null once the file is open. */
  onSubmit: (password: string) => Promise<string | null>;
};

export function PasswordDialog({ file, onClose, onSubmit }: Props) {
  const form = useId();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    setPassword('');
    setError(null);
    onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!password) return setError('Type the password for this file.');
    setBusy(true);
    const message = await onSubmit(password);
    setBusy(false);
    if (message) {
      setError(message);
      document.getElementById(form)?.querySelector('input')?.select();
    }
    else close();
  };

  return (
    <Dialog
      open={!!file}
      onOpenChange={(open) => !open && close()}
      title="File needs a password"
      description={file ? `“${file.name}” is locked. The password is only used here, to open it.` : undefined}
      size="sm"
      hideClose
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" form={form} variant="primary" loading={busy}>
            Unlock
          </Button>
        </>
      }
    >
      <form id={form} onSubmit={submit}>
        <Field label="Password" error={error}>
          <PasswordInput
            autoComplete="off"
            value={password}
            data-autofocus
            onChange={(e) => {
              setPassword(e.target.value);
              setError(null);
            }}
          />
        </Field>
      </form>
    </Dialog>
  );
}
