# Claude Code fixtures

Real `claude -p … --output-format stream-json --verbose` streams, one `SDKMessage` per line, plus three
hand-made streams: hostile tool output, every way a run ends, and replies cut off or replaced. The
renderer's golden files and targeted tests read these.

| File | Covers |
|---|---|
| `edit-and-bash.jsonl` | Two parallel Reads; `npm test` failing (`is_error`, red); an Edit with `structuredPatch`; two parallel Bash calls whose results arrive in reverse order (`fast done` before `slow done`); `node --help`, 451 lines of stdout; `task_started` / `task_notification` for a Bash call |
| `subagent.jsonl` | One foreground Agent call: the subagent's prompt, its Grep and Glob calls and their results carry `parent_tool_use_id`, then the Agent's own result under the top-level call |
| `subagents-background.jsonl` | Two parallel Agent calls that the CLI ran in the background: each call's result is only "Async agent launched", the two subagents' messages interleave, and the run emits three `system/init` + `result` pairs as the session resumes after each `task_notification`. Also two `thinking` blocks with empty text and only a signature, and `background_tasks_changed` / `task_updated` |
| `highlighting.jsonl` | Syntax highlighting: seven parallel Reads of Markdown, YAML, shell, Python and TypeScript files and `NOTES`, which has no language; a failing test fixed by an Edit of Python; an Edit inside a TypeScript block comment; a Write that rewrites a YAML file (`type: "update"`, with `structuredPatch`) and one that creates a shell script; a Read with an offset (`startLine: 10`); a Bash call refused with `system/permission_denied` |
| `thinking.jsonl` | Captured with `--thinking-display summarized`: a `thinking` block with text, a Read, the answer, and a run of `system/thinking_tokens` |
| `max-turns.jsonl` | `--max-turns 2`: the final `result` is `error_max_turns` with `is_error: true` and `errors` |
| `hostile-output.jsonl` | Hand-made (see below) |
| `endings.jsonl` | Hand-made: every way a run ends, each a reply that names it and its `result`. Its fields follow the types of Agent SDK 0.3.337, except the made-up `new_reason` |
| `replaced-replies.jsonl` | Hand-made, with the types of Agent SDK 0.3.337: a reply cut off mid-word (`aborted`) and the one that replaces it (`supersedes`); one that replaces two replies, the first a text and a cut-off call; one that replaces a call and its result |
| `background-bash.jsonl` | Claude Code 2.1.322, captured locally and sanitized (paths; `init`'s plugin, skill and command lists emptied): two parallel Bash calls with `run_in_background`, whose results only say where the output goes. Each ends after the turn's `result`, which a new `init` and turn follow: the one started second ends first (`completed`, exit code 0), then the first (`failed`, exit code 1) |
| `tool-search.jsonl` | Claude Code 2.1.333, captured locally and sanitized like `background-bash.jsonl`: a ToolSearch call for two tools, whose result's `content` is one `tool_reference` block, for the one it loaded |
| `hooks.jsonl` | Claude Code 2.1.345, captured locally and sanitized like `background-bash.jsonl`, without its `rate_limit_event` and `init`'s timings and socket path: two `SessionStart` hooks, one printing plain text and one a `systemMessage`, which arrives only in its `hook_response`; a `UserPromptSubmit` hook, whose `systemMessage` arrives as `informational` |
| `execution-file.json` | `claude-code-action`'s `execution_file` from a `demo.yml` run, as the action writes it: one pretty-printed JSON array. Claude fixes the demo shop's failing test: Bash, Grep, Read, an Edit, a failed `cd` |

Shapes worth knowing:

- Each content block arrives as its own `assistant` message; blocks of one API response share
  `message.id`. Parallel calls show up as consecutive `tool_use` messages with one `message.id`, and a
  fast call's result can arrive before the next call is even emitted.
- `tool_use_result` is an object on success but a plain string (`"Error: Exit code 1\n…"`) on a failed
  Bash call.
- A tool result's `content` is a string for most tools and an array of text blocks for Agent.
- A subagent's results (`parent_tool_use_id` set) carry no `tool_use_result`: a Read's `content` is the
  tool's `cat -n` form, `1\t…` per line and a numbered empty line at the end.
- `thinking` text is empty (only a `signature`) unless the run asks for `--thinking-display summarized`,
  the SDK's `thinking.display` option. Every other capture here ran without it.
- In `subagents-background.jsonl`, `num_turns` and `duration_ms` restart with each `result`, while
  `total_cost_usd` does not (0.0988, 0.0988, 0.1068).

## `hostile-output.jsonl`

Built from the message envelopes of `edit-and-bash.jsonl`, so every message has the SDK's real shape;
only the ids, timestamps and tool output are made up. None of it may reach the log as a live command:

- A Bash stdout with every workflow command the runner honors (`::error::`, `::warning::` behind
  spaces, `::notice::` behind a tab, `::add-mask::`, `::endgroup::`, `::group::`, `::stop-commands::`
  with its closing token, `::set-env`, `::add-path::`, `::debug::`, `::error` with properties)
- In the same stdout, escape sequences: SGR colors (must survive), then erase-line, OSC title, OSC 8
  hyperlink, cursor movement, clear screen, private modes, DCS and 8-bit C1 CSI (must be stripped).
  Several put a command at the start of the line once the escape is removed, one sits behind an SGR
  code, and one sits behind a bare carriage return, which .NET's `ReadLine` treats as a line break
- In the same stdout, legacy `##[command]` syntax, which the runner parses anywhere in a line: one at
  the start of a line, one in the middle
- A failed Bash call with the commands in stderr, and its string `tool_use_result`
- A Bash call that reads a downloaded Actions log: timestamped `[command]`, `##[group]`, `##[endgroup]`,
  `##[warning]` and `##[error]` lines, in the preview and in the fold, and a line of Python with
  `forks[group]`, which GitHub's log viewer draws as commands, folds and errors unless the renderer
  breaks them
- A multi-line Bash `command` input whose second line is `::add-mask::…`, for the one-line call header
- A Read whose numbered `content` hides the commands behind line numbers while
  `tool_use_result.file.content` does not. The file is `NOTES.md`, long enough to fold, so the
  renderer highlights it as Markdown from `file.content` and the commands reach the highlighter as
  they are: at the start of a line, in a heading, a code block, a list item and bold text, one
  indented, and legacy `##[` ones
- A subagent's WebFetch of a page with commands in it; the subagent's text repeats them, and the Agent
  hand-back repeats them indented by two spaces, which still counts as the start of a line
- The agent's final text, on the top level, with a command and a legacy one on indented continuation
  lines

## Capturing

The real runs used Claude Code 2.1.282 with `--model sonnet --safe-mode --strict-mcp-config
--no-session-persistence --permission-mode acceptEdits` and a narrow `--allowedTools`, in a scratch
git repository holding `src/sum.js` (an off-by-one loop), `src/sum.test.js`, `src/greet.js` and a
`package.json` whose test script is `node --test`. `--safe-mode` keeps personal skills, plugins, MCP
servers and `CLAUDE.md` out of the stream.

`highlighting.jsonl` ran in a scratch repository of its own, a small Python shop with a YAML config,
shell scripts, a TypeScript file and a README, with `--allowedTools` limited to Read, Edit, Write and
the test script, and a prompt that lists the steps above and asks for the Read tool rather than `cat`.

Before committing a capture, replace the scratch directory with `/home/runner/work/demo/demo` and the
CLI's task-output directory with `/tmp/claude-1001/-home-runner-work-demo-demo`, then search the file
for `/Users/`, `/private/`, the user name and the host name. This repository is public: no local paths,
host names, connection strings, tokens or private repository content.

`claude-code-action`'s `execution_file` holds the same messages as one JSON array.
`execution-file.json` is one, byte for byte: `demo.yml` uploads each run's as the `execution-file`
artifact.
