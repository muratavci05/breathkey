# Why BreathKey does not use breathing

> Historical report from 12 December 2026. The application uses eye closure only. The research scripts are kept
> so that these results can be examined.

BreathKey began as a breath switch: one deliberate deep breath was meant to press one key. The recordings below
did not support that, so the idea was dropped.

## What was measured

Four recordings of one person used the SmartSpectra chest trace (`breathing.upperTrace`) with timed cues for deep
breaths. The abdominal trace delivered no samples in these four recordings.

- **Delivery was fast.** Samples reached the application 40-42 ms after capture (median per recording) and
  45-56 ms at the 95th percentile.
- **Calibration failed in 4 of 4 recordings.** Deep breaths did not stand out from resting breaths clearly enough
  for the application's own threshold.

An offline comparison then tried two simpler detectors, amplitude and slope. The first three cues of each recording
were left out. The table shows the most permissive threshold, 1.3 times the 99th percentile at rest.

| Recording | Usable rest | Test cues with enough signal | Amplitude, caught | Slope, caught |
|---|---:|---:|---:|---:|
| 1 | 1.9 s | 0/3 | not enough rest | not enough rest |
| 2 | 9.1 s | 0/3 | 1/3 | 0/3 |
| 3 | 6.5 s | 3/3 | 1/3 | 2/3 |
| 4 | 18.1 s | 3/3 | 1/3 | 1/3 |

Each detector caught three of the nine cues it could be compared on, and each also fired once without a cue in
recording 3.

## What this does and does not show

This is a small exploratory sample from one person. The camera position was poor in some recordings, and a cue marks
when a breath was requested, not when it began. It says nothing about SmartSpectra's breathing rate, which is the
measurement Presage documents. It was enough to decide that a keyboard should not depend on this signal.

The raw recordings contain measurements of a person and are not published. To run the same protocol yourself:

```bash
npm run spike -- --benchmark --lang en --out recordings/breath-benchmark.json
npm run analyze -- recordings/breath-benchmark.json
node scripts/breath-benchmark.ts recordings/breath-benchmark.json
```
