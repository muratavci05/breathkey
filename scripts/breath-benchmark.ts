/**
 * Exploratory comparison on saved SmartSpectra traces. This script never controls the keyboard.
 * Reference thresholds use only the initial normal-breathing phase.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { TimeEma, median, percentile } from "../research/respiration/dsp.ts";
import { CALIBRATION_CUES, CUE_WINDOW_MS, analyzeRecording, replayChannel, type Recording } from "./spike-analysis.ts";

const MIN_REFERENCE_MS = 6000;
const MAX_SAMPLE_GAP_MS = 300;
const SETTLE_MS = 1500;
const SLOPE_MS = 250;
const SUSTAIN_MS = 150;
const REFRACTORY_MS = 1600;
const MULTIPLIERS = [1.3, 1.6, 2];
const FEATURES = ["excursion", "slope"] as const;
type Feature = (typeof FEATURES)[number];

interface Point {
  captureMs: number;
  arrivalMs: number;
  coveredMs: number;
  excursion: number;
  slope: number;
}

function features(data: Recording): Point[] {
  const { wall, arrival, open } = replayChannel(data, "upper");
  const smooth = new TimeEma(0.12);
  const baseline = new TimeEma(4);
  const points: Point[] = [];
  let previousMs: number | null = null;
  let segmentStart = 0;
  let slopeWindow: { time: number; value: number }[] = [];
  data.rec.upper.forEach((sample, i) => {
    if (!open[i] || !Number.isFinite(sample.value)) {
      previousMs = null;
      return;
    }
    const now = wall(sample);
    const dt = previousMs === null ? 0 : now - previousMs;
    if (previousMs !== null && dt <= 0) return;
    if (previousMs === null || dt > MAX_SAMPLE_GAP_MS) {
      smooth.reset(sample.value);
      baseline.reset(sample.value);
      slopeWindow = [];
      segmentStart = now;
    }
    previousMs = now;
    const value = smooth.update(sample.value, dt / 1000);
    const excursion = Math.abs(value - baseline.value);
    baseline.update(value, dt / 1000);
    slopeWindow.push({ time: now, value });
    while (slopeWindow[1] && now - slopeWindow[1].time >= SLOPE_MS) slopeWindow.shift();
    const previous = slopeWindow[0];
    if (!previous || now - segmentStart < SETTLE_MS) return;
    const slopeDt = now - previous.time;
    if (slopeDt < SLOPE_MS) return;
    points.push({ captureMs: now, arrivalMs: arrival(sample), coveredMs: dt, excursion, slope: Math.abs(value - previous.value) / (slopeDt / 1000) });
  });
  return points;
}

function detect(points: readonly Point[], feature: Feature, threshold: number): Point[] {
  const events: Point[] = [];
  let previousMs = -Infinity;
  let aboveSince: number | null = null;
  let released = true;
  let lastEventMs = -Infinity;
  for (const point of points) {
    const now = point.captureMs;
    const value = point[feature];
    if (now - previousMs > MAX_SAMPLE_GAP_MS || value < threshold * 0.5) released = true;
    if (now - previousMs > MAX_SAMPLE_GAP_MS || value < threshold) aboveSince = null;
    previousMs = now;
    if (value < threshold) continue;
    aboveSince ??= now;
    if (released && now - aboveSince >= SUSTAIN_MS && now - lastEventMs >= REFRACTORY_MS) {
      events.push(point);
      lastEventMs = now;
      released = false;
    }
  }
  return events;
}

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: node scripts/breath-benchmark.ts recordings/me.json [recordings/me2.json ...]");
  process.exit(2);
}

for (const file of files) {
  const data = JSON.parse(readFileSync(file, "utf8")) as Recording;
  console.log(`\n${basename(file)}`);
  if (data.signal === "sim") {
    console.log("  Simulator capture. Excluded from the camera benchmark.");
    continue;
  }
  if (data.version !== 2 || !Array.isArray(data.cues) || data.cues.length <= CALIBRATION_CUES || !data.validations?.length ||
      data.cueLabels?.some((label) => label !== "slow-deep")) {
    console.log("  A standard recorded breath protocol with validation and held-out cues is required.");
    continue;
  }

  const production = analyzeRecording(data)[0];
  if (production?.usable) {
    console.log(`  App detector: ${production.calibrated ? `${production.heldOutHits}/${production.heldOutCues} held-out cues` : production.calibration}`);
  }
  const points = features(data);
  const firstCue = data.cues[0] as number;
  const restEnd = Math.min(firstCue - 500, data.restEndMs ?? Infinity);
  const reference = points.filter(({ captureMs }) => captureMs >= data.readyAtMs + 1000 && captureMs < restEnd);
  const covered = (a: readonly Point[]) => a.reduce((ms, p) => ms + p.coveredMs, 0);
  const referenceMs = covered(reference);
  const heldOut = data.cues.slice(CALIBRATION_CUES).map((from, i) => ({
    from,
    to: Math.min(from + CUE_WINDOW_MS, data.cues[i + CALIBRATION_CUES + 1] ?? Infinity),
  }));
  const inInterval = (t: number, interval: { from: number; to: number }) => t >= interval.from && t < interval.to;
  const heldStart = heldOut[0]?.from ?? Infinity;
  const usableWindows = heldOut.filter((interval) =>
    covered(points.filter((p) => inInterval(p.captureMs, interval))) >= 0.8 * (interval.to - interval.from)
  ).length;
  const isQuiet = (t: number) => data.idleAfterMs
    ? inInterval(t, data.idleAfterMs)
    : t >= heldStart && !heldOut.some((interval) => inInterval(t, interval));
  const quietMs = covered(points.filter((p) => isQuiet(p.captureMs)));
  console.log(`  Valid reference ${(referenceMs / 1000).toFixed(1)} s | well-covered held-out cues ${usableWindows}/${heldOut.length} | observed quiet ${(quietMs / 1000).toFixed(1)} s`);
  if (referenceMs < MIN_REFERENCE_MS || !points.some((p) => p.captureMs >= heldStart)) {
    console.log("  Too little continuous signal for the candidate comparison.");
    continue;
  }

  for (const feature of FEATURES) {
    const p99 = percentile(reference.map((p) => p[feature]), 0.99);
    if (!(p99 > 1e-9)) continue;
    for (const multiplier of MULTIPLIERS) {
      const events = detect(points, feature, p99 * multiplier);
      const eventCounts = heldOut.map((interval) => events.filter((event) => inInterval(event.captureMs, interval)));
      const latencies = eventCounts.flatMap((events, i) => events[0] ? [events[0].arrivalMs - (heldOut[i]?.from ?? 0)] : []);
      const hits = latencies.length;
      const duplicates = eventCounts.reduce((n, events) => n + Math.max(0, events.length - 1), 0);
      const quiet = events.filter((event) => isQuiet(event.captureMs)).length;
      const latency = hits ? `${Math.round(median(latencies))} ms median cue to recognition` : "no latency estimate";
      console.log(`  ${feature} x${multiplier.toFixed(1)}: ${hits}/${heldOut.length} hits, ${duplicates} duplicate, ${quiet} outside cues, ${latency}`);
    }
  }
}
