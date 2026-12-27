import type { Conversation } from "../core/engine.ts";
import { LANGUAGE_CODES, LANGUAGE_NAMES, MESSAGES, isLanguageCode, parseLanguageSetting } from "../lang/index.ts";
import { QUESTIONS, QUESTION_IDS, isQuestionId } from "../lang/questions.ts";
import type { AppContext } from "./app-context.ts";
import { $ } from "./dom.ts";

/** The partner's panel: choosing a question and its language, then the question and answer in both languages. */
export class ConversationView {
  readonly #app: AppContext;
  #shown: Readonly<Conversation> | null | undefined;

  constructor(app: AppContext) {
    this.#app = app;
  }

  /** Draw again even if the question is the same (language change). */
  invalidate(): void {
    this.#shown = undefined;
  }

  show(conversation: Readonly<Conversation> | null): void {
    if (conversation === this.#shown) return;
    this.#shown = conversation;
    $("conversation").hidden = conversation === null;
    $("question-close").hidden = conversation === null;
    for (const id of ["question-send", "question-language", "question-choice"]) {
      $<HTMLButtonElement | HTMLSelectElement>(id).disabled = conversation?.reply === null;
    }
    if (!conversation) return;
    const pair = QUESTIONS[conversation.id];
    const user = pair[this.#app.lang];
    const partner = pair[conversation.partnerLanguage];
    const sameLanguage = conversation.partnerLanguage === this.#app.lang;
    const reply = conversation.reply;
    $("conversation-prompt").textContent = user.prompt;
    $("conversation-prompt-partner").textContent = partner.prompt;
    $("conversation-prompt-partner").lang = conversation.partnerLanguage;
    $("conversation-prompt-partner").hidden = sameLanguage;
    $("conversation-answer-block").hidden = reply === null;
    $("conversation-answer").textContent = reply === null ? "" : user.answers[reply];
    $("conversation-answer-partner").textContent = reply === null ? "" : partner.answers[reply];
    $("conversation-answer-partner").lang = conversation.partnerLanguage;
    $("conversation-answer-partner").hidden = sameLanguage;
  }

  bind(): void {
    const choice = $<HTMLSelectElement>("question-choice");
    for (const id of ["partner-language-w", "question-language"]) {
      const select = $<HTMLSelectElement>(id);
      select.replaceChildren(new Option("", "auto"), ...LANGUAGE_CODES.map((code) => new Option(LANGUAGE_NAMES[code], code)));
      select.onchange = () => {
        const lang = select.value;
        if (lang !== "auto" && !isLanguageCode(lang)) return;
        this.#app.cfg.partnerLanguage = lang;
        this.relabel();
        void this.#app.persist({ partnerLanguage: lang });
      };
    }
    $<HTMLFormElement>("question-form").onsubmit = (event) => {
      event.preventDefault();
      if (this.#app.phase !== "run" || !isQuestionId(choice.value)) return;
      this.#app.engine.askQuestion(choice.value, this.#app.partnerLanguage, performance.now());
    };
    $("question-close").onclick = () => {
      if (this.#app.phase === "run") this.#app.engine.closeQuestion(performance.now());
    };
  }

  relabel(): void {
    const lang = this.#app.partnerLanguage;
    const copy = MESSAGES[lang];
    for (const id of ["partner-language-w", "question-language"]) {
      const select = $<HTMLSelectElement>(id);
      const auto = select.options[0];
      if (auto) auto.textContent = id === "partner-language-w" ? this.#app.t("language.followWriter") : copy["language.followWriter"];
      select.value = parseLanguageSetting(this.#app.cfg.partnerLanguage);
    }
    const language = $("question-active-language");
    language.textContent = LANGUAGE_NAMES[lang];
    language.lang = lang;
    $("question-form").lang = lang;
    $("question-language-label").textContent = copy["language.partner"];
    $("question-choice-label").textContent = copy["question.choose"];
    $("question-send").textContent = copy["question.show"];
    $("question-close").textContent = copy["question.close"];
    const choice = $<HTMLSelectElement>("question-choice");
    const selected = choice.value;
    choice.replaceChildren(...QUESTION_IDS.map((id) => new Option(QUESTIONS[id][lang].prompt, id)));
    if (isQuestionId(selected)) choice.value = selected;
    if (lang !== this.#app.lang) void this.#app.bridge.voiceInfo(lang, this.#app.cfg.voiceGender).catch(() => undefined);
  }
}
