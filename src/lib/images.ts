import {
  concatTransformationMatrix,
  drawObject,
  PDFDocument,
  PDFImage,
  popGraphicsState,
  pushGraphicsState,
} from '@cantoo/pdf-lib';
import { PdfError } from './errors';
import { isJpeg, isPng, jpegOrientation, stripJpegMetadata } from './jpeg';
import type { Progress } from './pdf';

export type PageSize = 'a4' | 'letter' | 'image';
export type ImageOptions = { pageSize: PageSize; margin: boolean };
export type ImageInput = { name: string; bytes: Uint8Array };

/** Turns a format PDF can't hold (WebP, HEIC, GIF…) into JPEG or PNG, upright. The browser does this. */
export type Decode = (bytes: Uint8Array) => Promise<Uint8Array>;

const SIZES = { a4: [595.28, 841.89], letter: [612, 792] } as const;
const MARGIN = 36;

type Matrix = [number, number, number, number, number, number];

/** Draws the image's unit square into the box (x, y, w, h), undoing the camera's orientation. */
export function orientationMatrix(orientation: number, x: number, y: number, w: number, h: number): Matrix {
  switch (orientation) {
    case 2: return [-w, 0, 0, h, x + w, y];
    case 3: return [-w, 0, 0, -h, x + w, y + h];
    case 4: return [w, 0, 0, -h, x, y + h];
    case 5: return [0, -h, -w, 0, x + w, y + h];
    case 6: return [0, -h, w, 0, x, y + h];
    case 7: return [0, h, w, 0, x, y];
    case 8: return [0, h, -w, 0, x + w, y];
    default: return [w, 0, 0, h, x, y];
  }
}

/** Page size and image box, in points. Pages turn sideways for wide images. */
export function layout(width: number, height: number, { pageSize, margin }: ImageOptions) {
  const pad = margin ? MARGIN : 0;
  if (pageSize === 'image') {
    // Long side as on A4, so a 12-megapixel photo doesn't become a one-metre page.
    const scale = SIZES.a4[1] / Math.max(width, height);
    const w = width * scale;
    const h = height * scale;
    return { page: [w + 2 * pad, h + 2 * pad] as [number, number], x: pad, y: pad, w, h };
  }
  const [short, long] = SIZES[pageSize];
  const page: [number, number] = width > height ? [long, short] : [short, long];
  const scale = Math.min((page[0] - 2 * pad) / width, (page[1] - 2 * pad) / height);
  const w = width * scale;
  const h = height * scale;
  return { page, x: (page[0] - w) / 2, y: (page[1] - h) / 2, w, h };
}

export async function imagesToPdf(
  images: ImageInput[],
  options: ImageOptions,
  decode: Decode,
  onProgress?: Progress,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < images.length; i++) {
    onProgress?.(i, images.length);
    const { name, bytes } = images[i];
    let image: PDFImage;
    let orientation = 1;
    try {
      const usable = isJpeg(bytes) || isPng(bytes) ? bytes : await decode(bytes);
      if (isJpeg(usable)) {
        orientation = jpegOrientation(usable);
        image = await doc.embedJpg(stripJpegMetadata(usable));
      } else image = await doc.embedPng(usable);
      await image.embed();
    } catch {
      throw new PdfError('image', `“${name}” can’t be read as an image here. Save it as JPG or PNG and add it again.`);
    }
    const sideways = orientation >= 5;
    const box = layout(
      sideways ? image.height : image.width,
      sideways ? image.width : image.height,
      options,
    );
    const page = doc.addPage(box.page);
    const key = page.node.newXObject('Image', image.ref);
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(...orientationMatrix(orientation, box.x, box.y, box.w, box.h)),
      drawObject(key),
      popGraphicsState(),
    );
  }
  onProgress?.(images.length, images.length);
  return doc.save();
}
