# render-agent-log — specification

## Problem

A Claude Code run in GitHub Actions leaves either nothing readable (`claude-code-action` default) or
one pretty-printed JSON object per SDK message (`show_full_output: true`). Dependency review run
36110129675 printed 1,492 lines of JSON for a 7-turn run. Upstream request
anthropics/claude-code-action#141 has been open since June 2025.

## Goal

Make the job log of a Claude Code run read like the Claude Code terminal: a `●` line per tool call, a
short `└` preview of its output, the full output folded into a collapsed group, the agent's text as
prose, and a one-line summary at the end.

**Scope: Claude Code and Grok Build, in GitHub Actions logs.** Other agents, HTML, local terminals and
step summaries are out of scope. Everything below is about Claude Code; [Grok Build](#grok-build) says
what differs there.

## Input contract

Both inputs are the Agent SDK's `SDKMessage` stream. There is no published JSON Schema for it; the
contract is the TypeScript declarations in `@anthropic-ai/claude-agent-sdk` (`sdk.d.ts`: a union of 39
message types at 0.3.282). Message bodies are Messages API types from `@anthropic-ai/sdk`. Tool inputs
and outputs are in `sdk-tools.d.ts`, generated upstream from JSON Schema that is not published.

- **Live:** `claude -p … --output-format stream-json --verbose`, one JSON message per line.
- **After the run:** `claude-code-action`'s `execution_file` output, a JSON array of the same messages.

The renderer reads stdin, or the file named by its one argument. An input whose first non-blank line
starts with `[` is an execution file, parsed whole; anything else is read line by line as it arrives.

The renderer imports these types and switches exhaustively over the type of what `claude` writes to
stdout: `SDKMessage`, plus `active_goal` and the control protocol between the SDK and `claude`, which
the wrapper sees (the SDK exports this union only as what a `Transport` reads). When a bump of
the SDK adds a message type, `tsc` fails in that PR, and that failure is the work item.
At runtime, a message the build did not know about prints as one gray line that says so. It is never
dropped silently and never crashes the renderer.

### Grok Build

`grok -p … --output-format streaming-messages-json` writes Claude's message format, so a Grok run is
translated into the messages above as it is read (`src/grok.ts`), and rendered like any other. A stream
is Grok's when its `init` has no `claude_code_version`. Grok publishes no types for the stream: the
contract is its headless guide (`~/.grok/docs/user-guide/14-headless-mode.md`, which each version
installs), the `ToolOutput` enum of `xai-org/grok-build`, which trails the releases by months, and the
real runs in `fixtures/grok`. What the translation does:

| In Grok's stream | Becomes |
|---|---|
| a tool result whose `content` is Grok's tool output as JSON | the text or the structured result Claude Code would send: a file, a diff, a command's output with its colors |
| a command, in the background too, with an exit code other than 0, which Grok does not mark as an error | an error: `Exit code N`, then its output |
| several results in one message | a message each |
| a call that did not run, by the texts Grok gives the model for it | `permission_denied`, counted on the summary line |
| a web search inside the reply | a call and its result |
| a `success` that ended in `max_tokens` or `refusal` | a yellow line before the summary that says so |
| a cost of 0, which Grok sends when it does not know it | no cost on the summary line |
| a tool output this build does not know | `· <type> (unknown tool output)`, then its text |

Two limits are Grok's. It sends a subagent's messages as if they were the main agent's, so they are not
nested, and a line under the first `spawn_subagent` call says so; results still sit under their own
calls. And an edit that replaces part of a line comes without the rest of that line, so its diff ends
where the replaced text does.

Grok's `stream-json` is another format, without a subagent's calls or a result for most
failed runs. Of it, only the text and a failure show, after a yellow line that names the right one.

## Output

| Message | Rendering |
|---|---|
| `system/init` | gray `✻ <model> · <cwd>` line, for each `init` (a resumed session sends another) |
| assistant `text` | `●` prose with a small Markdown subset turned into ANSI: bold, inline code (bold cyan), headings (bold), lists (markers kept), code fences (gray). Lines after the first are indented under it |
| assistant `thinking` | gray `✻` and gray italic text, indented like `text`. Thinking without text (only a signature, the default) prints nothing |
| assistant message with `aborted` (cut off before its `stop_reason`) | as usual, with a gray `(cut off)` after its last line |
| assistant message with `supersedes` | a gray `· replaces an earlier reply` line before it (`N earlier replies`, counting blocks that share `message.id` as one), or `· replaces earlier messages` (`an earlier message`) when a named message was not a reply shown, such as a refused attempt's tool results. The log cannot take back the lines of the messages it replaces |
| assistant `tool_use` | green `●` **Tool**(main argument, one line, ≤140 characters; a path under `cwd` relative to it) |
| user `tool_result` | up to 3 preview lines that are not blank, the last under `└` and the ones above it under `│` (gray, red if `is_error`; not Claude Code's `⎿`, which falls back to a wider font in the log). Then, when the preview does not show all of it, the full output in `::group::… N lines`, indented |
| Read result | a text file's `tool_use_result.file.content`, numbered from `startLine` and highlighted in a language rule 8 knows. The numbers are right-aligned, gray in the fold, and followed by two spaces, not the tool's tab. The preview skips blank lines. Other reads (images, PDFs, notebooks) show `content` |
| Edit/Write result | colored diff from `tool_use_result.structuredPatch` (a new file: its content as added lines). The preview shows the changed lines. In a highlighted language, a hunk's context lines are highlighted and its changed lines stay red and green whole, so they stand out; a new file is highlighted after a green `+` |
| Bash result | `stdout`, then `stderr` in bright yellow, from `tool_use_result`. On a failed call `tool_use_result` is a plain string, so it shows `content`, in red |
| result without `tool_use_result` (every subagent result) | Read, Edit and Write render as above from a `tool_use_result` rebuilt from the call's input and `content`: a Read from its numbered lines, a new file from the call's `content`, both exact. An Edit, or a Write over a file, shows the call's old and new text as removed and added lines, with no line numbers or context. Other tools show `content` |
| Agent result | the subagent's report: `tool_use_result.content`, without the frame and the usage that Claude Code puts around it in `content` for the model, or the tag naming the tools it used and the note on the files they saved (`savedFilesNote`). A subagent's own Agent call has no `tool_use_result`, so it shows `content` |
| a call started in the background (Bash with `backgroundTaskId`, Agent with `status: "async_launched"`) | gray `running in the background`; its end shows under the call from its `task_notification` |
| ToolSearch result | the name of each tool it loaded, from the `tool_reference` blocks of `content` |
| `system/permission_denied` | the refused call's result: bright yellow `⚠️ Denied (<decision_reason_type>): <message>` under the call, since the run goes on (no kind for `other`). The `tool_result` that follows carries the same message and prints nothing |
| user text | gray `›` and the text, previewed and folded like tool output: a subagent's prompt, or a message injected into the run |
| subagent messages (`parent_tool_use_id` set) | indented under the Agent call by a gray `│` per level. A fold, title and lines, has no gutter |
| `system/task_notification` | for a task that outlived its call (a background Bash or Agent call, whose result came first), a line under the call: a command's `summary`, which holds its exit code, and its seconds when the CLI sends `duration_ms`, or an agent's `background: <status>` with its seconds and tool uses (its `summary` is its last text, which the result showed), with `(<reason>)` when there is one; gray for `completed`, red for `failed`, bright yellow for `stopped`. Not its `output_file`. A task that ends before its call returns, or that sets `skip_transcript`, prints nothing: the result shows how it went |
| `result` | how the run ended, then gray `N turns · Ns · $X`. The icon and its color say whether the run passed, the words whether Claude finished: green `✔ Finished`, red `✘ Failed: <why>` with the error under it (an API error, which is a `success` to Claude Code, a limit, a crash), bright yellow `! Stopped by a hook` when a hook ended the run before Claude replied, or deferred a call. When calls were refused unchecked (`auto_mode_unchecked`): in auto mode without the check's verdict, or outside it when the call needed a person's approval in place of the check and nobody could be asked, Claude Code fails a run that finished, unless told not to: red `✘ Finished` or green `✔ Finished`, then bright yellow `: unchecked calls`, with a line per reason under it: `N calls refused unchecked (<tools>): <reason>`. A bright yellow `⚠️ N calls denied` follows any ending when calls were denied. A line per `result`: a run with background subagents sends several. Turns and duration count per result, while `total_cost_usd` is the session's total so far |
| `system/api_retry`, `session_writes_lost`, `compact_boundary`, `informational`, `notification`, `hook_response`, `local_command_output`, `model_refusal_*` | one line: bright yellow for a retry, lost session writes, a warning or a refusal fallback, red for a refusal or a failed hook, gray otherwise. A retry's line is its attempt, its status and the error, and when it waits for the usage limit, the limit (when named) and when it resets: `· five_hour limit resets 2026-12-26 04:40 UTC`, with the date, since a `seven_day` limit can reset days later. A hook's line is its name and outcome, or for a `SessionStart` hook that tells the user something (`systemMessage`), `<name> says: <message>` |
| `active_goal` | gray `· goal: <condition> · N iterations · <last reason>`, or `· goal cleared` |
| `control_request`, `control_response`, `control_cancel_request`, `keep_alive` | dropped: the control protocol between the SDK and `claude` |
| the other `task_*` messages, `tool_progress`, `rate_limit_event`, `thinking_tokens`, `stream_event`, and the other progress and UI-state messages listed in `src/render.ts` | dropped: they are progress, not transcript |
| anything else | gray `· <type> (unknown message type)` (`· system/<subtype> (unknown subtype)`), and `· unrenderable <type> message (<error>)` for a message the renderer fails to render |

Rules:

1. **A result always sits under its own call.** With parallel calls, the call's header is repeated
   above its result. A subagent's messages sit under the Agent call the same way: when other output
   came in between (background subagents interleave), the Agent's header is repeated. A result shown
   under the wrong command is the silent wrong answer this tool exists to prevent.
2. **Nothing the agent or its tools print can issue a workflow command.** The runner reads step output
   with .NET's `ReadLine`, which ends a line at `\r`, `\n` or `\r\n`. It runs a line as a command when
   it starts with `::` after leading whitespace (`ActionCommand.TryParseV2` trims first), or when it
   holds `##[` anywhere (`ActionCommand.TryParse`, the legacy syntax). Tool output, call arguments,
   agent text and paths are untrusted (changelogs, web pages), so:
   - Every line the renderer prints, except its own `::group::` and `::endgroup::`, starts with a
     character the renderer owns that isn't whitespace (`●`, `✻`, `✔`, `!`, `✘`, `└`, `│`, `›`, `·`), or with an
     SGR reset (`\x1b[0m`) and a space: the indent of folded output and of prose after its first
     line. ESC is not whitespace, so the runner's trim stops at it, and the log shows a plain indent.
     This relies on the runner parsing the line with its escape codes in it (true of `actions/runner`
     today, and not documented). If a runner update stripped them first, `hostile-output.jsonl` in
     the visual check would show it at once, as annotations. Untrusted text is split into lines
     where the runner splits them, and `\r` and the other control characters except `\t` are
     removed.
   - Each `##[` in untrusted text gets an SGR code that changes nothing (underline off) between its
     two `#`, so the runner does not parse it, and another after the `[`, for GitHub's log viewer. The
     viewer looks past the first and draws `##[group]`, `##[endgroup]`, `##[warning]` and `##[error]`
     as folds and red or yellow lines almost anywhere in a line, and drops the line's first
     characters. It does the same with `[command]`, `[section]`, `[verbose]`, `[group]` and
     `[endgroup]` without the `##`, in any case, so those get the code after their `[` too. The copied
     lines of an Actions log hold such markers, and so does code (`rows[group]`). The log still shows
     them as they were, and they copy without a stray character.

   There is no `::stop-commands::` block: the runner prints its start and end lines itself, in every
   group, and a block left open would leave the rest of the step's commands inert, including the
   action's own `::error::` in wrapper mode (#6). So every folded line needs its indent, and output
   copied from a fold starts each line with two spaces.
3. Only SGR escape sequences (colors) from tool output reach the log, and only in the folded full
   output: previews, call arguments and prose are plain text. Other escape sequences, their 8-bit C1
   forms included, are stripped.
4. Output is written once per message, so the live log keeps pace with the agent.
5. **Always close what you open.** An open group folds the rest of the step's log into it, the
   workflow's own `::error::` included. Each message goes out in one write that holds whole groups.
   On SIGTERM, SIGINT or SIGHUP the renderer stops reading, lets the write in flight finish, and
   exits with 128 plus the signal number. When its reader goes away (EPIPE) it exits at once, since
   nothing more reaches the log. A renderer killed by SIGKILL cannot close its group, so the wrapper
   (#6) does.
6. Secrets and the agent itself are outside what the renderer guards: it shows what
   `show_full_output` would, and [usage § Safety](usage.md#safety) says what that means.
7. **The renderer's own colors adapt to the theme.** The log gives each of the 16 named colors a
   shade per theme, so the renderer uses only those, plus bold and italic, and no 256-color or
   truecolor codes, whose shades are fixed. It never uses black (30), which is hard to read on the
   dark theme, or dim (2), which the log renders as normal text. Inline code is bold cyan: cyan alone
   blends into the text on the light theme (#1).
   Gray is the one exception, a fixed 256-color gray (244, `#808080`): no named color is gray in both
   themes. Bright black (90) is `#393f46` on the light theme, nearly its text color, and white (37) is
   the dark theme's text color (GitHub's Primer palette).
   Tool output keeps its own colors (rule 3).
8. **File content is highlighted by the file's path, never by its content**: a wrong guess is worse
   than none. The language comes from `filePath` in `tool_use_result` (Read, Edit, Write): by a few
   whole names (`Dockerfile`, `.bashrc`), else by extension, among the names and aliases of every
   language highlight.js has. An extension that several common languages use (`.m`, `.v`, `.cls`)
   stays plain; `src/highlight.ts` lists these. Highlighting is only in the fold: previews stay
   plain (rule 3), and a file's own escape codes are removed before it is highlighted. The token
   classes and their colors, all from rule 7:

   | Class (highlight.js scope) | Style |
   |---|---|
   | comment, quote, doctag | gray italic |
   | keyword, name (a tag's), bullet, template tag and variable | magenta |
   | string, regexp, code (Markdown) | cyan |
   | number, literal, symbol, variable, attr, attribute, property, meta, link | blue |
   | title (function, class), type, built_in, CSS class and id | yellow |
   | section (a heading), strong | bold |
   | emphasis | italic |
   | addition, deletion (a `.diff` file) | green, red |
   | subst (`${…}` in a template string), operator, punctuation, params | default |

   A file is highlighted as a whole, so a token may span lines, and each line ends with its styles
   off. A hunk is highlighted from its first line, not from the file's start: a hunk that starts
   inside a block comment or a string is highlighted wrong until that token ends.

## Packaging

One TypeScript package, bundled with esbuild to `dist/`. `main` does not hold it: each release
commits it on top of the released source, in a commit only its tags point at. The CLI and the Action
share one chunk, `dist/chunk.js`, which holds the renderer and highlight.js (BSD-3-Clause, see
[NOTICE](../NOTICE)) with all its languages.

The Action, `SwissConnection/render-agent-log@v1`, runs on `node24`, so no runner needs an install
step. Its modes:

- `with: execution-file: ${{ steps.claude.outputs.execution_file }}` renders a finished run, for
  `claude-code-action` users (anthropics/claude-code-action#141's audience).
- Without inputs, it puts the CLI on `PATH` for live piping:
  `claude -p … --output-format stream-json --verbose | render-agent-log`.
- The same step also sets the `wrapper` output, passed to `claude-code-action` as
  `path_to_claude_code_executable`, or to another Agent SDK host as `cli_path`
  (`pathToClaudeCodeExecutable`): a wrapper around `claude` that renders a copy of its stream into
  the step's log, Linux only. It runs the `claude` that `claude-code-action` ships, or the one the
  `claude` input names, which the Action sets for the job's later steps. How it does that and how it
  fails safe is in
  [`wrapper/claude-wrapper`](../wrapper/claude-wrapper).

The CLI is the Action's live mode, not a separate deliverable.

## Engineering

- **Language:** TypeScript (strict), Node 24. It is the only language with the official types, and
  JavaScript actions run on every runner without setup.
- **Tools:** Biome (lint and format), Vitest, esbuild, and the SDK as a pinned devDependency.
- **Tests:** golden files rendered from fixtures, plus targeted cases for the silent wrong answers:
  parallel-call attribution, errors staying red, subagent nesting, the unknown-type line, injected
  `::error::` / `::add-mask::` / `::endgroup::` / `##[…]` staying inert (checked by applying the
  runner's rules to the output), a renderer stopped mid-group still closing it, and, for every
  language highlight.js has, highlighting that changes colors and never text. No tests that restate
  the code.
- **Fixtures:** real runs, sanitized, plus hand-made streams of hostile output. The READMEs of
  [`fixtures/claude`](../fixtures/claude/README.md) and [`fixtures/grok`](../fixtures/grok/README.md)
  say what each covers and how to capture one.
