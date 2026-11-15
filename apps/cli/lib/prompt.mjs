// Questions on the terminal for `screen-spec serve`. Each question opens and closes its own
// readline interface, so nothing keeps stdin open after the last one. Ctrl+C stops the command.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

const cancelled = () => new Error('Cancelled; nothing was set up.');

async function question(input, output, text, { terminal }) {
  const rl = createInterface({ input, output, terminal });
  const abort = new AbortController();
  rl.on('SIGINT', () => abort.abort());
  try {
    return await rl.question(text, { signal: abort.signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw cancelled();
    throw err;
  } finally {
    rl.close();
  }
}

/**
 * `ask` shows the default in brackets and returns it for an empty answer; `askSecret` echoes
 * nothing of what is typed. `isTTY` is false when either side is not a terminal: callers then
 * take flags or existing values and never ask.
 */
export function createPrompt({ input = process.stdin, output = process.stdout } = {}) {
  const isTTY = Boolean(input.isTTY && output.isTTY);
  return {
    isTTY,
    async ask(text, { defaultValue } = {}) {
      const shown = defaultValue ? ` [${defaultValue}]` : '';
      const answer = (await question(input, output, `${text}${shown}: `, { terminal: isTTY })).trim();
      return answer || defaultValue || '';
    },
    async askSecret(text) {
      // readline writes its echo to `muted`, which drops everything once the question is shown.
      let mute = false;
      const muted = new Writable({
        write(chunk, encoding, done) {
          if (!mute) output.write(chunk, encoding);
          done();
        },
      });
      output.write(`${text}: `);
      mute = true;
      try {
        return (await question(input, muted, '', { terminal: true })).trim();
      } finally {
        mute = false;
        output.write('\n');
      }
    },
  };
}
