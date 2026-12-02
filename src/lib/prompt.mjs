// Questions in a terminal, with no dependencies. Only ever called when stdin is a TTY:
// `install` prints its plan and stops instead of waiting on a prompt nobody can answer.
import { createInterface } from 'node:readline/promises';

let rl = null;
function reader() {
  rl ??= createInterface({ input: process.stdin, output: process.stdout });
  return rl;
}

export function closePrompts() {
  rl?.close();
  rl = null;
}

// One of `choices` (an array of { value, label }), by number or by value. Enter takes the
// default.
export async function choose(question, choices, defaultValue) {
  const lines = choices.map((choice, index) => `  ${index + 1}. ${choice.label ?? choice.value}${choice.value === defaultValue ? '  (default)' : ''}`);
  for (;;) {
    const answer = (await reader().question(`\n${question}\n${lines.join('\n')}\n> `)).trim();
    if (!answer) return defaultValue;
    const byNumber = choices[Number(answer) - 1];
    if (/^\d+$/.test(answer) && byNumber) return byNumber.value;
    const byValue = choices.find((choice) => choice.value === answer);
    if (byValue) return byValue.value;
    console.log(`Type a number from 1 to ${choices.length}, or press Enter for the default.`);
  }
}

// Free text, with a default and an optional check that returns an error message or null.
export async function ask(question, defaultValue = '', check = () => null) {
  for (;;) {
    const answer = (await reader().question(`\n${question}${defaultValue ? ` (default: ${defaultValue})` : ''}\n> `)).trim() || defaultValue;
    const problem = check(answer);
    if (!problem) return answer;
    console.log(problem);
  }
}
