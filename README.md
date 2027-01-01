# render-agent-log

**See what Claude did in GitHub Actions, and why a green run did nothing.**

A GitHub Action that turns a `claude-code-action` or `claude -p` run into a log you can read: one line
per tool call, with the details folded away. It works on a finished run, or live while Claude works.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark.png">
  <img alt="A Claude Code run in the GitHub Actions log: a failing test, the files it read with one expanded and syntax-highlighted, the edit as a diff, the tests passing, and a summary line" src="docs/images/demo-light.png">
</picture>

That is Claude fixing a failing test
([the run](https://github.com/SwissConnection/render-agent-log/actions/runs/48044858903/job/147403288483#step:6:280),
[its workflow](.github/workflows/demo.yml)).

## Quick start

Give your `claude-code-action` step `id: claude`, and add this after it:

```yaml
- uses: SwissConnection/render-agent-log@v1
  if: always() && steps.claude.outputs.execution_file != ''
  with:
    execution-file: ${{ steps.claude.outputs.execution_file }}
```

**Want it live, while Claude works?** [Set up the live log](docs/usage.md#live) (Linux runners).
Running `claude -p` yourself? [Pipe it through](docs/usage.md#claude--p). `grok -p` works too:
[Grok Build](docs/usage.md#grok-build).

The log shows what Claude's tools print, so on a public repository anyone can read it
([safety](docs/usage.md#safety)).

## What you see

**Denied calls.** When a run is green but did nothing, a denied tool call is a common cause: Claude
carries on without it. The summary line counts them.

<img alt="A Bash call to chmod with a yellow line under it, Denied: This command requires approval, Claude saying the script is not executable, and the summary line: Finished, 1 call denied" src="docs/images/denied.png" width="784">

**Edits as diffs**, with the full output of every call one click away.

<img alt="An Edit call with its changed lines, and the expanded fold holding the full diff" src="docs/images/fold-diff.png" width="640">

**Subagents**, each under the call that started it.

<img alt="An Agent call with the subagent's Grep and Glob calls nested under it" src="docs/images/subagent.png" width="726">

## Why not the built-in options?

- **`show_full_output`** prints every message as JSON: about 1,000 lines for the run above, which is 27
  lines here.
- **`display_report`** writes a report to the run's summary page, after the run. It shows each call's
  input as JSON and cuts results at 3,000 characters.

## More

- [Usage](docs/usage.md): live setup, `claude -p`, inputs, safety and limits
- [Design](docs/spec.md) · [Report a vulnerability](SECURITY.md)
- Apache-2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE))
