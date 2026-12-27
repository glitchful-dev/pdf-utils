/** The phone's camera, with what iPhones and Android phones each need to give a sharp picture of a page. */

type Range = { min: number; max: number };
type Abilities = MediaTrackCapabilities & { torch?: boolean; focusMode?: string[] };
type PhotoCapture = {
  takePhoto(settings?: { imageWidth: number; imageHeight: number }): Promise<Blob>;
  getPhotoCapabilities(): Promise<{ imageWidth?: Range; imageHeight?: Range }>;
};

/** `standalone` exists on iPhones and iPads only, whatever the browser calls itself. */
export const isApple = 'standalone' in navigator;
/** Opened from the home screen rather than in a browser tab. */
export const isInstalled = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

const abilities = (track: MediaStreamTrack) => track.getCapabilities?.() as Abilities | undefined;
export const hasTorch = (track: MediaStreamTrack) => !!abilities(track)?.torch;

const open = (which: MediaTrackConstraints) =>
  navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      // An iPhone streams at full detail, so the picture is a frame of what is on screen. Android takes a
      // separate photo, and a smaller stream is easier on it. Sizes are for a phone on its side.
      width: { ideal: isApple ? 4032 : 1920 },
      height: { ideal: isApple ? 3024 : 1440 },
      frameRate: { ideal: 30 },
      ...which,
    },
  });

export const stopCamera = (stream: MediaStream | null | undefined) => stream?.getTracks().forEach((track) => track.stop());

/** Opens the main camera on the back. Call it from a tap. */
export async function openCamera(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('No camera here', 'NotFoundError');
  let stream = await open({ facingMode: { ideal: 'environment' } });
  if (!isApple) stream = await preferMain(stream);
  // Chrome remembers only the last such call, so the light sends this along too.
  await setTorch(stream.getVideoTracks()[0], false).catch(() => {});
  return stream;
}

/** Android lists the back cameras last to first, so the default can be an ultra-wide one that can't focus on paper. */
async function preferMain(stream: MediaStream): Promise<MediaStream> {
  const main = (await navigator.mediaDevices.enumerateDevices())
    .map(({ deviceId, label }) => ({ deviceId, number: Number(/camera2?\s*(\d+),\s*facing back/i.exec(label)?.[1] ?? NaN) }))
    .filter(({ number }) => !Number.isNaN(number))
    .sort((a, b) => a.number - b.number)[0];
  const [track] = stream.getVideoTracks();
  const { deviceId } = track.getSettings();
  if (!main || !deviceId || main.deviceId === deviceId) return stream;
  const focuses = (t: MediaStreamTrack) => !!abilities(t)?.focusMode?.includes('continuous');
  const focused = focuses(track);
  stopCamera(stream); // Only one camera can be open at a time.
  const back = () => open({ deviceId: { exact: deviceId } });
  try {
    const next = await open({ deviceId: { exact: main.deviceId } });
    if (!focused || focuses(next.getVideoTracks()[0])) return next;
    stopCamera(next);
  } catch {
    // The first one worked, so go back to it.
  }
  return back();
}

export async function setTorch(track: MediaStreamTrack, on: boolean) {
  const can = abilities(track);
  const set: Record<string, unknown> = {};
  if (can?.torch) set.torch = on;
  if (can?.focusMode?.includes('continuous')) set.focusMode = 'continuous';
  if (Object.keys(set).length) await track.applyConstraints({ advanced: [set as MediaTrackConstraintSet] });
}

const within = <T>(work: Promise<T>, ms: number) =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new DOMException('Too slow', 'TimeoutError')), ms))]);

/**
 * The sharpest picture to be had now: a photo where that is better, or else the frame on screen. The photo
 * comes a moment later than the frame, so the frame goes with it in case the page is gone by then.
 */
export async function takePicture(video: HTMLVideoElement, track: MediaStreamTrack): Promise<{ picture: ImageBitmap | Blob; spare?: ImageBitmap }> {
  const frame = await createImageBitmap(video);
  const Capture = (globalThis as { ImageCapture?: new (track: MediaStreamTrack) => PhotoCapture }).ImageCapture;
  if (isApple || !Capture || frame.width * frame.height >= 8e6) return { picture: frame };
  try {
    const camera = new Capture(track);
    const { imageWidth, imageHeight } = await within(camera.getPhotoCapabilities(), 1500);
    if (!imageWidth?.max || !imageHeight?.max || imageWidth.max * imageHeight.max <= frame.width * frame.height * 1.2) return { picture: frame };
    const photo = await within(camera.takePhoto({ imageWidth: Math.min(imageWidth.max, 4032), imageHeight: Math.min(imageHeight.max, 3024) }), 4000);
    return { picture: photo, spare: frame };
  } catch {
    return { picture: frame };
  }
}

/** What to tell someone when the camera won't start. */
export function cameraProblem(error: unknown): { title: string; message: string } {
  const { name } = (error ?? {}) as DOMException;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return {
      title: 'The camera is blocked',
      message: isApple && isInstalled()
        ? 'Close this app fully and open it again, then allow the camera. Or use photos of the pages.'
        : 'Allow the camera for this site in the browser’s settings, then try again. Or use photos of the pages.',
    };
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return { title: 'No camera found', message: 'Use photos of the pages instead.' };
  return { title: 'The camera did not start', message: 'Close other apps that use it, then try again. Or use photos of the pages.' };
}
