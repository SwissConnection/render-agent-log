import type { SDKPermissionDenial } from "@anthropic-ai/claude-agent-sdk";
import type { StdoutMessage } from "./render.ts";

// Grok Build's stream, `grok -p … --output-format streaming-messages-json`, as the messages Claude Code
// would send. Grok writes Claude's message format, but each tool result's `content` is its own tool
// output as JSON, and it leaves out what it has no data for. It publishes no types, so every shape is
// checked before use; fixtures/grok holds real runs.

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string => (typeof value === "string" ? value : "");

// Grok leaves `claude_code_version` out of its init, and Claude Code always sends it.
export const isGrokInit = (message: object): boolean =>
  "subtype" in message && message.subtype === "init" && !("claude_code_version" in message);

// A tool's outcome, as Claude Code sends one: what the model saw, and the structured result.
interface Result {
  content: string;
  isError?: boolean;
  toolUseResult?: Json;
}

// Grok counts these two endings as a success.
const cutShort: Record<string, string> = {
  max_tokens: "The reply was cut off at the model's output limit",
  refusal: "The model refused to answer",
};

export class GrokTranslator {
  readonly #tools = new Map<string, { name: string; input: Json }>();
  readonly #denials: SDKPermissionDenial[] = [];
  #streamJson = false;
  #notedSubagents = false;

  translate(message: object): StdoutMessage[] {
    return this.#messages(message as Json) as unknown as StdoutMessage[];
  }

  #messages(message: Json): Json[] {
    // `--output-format stream-json`, Claude Code's name for the format read here, is another one in
    // Grok. Only its text is like Claude's.
    if (message.subtype === "init" && !("uuid" in message)) {
      this.#streamJson = true;
      const wanted = "use --output-format streaming-messages-json to see its tool calls";
      return [message, notice(`This is Grok's stream-json: ${wanted}`, "warning")];
    }
    if (this.#streamJson) {
      if (message.type === "result" && message.is_error === true)
        return [notice(`The run failed: ${[message.errors].flat().join(" ")}`, "warning")];
      return message.type === "assistant" || message.type === "user" ? [message] : [];
    }
    switch (message.type) {
      case "assistant":
        return this.#assistant(message);
      case "user":
        return this.#user(message);
      case "result": {
        const why = cutShort[text(message.stop_reason)];
        return [
          ...(why === undefined ? [] : [notice(why, "warning")]),
          {
            permission_denials: this.#denials,
            ...message,
            // Grok sends 0 for a cost it does not know
            total_cost_usd: message.total_cost_usd || undefined,
          },
        ];
      }
      default:
        return [message];
    }
  }

  // An inline web search holds its result in the same message: it becomes a result of its own.
  #assistant(message: Json): Json[] {
    const body = message.message;
    if (!isObject(body) || !Array.isArray(body.content)) return [message];
    const messages: Json[] = [];
    let blocks: unknown[] = [];
    const flush = () => {
      if (blocks.length > 0) messages.push({ ...message, message: { ...body, content: blocks } });
      blocks = [];
    };
    let spawned = false;
    for (const block of body.content) {
      if (isObject(block) && block.type === "web_search_tool_result") {
        flush();
        messages.push(toolResult(message, text(block.tool_use_id), searchResult(block.content)));
        continue;
      }
      if (isObject(block) && block.type === "tool_use") {
        const input = isObject(block.input) ? block.input : {};
        this.#tools.set(text(block.id), { name: text(block.name), input });
        spawned ||= block.name === "spawn_subagent";
      }
      blocks.push(block);
    }
    flush();
    // Grok's guide says `parent_tool_use_id` names the subagent's call, but it is always null.
    if (spawned && !this.#notedSubagents) {
      this.#notedSubagents = true;
      messages.push(
        notice(
          "Grok does not say which messages are a subagent's, so from here on they are mixed in",
        ),
      );
    }
    return messages;
  }

  // Grok groups the results of parallel calls in one message, where a structured result needs its own.
  #user(message: Json): Json[] {
    const body = message.message;
    if (!isObject(body) || !Array.isArray(body.content)) return [message];
    return body.content.flatMap((block): Json[] => {
      if (!isObject(block) || block.type !== "tool_result")
        return [{ ...message, message: { ...body, content: [block] } }];
      const id = text(block.tool_use_id);
      const result = outcome(block.content, block.is_error === true);
      const shown = toolResult(message, id, result);
      const reason = result.isError ? refusal(result.content) : undefined;
      if (reason === undefined) return [shown];
      const tool = this.#tools.get(id);
      this.#denials.push({
        tool_name: tool?.name ?? "",
        tool_use_id: id,
        tool_input: tool?.input ?? {},
      });
      const denial = { type: "system", subtype: "permission_denied", tool_use_id: id };
      return [{ ...denial, message: reason }, shown];
    });
  }
}

// Why a call did not run, from the texts Grok gives the model for it (tool_calls.rs in
// xai-org/grok-build), or undefined for a call that ran and failed.
function refusal(content: string): string | undefined {
  const texts = [
    /^Tool `[^`]*` was not executed: (?:Denied by permission policy: )?(.*)$/s,
    /^((?:User cancelled the|Tool execution cancelled|The user elected to avoid) .*)$/s,
    /^(.*) for tool `[^`]*`$/s,
  ];
  return texts.map((known) => known.exec(content)?.[1]).find((reason) => reason !== undefined);
}

const notice = (content: string, level = "info"): Json => ({
  type: "system",
  subtype: "informational",
  content,
  level,
});

const toolResult = (message: Json, id: string, result: Result): Json => ({
  type: "user",
  parent_tool_use_id: message.parent_tool_use_id ?? null,
  message: {
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: id,
        content: result.content,
        is_error: result.isError === true,
      },
    ],
  },
  ...(result.toolUseResult !== undefined && { tool_use_result: result.toolUseResult }),
});

// The hits of an inline web search, or the error in their place.
function searchResult(content: unknown): Result {
  if (!Array.isArray(content)) {
    const code = isObject(content) ? text(content.error_code) : "";
    return { content: `search failed: ${code}`, isError: true };
  }
  const hits = content.filter(isObject).map(({ title, url }) => {
    return title === url ? text(url) : `${text(title)} · ${text(url)}`;
  });
  return { content: hits.join("\n") };
}

// A tool_result's `content`: a tool output as JSON, alone or as the text beside its images; for a call
// that did not run, its message in blocks, also as JSON; or plain text.
function outcome(content: unknown, isError: boolean): Result {
  if (Array.isArray(content)) {
    const parts = content
      .filter(isObject)
      .map(
        (block): Result =>
          block.type === "text"
            ? outcome(block.text, isError)
            : { content: `[${text(block.type)}]`, isError },
      );
    return {
      content: parts.map((part) => part.content).join("\n"),
      isError: parts.some((part) => part.isError),
    };
  }
  const plain = text(content);
  let value: unknown;
  try {
    value = JSON.parse(plain);
  } catch {
    return { content: plain, isError };
  }
  if (Array.isArray(value)) {
    const blocks = value.map((block) => (isObject(block) ? block.content : undefined));
    return blocks.length > 0 && blocks.every(isObject)
      ? { content: blocks.map((block) => text(block.text)).join("\n"), isError }
      : { content: plain, isError };
  }
  if (!isObject(value) || typeof value.type !== "string") return { content: plain, isError };
  const result = toolOutput(value.type, value);
  return { ...result, isError: isError || result.isError === true };
}

// One of Grok's tool outputs (`ToolOutput` in xai-org/grok-build): `type` names it, and for a tool with
// several outcomes the other key says which one.
function toolOutput(type: string, output: Json): Result {
  const [kind, payload] = Object.entries(output).find(([key]) => key !== "type") ?? [];
  const inner = isObject(payload) ? payload : {};
  switch (type) {
    case "Bash":
      return commandResult(output);
    case "BackgroundTaskStarted":
      return { content: "", toolUseResult: { backgroundTaskId: text(output.task_id) } };
    case "ReadFile":
      if (kind === "FileContent") return readResult(inner);
      if (kind === "ImageContent") return { content: `[${text(inner.mime_type)}]` };
      if (kind === "PdfPageImages") return { content: `[PDF, ${String(inner.total_pages)} pages]` };
      break;
    case "SearchReplace":
      if (kind === "EditsApplied") return editResult(inner);
      break;
    case "GrepSearch": {
      const failed = Number(output.exit_code) > 1; // 1 is no match
      // The frame around the matches is for the model
      const frame = /^<workspace_result[^>]*>\n|\n?<\/workspace_result>\s*$/g;
      const matches = bytes(output.stdout).replace(frame, "");
      return { content: failed ? matches + bytes(output.stderr) : matches, isError: failed };
    }
    case "Todo":
      if (kind === "TodosUpdated") return { content: text(inner.summary_for_prompt) };
      break;
    case "TaskOutput":
      if (kind === "Result") return taskResults([inner]);
      if (kind === "MultiResult" && Array.isArray(inner.results))
        return taskResults(inner.results.filter(isObject));
      break;
    case "WebFetch":
      if (kind === "DomainNotAllowed")
        return { content: `${text(payload)} is not an allowed domain`, isError: true };
      if (kind === "CrossHostRedirect")
        return { content: `redirects to another host: ${text(inner.redirect_url)}`, isError: true };
      break;
    case "Skill":
      return { content: prose(output, payload), isError: output.success === false };
    case "MCP": {
      const answer = isObject(output.output) ? output.output : {};
      return answer.Error === undefined
        ? { content: text(answer.OkayOutput), isError: output.is_error === true }
        : { content: text(answer.Error), isError: true };
    }
  }
  const said = prose(output, payload);
  return { content: plainOutputs.has(type) ? said : `· ${type} (unknown tool output)\n${said}` };
}

// The outputs shown by what they say, in every outcome `toolOutput` does not handle itself.
const plainOutputs = new Set(
  (
    "ApplyPatch AskUserQuestion CodexGrepFiles Dynamic EnterPlanMode ExitPlanMode ImageEdit ImageGen " +
    "ImageToVideo KillTask ListDir Monitor ReadFile ReferenceToVideo SchedulerCreate SchedulerDelete " +
    "SchedulerList SearchReplace SearchTool SendSubagentMessage SubagentCompleted TaskOutput Text Todo " +
    "UpdateGoal WebFetch WebSearch Workflow"
  ).split(" "),
);

// The fields that hold an output's text, the fullest first.
const proseKeys =
  "content output text plan_content skill_message tool_result tool_output_for_prompt message".split(
    " ",
  );

// What an output says, from the field that holds its text, else all of it as JSON.
function prose({ type: _, ...output }: Json, payload: unknown): string {
  for (const holder of [payload, output]) {
    if (!isObject(holder)) continue;
    for (const key of proseKeys) if (typeof holder[key] === "string") return holder[key];
  }
  return Object.keys(output).length === 1 && typeof payload === "string"
    ? payload
    : JSON.stringify(output, null, 2);
}

// A command's output, which Grok sends as its bytes.
const bytes = (value: unknown): string =>
  Array.isArray(value) ? new TextDecoder().decode(Uint8Array.from(value)) : "";

const cutNote = (truncated: unknown, size: unknown): string =>
  truncated === true ? `\n… cut: ${size} bytes in all` : "";

// A command that ran. Grok does not mark one that failed as an error.
function commandResult(output: Json): Result {
  const { exit_code: code, signal } = output;
  const printed = bytes(output.output) + cutNote(output.truncated, output.total_bytes);
  let failure: string | undefined;
  if (output.timed_out === true) failure = "Timed out";
  else if (typeof signal === "string") failure = `Ended by ${signal}`;
  else if (code !== 0) failure = `Exit code ${code}`;
  return failure === undefined
    ? { content: printed, toolUseResult: { stdout: printed, stderr: "" } }
    : { content: `${failure}\n${printed}`, isError: true };
}

function readResult(file: Json): Result {
  const content = text(file.raw_output);
  if (content === "") {
    const beyond = Number(file.total_lines) > 0;
    return { content: beyond ? `no lines here: the file has ${file.total_lines}` : "" };
  }
  const startLine = typeof file.offset === "number" ? Math.max(file.offset, 1) : 1;
  return {
    content,
    toolUseResult: {
      type: "text",
      file: { filePath: text(file.absolute_path), content, startLine },
    },
  };
}

// Background commands and subagents, asked about. An error when one of them failed.
function taskResults(tasks: Json[]): Result {
  const shown = tasks.map((task) => {
    const code = typeof task.exit_code === "number" ? ` · exit code ${task.exit_code}` : "";
    const printed = text(task.output) + cutNote(task.truncated, task.raw_output_bytes);
    return `${text(task.command)}: ${text(task.status)}${code}\n${printed}`;
  });
  return {
    content: shown.join("\n"),
    isError: tasks.some(({ exit_code: code }) => typeof code === "number" && code !== 0),
  };
}

// An edit, or a whole file written: a hunk for each place it changed.
function editResult(applied: Json): Result {
  const { details } = isObject(applied.edits) ? applied.edits : {};
  const filePath = text(applied.absolute_path);
  const content = text(applied.new_string);
  const patch = Array.isArray(details) ? details.filter(isObject).map(hunk) : [];
  return {
    content: text(applied.tool_output_for_prompt),
    toolUseResult:
      applied.old_string === ""
        ? { type: "create", filePath, content, structuredPatch: [] }
        : { filePath, structuredPatch: patch },
  };
}

const linesOf = (value: unknown): string[] =>
  text(value) === "" ? [] : text(value).replace(/\n$/, "").split("\n");

// The lines both sides start or end with are context: Grok's two strings often share some.
function hunk(edit: Json): Json {
  const before = linesOf(edit.context_before);
  const after = linesOf(edit.context_after);
  const context = before.length;
  let old = text(edit.line_prefix) + text(edit.old_string);
  let now = text(edit.line_prefix) + text(edit.new_string);
  // A line break that only one side ends with is part of the change
  if (old !== "" && now !== "" && old.endsWith("\n") !== now.endsWith("\n")) {
    old += "\n";
    now += "\n";
  }
  const removed = linesOf(old);
  const added = linesOf(now);
  while (removed[0] !== undefined && removed[0] === added[0]) {
    before.push(removed[0]);
    removed.shift();
    added.shift();
  }
  for (let last = removed.at(-1); last !== undefined && last === added.at(-1); ) {
    after.unshift(last);
    removed.pop();
    added.pop();
    last = removed.at(-1);
  }
  const around = before.length + after.length;
  return {
    oldStart: Number(edit.old_line) - context,
    oldLines: around + removed.length,
    newStart: Number(edit.new_line) - context,
    newLines: around + added.length,
    lines: [
      ...before.map((line) => ` ${line}`),
      ...removed.map((line) => `-${line}`),
      ...added.map((line) => `+${line}`),
      ...after.map((line) => ` ${line}`),
    ],
  };
}
