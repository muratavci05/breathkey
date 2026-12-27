import { en } from "../lang/en.ts";
import { upperChar, type LanguagePack } from "./language.ts";
import type { ScanItem, ScanRow } from "./scanner.ts";
import type { Suggestion } from "./predictor.ts";

const BACK: ScanItem = { id: "back", label: "↩", action: { kind: "back" } };

function chars(id: string, letters: string, locale: string): ScanRow {
  const list = [...letters];
  return {
    id,
    label: list.map((ch) => upperChar(ch, locale)).join(" "),
    items: [...list.map<ScanItem>((ch) => ({ id: `c-${ch}`, label: upperChar(ch, locale), action: { kind: "char", ch } })), BACK],
  };
}

/**
 * Build the scanning rows. Row 0 is the (dynamic) suggestion row when there are suggestions.
 * The letter rows and the fixed keys come from the language pack; English is the default.
 */
export function buildRows(suggestions: readonly Suggestion[], pack: LanguagePack = en): ScanRow[] {
  const rows: ScanRow[] = [];
  if (suggestions.length > 0) {
    rows.push({
      id: "suggest",
      label: pack.keys.suggestions,
      items: [
        ...suggestions.map<ScanItem>((s, i) => ({
          id: `s-${i}`,
          label: s.text,
          action: s.kind === "word" ? { kind: "word", word: s.text } : { kind: "phrase", text: s.text },
        })),
        BACK,
      ],
    });
  }
  pack.letterRows.forEach((letters, i) => rows.push(chars(`r${i + 1}`, letters, pack.locale)));
  const controls: ScanItem[] = [
    { id: "speak", label: pack.keys.speak, action: { kind: "speak" } },
    { id: "space", label: pack.keys.space, action: { kind: "space" } },
    { id: "bksp", label: pack.keys.delete, action: { kind: "backspace" } },
    { id: "clear", label: pack.keys.clear, action: { kind: "clear" } },
    { id: "rest", label: pack.keys.rest, action: { kind: "rest" } },
    BACK,
  ];
  rows.push({ id: "ctl", label: pack.keys.controls, items: controls });
  return rows;
}
