/** Asking for the API key in a terminal, safely. */

/**
 * An API key is one run of printable characters with no spaces and no line breaks. Anything else
 * (a log line, a sentence, a path) was pasted by mistake and must not be sent to a server.
 */
export function looksLikeKey(text: string): boolean {
  return /^[\x21-\x7e]{16,200}$/.test(text);
}

/** Read a secret from the terminal without echoing it. Pasting works; extra pasted lines are discarded. */
export function promptHidden(question: string): Promise<string> {
  process.stdout.write(question);
  return new Promise((resolve) => {
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    let done = false;
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      resolve(buf.trim());
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (done) return; // more pasted text after the first line: thrown away, never reaches the shell
        if (ch === "\r" || ch === "\n") {
          done = true;
          setTimeout(finish, 250); // let the rest of a multi-line paste arrive and be discarded
          return;
        }
        if (ch === "\u0003") {
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else if (ch >= " ") buf += ch;
      }
    };
    stdin.on("data", onData);
  });
}

/** Ask until the text looks like a key (three tries). Returns null if it never does. */
export async function askForKey(): Promise<string | null> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const text = await promptHidden(
      attempt === 1
        ? "Paste your SmartSpectra API key (it stays hidden), then press Enter: "
        : "That did not look like an API key (it must be one unbroken piece of text). Copy it from the Presage dashboard and paste again: ",
    );
    if (looksLikeKey(text)) return text;
  }
  return null;
}
