import { LOOKS_AT, type Model } from '../lib/scan/detect';
import { toFractions, type Quad } from '../lib/scan/geometry';
import { fromHalf } from '../lib/scan/weights';
import closeUrl from './weights/close.bin?url';
import wholeUrl from './weights/whole.bin?url';

type Weights = { name: string; url: string; loading?: Promise<Float32Array<ArrayBuffer>> };

/** One set for the picture as a whole, which may show anything, and one that only ever sees a page up close. */
const whole: Weights = { name: 'whole', url: wholeUrl };
const close: Weights = { name: 'close', url: closeUrl };

function load(weights: Weights) {
  if (!weights.loading) {
    weights.loading = fetch(new URL(weights.url, import.meta.url)).then(async (reply) => {
      if (!reply.ok) throw new Error(`The page finder can’t be loaded (${reply.status}).`);
      return fromHalf(new Uint16Array(await reply.arrayBuffer()));
    });
    weights.loading.catch(() => (weights.loading = undefined)); // So that the next look tries again.
  }
  return weights.loading;
}

/*
 * DocCornerNet, a small network that finds documents, in scanic's own engine: 60 KB of code where
 * ONNX Runtime would take 15 MB, and iPhones have trouble with that one (onnxruntime issue 26827).
 */
export const model: Model = async (pixels, closeUp) => {
  const weights = closeUp ? close : whole;
  const [{ scanDocument }, modelBytes] = await Promise.all([import('scanic'), load(weights)]);
  const { corners, score } = await scanDocument(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, LOOKS_AT, LOOKS_AT), {
    detector: 'ml',
    // The engine keeps what it has loaded under this name.
    ml: { modelUrl: weights.name, modelBytes: modelBytes.buffer, minScore: 0 },
  });
  if (!corners) throw new Error('No answer from the page finder.');
  const quad = [corners.topLeft, corners.topRight, corners.bottomRight, corners.bottomLeft] as Quad;
  return { corners: toFractions(quad, { width: LOOKS_AT, height: LOOKS_AT }), score: score ?? 0 };
};

/** Loads both, so that looking for pages goes on when the connection doesn't. */
export const loadModel = () => {
  const blank = new Uint8ClampedArray(LOOKS_AT * LOOKS_AT * 4);
  return Promise.all([model(blank, false), model(blank, true)]);
};
