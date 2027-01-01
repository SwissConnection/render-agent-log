# Usage

Claude Code reports a run as a stream of JSON messages (`stream-json`). render-agent-log turns that
stream into log lines, and gets it in one of three ways:

| Mode | Where the stream comes from | Live | Runners |
|---|---|---|---|
| [Execution file](../README.md#quick-start) | the file `claude-code-action` saves when it finishes | no | any |
| [Wrapper](#live) | `claude-code-action`, or another Agent SDK program, as it runs | yes | Linux |
| [CLI](#claude--p) | `claude -p`, or [`grok -p`](#grok-build), piped into `render-agent-log` | yes | any |

`@v1` follows the latest `v1.x.y`; a release's commit SHA fixes it. `@main` does not work, since only a
release holds the built Action.

## Live

Add one step before `claude-code-action` and pass its `wrapper` output on:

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

The run renders in the `claude-code-action` step's log. Leave `show_full_output` off, or you get the
JSON as well. The action still prints the run's result as JSON at the end; render-agent-log can't
suppress that.

### Auto mode

Since v1.0.273, `claude-code-action` runs Claude in auto mode: a safety review decides the tool calls
no allow rule covers. Setting `path_to_claude_code_executable` turns that off, and those calls are
denied. `--permission-mode auto` turns it back on; if you already have `claude_args`, add it there.

Leave it out if your workflow:

- sets its own permission mode, in `claude_args` or `settings`
- sets `allowed_bots` or `allowed_non_write_users`
- pins a `claude-code-action` older than v1.0.273
- ran without auto mode for [another reason](https://github.com/anthropics/claude-code-action/blob/main/docs/usage.md#when-auto-mode-doesnt-apply)
  before you added the wrapper

Since Claude Code 2.1.337, a run fails when auto mode could not check a call, even though Claude
finished: the log says `✘ Finished: unchecked calls`, and why. Set
`CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR=1` in the step's `env` to keep such a run from failing
the step.

### How the wrapper works

`claude-code-action` reads Claude's output itself, so nothing reaches the log while it runs. The wrapper
stands in for `claude`: it runs the one the action ships, passes its output on unchanged, and writes a
rendered copy to the action's standard output through `/proc`, which only Linux has. On macOS and
Windows the `wrapper` output is empty, and the action runs unrendered with a warning.

This relies on how the action starts `claude`
([#2](https://github.com/SwissConnection/render-agent-log/issues/2)), so an action update can break it.
If the action starts `claude` some other way, the wrapper warns and runs it unrendered. If `claude` is
no longer where the wrapper looks, the step fails with an error naming the path.

If the renderer dies or hangs, the run still completes; only the rendering stops.

### Other Agent SDK programs

Pass the `wrapper` output as the SDK's `cli_path` (Python) or `pathToClaudeCodeExecutable`
(TypeScript), and name your `claude` in the `claude` input. The program's standard output must be the
step's log, not piped or redirected.

```yaml
- uses: SwissConnection/render-agent-log@v1
  id: render
  with:
    claude: scripts/claude # your claude, or a script that runs it

- env:
    CLAUDE_CLI: ${{ steps.render.outputs.wrapper }} # your program's cli_path
  run: python agent.py
```

## `claude -p`

```yaml
- uses: SwissConnection/render-agent-log@v1

- shell: bash # adds pipefail, so the step fails when claude does
  run: claude -p "…" --output-format stream-json --verbose | render-agent-log
```

The Action puts `render-agent-log` on `PATH` for the job's later steps. The runner needs no Node.js of
its own.

## Grok Build

```yaml
- uses: SwissConnection/render-agent-log@v1

- shell: bash # adds pipefail, so the step fails when grok does
  env:
    XAI_API_KEY: ${{ secrets.XAI_API_KEY }}
  run: grok -p "…" --no-auto-update --output-format streaming-messages-json | render-agent-log
```

The format is `streaming-messages-json`; Grok's `stream-json` is a different one. Grok does not say which
messages are a subagent's, so they are not nested under the call that started it. The wrapper is for
Claude only.

## Inputs and outputs

| Name | | |
|---|---|---|
| `execution-file` | input | A finished run to render: `claude-code-action`'s `execution_file`, or a `stream-json` file. Without it, the Action sets up the live modes. |
| `stream-copy` | input | Wrapper only: a file to append the raw `stream-json` to, for debugging. It copies every tool output to disk. |
| `claude` | input | Wrapper only: the `claude` to run in place of the one `claude-code-action` ships. A relative path is from the workspace. It holds for every later step of the job, `claude-code-action`'s included, and a later setup step without the input does not undo it. |
| `wrapper` | output | Linux only: the path to pass as `path_to_claude_code_executable`, `cli_path` or `pathToClaudeCodeExecutable`. |

## More of the log

**Syntax highlighting**, by file name, for files Claude reads or writes. What it prints with `cat`
stays plain.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/highlighting-dark.png">
  <img alt="Two Read calls and an Edit call: the file in the fold highlighted with numbered lines, and the diff's context highlighted around its red and green changed lines" src="images/highlighting-light.png" width="658">
</picture>

**How the run ended**, on the summary line. The icon and its color say whether the run passed, the words
whether Claude finished, and yellow marks what to look at.

| Summary line | What happened |
|---|---|
| `✔ Finished` | Claude finished. Whether it did the task well is for you to judge |
| `✘ Finished: unchecked calls` | Claude finished, but some calls were refused unchecked: [auto mode](#auto-mode) could not check them, or, outside it, nobody could approve them. Claude Code fails the run. `✔` if you told it not to |
| `! Stopped by a hook` | One of your hooks ended the run before Claude replied, or deferred a call. `✘` if calls went unchecked too |
| `✘ Failed: …` | An API error, a limit or a crash cut Claude off |

`⚠️ N calls denied` follows any of them when calls were denied.

<img alt="Four endings: Finished in green, Finished with 1 call denied in yellow, a red Finished with unchecked calls and the reason in yellow, and the same with a green Finished" src="images/endings.png" width="726">

<img alt="A run that hit its turn limit: Failed, turn limit in red on the summary line, with the error under it" src="images/max-turns.png" width="622">

The [visual check](https://github.com/SwissConnection/render-agent-log/actions/workflows/visual-check.yml?query=branch%3Amain)
renders every fixture the tests use; its latest run shows the rest.

## Safety

**Secrets.** The log shows what `show_full_output: true` would: tool calls, tool output and the agent's
text. GitHub masks the secrets it knows, but only verbatim: one that a tool prints encoded, split or
transformed shows. Keep secrets away from the agent's tools.

**The wrapper and your token.** Whatever `path_to_claude_code_executable` or `cli_path` points at can
read the Claude token, and so can the `claude` it runs. The `wrapper` output points at this Action's own
copy, fixed by the `uses:` ref, and is only as safe as the job's earlier steps. In a workflow that
checks out a pull request, never point these or the `claude` input into the checked-out tree: that is
code the pull request's author wrote. The wrapper reads the `claude` input's file each time it runs, so
a later checkout of another ref replaces it.

**Workflow commands.** GitHub runs log lines that start with `::`, so a web page or a test that prints
`::error::` or `::add-mask::` could add annotations or hide text. Here they print as text, and so does
the older `##[…]` syntax ([how](spec.md#output)). This does not guard against the agent itself: with a
shell, it can write workflow commands into the log directly, with or without this Action.

<img alt="Tool output containing ::error:: and ::add-mask:: lines, shown as plain text" src="images/hostile-output.png" width="640">

## Limits

- **Claude Code and Grok Build only.** Another agent would need an adapter.
- **Tested on Ubuntu runners.** The CLI (from a `bash` step) and the execution file should work on macOS
  and Windows, but CI runs only Linux.
- **`v1`** keeps its inputs and outputs; the log itself keeps improving.
