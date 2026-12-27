export type PdfErrorCode = 'locked' | 'wrong-password' | 'damaged' | 'not-pdf' | 'no-pages' | 'image' | 'unknown';

/** An error whose message is written for the person using the app. */
export class PdfError extends Error {
  constructor(
    readonly code: PdfErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PdfError';
  }
}
