/**
 * Offline analysis of a spike recording: does BreathKey calibrate on YOUR real breathing,
 * how many of the cued deep breaths did it catch, how long did recognition take, and were there
 * presses nobody asked for?
 *   npm run analyze -- recordings/me.json
 */
import { readFileSync } from "node:fs";
import { analyzeGestures, analyzeRecording, analyzeRhythm, type Recording } from "./spike-analysis.ts";

const file = process.argv[2];
if (!file) {
  console.error("usage: npm run analyze -- recordings/file.json");
  process.exit(2);
}
const data = JSON.parse(readFileSync(file, "utf8")) as Partial<Recording>;
if (data.version !== 2 || !Array.isArray(data.cues)) {
  console.error("This recording has no cue markers (it is from an older spike). Record again with `npm run spike`.");
  process.exit(2);
}

const sweepReport = analyzeGestures(data as Recording);
if (sweepReport) {
  console.log(`\nGESTURE SWEEP (chest trace, only samples while the safety gate was open)`);
  console.log(`  resting breathing swings up to ${sweepReport.restP99.toFixed(2)} (99th percentile) around ${sweepReport.restMedian.toFixed(2)}`);
  console.log(`  ratio = largest swing after the cue / that resting swing. 2 or more is clearly above resting breathing.`);
  for (const g of sweepReport.gestures) {
    const parts = g.ratios.map((x, i) => `${x.toFixed(1)}${(g.signs[i] ?? 1) > 0 ? "\u2191" : "\u2193"}@${(g.peakDelays[i] ?? 0).toFixed(1)}s`);
    console.log(`  ${g.gesture.padEnd(11)} mean ${g.meanRatio.toFixed(1).padStart(4)}   clear ${g.clear}/${g.ratios.length}   [${parts.join("  ")}]`);
  }
}

const rhythm = analyzeRhythm(data as Recording);
if (rhythm) {
  console.log(`\nRHYTHM ANALYSIS (8 s windows; resting reference from ${rhythm.restWindows} windows)`);
  console.log(`  resting: variability ${rhythm.restStdMedian.toFixed(2)}, strongest rhythm ${rhythm.restDomHz.toFixed(2)} Hz, fast-share limit (95th pct) ${rhythm.restHighP95.toFixed(2)}`);
  console.log(`  "faster" = share of power above 0.55 Hz exceeds the resting limit; "stopped" = variability under 40% of resting`);
  for (const g of rhythm.gestures) {
    console.log(`  ${g.gesture.padEnd(11)} faster ${g.clearFast}/${g.highRatios.length}   stopped ${g.clearStill}/${g.stdRatios.length}   variability x${g.stdRatios.map((x) => x.toFixed(2)).join(" x")}   fast-share ${g.highRatios.map((x) => x.toFixed(2)).join(" ")}   rhythm ${g.domHz.map((x) => x.toFixed(2)).join(" ")} Hz`);
  }
}

for (const r of analyzeRecording(data as Recording)) {
  console.log(`\n${r.channel === "upper" ? "UPPER (chest)" : "LOWER (abdomen)"} trace`);
  if (!r.usable) {
    console.log(`  not usable: ${r.reason} (${r.samples} samples)`);
    continue;
  }
  console.log(`  ${r.samples} samples at ${r.sampleRateHz.toFixed(1)} Hz`);
  console.log(`  safety gate open for ${(r.gateOpenFraction * 100).toFixed(0)}% of the samples; ${r.openRestSeconds.toFixed(1)} s of the resting phase`);
  if (r.gaps.length) console.log(`  signal gaps: ${r.gaps.map(([s, l]) => `${l.toFixed(1)} s at ${s.toFixed(1)} s`).join(", ")}`);
  console.log(`  calibration: ${r.calibrated ? "ok" : "FAILED"}  ${r.calibration}`);
  if (!r.calibrated) continue;
  for (const [i, c] of r.cues.entries()) {
    const when = `${(c.cueMs / 1000).toFixed(0)} s`;
    const what = c.hit ? `caught after ${((c.latencyMs ?? 0) / 1000).toFixed(1)} s` : "MISSED";
    console.log(`  cue ${i + 1} at ${when}: ${what}${c.usedForCalibration ? "   (used to calibrate)" : ""}`);
  }
  console.log(`  caught ${r.hits} of ${r.cues.length} cued breaths; held-out (not used to calibrate): ${r.heldOutHits} of ${r.heldOutCues}`);
  console.log(`  median recognition delay: ${r.medianLatencyMs === null ? "n/a" : `${(r.medianLatencyMs / 1000).toFixed(1)} s`}`);
  console.log(`  presses nobody asked for: ${r.falsePresses.length}${r.falsePresses.length ? ` at ${r.falsePresses.map((p) => p.toFixed(1)).join(", ")} s` : ""}`);
}
