import { bold, code, gray } from "./style.ts";

// The Markdown subset the agent's prose gets as ANSI: bold, inline code, headings and lists. Lists
// keep their markers as written. Code blocks keep their fences, in gray, and their lines unstyled.
// Takes cleaned lines and returns styled ones.
export function markdown(lines: string[]): string[] {
  let inFence = false;
  return lines.map((line) => {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      return gray(line);
    }
    if (inFence) return line;
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) return bold(heading[1]?.replace(/\*\*|`/g, "") ?? "");
    return inline(line);
  });
}

function inline(line: string): string {
  return line.replace(/(`+)(.+?)\1|\*\*(?=\S)(.+?)\*\*/g, (_match, _ticks, codeText, boldText) =>
    codeText !== undefined ? code(codeText) : strong(boldText),
  );
}

// Bold text with its code spans as inline code. Inline code ends bold too, so the text after a span
// opens it again.
function strong(text: string): string {
  let styled = "";
  let rest = 0;
  for (const span of text.matchAll(/(`+)(.+?)\1/g)) {
    styled += bold(text.slice(rest, span.index)) + code(span[2] ?? "");
    rest = span.index + span[0].length;
  }
  return styled + bold(text.slice(rest));
}
