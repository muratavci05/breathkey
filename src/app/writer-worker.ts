import { env } from "@vladmandic/face-api";
import { detectWriters, loadWriterModel, warmWriterModel } from "./writer-model.ts";

// face-api's browser adapter expects DOM canvases. Use their worker equivalents
// for the same pixel-based detection, alignment and recognition operations.
class UnusedMedia {}
const noMedia = () => { throw new Error("The face worker only accepts canvas frames."); };
const canvas = new OffscreenCanvas(1, 1);
const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
if (!context) throw new Error("Face tracking canvas unavailable.");
env.setEnv({
  Canvas: OffscreenCanvas,
  CanvasRenderingContext2D: context.constructor,
  Image: UnusedMedia,
  ImageData,
  Video: UnusedMedia,
  createCanvasElement: () => new OffscreenCanvas(1, 1),
  createImageElement: noMedia,
  createVideoElement: noMedia,
  fetch: self.fetch.bind(self),
  readFile: noMedia,
} as unknown as Parameters<typeof env.setEnv>[0]);

async function analyze(frame: ImageBitmap | null): Promise<void> {
  try {
    if (!frame) {
      await warmWriterModel();
      self.postMessage({ faces: [] });
      return;
    }
    await loadWriterModel();
    if (canvas.width !== frame.width) canvas.width = frame.width;
    if (canvas.height !== frame.height) canvas.height = frame.height;
    context!.drawImage(frame, 0, 0);
    const faces = await detectWriters(canvas);
    self.postMessage({ faces }, { transfer: faces.map((face) => face.descriptor.buffer as ArrayBuffer) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  } finally {
    frame?.close();
  }
}

self.onmessage = ({ data }: MessageEvent<ImageBitmap | null>) => void analyze(data);
