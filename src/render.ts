import type {
  SDKActiveGoalMessage,
  SDKAPIRetryMessage,
  SDKAssistantMessage,
  SDKHookResponseMessage,
  SDKMessage,
  SDKPermissionDenial,
  SDKPermissionDeniedMessage,
  SDKResultMessage,
  SDKTaskNotificationMessage,
  SDKUserMessage,
  SDKUserMessageReplay,
  Transport,
} from "@anthropic-ai/claude-agent-sdk";
import { markdown } from "./markdown.ts";
import { bold, brightYellow, gray, grayItalic, green, red } from "./style.ts";
import { cleanLine, cleanLines, defuse, oneLine, truncate } from "./text.ts";
import {
  callArgument,
  deniedOutput,
  type Output,
  type OutputLine,
  resultOutput,
  type Tone,
  type ToolCall,
} from "./tools.ts";

const previewLines = 3;
const previewWidth = 200;
const argumentWidth = 140;
// A marker that shows as a blank column, for folded output and prose continued: the reset code keeps
// the line from starting with whitespace, which the runner trims before it looks for `::`.
const blank = "\x1b[0m ";

interface Call extends ToolCall {
  header: string;
  // The Agent calls this call runs under, outermost first: its subagent nesting.
  chain: string[];
  // Whether its result has been shown: a task that ends after that ran in the background.
  returned: boolean;
}

// Everything claude writes to stdout in stream-json mode: the SDKMessage union, plus the control
// protocol between the SDK and claude, which the wrapper sees too. The SDK exports this union only
// as what a Transport reads.
export type StdoutMessage =
  ReturnType<Transport["readMessages"]> extends AsyncGenerator<infer Message> ? Message : never;

type SystemMessage = Extract<SDKMessage, { type: "system" }>;
type Color = (text: string) => string;

// The line for a message type or system subtype this build does not know. It says so: a few known
// messages print their bare name on purpose.
function unknownNote(message: unknown): string {
  const { type, subtype } = message as { type?: unknown; subtype?: unknown };
  return subtype === undefined
    ? `· ${String(type)} (unknown message type)`
    : `· ${String(type)}/${String(subtype)} (unknown subtype)`;
}

const taskColor: Record<SDKTaskNotificationMessage["status"], Color> = {
  completed: gray,
  failed: red,
  stopped: brightYellow,
};

// A hook's line: what it tells the user, in Claude Code's words for it, else how it ended. Only a
// SessionStart hook's message is read here: other events' arrive as `informational`.
function hookNote({ hook_event, hook_name, outcome, stdout }: SDKHookResponseMessage): string {
  if (hook_event === "SessionStart" && outcome === "success") {
    try {
      const { systemMessage } = JSON.parse(stdout);
      if (typeof systemMessage === "string") return `· ${hook_name} says: ${systemMessage}`;
    } catch {}
  }
  return `· hook ${hook_name}: ${outcome}`;
}

const calls = (count: number): string => `${count} call${count === 1 ? "" : "s"}`;

type Unchecked = NonNullable<SDKPermissionDenial["auto_mode_unchecked"]>;

const uncheckedReason: Record<Unchecked, string> = {
  no_verdict: "auto mode's check gave no verdict",
  no_check_in_session: "auto mode's check does not run in this session",
  nobody_to_ask: "outside auto mode, nobody could be asked to approve",
};

// The calls refused without auto mode's check, a line per reason. A reason newer than this build
// shows as Claude Code names it.
function uncheckedCalls(denials: SDKPermissionDenial[]): string[] {
  const tools = new Map<Unchecked, string[]>();
  for (const { auto_mode_unchecked: reason, tool_name: name } of denials)
    if (reason !== undefined) tools.set(reason, [...(tools.get(reason) ?? []), oneLine(name)]);
  return [...tools].map(([reason, names]) => {
    const why = uncheckedReason[reason] ?? reason;
    return `${calls(names.length)} refused unchecked (${[...new Set(names)].join(", ")}): ${why}`;
  });
}

const failure: Record<Exclude<SDKResultMessage["subtype"], "success">, string> = {
  error_during_execution: "execution error",
  error_max_turns: "turn limit",
  error_max_budget_usd: "budget limit",
  error_max_structured_output_retries: "no valid structured output",
};

interface Ending {
  headline: string;
  tone: Tone;
  details: string[];
}

// How a run ended: the icon and its color say whether it passed, the words whether Claude finished.
// The subtype says neither: an API error is a "success" too, with the error as its `result`.
function ending(message: SDKResultMessage): Ending {
  const failed = (why: string, details: string[]): Ending => ({
    headline: red(`✘ Failed${why}`),
    tone: "error",
    details,
  });
  if (message.subtype !== "success")
    return failed(`: ${failure[message.subtype] ?? message.subtype}`, message.errors);
  const { is_error: isError, terminal_reason: reason } = message;
  const unchecked = uncheckedCalls(message.permission_denials);
  const details = isError
    ? [...unchecked, "Claude Code reports the run as failed for this"]
    : unchecked;
  if (reason === "hook_stopped" || reason === "tool_deferred") {
    const headline = isError ? red("✘ Stopped by a hook") : brightYellow("! Stopped by a hook");
    return { headline, tone: "denied", details };
  }
  const finished = isError ? red("✘ Finished") : green("✔ Finished");
  // A Stop hook runs once Claude has replied
  const replied = reason === "completed" || reason === "stop_hook_prevented";
  if (replied && unchecked.length > 0)
    return { headline: finished + brightYellow(": unchecked calls"), tone: "denied", details };
  if (isError) return failed(reason === "api_error" ? ": API error" : "", [message.result]);
  return { headline: finished, tone: "plain", details: [] };
}

// When the usage limit a retry waits for resets. With the date: a seven_day limit can reset days after
// the line.
function resetNote({
  rate_limit_type,
  resets_at,
}: NonNullable<SDKAPIRetryMessage["usage_limit"]>): string {
  const at = new Date(resets_at * 1000).toISOString().slice(0, 16).replace("T", " ");
  return `${rate_limit_type === undefined ? "" : `${rate_limit_type} `}limit resets ${at} UTC`;
}

const seconds = (ms: number): string => `${Math.round(ms / 1000)}s`;

// How a task ended: a command's own summary, which holds its exit code, and how long it ran when the
// CLI says, or an agent's status and cost. An agent's summary is its last text, which its result
// already showed.
function taskEnd({
  status,
  reason,
  summary,
  usage,
  duration_ms: ms,
}: SDKTaskNotificationMessage): string {
  const why = reason === undefined ? "" : ` (${reason})`;
  if (usage === undefined)
    return [`${summary}${why}`, ...(ms === undefined ? [] : [seconds(ms)])].join(" · ");
  const uses = `${usage.tool_uses} tool use${usage.tool_uses === 1 ? "" : "s"}`;
  return [`background: ${status}${why}`, seconds(usage.duration_ms), uses].join(" · ");
}

const previewTone: Record<Tone, Color> = {
  plain: gray,
  error: red,
  stderr: brightYellow,
  denied: brightYellow,
  added: green,
  removed: red,
  hunk: gray,
};
const foldedTone: Record<Tone, Color> = {
  plain: (text) => text,
  error: (text) => text,
  stderr: brightYellow,
  denied: brightYellow,
  added: green,
  removed: red,
  hunk: gray,
};

// A /goal's state: cleared, or not met yet after some iterations.
function goalNote({ value }: SDKActiveGoalMessage): string {
  if (value === null) return "· goal cleared";
  const reason = value.last_reason === undefined ? "" : ` · ${value.last_reason}`;
  return `· goal: ${value.condition} · ${value.iterations} iterations${reason}`;
}

// Turns SDK messages into log lines, one message at a time. It keeps the calls it has seen, so a
// result can be put under its own call, and a subagent's messages under the Agent call.
export class Renderer {
  readonly #calls = new Map<string, Call>();
  // The calls refused whose tool_result has not come yet: it repeats the denial, so it prints nothing.
  readonly #denied = new Set<string>();
  // The calls the last printed line sits under. A line for another call first repeats its header.
  #context: string[] = [];
  #cwd = "";
  // The message.id of each assistant message shown, by uuid: the reply it is a block of.
  readonly #replies = new Map<string, string>();
  #out: string[] = [];

  // The log text for one message: whole lines and whole groups, or "" for one that prints nothing.
  // A message that makes the renderer throw prints one gray line in place of what it had rendered.
  render(message: StdoutMessage): string {
    this.#out = [];
    try {
      this.#message(message);
    } catch (error) {
      this.#out = [];
      this.#context = [];
      const name = error instanceof Error ? error.name : typeof error;
      this.#note(gray, `· unrenderable ${String(message.type)} message (${name})`);
    }
    return this.#out.map((line) => `${defuse(line)}\n`).join("");
  }

  #message(message: StdoutMessage): void {
    switch (message.type) {
      case "assistant":
        this.#assistant(message);
        break;
      case "user":
        this.#user(message);
        break;
      case "result":
        this.#summary(message);
        break;
      case "system": {
        if (message.subtype === "task_notification") {
          this.#taskNotification(message);
          break;
        }
        if (message.subtype === "permission_denied") {
          this.#denial(message);
          break;
        }
        const note = this.#systemNote(message);
        if (note !== undefined) this.#note(...note);
        break;
      }
      case "auth_status":
      case "conversation_reset":
        this.#note(gray, `· ${message.type}`);
        break;
      case "active_goal":
        this.#note(gray, goalNote(message));
        break;
      // The control protocol: requests, answers and heartbeats between the SDK and claude.
      case "control_request":
      case "control_response":
      case "control_cancel_request":
      case "keep_alive":
        break;
      // Progress and UI state, not transcript.
      case "stream_event":
      case "tool_progress":
      case "rate_limit_event":
      case "tool_use_summary":
      case "prompt_suggestion":
        break;
      default:
        this.#note(gray, unknownNote(message satisfies never));
    }
  }

  // The one line a system message prints, or undefined for one that prints nothing.
  #systemNote(
    message: Exclude<SystemMessage, SDKTaskNotificationMessage | SDKPermissionDeniedMessage>,
  ): [Color, string] | undefined {
    switch (message.subtype) {
      case "init":
        this.#cwd = message.cwd;
        return [gray, `✻ ${message.model} · ${message.cwd}`];
      case "api_retry": {
        const status = message.error_status === null ? "" : ` (${message.error_status})`;
        const retry = `· API retry ${message.attempt}/${message.max_retries}${status}: ${message.error}`;
        return [
          brightYellow,
          message.usage_limit ? `${retry} · ${resetNote(message.usage_limit)}` : retry,
        ];
      }
      case "session_writes_lost":
        return [
          brightYellow,
          `· session writes lost (${message.error_code}): ${message.lost.join(", ")}`,
        ];
      case "compact_boundary": {
        const { trigger, pre_tokens } = message.compact_metadata;
        return [gray, `✻ compacted (${trigger}) · ${pre_tokens} tokens before`];
      }
      case "informational":
        return [message.level === "warning" ? brightYellow : gray, `· ${message.content}`];
      case "notification":
        return [gray, `· ${message.text}`];
      case "local_command_output":
        return [gray, `· ${message.content}`];
      case "model_refusal_fallback":
        return [brightYellow, `· ${message.content}`];
      case "model_refusal_no_fallback":
        return [red, `· ${message.content}`];
      case "hook_response":
        return [message.outcome === "error" ? red : gray, hookNote(message)];
      case "elicitation_complete":
      case "memory_recall":
      case "mirror_error":
      case "worker_shutting_down":
        return [gray, `· system/${message.subtype}`];
      // Progress and UI state, not transcript.
      case "status":
      case "control_request_progress":
      case "hook_started":
      case "hook_progress":
      case "plugin_install":
      case "task_started":
      case "task_progress":
      case "task_updated":
      case "background_tasks_changed":
      case "thinking_tokens":
      case "session_state_changed":
      case "commands_changed":
      case "files_persisted":
        return undefined;
      default:
        return [gray, unknownNote(message satisfies never)];
    }
  }

  #assistant(message: SDKAssistantMessage): void {
    const chain = this.#chainOf(message.parent_tool_use_id);
    if (message.supersedes !== undefined && message.supersedes.length > 0) {
      this.#enter(chain);
      this.#line(chain.length, gray(`· replaces ${this.#replaced(message.supersedes)}`));
    }
    this.#replies.set(message.uuid, message.message.id);
    const start = this.#out.length;
    for (const block of message.message.content) {
      switch (block.type) {
        case "text": {
          const marker = message.error === undefined ? "●" : red("●");
          this.#prose(chain, marker, markdown(cleanLines(block.text)));
          break;
        }
        // Thinking without text (only a signature, the default) prints nothing.
        case "thinking":
          this.#prose(chain, gray("✻"), cleanLines(block.thinking).map(grayItalic));
          break;
        case "redacted_thinking":
          break;
        case "tool_use":
        case "server_tool_use":
        case "mcp_tool_use":
          this.#call(block.id, block.name, block.input, chain);
          break;
        default:
          this.#enter(chain);
          this.#line(chain.length, gray(`· ${block.type}`));
      }
    }
    if (message.aborted && this.#out.length > start)
      this.#out.push(`${this.#out.pop()} ${gray("(cut off)")}`);
  }

  // What a message replaces: earlier replies, or earlier messages when it names one that was not a
  // reply, such as a refused attempt's tool results.
  #replaced(uuids: string[]): string {
    const replies = new Set(uuids.map((uuid) => this.#replies.get(uuid)));
    if (replies.has(undefined))
      return uuids.length === 1 ? "an earlier message" : "earlier messages";
    return replies.size === 1 ? "an earlier reply" : `${replies.size} earlier replies`;
  }

  #user(message: SDKUserMessage | SDKUserMessageReplay): void {
    const chain = this.#chainOf(message.parent_tool_use_id);
    const content = message.message.content;
    if (typeof content === "string") {
      this.#userText(chain, content);
      return;
    }
    // tool_use_result belongs to the message, so it can only be told apart with one result in it.
    const results = content.filter((block) => block.type === "tool_result").length;
    for (const block of content) {
      switch (block.type) {
        case "tool_result":
          if (this.#denied.delete(block.tool_use_id)) break;
          this.#toolResult(block.tool_use_id, chain, (call) =>
            resultOutput(
              block.content,
              block.is_error === true,
              results === 1 ? message.tool_use_result : undefined,
              call,
            ),
          );
          break;
        case "text":
          this.#userText(chain, block.text);
          break;
        default:
          this.#enter(chain);
          this.#line(chain.length, gray(`› [${block.type}]`));
      }
    }
  }

  #summary(message: SDKResultMessage): void {
    const { headline, tone, details } = ending(message);
    const denied = message.permission_denials.length;
    const turns = `${message.num_turns} turn${message.num_turns === 1 ? "" : "s"}`;
    // total_cost_usd is the session's total so far, while turns and duration restart per result.
    // Grok Build does not always know it.
    const cost =
      message.total_cost_usd === undefined ? "" : ` · $${message.total_cost_usd.toFixed(2)}`;
    this.#enter([]);
    this.#line(
      0,
      [
        headline,
        ...(denied > 0 ? [brightYellow(`⚠️ ${calls(denied)} denied`)] : []),
        gray(`${turns} · ${seconds(message.duration_ms)}${cost}`),
      ].join(gray(" · ")),
    );
    const lines = details.flatMap((detail) => cleanLines(detail).map((text) => ({ text, tone })));
    if (lines.length > 0) this.#output(0, { lines });
  }

  // The chain a message's content sits under, from its parent_tool_use_id.
  #chainOf(parent: string | null): string[] {
    if (!parent) return [];
    const call = this.#calls.get(parent) ?? this.#unknownCall(parent, []);
    return [...call.chain, parent];
  }

  #unknownCall(id: string, chain: string[]): Call {
    const header = gray(`· unknown call ${truncate(oneLine(id), argumentWidth)}`);
    const call = { name: "", input: undefined, header, chain, returned: false };
    this.#calls.set(id, call);
    return call;
  }

  #call(id: string, name: string, input: unknown, chain: string[]): void {
    const argument = truncate(callArgument(name, input, this.#cwd), argumentWidth);
    const header = `${green("●")} ${bold(oneLine(name))}${argument === "" ? "" : `(${argument})`}`;
    this.#calls.set(id, { name, input, header, chain, returned: false });
    this.#enter(chain);
    this.#line(chain.length, header);
    this.#context = [...chain, id];
  }

  // A call's outcome under it, worked out once the call is known: its result, or its denial.
  #toolResult(id: string, messageChain: string[], outcome: (call: Call) => Output): void {
    const call = this.#calls.get(id) ?? this.#unknownCall(id, messageChain);
    this.#enter([...call.chain, id]);
    this.#output(call.chain.length, outcome(call));
    call.returned = true;
    // The call is done: anything printed for it later (a background Agent's subagent) repeats it.
    this.#context = call.chain;
  }

  // A task that outlived its call ends under it. One that ends before its call returns ran in the
  // foreground, and its result is about to show how it went.
  #taskNotification(message: SDKTaskNotificationMessage): void {
    const id = message.tool_use_id;
    const call = id === undefined ? undefined : this.#calls.get(id);
    if (id === undefined || call === undefined || !call.returned || message.skip_transcript) return;
    this.#enter([...call.chain, id]);
    this.#line(call.chain.length, gray("└"), taskColor[message.status](oneLine(taskEnd(message))));
    this.#context = call.chain;
  }

  // A refused call's outcome, shown as its result.
  #denial({
    tool_use_id: id,
    decision_reason_type: kind,
    message,
  }: SDKPermissionDeniedMessage): void {
    this.#toolResult(id, [], () => deniedOutput(kind, message));
    this.#denied.add(id);
  }

  // Makes `chain` the context, repeating the header of each call in it the log is not under.
  #enter(chain: string[]): void {
    let same = 0;
    while (same < chain.length && chain[same] === this.#context[same]) same++;
    for (let depth = same; depth < chain.length; depth++) {
      const id = chain[depth] as string;
      this.#line(depth, this.#calls.get(id)?.header ?? this.#unknownCall(id, []).header);
    }
    this.#context = chain;
  }

  // Tool output: its first three lines that are not blank under the call, then the whole output
  // folded into a group when the preview does not show all of it.
  #output(depth: number, output: Output): void {
    const { lines } = output;
    const nonBlank = (output.preview ?? lines).filter(({ text }) => cleanLine(text).trim() !== "");
    if (nonBlank.length === 0) {
      this.#line(depth, gray("└"), gray("(no output)"));
      return;
    }
    let cut = false;
    const preview = nonBlank.slice(0, previewLines).map(({ text, tone }) => {
      const plain = cleanLine(text);
      const shown = truncate(plain, previewWidth);
      cut ||= shown !== plain;
      return previewTone[tone](shown);
    });
    preview.forEach((text, index) => {
      this.#line(depth, gray(index === preview.length - 1 ? "└" : "│"), text);
    });
    const hidden =
      lines.filter(({ text }) => cleanLine(text).trim() !== "").length > preview.length;
    if (hidden || cut) this.#fold(lines);
  }

  #fold(lines: OutputLine[]): void {
    const count = `… ${lines.length} line${lines.length === 1 ? "" : "s"}`;
    // The log draws a group's triangle before its title and indents its lines by its own amount, so
    // a subagent's gutter in either would not line up with the one outside: a fold goes without it.
    this.#out.push(`::group::${gray(count)}`);
    for (const { text, tone, styled } of lines)
      this.#line(0, blank, styled ?? foldedTone[tone](text));
    this.#out.push("::endgroup::");
  }

  // The agent's text or thinking: `marker` on the first line, indented under it on the ones after.
  #prose(chain: string[], marker: string, lines: string[]): void {
    const start = lines.findIndex((line) => line.trim() !== "");
    if (start === -1) return;
    this.#enter(chain);
    lines.slice(start).forEach((line, index) => {
      this.#line(chain.length, index === 0 ? marker : blank, line);
    });
  }

  // A user turn: the prompt of a subagent, or a message injected into the run.
  #userText(chain: string[], text: string): void {
    const lines = cleanLines(text);
    if (lines.length === 0) return;
    this.#enter(chain);
    const shown = lines.slice(0, previewLines);
    shown.forEach((line, index) => {
      this.#line(chain.length, gray(index === 0 ? "›" : "│"), gray(truncate(line, previewWidth)));
    });
    if (
      lines.length > shown.length ||
      shown.some((line) => Array.from(line).length > previewWidth)
    ) {
      this.#fold(lines.map((line) => ({ text: line, tone: "plain" })));
    }
  }

  // A line of the renderer's own, colored whole. Parts of `text` may be untrusted, so all of it goes
  // through oneLine.
  #note(color: Color, text: string): void {
    this.#enter([]);
    this.#line(0, color(truncate(oneLine(text), previewWidth)));
  }

  #gutter(depth: number): string {
    return depth > 0 ? gray("│ ".repeat(depth)) : "";
  }

  // `marker` starts the line: never whitespace, never untrusted.
  #line(depth: number, marker: string, content = ""): void {
    this.#out.push(`${this.#gutter(depth)}${marker}${content === "" ? "" : ` ${content}`}`);
  }
}
