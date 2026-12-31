import { LOOKS_AT, type Eye, type Model } from '../lib/scan/detect';
import { toFractions, type Quad } from '../lib/scan/geometry';
import { fromHalf } from '../lib/scan/weights';
import beyondUrl from './weights/beyond.bin?url';
import closeUrl from './weights/close.bin?url';
import secondUrl from './weights/second.bin?url';
import wholeUrl from './weights/whole.bin?url';

const urls: Record<Eye, string> = { whole: wholeUrl, close: closeUrl, second: secondUrl, beyond: beyondUrl };
const loaded: Partial<Record<Eye, Promise<Float32Array<ArrayBuffer>>>> = {};
const arrived = new Set<Eye>();

function weightsOf(eye: Eye) {
  const loading = (loaded[eye] ??= fetch(new URL(urls[eye], import.meta.url), { signal: AbortSignal.timeout(30_000) }).then(async (reply) => {
    if (!reply.ok) throw new Error(`The page finder can’t be loaded (${reply.status}).`);
    const weights = fromHalf(new Uint16Array(await reply.arrayBuffer()));
    arrived.add(eye);
    return weights;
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

/** The same for a running camera, which has better things to do than wait for weights that it can do without. */
export const liveModel: Model = async (pixels, eye) => {
  if ((eye === 'second' || eye === 'beyond') && !arrived.has(eye)) {
    void weightsOf(eye); // For later, should the first try have failed.
    throw new Error('Still on its way.');
  }
  return model(pixels, eye);
};

/** The same for a photo, which is worth a short wait for them. They keep coming for the next one. */
export const photoModel: Model = async (pixels, eye) => {
  if ((eye === 'second' || eye === 'beyond') && !arrived.has(eye)) {
    await Promise.race([weightsOf(eye), new Promise((_, reject) => setTimeout(() => reject(new Error('Still on its way.')), 3000))]);
  }
  return model(pixels, eye);
};

/** Loads all of it, so that looking for pages goes on when the connection doesn't. What every look needs comes first. */
export async function loadModel() {
  const blank = new Uint8ClampedArray(LOOKS_AT * LOOKS_AT * 4);
  await Promise.all([model(blank, 'whole'), model(blank, 'close')]);
  await model(blank, 'second');
  await model(blank, 'beyond');
}
