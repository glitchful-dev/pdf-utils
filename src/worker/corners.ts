import { LOOKS_AT, type Eye, type Model } from '../lib/scan/detect';
import { toFractions, type Quad } from '../lib/scan/geometry';
import { fromHalf } from '../lib/scan/weights';
import closeUrl from './weights/close.bin?url';
import secondUrl from './weights/second.bin?url';
import wholeUrl from './weights/whole.bin?url';

const urls: Record<Eye, string> = { whole: wholeUrl, close: closeUrl, second: secondUrl };
const loaded: Partial<Record<Eye, Promise<Float32Array<ArrayBuffer>>>> = {};

function weightsOf(eye: Eye) {
  const loading = (loaded[eye] ??= fetch(new URL(urls[eye], import.meta.url)).then(async (reply) => {
    if (!reply.ok) throw new Error(`The page finder can’t be loaded (${reply.status}).`);
    return fromHalf(new Uint16Array(await reply.arrayBuffer()));
  }));
  loading.catch(() => delete loaded[eye]); // So that the next look tries again.
  return loading;
}

/*
 * DocCornerNet, a small network that finds documents, in scanic's own engine: 60 KB of code where
 * ONNX Runtime would take 15 MB, and iPhones have trouble with that one (onnxruntime issue 26827).
 */
export const model: Model = async (pixels, eye) => {
  const [{ scanDocument }, weights] = await Promise.all([import('scanic'), weightsOf(eye)]);
  const { corners, score } = await scanDocument(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, LOOKS_AT, LOOKS_AT), {
    detector: 'ml',
    // The engine keeps what it has loaded under this name.
    ml: { modelUrl: eye, modelBytes: weights.buffer, minScore: 0 },
  });
  if (!corners) throw new Error('No answer from the page finder.');
  const quad = [corners.topLeft, corners.topRight, corners.bottomRight, corners.bottomLeft] as Quad;
  return { corners: toFractions(quad, { width: LOOKS_AT, height: LOOKS_AT }), score: score ?? 0 };
};

/** Loads all of it, so that looking for pages goes on when the connection doesn't. What every look needs comes first. */
export async function loadModel() {
  const blank = new Uint8ClampedArray(LOOKS_AT * LOOKS_AT * 4);
  await Promise.all([model(blank, 'whole'), model(blank, 'close')]);
  await model(blank, 'second');
}
