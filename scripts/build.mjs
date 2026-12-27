import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const outdir = mkdtempSync(".breathkey-build-");
const previous = outdir + "-previous";
const common = { bundle: true, sourcemap: true, logLevel: "info", target: "es2023", outdir };

try {
  // Build away from the previous bundle so compiler errors leave a usable app.
  const bundles = await Promise.allSettled([
    build({
      ...common,
      entryPoints: { main: "src/main/main.ts" },
      platform: "node",
      format: "esm",
      outExtension: { ".js": ".mjs" },
      external: ["electron", "@smartspectra/node-sdk", "@smartspectra/node-sdk/*"],
    }),
    build({
      ...common,
      entryPoints: { preload: "src/main/preload.ts" },
      platform: "node",
      format: "cjs",
      outExtension: { ".js": ".cjs" },
      external: ["electron"],
    }),
    build({
      ...common,
      entryPoints: { "writer-worker": "src/app/writer-worker.ts" },
      platform: "browser",
      loader: { ".bin": "binary" },
      format: "iife",
      define: { "process.env.NODE_ENV": '"production"' },
    }),
    build({
      ...common,
      entryPoints: { renderer: "src/app/renderer.ts" },
      platform: "browser",
      loader: { ".bin": "binary" },
      format: "esm",
      splitting: true,
      define: { "process.env.NODE_ENV": '"production"' },
    }),
  ]);
  const failure = bundles.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;

  copyFileSync("src/app/index.html", join(outdir, "index.html"));
  copyFileSync("src/app/styles.css", join(outdir, "styles.css"));
  copyFileSync("src/main/supertonic-voice.py", join(outdir, "supertonic-voice.py"));

  if (process.platform === "darwin") {
    const arch = process.arch === "x64" ? "x86_64" : process.arch;
    const target = `${arch}-apple-macos26.0`;
    const sdk = execFileSync("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-version"]);
    const signature = createHash("sha256").update(readFileSync("src/main/translate.swift"))
      .update(target).update(sdk).update("-O").digest("hex");
    const previousBinary = join("dist", "translate");
    const previousSignature = join("dist", "translate.hash");
    if (existsSync(previousBinary) && existsSync(previousSignature) &&
        readFileSync(previousSignature, "utf8") === signature) {
      copyFileSync(previousBinary, join(outdir, "translate"));
    } else {
      const cache = mkdtempSync(join(tmpdir(), "breathkey-swift-"));
      try {
        execFileSync("/usr/bin/xcrun", [
          "swiftc", "-O", "-parse-as-library", "-module-cache-path", cache,
          "-target", target, "src/main/translate.swift", "-o", join(outdir, "translate"),
        ], { stdio: "inherit" });
      } finally {
        rmSync(cache, { recursive: true, force: true });
      }
    }
    writeFileSync(join(outdir, "translate.hash"), signature);
  }

  copyFileSync("node_modules/@vladmandic/face-api/LICENSE", join(outdir, "face-api-LICENSE"));

  if (existsSync("dist")) renameSync("dist", previous);
  try {
    renameSync(outdir, "dist");
  } catch (error) {
    if (existsSync(previous) && !existsSync("dist")) renameSync(previous, "dist");
    throw error;
  }
  rmSync(previous, { recursive: true, force: true });
} finally {
  rmSync(outdir, { recursive: true, force: true });
}
