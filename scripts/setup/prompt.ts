// Terminal prompts on Node's readline: plain questions, hidden input for the
// token and password (nothing typed is echoed), and yes/no confirmations.

import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import type { Prompter } from "./run";

function ask(question: string, hidden: boolean): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!muted) process.stdout.write(chunk, encoding as BufferEncoding);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  process.stdout.write(question);
  muted = hidden;
  return new Promise((resolve) => {
    rl.question("", (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    });
  });
}

export const terminalPrompter: Prompter = {
  async text(question, fallback) {
    const answer = (await ask(fallback ? `${question} [${fallback}]: ` : question, false)).trim();
    return answer || fallback || "";
  },
  async secret(question) {
    return (await ask(question, true)).trim();
  },
  async confirm(question, fallback) {
    const answer = (await ask(`${question} ${fallback ? "[Y/n]" : "[y/N]"} `, false))
      .trim()
      .toLowerCase();
    if (!answer) return fallback;
    return answer === "y" || answer === "yes";
  },
};
