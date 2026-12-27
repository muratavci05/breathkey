import type { FaceRect } from "../core/writer-match.ts";
import type { AppContext } from "./app-context.ts";
import { $ } from "./dom.ts";
import { SdkSource } from "./sdk-source.ts";

/** The picture in which the writer's face is chosen once per session. */
export class WriterPreview {
  readonly #app: AppContext;

  constructor(app: AppContext) {
    this.#app = app;
  }

  clear(): void {
    $("writer-preview").hidden = true;
    $<HTMLCanvasElement>("writer-scene").width = 1;
    $("writer-faces").replaceChildren();
  }

  draw(frame: HTMLCanvasElement, faces: readonly FaceRect[]): void {
    const canvas = $<HTMLCanvasElement>("writer-scene");
    if (canvas.width !== frame.width || canvas.height !== frame.height) {
      canvas.width = frame.width;
      canvas.height = frame.height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(-1, 0, 0, 1, frame.width, 0);
    ctx.drawImage(frame, 0, 0);
    $("writer-preview").hidden = false;

    const targets = $("writer-faces");
    while (targets.childElementCount > faces.length) targets.lastElementChild?.remove();
    faces.forEach((rect, index) => {
      let button = targets.children[index] as HTMLButtonElement | undefined;
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "writer-face";
        const number = document.createElement("span");
        number.textContent = String(index + 1);
        button.append(number);
        button.onclick = () => {
          if (this.#app.source instanceof SdkSource) this.#app.source.selectWriter(index);
        };
        targets.append(button);
      }
      button.setAttribute("aria-label", this.#app.t("writer.select", { number: index + 1 }));
      button.style.left = `${100 * (1 - (rect.x + rect.width) / frame.width)}%`;
      button.style.top = `${100 * rect.y / frame.height}%`;
      button.style.width = `${100 * rect.width / frame.width}%`;
      button.style.height = `${100 * rect.height / frame.height}%`;
    });
  }
}
