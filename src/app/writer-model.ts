import { detectAllFaces, nets, tf, TinyFaceDetectorOptions } from "@vladmandic/face-api";
import detectorManifest from "@vladmandic/face-api/model/tiny_face_detector_model-weights_manifest.json";
import detectorWeights from "@vladmandic/face-api/model/tiny_face_detector_model.bin";
import landmarksManifest from "@vladmandic/face-api/model/face_landmark_68_tiny_model-weights_manifest.json";
import landmarksWeights from "@vladmandic/face-api/model/face_landmark_68_tiny_model.bin";
import recognitionManifest from "@vladmandic/face-api/model/face_recognition_model-weights_manifest.json";
import recognitionWeights from "@vladmandic/face-api/model/face_recognition_model.bin";
import type { WriterCandidate } from "../core/writer-match.ts";

type Manifest = Parameters<typeof tf.io.decodeWeights>[1];
let loading: Promise<void> | undefined;

export function loadWriterModel(): Promise<void> {
  return loading ??= Promise.resolve().then(() => {
    nets.tinyFaceDetector.loadFromWeightMap(tf.io.decodeWeights(detectorWeights.buffer, detectorManifest[0]!.weights as Manifest));
    nets.faceLandmark68TinyNet.loadFromWeightMap(tf.io.decodeWeights(landmarksWeights.buffer, landmarksManifest[0]!.weights as Manifest));
    nets.faceRecognitionNet.loadFromWeightMap(tf.io.decodeWeights(recognitionWeights.buffer, recognitionManifest[0]!.weights as Manifest));
  });
}

const options = new TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 });

export async function detectWriters(frame: OffscreenCanvas): Promise<WriterCandidate[]> {
  const faces = await detectAllFaces(frame as unknown as HTMLCanvasElement, options).withFaceLandmarks(true).withFaceDescriptors();
  return faces.flatMap(({ detection, descriptor }) => {
    const { x, y, width, height } = detection.box;
    if (width < 44 || height < 44) return [];
    return [{ rect: { x, y, width, height }, descriptor }];
  });
}


/** Compile the local detector, landmark and descriptor graphs without camera data. */
export async function warmWriterModel(): Promise<void> {
  await loadWriterModel();
  const synthetic = new OffscreenCanvas(320, 180) as unknown as HTMLCanvasElement;
  await detectAllFaces(synthetic, options);
  await nets.faceLandmark68TinyNet.detectLandmarks(synthetic);
  await nets.faceRecognitionNet.computeFaceDescriptor(synthetic);
}
