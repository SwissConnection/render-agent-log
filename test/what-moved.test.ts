import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// The dependency review reads this table as final, so a move it leaves out goes unreviewed.

const whatMoved = new URL("../.github/scripts/what-moved.sh", import.meta.url).pathname;
const sha = (c: string) => c.repeat(40);

// The table between a commit whose workflow has `base` steps and one whose workflow has `head`.
function moved(base: string[], head: string[]): string {
  const repo = mkdtempSync(join(tmpdir(), "what-moved-"));
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: repo,
      encoding: "utf8",
    });
  const commit = (steps: string[]) => {
    writeFileSync(
      join(repo, ".github", "workflows", "ci.yml"),
      `jobs:\n  ci:\n    steps:\n${steps.map((s) => `      - uses: ${s}\n`).join("")}`,
    );
    git("add", "-A");
    git("commit", "-qm", "c");
    return git("rev-parse", "HEAD").trim();
  };
  mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
  writeFileSync(join(repo, "package.json"), "{}\n");
  writeFileSync(join(repo, "package-lock.json"), '{ "packages": {} }\n');
  git("init", "-q");
  const from = commit(base);
  const to = commit(head);
  return execFileSync("bash", [whatMoved, from, to], { cwd: repo, encoding: "utf8" });
}

describe("the table of what moved", () => {
  test("lists an action pinned by tag when the tag moves, and not a local one", () => {
    expect(moved(["owner/act@v0", "./"], ["owner/act@v1", "./"])).toBe(
      "| What | Kind | From | To |\n|---|---|---|---|\n| `owner/act` | action | v0 | v1 |\n",
    );
  });

  test("lists an action pinned by commit by its comment's version", () => {
    expect(moved([`owner/act@${sha("a")} # v1.0.0`], [`owner/act@${sha("b")} # v1.1.0`])).toContain(
      "| `owner/act` | action | v1.0.0 | v1.1.0 |",
    );
  });

  test("lists an action pinned both ways once, by the version that moved", () => {
    expect(
      moved(
        ["owner/act@v1", `owner/act@${sha("a")} # v1.0.0`],
        ["owner/act@v1", `owner/act@${sha("b")} # v1.1.0`],
      ),
    ).toBe(
      "| What | Kind | From | To |\n|---|---|---|---|\n| `owner/act` | action | v1.0.0 | v1.1.0 |\n",
    );
  });

  test("says nothing moved when only the order of the pins did", () => {
    const pins = ["owner/act@v1", `owner/act@${sha("a")} # v1.0.0`];
    expect(moved(pins, pins.toReversed())).toBe(
      "Nothing in `package.json` or the workflows moved.\n",
    );
  });
});
