# render-agent-log

**See what Claude did in GitHub Actions, and why a green run did nothing.**

A GitHub Action that turns a `claude-code-action` or `claude -p` run into a log you can read: one line
per tool call, with basic highlighting and fold-away blocks for the details. It works live, while the
agent runs, or on a finished run.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark.png">
  <img alt="A Claude Code run in the GitHub Actions log: a failing test, the files it read with one expanded and syntax-highlighted, the edit as a diff, the tests passing, and a summary line" src="docs/images/demo-light.png">
</picture>

That is Claude fixing a failing test in [`demo/`](demo/), inside `claude-code-action`. You can check
out the log above [in this run](https://github.com/SwissConnection/render-agent-log/actions/runs/45712489381/job/139550170967#step:6:282).
[`demo.yml`](.github/workflows/demo.yml) is the whole workflow.

---
<br/>

## Why

Out of the box, a Claude Code run in CI logs either its final answer or, with `claude-code-action`'s
`show_full_output`, every message the agent exchanged, pretty-printed as JSON. The first tool call of
a run like the one above looks like this:

```jsonc
{
  "type": "assistant",
  "message": {
    "model": "claude-sonnet-5",
    "id": "msg_011CfRipsU9MarjeE4ScQqz6",
    "type": "message",
    "role": "assistant",
    "content": [
      {
        "type": "tool_use",
        "id": "toolu_01UkUTsHSEaidHTufKEuYXbG",
        "name": "Bash",
        "input": {
          "command": "cd demo && npm test --silent 2>&1 | tail -80"
        },
        // … 36 more lines of ids, token usage and metadata
```

That is 51 lines, and the whole run is about 1,000. render-agent-log prints the same call as

```text
● Bash(cd demo && npm test --silent 2>&1 | tail -80)
```

and the whole run in 27 lines, with each tool's full output one click away.

**Green, but nothing happened?** A common cause is a tool call that was denied: Claude carries on
without it, and the run still ends in `success`. The log shows a denied call where it happened
([run](https://github.com/SwissConnection/render-agent-log/actions/runs/45712273183/job/139549433247#step:7:220)):

<img alt="A Bash call to chmod with a yellow line under it, Denied: This command requires approval, and Claude saying the script is not executable" src="docs/images/denied.png" width="732">

**Or `display_report`?** `claude-code-action`'s `display_report: true` needs no extra step and writes a
report to the run's summary page. It comes after the run, shows each call's input as JSON, and cuts a
result at 3,000 characters. Use it for an occasional look at a run on trusted input (its own
condition), and render-agent-log to watch a run or debug one.

---
<br/>

## Quick start

On a Linux runner, add one step before `claude-code-action` and pass its `wrapper` output on:

```yaml
- uses: SwissConnection/render-agent-log@v1
  id: render

- uses: anthropics/claude-code-action@v1
  with:
    claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
    path_to_claude_code_executable: ${{ steps.render.outputs.wrapper }}
    # Keeps auto mode on: see below
    claude_args: --permission-mode auto
    prompt: …
```

If you already have `claude_args`, add `--permission-mode auto` to it. It keeps `claude-code-action`'s
default since v1.0.273, auto mode, where a safety review decides the tool calls no allow rule covers.
Setting `path_to_claude_code_executable` turns that default off, in case that `claude` is too old for
it; the wrapper runs the one the action ships, which isn't. Leave the flag out if your workflow sets
its own permission mode, in `claude_args` or `settings`, or
[ran without auto mode](https://github.com/anthropics/claude-code-action/blob/main/docs/usage.md#when-auto-mode-doesnt-apply)
before you added the wrapper, for example because it sets `allowed_bots` or `allowed_non_write_users`,
or pins an older version.

The run now renders in the log of the `claude-code-action` step as it happens. Leave
`show_full_output` off, or you get the JSON as well. Even with it off, `claude-code-action` prints the
run's result as JSON after the `✻` summary line; that comes from the action itself, and
render-agent-log can't suppress it.

**To try it without changing how Claude runs**, on any runner, render the finished run instead. Give
your `claude-code-action` step an `id`, here `claude`, and add one step after it:

```yaml
- uses: SwissConnection/render-agent-log@v1
  if: always() && steps.claude.outputs.execution_file != ''
  with:
    execution-file: ${{ steps.claude.outputs.execution_file }}
```

Pin the Action to a release: `@v1` follows the latest `v1.x.y`, and a release's commit SHA fixes it.
`@main` does not work, since only a release holds the built Action.

---
<br/>

## How it works

Claude Code reports a run as a stream of JSON messages (`stream-json`, typed by the Agent SDK): what
the agent says, each tool call, each result, and a summary at the end. render-agent-log reads that
stream and writes log lines: a `●` line per call, the first three lines of its output under it, the
full output in a collapsible group, and a `✻` line with turns, time and cost. It gets the stream in
one of three ways:

| Mode | Where the stream comes from | Live | Runners |
|---|---|---|---|
| **Wrapper** | `claude-code-action` or another Agent SDK host, through the path it starts `claude` from | yes | Linux |
| **CLI** | `claude -p … --output-format stream-json`, piped into `render-agent-log` | yes | any |
| **Execution file** | `claude-code-action`'s `execution_file` output | after the run | any |

**Wrapper.** `claude-code-action` runs `claude` and reads its output itself, so nothing reaches the
log while it runs. The wrapper stands in for `claude`: it runs the real one, passes its output to the
action unchanged, and writes a rendered copy into the step's log. To reach that log from inside the
action it writes to the action process's standard output through `/proc`, which only Linux has. On
macOS and Windows runners the `wrapper` output is empty, the Action prints a warning, and
`claude-code-action` runs unrendered; use the CLI or the execution file there.

Any other program built on the Agent SDK can use the wrapper the same way, as long as its standard
output is the step's log, not piped or redirected. Pass the `wrapper` output as the SDK's
`cli_path` (Python) or `pathToClaudeCodeExecutable` (TypeScript). The wrapper runs the `claude` that
`claude-code-action` ships, so a host with its own names it in the `claude` input. The input holds
for every later step of the job, so a `claude-code-action` step after it runs that `claude` too, and
a later setup step without the input does not undo it:

```yaml
- uses: SwissConnection/render-agent-log@v1
  id: render
  with:
    claude: scripts/claude # your claude, or a script that runs it

- env:
    CLAUDE_CLI: ${{ steps.render.outputs.wrapper }} # your program's cli_path
  run: python agent.py
```

**CLI.** If you run `claude -p` yourself, the stream is already on standard output. Pipe it through:

```yaml
- uses: SwissConnection/render-agent-log@v1

- shell: bash # adds pipefail, so the step fails when claude does
  run: claude -p "…" --output-format stream-json --verbose | render-agent-log
```

The Action puts `render-agent-log` on `PATH` for the job's later steps. It runs on the Node.js that
runs the Action, so the runner needs none of its own.

**Execution file.** `claude-code-action` also saves the run to a file when it finishes, and a later step
renders that file, as in the [quick start](#quick-start).

---
<br/>

## What the log shows

Each screenshot links to the line in the run it came from.

**Full output, folded.** Each call shows its first three lines; the rest is one click away. An edit
shows the changed lines, and the fold holds the whole diff.
([run](https://github.com/SwissConnection/render-agent-log/actions/runs/45712489381/job/139550170967#step:6:376))

<img alt="An Edit call with its changed lines, and the expanded fold holding the full diff" src="docs/images/fold-diff.png" width="640">

**Syntax highlighting.** In the fold, a file that Claude reads or writes is highlighted by its
name, in any of the [190-odd languages](https://github.com/highlightjs/highlight.js/blob/main/SUPPORTED_LANGUAGES.md)
highlight.js knows. A diff keeps its changed lines red and green whole and highlights the code
around them. Output that Claude prints with `cat` is not a file read, so it stays plain.
([run](https://github.com/SwissConnection/render-agent-log/actions/runs/45712489381/job/139550170967#step:6:332))

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/highlighting-dark.png">
  <img alt="Two Read calls and an Edit call: the file in the fold highlighted with numbered lines, and the diff's context highlighted around its red and green changed lines" src="docs/images/highlighting-light.png" width="658">
</picture>

**Subagents.** A subagent's calls sit under the Agent call that started it, one `│` per level. When
subagents run in the background and their messages interleave, each line still lands under its own
Agent call, and a tool result always sits under its own call.
([run](https://github.com/SwissConnection/render-agent-log/actions/runs/45712273183/job/139549433247#step:9:7))

<img alt="An Agent call with the subagent's Grep and Glob calls nested under it" src="docs/images/subagent.png" width="760">

**Failures.** Failed tool calls and a run that ends in an error are red, with the reason under the
summary line.
([run](https://github.com/SwissConnection/render-agent-log/actions/runs/45712273183/job/139549433247#step:13:7))

<img alt="A run that hit its turn limit: the summary line in red with the error under it" src="docs/images/max-turns.png" width="640">

**Tool output can't issue workflow commands.** GitHub runs any log line that starts with `::`, so a
changelog, a web page or a test that prints `::error::` or `::add-mask::` would otherwise add
annotations or hide text in your log. Here they print as text.
([run](https://github.com/SwissConnection/render-agent-log/actions/runs/45712273183/job/139549433247#step:16:11))

<img alt="Tool output containing ::error:: and ::add-mask:: lines, shown as plain text" src="docs/images/hostile-output.png" width="640">

The visual check renders every fixture the tests use, on every change to `main`.
[Its run for this release](https://github.com/SwissConnection/render-agent-log/actions/runs/45712273183/job/139549433247)
shows the rest: parallel calls whose results come back out of order, thinking, and an execution file.

---
<br/>

## Safety

**Workflow commands.** Every line render-agent-log prints starts with a character of its own (`●`,
`│`, `└`, `✻`, `›`, `·`) or, where the log shows an indent, with an invisible color code, and line
breaks inside tool output, including a bare `\r`, become new lines that start the same way. So
nothing a tool prints can reach the start of a log line, which is where GitHub looks for `::`
commands. The older `##[…]` syntax, which GitHub also finds mid-line, is broken up with an invisible
color code and a zero-width space, so a copied Actions log neither runs nor draws folds and errors.
That guards against output that happens to contain commands, not against the agent itself: an agent
with a shell can write workflow commands into the log directly, with or without this Action.

**The wrapper and your token.** The wrapper runs in the step that holds the Claude token, so
whatever `path_to_claude_code_executable` or `cli_path` points at can read that token, and so can the
`claude` it runs. Pass the `wrapper` output, which points at this Action's own copy, fixed by the
`uses:` ref. In a workflow that checks out a pull request, point neither of them nor the `claude`
input into the checked-out tree: that is code the pull request's author wrote. The wrapper reads the
`claude` input's file each time it runs, so a later step that checks out another ref puts that ref's
file in its place. (Like any action's files, the Action's copy is only as safe as the job's earlier
steps.)

**Secrets.** The rendered log shows what `show_full_output: true` would show: tool calls, tool output
and the agent's text. GitHub still masks each secret it knows, but only verbatim. A secret that a
tool prints encoded, split or transformed shows in the log, with or without this Action, so keep
secrets away from the agent's tools in the first place.

**If the renderer fails.** The run doesn't depend on it. If the renderer dies or hangs, the run
completes and only the rendering stops. If it dies halfway through a folded group, the wrapper
closes the group, so the action's own `::error::` lines still become annotations.

---
<br/>

## Reference

| Name | | |
|---|---|---|
| `execution-file` | input | A finished run to render: `claude-code-action`'s `execution_file`, or a `stream-json` file. Without it, the Action sets up the live modes. |
| `stream-copy` | input | Live modes only: a file the wrapper appends the raw `stream-json` to, for debugging. Off by default, since it copies every tool output to disk. |
| `claude` | input | Wrapper only: the `claude` the wrapper runs, in place of the one `claude-code-action` ships, for a host that starts its own through the Agent SDK. A relative path is from the workspace. It holds for every later step of the job, `claude-code-action`'s included, and the wrapper reads the file anew each time it runs. |
| `wrapper` | output | Live modes only, Linux only: the path to pass to `claude-code-action` as `path_to_claude_code_executable`, or to another Agent SDK host as `cli_path` (`pathToClaudeCodeExecutable`). |

---
<br/>

## Status

- **Claude Code only.** The stream format is Claude's own; another agent would need an adapter.
- **Tested on Ubuntu runners.** The CLI and the execution file use nothing Linux-specific and should
  work on macOS and Windows (the CLI from a `bash` step), but only Linux is exercised in CI.
- **The wrapper follows `claude-code-action`.** It relies on how the action starts `claude`
  ([#2](https://github.com/SwissConnection/render-agent-log/issues/2) has the details), so an action
  update can break the live rendering. If the action starts `claude` some other way, the wrapper
  warns and runs it unrendered; if the action stops shipping `claude` where the wrapper looks for it,
  the step fails with an error naming the path.
- **`v1`.** Its inputs and outputs stay as they are within `v1`; a change that breaks them is `v2`.
  The log itself keeps improving in minor and patch releases.

The design is in [docs/spec.md](docs/spec.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

Licensed under Apache-2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)).
