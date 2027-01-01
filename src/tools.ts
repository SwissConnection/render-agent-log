import type {
  BashOutput,
  FileEditOutput,
  FileWriteOutput,
} from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import { highlight, languageOf } from "./highlight.ts";
import { gray, green } from "./style.ts";
import { cleanLine, cleanLines, oneLine, splitLines } from "./text.ts";

// What a tool call and its result show. Tool inputs and `tool_use_result` are untyped at runtime
// (`unknown` in the SDK), so every shape is checked before use.

// A line of tool output and how it is colored. `plain` keeps the tool's own colors.
export type Tone = "plain" | "error" | "stderr" | "denied" | "added" | "removed" | "hunk";
export interface OutputLine {
  text: string;
  tone: Tone;
  // The line as the fold shows it, when it is highlighted: `text` with the styles already in it.
  styled?: string;
}
export interface Output {
  lines: OutputLine[];
  // The lines shown under the call before the fold. Defaults to the first lines of `lines`.
  preview?: OutputLine[];
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const mainArgument: Record<string, string> = {
  Bash: "command",
  Read: "file_path",
  Edit: "file_path",
  MultiEdit: "file_path",
  Write: "file_path",
  NotebookEdit: "notebook_path",
  Glob: "pattern",
  Grep: "pattern",
  WebFetch: "url",
  WebSearch: "query",
  Agent: "description",
  Task: "description",
  Skill: "skill",
  // Grok Build's
  run_terminal_command: "command",
  read_file: "target_file",
  search_replace: "file_path",
  write: "file_path",
  list_dir: "target_directory",
  grep: "pattern",
  web_fetch: "url",
  web_search: "query",
  spawn_subagent: "description",
  use_tool: "tool_name",
};

// The call's main argument on one line: a known tool's key argument, else its first string input.
// Paths under the run's working directory are shown relative to it.
export function callArgument(name: string, input: unknown, cwd: string): string {
  if (!isObject(input)) return "";
  const key = mainArgument[name];
  const value =
    key !== undefined && typeof input[key] === "string"
      ? input[key]
      : Object.values(input).find((v): v is string => typeof v === "string");
  if (value === undefined) return "";
  const relative = cwd !== "" && value.startsWith(`${cwd}/`) ? value.slice(cwd.length + 1) : value;
  return oneLine(relative);
}

// The text of a tool_result's `content`: a string for most tools, an array of blocks for Agent and
// ToolSearch.
export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(blockText).join("\n");
}

function blockText(block: unknown): string {
  if (!isObject(block)) return `[${typeof block}]`;
  if (block.type === "text" && typeof block.text === "string") return block.text;
  if (block.type === "tool_reference" && typeof block.tool_name === "string")
    return block.tool_name;
  return `[${String(block.type)}]`;
}

const toLines = (text: string, tone: Tone): OutputLine[] =>
  cleanLines(text, true).map((line) => ({ text: line, tone }));

// A call the permission check refused, by the kind of check that refused it and the message the
// model gets in its tool_result. `other` is the SDK's kind for none.
export function deniedOutput(kind: string | undefined, message: string): Output {
  const shown = kind === undefined || kind === "other" ? "" : ` (${kind})`;
  return { lines: toLines(`⚠️ Denied${shown}: ${message}`, "denied") };
}

// A tool call as its result needs it.
export interface ToolCall {
  name: string;
  input: unknown;
}

// A tool result as lines. `toolUseResult` is an object on success and a plain string on a failed
// Bash call; a subagent's results come without it, so it is rebuilt from the call. The `content` the
// model saw is the fallback for every shape not handled here.
export function resultOutput(
  content: unknown,
  isError: boolean,
  toolUseResult: unknown,
  call: ToolCall,
): Output {
  const result = toolUseResult ?? rebuiltResult(call, content);
  if (isError || !isObject(result))
    return { lines: toLines(contentText(content), isError ? "error" : "plain") };
  const diff = diffOutput(result);
  if (diff) return diff;
  const read = readOutput(result);
  if (read) return read;
  if (isBashOutput(result) && (result.stdout !== "" || result.stderr !== "")) {
    return {
      lines: [...toLines(result.stdout, "plain"), ...toLines(result.stderr, "stderr")],
    };
  }
  // Its end shows under the call too, from its task_notification.
  if (result.status === "async_launched" || typeof result.backgroundTaskId === "string")
    return { lines: toLines("running in the background", "plain") };
  if (typeof result.agentId === "string" && Array.isArray(result.content))
    return { lines: toLines(agentReport(result.content, result.savedFilesNote), "plain") };
  return { lines: toLines(contentText(content), "plain") };
}

// A finished Agent's report, without what Claude Code adds to it for the model: a tag naming the tools
// it used, and a note on the files they saved.
function agentReport(content: unknown[], savedFilesNote: unknown): string {
  const tag = /^\s*<tools-used-before-summary>[^<]*<\/tools-used-before-summary>\s*$/;
  const added = (text: string) => tag.test(text) || text === savedFilesNote;
  return contentText(
    content.filter(
      (block) => !(isObject(block) && typeof block.text === "string" && added(block.text)),
    ),
  );
}

// What `tool_use_result` would hold, from the call's input and the text the model saw. A Read and a
// Write that creates a file are exact. An Edit, or a Write over a file, is its old and new text as
// removed and added lines, with no line numbers or context: those need the old file.
function rebuiltResult({ name, input }: ToolCall, content: unknown): Json | undefined {
  if (!isObject(input) || typeof input.file_path !== "string" || typeof content !== "string")
    return undefined;
  const filePath = input.file_path;
  if (name === "Read") {
    const file = numberedFile(content);
    return file && { type: "text", file: { filePath, ...file } };
  }
  if (name === "Write" && typeof input.content === "string") {
    return content.startsWith("File created successfully")
      ? { type: "create", filePath, content: input.content, structuredPatch: [] }
      : { filePath, structuredPatch: [{ lines: marked("+", input.content) }] };
  }
  if (
    name === "Edit" &&
    typeof input.old_string === "string" &&
    typeof input.new_string === "string"
  )
    return {
      filePath,
      structuredPatch: [
        { lines: [...marked("-", input.old_string), ...marked("+", input.new_string)] },
      ],
    };
  return undefined;
}

// A Read's text as the tool numbers it: a number and a tab before each line. Undefined for any other
// text, such as the note on an empty file.
function numberedFile(text: string): { content: string; startLine: number } | undefined {
  const code: string[] = [];
  let startLine = 0;
  for (const line of text.split("\n")) {
    const number = /^(\d+)\t/.exec(line);
    if (number === null) return undefined;
    if (code.length === 0) startLine = Number(number[1]);
    else if (Number(number[1]) !== startLine + code.length) return undefined;
    code.push(line.slice(number[0].length));
  }
  return { content: code.join("\n"), startLine };
}

// A string's lines as a patch holds them, each behind `marker`.
const marked = (marker: string, text: string): string[] =>
  text === "" ? [] : splitLines(text.replace(/\r?\n$/, "")).map((line) => `${marker}${line}`);

function isBashOutput(value: Json): value is Json & Pick<BashOutput, "stdout" | "stderr"> {
  return typeof value.stdout === "string" && typeof value.stderr === "string";
}

type NumberedPatch = FileEditOutput["structuredPatch"][number];
// A hunk, whose line numbers a patch rebuilt from a call does not have.
type Patch = Pick<NumberedPatch, "lines"> & Partial<NumberedPatch>;

function isPatch(value: unknown): value is Patch {
  return (
    isObject(value) &&
    Array.isArray(value.lines) &&
    value.lines.every((line) => typeof line === "string")
  );
}

function isNumbered(patch: Patch): patch is NumberedPatch {
  return [patch.oldStart, patch.oldLines, patch.newStart, patch.newLines].every(
    (value) => typeof value === "number",
  );
}

// A Read of a text file: its content, numbered from where the read started, and highlighted when
// this build knows its language. The numbers are aligned with spaces: the tool puts a tab after each,
// but the log's tab stops in a fold are offset by the fold's indent, so a tab after `9` and one after
// `10` could end on different stops.
function readOutput(result: Json): Output | undefined {
  const { file } = result;
  if (result.type !== "text" || !isObject(file)) return undefined;
  const { filePath, content, startLine } = file;
  if (typeof filePath !== "string" || typeof content !== "string" || typeof startLine !== "number")
    return undefined;
  const language = languageOf(filePath);
  const code = cleanLines(content, language === undefined);
  const styled = language === undefined ? code : highlight(code, language);
  const width = String(startLine + code.length - 1).length;
  const lines = code.map((text, index): OutputLine => {
    const number = String(startLine + index).padStart(width);
    const gap = text === "" ? "" : "  ";
    return {
      text: `${number}${gap}${text}`,
      tone: "plain",
      styled: `${gray(number)}${gap}${styled[index] ?? ""}`,
    };
  });
  // The preview skips the lines that are only a number.
  return { lines, preview: lines.filter((_line, index) => code[index]?.trim() !== "") };
}

// Edit and Write results: the hunks of `structuredPatch`, or a new file's content as added lines.
// The preview shows the changed lines, not the context around them.
function diffOutput(result: Json): Output | undefined {
  const patches = result.structuredPatch;
  if (!Array.isArray(patches) || !patches.every(isPatch)) return undefined;
  const language = typeof result.filePath === "string" ? languageOf(result.filePath) : undefined;
  const lines: OutputLine[] = [];
  if (patches.length === 0) {
    const write = result as Partial<FileWriteOutput>;
    if (write.type !== "create" || typeof write.content !== "string") return undefined;
    const code = cleanLines(write.content, language === undefined);
    const styled = language === undefined ? [] : highlight(code, language);
    // A new file has nothing for its lines to stand out from, so it is highlighted, after the `+`.
    code.forEach((line, index) => {
      const styledLine = styled[index];
      lines.push({
        text: `+${line}`,
        tone: "added",
        ...(styledLine !== undefined && { styled: `${green("+")}${styledLine}` }),
      });
    });
  }
  for (const patch of patches) {
    if (isNumbered(patch))
      lines.push({
        text: `@@ -${patch.oldStart},${patch.oldLines} +${patch.newStart},${patch.newLines} @@`,
        tone: "hunk",
      });
    lines.push(...hunkLines(patch.lines, language));
  }
  const changed = lines.filter((line) => line.tone === "added" || line.tone === "removed");
  return changed.length === 0 ? undefined : { lines, preview: changed };
}

const markerTone: Record<string, Tone> = { "+": "added", "-": "removed" };

// A hunk's lines. Its context is highlighted and its changed lines stay red and green whole, so they
// stand out. The context and the added lines are highlighted together, as the new code they are, so
// that a token spanning them (a block comment) is right.
function hunkLines(patchLines: string[], language: string | undefined): OutputLine[] {
  const lines = patchLines.map((line): OutputLine => {
    const text = cleanLine(line, language === undefined);
    return { text, tone: markerTone[text.charAt(0)] ?? "plain" };
  });
  if (language === undefined) return lines;
  const after = lines.filter(({ text }) => !text.startsWith("-") && !text.startsWith("\\"));
  const styled = highlight(
    after.map(({ text }) => text.slice(1)),
    language,
  );
  return lines.map((line) => {
    const index = after.indexOf(line);
    return line.tone === "plain" && index >= 0
      ? { ...line, styled: `${line.text.charAt(0)}${styled[index] ?? ""}` }
      : line;
  });
}
