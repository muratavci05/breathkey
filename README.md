# BreathKey

**Personal eye-controlled communication across languages.**

BreathKey is a desktop communication prototype built with the [Presage SmartSpectra SDK](https://presagetech.com).
A person can write and speak in **English, German or Turkish** by holding their eyes closed briefly
when the desired item is highlighted. The writer and caregiver can use different languages in the same conversation.

Single-switch access is how many people with severe motor impairments use a computer.
BreathKey uses a standard webcam for eye-based access.

> BreathKey is an assistive input tool. It is **not** a medical device. It does not
> measure, diagnose or monitor any health condition.

## How it responds to human signals

### Eye selection during interruptions

With real-camera eye input, choose the writer directly in the live picture. A local face model
checks each approved frame against that choice in a dedicated worker. BreathKey warms the model
before camera processing and feeds SmartSpectra a cropped view of the
matching face with solid padding around it. A separate person can stay in the full camera view.
When the writer leaves, input pauses and the draft stays intact. The same face can return after any
length of absence during the camera session. Scanning starts again once the writer is verified and
their eyes are open. An intentional pause, a confirmed ambiguous match, or another face at the
writer’s position requires **Check the writer and resume input** before scanning resumes.

Eye selection holds the highlight associated with the camera image at closure onset. The selection
cancels if the closure could have started on either side of a highlight change. The person can open
their eyes and retry. The keyboard confirms the selection and pauses scanning throughout speech
preparation and playback. It resumes after speech ends and requires a fresh deliberate gesture.

The face reference is held in memory until the camera is turned off. There is no photo import or
saved face profile. The check is designed for accidental interruptions in a shared room. The
operator verifies the writer when resuming.

### Ask and answer in different languages

Choose the **Writer’s language** and **Caregiver’s language** on the welcome screen. These
preferences are saved on the device, independently of the face chosen for a camera session. The
caregiver can change their language in **Ask a question** before sending a question about the
pillow, window or a break. The writer sees the choices in their own language. One deliberate eye
selection answers. The chosen answer appears in both languages and is read aloud in the caregiver’s
language. The regular keyboard keeps the writer's original text and reads it in the chosen caregiver's language.
The translated draft is displayed alongside the original. Once it has been read aloud, a message stays visible and the
next letter starts a new one; deleting or punctuating still edits the old one. Built-in phrases use reviewed translations.
Free text uses Apple's on-device Translation framework on macOS 26+ with the relevant language
models installed (English, German, Turkish). If a translation is unavailable, the application reports
the failure and resumes scanning. To install language models, open System Settings → General →
Language & Region → Translation Languages. Building the native helper requires current macOS
Command Line Tools.

Select **Back to my draft** to dismiss the question without
speaking. The keyboard returns with the same draft after either action.

Questions and answers have local, fixed translations in English, German and Turkish. The camera
detects the selection, and the same face-tracking controls remain in effect. The exchange is kept
on screen for the session without saving a conversation log.

### The live signal on screen

The keyboard shows what SmartSpectra delivers: the state of the eyes, the current lid opening as a share of
the person's usual opening, a 12-second trace, the closing threshold and a mark at each selection. When the
camera delivers no usable eyes, the trace shows a gap. In the simulator the same card is labelled as simulated.

### Eye selection pipeline

| SmartSpectra signal | Used for |
|---|---|
| `face.landmarks` | Eye aspect ratio calculated from the selected writer’s eyelids |
| `validationStatus` | Pause input on invalid or stale camera data |
| `face.blinking` | Diagnostic blink count in the separate eye test panel |

```
camera → local face model → selected writer’s frame → SmartSpectra SDK
       → EyeClosureDetector → SafetyGate → EyeSwitch
       → Scanner (capture-time highlight, hold during closure)
       → Composer + Predictor (text, local word suggestions)
       → on-device translation → local speech
```

### Implementation details

- **Personal eye setup.** The app learns the person's open-eye level and asks for three deliberate
  closures. Natural blinking is filtered; the intentional hold can be set to 0.6, 0.9 or 1.3 seconds.
- **Capture-time selection.** The scanner holds the highlighted item when the closure begins,
  then commits it once the hold threshold is reached. If the timestamp interval is ambiguous,
  the selection is cancelled. Stale or repeated samples cannot prolong camera readiness.
- **Interrupted input.** Fresh identity observations, camera validity and open eyes govern when
  the scanner may accept selections. Speech synthesis and playback temporarily pause the scanner.
- **Screen light.** In dim rooms, a warm light frame can illuminate the writer's face automatically
  or manually. See `src/core/screen-light.ts`.

## Languages and voices

BreathKey is fully available in English, German (Deutsch) and Turkish (Türkçe). The writer's
language follows the computer's language until someone picks one on the welcome screen. Buttons and status
texts use the writer's language too, unless a different screen language is picked in the top bar, for example
when the caregiver operates the settings. It can be changed at any time without repeating calibration or
losing the text already written. The keyboard, suggestions and questions stay in the writer's language.

Language is more than translated labels. Each language has its own pack (`src/lang`):

- **Keyboard.** All letters of the alphabet, ordered by how often they occur in that language,
  so common letters take the fewest scanning steps: German includes ä ö ü ß, Turkish all 29
  letters, with the dotted `i`/`İ` and the dotless `ı`/`I` kept apart (Turkish case mapping is
  done with the Turkish locale; `ß` is never turned into `SS`).
- **Words and phrases.** A local word list for prediction (German nouns keep their capital
  letter) and four starter phrases per language. German phrases use the formal "Sie".
- **Words learned from use** are stored per language.
- **Interface text.** Every message exists in all three languages; a test fails if one is missing,
  empty or uses different placeholders.
- **Voice.** The voice preview is available on both the welcome screen and the keyboard screen.
  For Turkish and German, run `npm run install:voice:tr` with Python 3.11 or later on macOS to add
  [Supertonic 3](https://github.com/supertone-oss-archive/supertonic) with separate female and male
  voices. The setup downloads about 400 MB into `~/Library/Application Support/BreathKey/speech`.
  Once installed, BreathKey selects these voices automatically and synthesizes speech offline.
  BreathKey prepares the current draft in memory, with these voices and the macOS voices, while the writer scans the keyboard, then plays the exact
  matching audio after confirmation. The face recognition worker adjusts its sampling cadence while
  Supertonic 3 is preparing speech. During playback, the scanner stays paused, and the SmartSpectra graph
  receives its normal frame cadence. A fresh verified frame is required if recognition was suspended
  for synthesis.
  BreathKey also supports installed macOS voices. For a missing system voice, install eSpeak NG with
  `brew install espeak-ng`. The app shows the engine it selected.

## Prior work

Closing the eyes for a moment as a switch, read from SmartSpectra face landmarks, was already built in the
November round (Hear Me, Blink Board). BreathKey combines eye switching with the following interaction features.

- It is a **complete communication tool**: a scanning keyboard with word prediction, capture-time selection, a fail-closed safety gate, speech, and English, German and Turkish throughout.
- It handles **interruptions in a shared room**: the writer is selected on the live picture and matched by
  a local face model, input pauses and the draft is kept when someone else takes their place, and the selected writer can return to resume automatically after open-eye verification. A confirmed handoff or manual pause requires operator confirmation. This protects the message from accidental input.
- It lets a caregiver and the writer **use different languages** for fixed questions and answers, starter phrases and free-form text.
- It runs fully on the local computer and never stores video.
- Early breath experiments led to the eye-only design. Four real recordings failed to establish a reliable breath calibration. The [historical validation report](docs/breath-validation.md) documents those results.

BreathKey is a prototype. It has not yet been evaluated with people who depend on a switch.

## Requirements

- macOS on Apple Silicon (the SmartSpectra Node SDK ships `darwin-arm64`), Node.js 22.18+
- A SmartSpectra API key from <https://physiology.presagetech.com>
- A webcam, with your face clearly visible in even light

## Run it

```bash
npm install
npm run check        # type-check and tests
npm start            # desktop app, real camera (paste your API key on the first screen)
```

**No camera or API key?** Click **Try the simulator**. Hold **B** to close the simulated eyes;
hold **N** to simulate another face in the camera view. Setup, the keyboard, prediction and speech
can be tried with simulated input.

The first build and launch can take about a minute; later ones take seconds.

```bash
npm run start:sim    # opens straight into simulator mode
npm run smoke        # Electron self-test (bridge present, UI renders)
```

The API key can also be passed as `BREATHKEY_API_KEY`. It is stored only in the app's
user-data folder with file mode `0600`, never in this repository.

### Test eye selection with a real camera

On the welcome screen, give camera consent and open **Open eye test panel**. The app requests
1080p camera resolution by default, with 720p available. Both target 30 fps. Actual capture settings
are displayed in the panel. Keep one face with both eyes clearly visible and use even front lighting.

The diagnostic presents six deliberate eye-closure cues between quiet intervals. The panel shows
usable cues, recognized selections, extra selections, quiet-period activations and median cue-to-selection time.
A cue is measurable when at least 75% of its four-second window has usable eye samples. The test uses
an explicit start action and offers local JSON export. The panel tests eye-signal recognition with a
single face, while the production keyboard additionally verifies the selected writer and resolves the
highlight against frame capture times. Repeat both workflows on real hardware before publishing results.

### Historical breath experiments

The early respiratory experiments are available for offline reproduction in the research scripts.
They are no longer part of the application, simulator or guided camera test. For the original
measurements and reproduction commands, see [the validation report](docs/breath-validation.md).

## Consent and data handling

- **Consent.** The camera is only started after the person ticks an explicit consent box on the
  first screen, which also explains the face reference kept in memory. A live preview is shown while the camera is on, and **Turn camera off** is always
  in the title bar.
- **Video and images.** BreathKey never saves, uploads or records video or images. Frames go from
  the camera to the SmartSpectra SDK on this computer and are not written anywhere.
- **Face reference.** To recognize the writer, a local face model keeps a 128-number description of the chosen
  face in memory and compares other faces in view with it. It is overwritten when the camera is turned off and
  is never written to disk.
- **What is stored locally** (the app's user-data folder, `config.json`, mode `0600`): your
  settings, the API key you entered and learned words. The test panel can also save local JSON with
  eye-state measurements, face boxes, validation codes and timestamps. **Erase everything BreathKey stored**
  removes settings and test panel recordings. **Forget learned words** removes learned vocabulary.
- **SDK telemetry:** explicitly switched **off** (`enableTelemetry: false`). The optional SDK LLM
  *Insights* feature is never requested. No analytics, no accounts, no cloud AI in BreathKey.
- **Network:** the SmartSpectra SDK authenticates your API key with Presage when it starts
  (see Presage's *Telemetry and Privacy* page). BreathKey itself makes no network requests; its
  page is served with a Content-Security-Policy that blocks them.
- **Translation:** Built-in phrases and Apple’s on-device Translation framework. Original and translated drafts remain in memory.
- **Speech:** Supertonic 3, macOS `say`, or eSpeak NG reads text locally from standard input. Supertonic 3 and the macOS voices prepare the current draft in memory. Confirmed audio is written to a private temporary file for playback and removed afterward.
- **Not allowed and not done:** no diagnosis or treatment claims, no medical decision-making, no
  covert monitoring. Monitoring is only ever of the person who ticked the consent box and is
  looking at the screen.

## Project layout

```
src/core/      eye detection, safety gate, identity continuity, scanner, composer, prediction, eye diagnostics
src/lang/      keyboard layouts, interface messages, questions and phrases for EN, DE, TR
src/app/       Electron renderer: session (renderer.ts), one file per view (eye setup, keyboard, signal, speech,
               conversation, settings), selected-writer camera, simulator and test panel
src/main/      Electron main process, preload, settings, translation and speech
scripts/       build tooling and offline reproduction of the historical respiratory experiments
research/respiration/  historical respiratory detector, calibration and synthetic generator
test/         behavior, integration, camera adapter, settings and regression tests
```

## Tests

`npm run check` type-checks the code and runs the automated tests. The eye pipeline tests cover all
three writing languages, normal blinking, scan timing, identity loss and rejoining, speech gating,
localization, and six-cue diagnostic scoring. The SDK adapter tests assert that the camera requests
face landmarks (and blinking only for diagnostics), verify teardown and exercise decoded metrics.
`npm run smoke` exercises the actual Electron application with simulated input in an isolated profile.
The historical respiratory detector and offline analyzer retain their research tests.

Synthetic and developer tests demonstrate implemented behavior. Real camera performance and use by
people who rely on assistive switches remain separate validation work.

## Known limits

- The camera must provide usable eye landmarks and enough light. Significant face occlusion or
  loss of identity pauses input; different lighting, glasses and camera positions need further live testing.
- Scanning keyboards are slow by nature. Word prediction and starter phrases reduce the number
  of selections; the scanning speed is adjustable.
- Three languages for now (English, German, Turkish). The word lists are modest, everyday and
  care-oriented; Turkish is agglutinative, so whole-word prediction helps less than in English
  or German and the starter phrases matter more.
- Eye selection uses a session-only face reference. Matching accuracy under real-world conditions is
  still being evaluated. The draft stays on screen during an interruption.
