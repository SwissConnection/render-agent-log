import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { brightYellow, red } from "../src/style.ts";
import { fixture, liveCommands, render, viewerMarkers, visibleLines } from "./helpers.ts";

const grok = (name: string): string => fixture(name, "grok");

const messagesOf = (stream: string) =>
  stream
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

const streamOf = (messages: object[]): string =>
  messages.map((message) => JSON.stringify(message)).join("\n");

describe.each([
  "denied",
  "edit-and-bash",
  "edits",
  "hostile-output",
  "max-turns",
  "other-format",
  "subagents",
  "tools",
  "web-and-errors",
])("%s", (name) => {
  test("renders as its golden file", async () => {
    await expect(await render(grok(name))).toMatchFileSnapshot(`golden/grok/${name}.txt`);
  });

  test("renders the same from a JSON array", async () => {
    expect(await render(JSON.stringify(messagesOf(grok(name)), null, 2))).toBe(
      await render(grok(name)),
    );
  });
});

test("a failed command is red, though Grok does not mark it as an error", async () => {
  const sent = messagesOf(grok("tools")).flatMap(({ type, message }) =>
    type === "user" ? message.content : [],
  );
  expect(sent.find(({ content }) => content.includes("missing.txt: No such")).is_error).toBe(false);
  const log = await render(grok("tools"));
  expect(log).toContain(red("Exit code 1"));
  expect(log).toContain(red("cat: missing.txt: No such file or directory"));
});

test("a refused call shows its denial once, and the summary line counts it", async () => {
  const log = await render(grok("denied"));
  const lines = visibleLines(log);
  const denial = lines.findIndex((line) => line.includes("Denied"));
  expect(lines[denial - 1]).toBe("● run_terminal_command(echo one)");
  expect(lines[denial]).toBe('└ ⚠️ Denied: deny rule on bash matching "echo*"');
  expect(lines.filter((line) => line.includes("Denied"))).toHaveLength(1);
  expect(log).toContain(brightYellow("⚠️ 1 call denied"));
});

// A real run of one tool call, with `content` as its result.
const runWith = (content: unknown, isError = false): string => {
  const messages = messagesOf(grok("max-turns"));
  const block = messages.find(({ type }) => type === "user").message.content[0];
  block.content = JSON.stringify(content);
  block.is_error = isError;
  return streamOf(messages);
};

test.each([
  "User cancelled the execution for tool `run_terminal_command`",
  "Tool execution cancelled due to earlier permission rejection for tool `run_terminal_command`",
  "Nobody could approve it for tool `run_terminal_command`",
])("a call that did not run counts as denied: %s", async (text) => {
  const content = [{ type: "content", content: { type: "text", text } }];
  expect(await render(runWith(content, true))).toContain(brightYellow("⚠️ 1 call denied"));
});

test("a background command that failed is red, and says when its output was cut", async () => {
  const task = { command: "npm test", status: "completed", exit_code: 1, output: "1 failed" };
  const result = { ...task, truncated: true, raw_output_bytes: 90_000 };
  const log = await render(runWith({ type: "TaskOutput", Result: result }));
  expect(log).toContain(red("npm test: completed · exit code 1"));
  expect(log).toContain(red("… cut: 90000 bytes in all"));
});

test.each([
  ["a", "a\n", ["+"]],
  ["a\n", "a", ["-"]],
  ["x", "x\ny\n", ["+y", "+"]],
  ["x\ny\n", "", ["-x", "-y"]],
])("an edit from %j to %j shows each line it changed", async (old_string, new_string, changed) => {
  const edit = { old_string, new_string, old_line: 1, new_line: 1 };
  const applied = { ...edit, absolute_path: "/a.txt", edits: { details: [edit] } };
  const log = await render(runWith({ type: "SearchReplace", EditsApplied: applied }));
  const shown = visibleLines(log).filter((line) => /^[│└] [-+]/.test(line));
  expect(shown.map((line) => line.slice(2))).toEqual(changed);
});

test("a cost Grok does not know is left out, not shown as free", async () => {
  const messages = messagesOf(grok("denied"));
  messages.at(-1).total_cost_usd = 0;
  const summary = visibleLines(await render(streamOf(messages))).at(-2);
  expect(summary).toBe("✔ Finished · ⚠️ 1 call denied · 2 turns · 3s");
});

test("results that arrive together each sit under their own call", async () => {
  const lines = visibleLines(await render(grok("subagents")));
  const under = (call: string) => lines[lines.lastIndexOf(call) + 1];
  expect(under("● run_terminal_command(sleep 2; cat a.txt)")).toBe("│ alpha");
  expect(under("● run_terminal_command(sleep 1; wc -l b.txt)")).toMatch(/^└ +1 b\.txt$/);
  expect(under("● spawn_subagent(Read first line of a.txt)")).toBe("└ alpha");
  expect(under("● spawn_subagent(Count lines in b.txt)")).toBe("└ 1");
});

test("an edit in the middle of a line shows the whole line, at its number", async () => {
  const log = await render(grok("edits"));
  expect(log).toContain("@@ -1,6 +1,6 @@");
  expect(visibleLines(log)).toContain("│ -    return w + h");
  expect(visibleLines(log)).toContain("└ +    return w * h");
});

test.each([
  ["max_tokens", "· The reply was cut off at the model's output limit"],
  ["refusal", "· The model refused to answer"],
])("a run that ends in %s says so, though Grok calls it a success", async (reason, line) => {
  const messages = messagesOf(grok("denied"));
  messages.at(-1).stop_reason = reason;
  expect(visibleLines(await render(streamOf(messages)))).toContain(line);
});

test("Claude's tool output that looks like Grok's stays as it is", async () => {
  const messages = messagesOf(fixture("tool-search"));
  const init = messages.find(({ subtype }) => subtype === "init");
  const content = '{"type":"Bash","output":[104,105],"exit_code":1}';
  const result = {
    type: "user",
    parent_tool_use_id: null,
    message: { content: [{ type: "tool_result", tool_use_id: "call", content }] },
  };
  expect(visibleLines(await render(streamOf([init, result])))).toContain(`└ ${content}`);
});

test("a tool output the build does not know is what the dependency check finds", async () => {
  const found = async (stream: string) => {
    const file = join(mkdtempSync(join(tmpdir(), "unknown-")), "rendered.log");
    writeFileSync(file, await render(stream));
    return execFileSync("bash", [".github/scripts/unknown-messages.sh", file], {
      encoding: "utf8",
    });
  };
  const newer = grok("tools").replace('\\"type\\":\\"ListDir\\"', '\\"type\\":\\"ListTree\\"');
  expect(await found(newer)).toBe("`ListTree` ×1");
  expect(await found(grok("tools"))).toBe("");
});

describe("hostile output", () => {
  test("renders to no live command but the renderer's own", async () => {
    const names = liveCommands(await render(grok("hostile-output"))).map(({ name }) => name);
    expect(names.join(" ")).toMatch(/^(group endgroup ?)+$/);
  });

  test("renders to no line GitHub's log viewer draws as a marker", async () => {
    expect(viewerMarkers(await render(grok("hostile-output")))).toEqual([]);
  });
});
