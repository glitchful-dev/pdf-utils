import { LOOKS_AT, type Model } from '../lib/scan/detect';
import { toFractions, type Quad } from '../lib/scan/geometry';
import weights from 'scanic-ml/dist/doccornernet_lean.bin?url';

/*
 * DocCornerNet, a small network trained to find documents, in scanic's own engine: 60 KB of code where
 * ONNX Runtime would take 15 MB, and iPhones have trouble with that one (onnxruntime issue 26827).
 */
export const model: Model = async (pixels) => {
  const { scanDocument } = await import('scanic');
  const { corners, score } = await scanDocument(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, LOOKS_AT, LOOKS_AT), {
    detector: 'ml',
    ml: { modelUrl: new URL(weights, import.meta.url).href, minScore: 0 },
  });
  if (!corners) throw new Error('No answer from the page finder.');
  const quad = [corners.topLeft, corners.topRight, corners.bottomRight, corners.bottomLeft] as Quad;
  return { corners: toFractions(quad, { width: LOOKS_AT, height: LOOKS_AT }), score: score ?? 0 };
};
