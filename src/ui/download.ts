export function downloadFile(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const download = (bytes: Uint8Array, name: string, type = 'application/pdf') => downloadFile(new File([bytes as BlobPart], name, { type }));
