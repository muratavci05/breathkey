import { type WebContents } from "electron";

/** Runs inside the hidden test window with the same preload and CSP as the app. */
async function smokePage() {
  const waitFor = async (check: () => boolean, label: string) => {
    const until = performance.now() + 4000;
    while (!check()) {
      if (performance.now() > until) throw new Error(label);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
  const phase = () => document.getElementById("app")?.dataset.phase;
  const start = button("btn-sim");
  const stop = button("btn-stop");
  await waitFor(() => Boolean(document.getElementById("gate-text")?.textContent), "Welcome screen did not render.");
  const config = await window.breathkey?.getConfig();
  const bridge = window.breathkey ? Object.keys(window.breathkey) : [];
  const csp = Boolean(document.querySelector('meta[http-equiv="Content-Security-Policy"]'));
  const sdk = Boolean((window as Window & { __smartspectraBridge?: unknown }).__smartspectraBridge);
  if (!bridge.includes("releaseCamera") || !sdk || !csp || config?.source !== "sim" || phase() !== "welcome") {
    throw new Error("The preload, security policy or welcome screen did not initialize.");
  }

  await window.breathkey!.prepareSpeech("", "tr", "female");
  if (await window.breathkey!.translate("Suya ihtiyacım var", "tr", "de") !== "Ich brauche Wasser") {
    throw new Error("The caregiver translation bridge did not return the correct phrase.");
  }

  const worker = new Worker("./writer-worker.js");
  try {
    await new Promise<void>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<{ faces?: unknown[]; error?: string }>) =>
        Array.isArray(data.faces) ? resolve() : reject(new Error(data.error ?? "Face tracking worker did not load."));
      worker.onerror = (error) => reject(new Error(error.message || "Face tracking worker did not load."));
      worker.postMessage(null);
    });
  } finally {
    worker.terminate();
  }

  const plot = document.getElementById("ring-cal") as HTMLCanvasElement;
  Object.defineProperty(plot, "getContext", {
    configurable: true,
    value: () => { throw new Error("Simulated display error"); },
  });
  try {
    start.click();
    await waitFor(() => phase() === "welcome" && !start.disabled &&
      !document.getElementById("welcome-error")?.hidden, "Display error did not end the session.");
  } finally {
    Reflect.deleteProperty(plot, "getContext");
  }

  if (document.getElementById("input-mode") || Object.hasOwn(config ?? {}, "input")) {
    throw new Error("The discontinued breath input is still available.");
  }
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const holdEyes = async (ms: number) => {
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyB" }));
    await sleep(ms);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyB" }));
    await sleep(450);
  };
  start.click();
  await waitFor(() => document.querySelector('[data-step="eyes"]')?.getAttribute("data-state") === "active", "Eye setup did not become ready.");
  await sleep(500);
  for (let i = 0; i < 3; i++) await holdEyes(1300);
  await waitFor(() => phase() === "run", "Eye-only setup could not open the keyboard.");
  if (document.getElementById("question-tools")?.hidden) throw new Error("The caregiver conversation controls are hidden.");
  stop.click();
  await waitFor(() => phase() === "welcome" && !start.disabled, "Eye session did not close.");

  const labButton = button("btn-lab");
  const beginLab = button("lab-start");
  labButton.click();
  await waitFor(() => phase() === "lab" && !beginLab.disabled, "Eye diagnostic did not become ready.");
  beginLab.click();
  await sleep(5200);
  await waitFor(() => document.getElementById("lab-overlay")?.dataset.phase === "now", "Eye diagnostic did not show a cue.");
  await holdEyes(1300);
  await waitFor(() => document.getElementById("lab-results")?.childElementCount === 1, "Eye diagnostic did not register a cue.");
  await sleep(2200);
  const labResult = document.getElementById("lab-results")?.textContent ?? "";
  if (!/1\. 1 [^·]+·/.test(labResult)) throw new Error(`Eye diagnostic did not recognize the simulated closure: ${labResult}`);
  button("lab-stop").click();
  await waitFor(() => !button("lab-save").disabled, "Eye diagnostic recording was not available.");
  button("lab-save").click();
  await waitFor(() => !button("lab-save").disabled && (document.getElementById("lab-status")?.textContent ?? "").includes("lab-eyes-"), "Eye diagnostic save did not complete.");
  stop.click();
  await waitFor(() => phase() === "welcome" && !start.disabled, "Eye diagnostic did not close.");

  const cycles = 20;
  for (let i = 0; i < cycles; i++) {
    start.click();
    await waitFor(() => phase() === "calibrate", "Simulator did not open.");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    stop.click();
    await waitFor(() => phase() === "welcome" && !start.disabled, "Simulator did not close.");
  }
  return { title: document.title, csp, sdk, cycles, eyeSetup: true, eyeDiagnostic: true, recoveredFromDisplayError: true };
}

export function runSmoke(contents: WebContents, finish: (code: number) => void): void {
  // The first launch after an installation is much slower than later ones.
  const timeout = setTimeout(() => {
    console.error("BreathKey smoke test did not finish within two minutes.");
    finish(1);
  }, 120_000);
  timeout.unref();
  void contents.executeJavaScript(`(${smokePage.toString()})()`).then((report: unknown) => {
    console.log("SELFTEST " + JSON.stringify(report));
    clearTimeout(timeout);
    finish(0);
  }).catch((error: unknown) => {
    console.error("BreathKey smoke test failed.", error);
    clearTimeout(timeout);
    finish(1);
  });
}
