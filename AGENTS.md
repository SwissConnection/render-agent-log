# render-agent-log — agent & contributor guide

Renders agent runs (Claude Code and Grok Build) as readable, colored, collapsible logs in the GitHub Actions UI.
This file is for discoverability: what exists, where it lives, and the rules an agent gets wrong
without being told. What to build and why is in [docs/spec.md](docs/spec.md); what well-made looks
like here, with the exemplars to imitate, is in [docs/craft.md](docs/craft.md).

## Where work lives

- **Spec:** [docs/spec.md](docs/spec.md) is the agreed design. Change it in the PR that changes the design.
- **User docs:** [README.md](README.md) is the landing page, for someone looking around; everything else a
  user needs goes in [docs/usage.md](docs/usage.md).
- **Issues:** each issue belongs to a milestone and sits on the
  [render-agent-log board](https://github.com/orgs/SwissConnection/projects/6). Start from the issue, not from memory.
- **Consumer:** [SwissConnection/swissconn-workspace](https://github.com/SwissConnection/swissconn-workspace)
  runs Claude in three workflows. It is the first user, not the only one.
- **Demo:** `demo.yml` has Claude fix the failing test of the tiny shop in `demo/`, rendered live:
  the README's screenshots come from its runs.

## Checkouts

One branch per issue, `<n>-<slug>` from `origin/main`. Squash merges leave no branch worth keeping,
so delete a branch once its PR is in. No secrets or caches live in a checkout, so there is nothing
to link or inject. Two layouts are in use; nothing here depends on which:

- **A regular clone**, for work items that build on each other.
- **A bare hub** for parallel work, laid out like swissconn-workspace's but with no scripts:

  ```text
  render-agent-log-wt/
    .bare/          # the repository
    main/           # locked; kept on origin/main (git pull --ff-only)
    <n>-<slug>/     # one worktree per issue, branch <n>-<slug>
  ```

  New tree, from the hub: `git fetch origin && git worktree add <n>-<slug> -b <n>-<slug> origin/main`,
  then `npm ci` in it. After the PR merges: `git worktree remove <n>-<slug> && git branch -D <n>-<slug>`,
  then `git -C main hook run post-checkout`, which regenerates `render-agent-log-wt.code-workspace`
  (the hub's `.bare/hooks/post-checkout` runs it after every `worktree add` too; never edit that file by
  hand). Before adding a tree, remove the ones whose PR has merged: after `git fetch --prune origin`,
  `git branch -vv` marks their branches `[gone]`. Never remove the tree you are working in.

## Commands

Node 24 (the Action's runtime), npm. `npm ci` after cloning.

| Command | Does |
|---|---|
| `npm run typecheck` | `tsc` over `src/` and `test/`, no emit |
| `npm run lint` | Biome: lint, format and import order, read-only |
| `npm run fix` | Biome: apply the safe fixes and format |
| `npm test` | Builds, then Vitest once (the wrapper's tests run the built renderer) |
| `npm run build` | esbuild bundles the CLI (`src/index.ts`) and the Action (`src/action.ts`) to `dist/`, sharing `dist/chunk.js` |

`node src/index.ts fixtures/<claude|grok>/<name>.jsonl` renders a fixture in the terminal. The golden files
in `test/golden/` hold each fixture's rendering; `npx vitest run -u` rewrites them, so read the diff.

The wrapper (`wrapper/claude-wrapper`) reaches the log through `/proc`, so its tests run on Linux only.
On macOS, run them in a container: copy the tree without `node_modules` into `node:24-bookworm`, then
`npm ci && npm test -- test/wrapper.test.ts`.

Releases are cut by `release.yml` on each push to `main` that changes what users run: a patch, or a
minor or a major when a merged PR has the `minor` or `major` label (a major releases even with nothing
changed). Never push a release tag by hand. `dist/` is not committed: the release builds it, and a
workflow that runs `uses: ./` builds it first.

Renovate (`renovate.yml`) keeps one dependency PR on the newest versions, daily, the rest of the lock
included. `dependencies.yml` checks it and has an agent review it (`.claude/skills/dependency-review`,
`/dependency-review` locally); each follow-up it labels `prepared-pr` arrives as a draft PR
(`prepared-pr.yml`, which also takes an issue number by hand on `main`), and `restack.yml` keeps those
built on its branch on its newest head.

CI (`.github/workflows/ci.yml`) runs all but `fix`. The SDK is imported with `import type` only;
nothing of it may reach `dist/`. highlight.js, with every language it has, is the one runtime dependency and most of
`dist/`. When an SDK bump fails the typecheck, a message type changed (rule 1).

## Rules

1. **The input contract is the SDK's types** (`StdoutMessage` in `src/render.ts`). A new message type
   gets a rendering or an explicit drop, decided in its own PR
   ([spec § Input contract](docs/spec.md#input-contract)). Grok Build publishes no types: `src/grok.ts`
   translates its stream into those messages, and real runs stand in for the contract.
2. **Untrusted text never starts a line.** Tool output, call arguments and agent text reach the log
   only through `src/text.ts` and behind a character the renderer owns
   ([spec § Output](docs/spec.md#output), rule 2).
3. **A result always sits under its own call**, including parallel calls and subagents
   (spec § Output, rule 1).
4. **Live first.** One write per message; nothing may buffer a whole run (spec § Output, rule 4).
5. **Workflows that run Claude trigger only on `push` or `workflow_dispatch`**, or are called by one.
   This repository is public: never `pull_request_target`, and a `pull_request` job holds no secret and
   acts only on a PR from this repository.
6. **Tests catch silent wrong answers**; no test restates the code under test
   ([spec § Engineering](docs/spec.md#engineering), [craft § 5](docs/craft.md#5-behind-the-rules)).
7. **Comments** do three jobs only: what a unit is, a gotcha the code cannot show, why something that
   looks wrong is right ([craft § 5](docs/craft.md#5-behind-the-rules)).

## Git & hygiene

- American spelling in code, docs, commits and PRs.
- No agent attribution: no `Co-Authored-By` trailer for an agent, no "generated by" footer.
- Open PRs as drafts unless asked otherwise. Never merge or approve your own PR without an explicit
  instruction to merge.
- Squash merges only; the PR title becomes the commit subject.
- Dependency bumps come only through Renovate's PR; never fold one into another PR.
- **Alignment check**, by the author before a PR and on every push, and first thing by a reviewer:
  CI checks the commands; nothing checks that a change follows this file and
  [docs/craft.md](docs/craft.md). Read craft.md § The alignment check, then the diff: docs, comments
  and tests first, since they pass CI whatever they say. Name each gap once.
