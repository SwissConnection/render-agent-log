import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, test } from "vitest";
import { Renderer } from "../src/render.ts";
import { bold, brightYellow, code, red } from "../src/style.ts";
import { fixture, liveCommands, render, viewerMarkers, visibleLines } from "./helpers.ts";

const fixtures = [
  "background-bash",
  "edit-and-bash",
  "endings",
  "highlighting",
  "hooks",
  "hostile-output",
  "max-turns",
  "replaced-replies",
  "subagent",
  "subagents-background",
  "thinking",
  "tool-search",
];

describe.each(fixtures)("%s", (name) => {
  test("renders as its golden file", async () => {
    await expect(await render(fixture(name))).toMatchFileSnapshot(`golden/${name}.txt`);
  });

  test("renders the same from an execution file", async () => {
    const messages = fixture(name)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(await render(JSON.stringify(messages, null, 2))).toBe(await render(fixture(name)));
  });
});

// claude-code-action's execution_file as the action writes it, from a demo.yml run.
test("a real execution file renders as its golden file", async () => {
  const file = readFileSync(
    new URL("../fixtures/claude/execution-file.json", import.meta.url),
    "utf8",
  );
  await expect(await render(file)).toMatchFileSnapshot("golden/execution-file.txt");
});

// The escape code that opens the renderer's error color.
const errorColor = red("·").slice(0, red("·").indexOf("·"));

// The nearest line above `index` that starts at the top level with ●.
function topLevelAbove(lines: string[], index: number): string | undefined {
  return lines.slice(0, index).findLast((line) => line.startsWith("● "));
}

describe("a result sits under its own call", () => {
  test("with parallel calls whose results arrive in reverse order", async () => {
    const lines = visibleLines(await render(fixture("edit-and-bash")));
    const fast = lines.indexOf("└ fast done");
    const slow = lines.indexOf("└ slow done");
    expect(fast).toBeLessThan(slow);
    expect(lines[fast - 1]).toBe("● Bash(sleep 1 && echo fast done)");
    expect(lines[slow - 1]).toBe("● Bash(sleep 4 && echo slow done)");
  });

  test("with a subagent, whose calls nest under the Agent call", async () => {
    const lines = visibleLines(await render(fixture("subagent")));
    const grep = lines.findIndex((line) => line.startsWith("│ ● Grep("));
    expect(topLevelAbove(lines, grep)).toBe("● Agent(List exported functions in src)");
    const report = lines.findIndex((line) => line.startsWith("│ - greet — src/greet.js"));
    expect(report).toBeGreaterThan(grep);
    expect(topLevelAbove(lines, report)).toBe("● Agent(List exported functions in src)");
  });

  test("with two background subagents whose messages interleave", async () => {
    const lines = visibleLines(await render(fixture("subagents-background")));
    const expected: [string, string][] = [
      ["│ ● Grep(^\\s*export\\s)", "List exported functions in src"],
      ["│ ● Grep(module\\.exports|exports\\.)", "List exported functions in src"],
      ["│ ● - greet — src/greet.js", "List exported functions in src"],
      ["│ ● Read(package.json)", "Report npm test script"],
      ["│ ● The npm test script in", "Report npm test script"],
    ];
    for (const [nested, agent] of expected) {
      const index = lines.findIndex((line) => line.startsWith(nested));
      expect(index, nested).toBeGreaterThan(0);
      expect(topLevelAbove(lines, index), nested).toBe(`● Agent(${agent})`);
    }
  });

  test("with two background tasks that end in the order they did not start", async () => {
    const lines = visibleLines(await render(fixture("background-bash")));
    const completed = lines.findIndex((line) => line.endsWith("completed (exit code 0)"));
    const failed = lines.findIndex((line) => line.endsWith("failed with exit code 1"));
    expect(completed).toBeGreaterThan(0);
    expect(failed).toBeGreaterThan(completed);
    expect(lines[completed - 1]).toBe("● Bash(sleep 2; echo built)");
    expect(lines[failed - 1]).toBe("● Bash(sleep 6; echo tests; exit 1)");
  });

  test("with a foreground task, whose result alone shows how it ended", async () => {
    const lines = visibleLines(await render(fixture("edit-and-bash")));
    expect(lines.filter((line) => line.includes("Background command"))).toEqual([]);
  });

  test("with a refused call, whose result is its denial, in bright yellow", async () => {
    const log = await render(fixture("highlighting"));
    const lines = visibleLines(log);
    const denial = lines.indexOf("└ ⚠️ Denied: This command requires approval");
    expect(lines[denial - 1]).toBe("● Bash(chmod +x scripts/release.sh)");
    expect(lines.filter((line) => line.includes("This command requires approval"))).toHaveLength(1);
    expect(log).toContain(brightYellow("⚠️ Denied: This command requires approval"));
  });

  test("with a refused call inside a subagent", () => {
    const renderer = new Renderer();
    const call = (id: string, name: string, input: unknown, parent: string | null) => ({
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name, input }] },
      parent_tool_use_id: parent,
    });
    const messages = [
      call("agent", "Agent", { description: "Release" }, null),
      call("bash", "Bash", { command: "rm -rf dist" }, "agent"),
      call("read", "Read", { file_path: "README.md" }, null),
      {
        type: "system",
        subtype: "permission_denied",
        tool_name: "Bash",
        tool_use_id: "bash",
        agent_id: "a1",
        decision_reason_type: "rule",
        message: "Permission to use Bash has been denied.",
      },
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "bash",
              is_error: true,
              content: "Permission to use Bash has been denied.",
            },
          ],
        },
        parent_tool_use_id: "agent",
      },
    ];
    const lines = visibleLines(
      messages.map((message) => renderer.render(message as unknown as SDKMessage)).join(""),
    );
    expect(lines).toEqual([
      "● Agent(Release)",
      "│ ● Bash(rm -rf dist)",
      "● Read(README.md)",
      "● Agent(Release)",
      "│ ● Bash(rm -rf dist)",
      "│ └ ⚠️ Denied (rule): Permission to use Bash has been denied.",
      "",
    ]);
  });
});

test("a background command's end says how long it ran when the CLI does", async () => {
  const messages = fixture("background-bash")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const built = messages.find(
    (message) => message.subtype === "task_notification" && message.status === "completed",
  );
  built.duration_ms = 2_510;
  const log = await render(messages.map((message) => JSON.stringify(message)).join("\n"));
  expect(visibleLines(log).filter((line) => line.startsWith("└ Background command"))).toEqual([
    '└ Background command "Run build-style command in background" completed (exit code 0) · 3s',
    '└ Background command "Run failing test-style command in background" failed with exit code 1',
  ]);
});

test("a code span inside bold text is inline code, and the bold resumes after it", async () => {
  const log = await render(fixture("highlighting"));
  const line = visibleLines(log).find((visible) => visible.includes("web/format.ts:"));
  expect(line).toMatch(/^ {2}- web\/format\.ts: the new comment line/);
  expect(log).toContain(`${code("web/format.ts")}${bold(":")} the new comment line`);
});

describe("a reply the log shows was not the last word", () => {
  const reply = (uuid: string, id: string, text: string, fields: object = {}) => ({
    type: "assistant",
    uuid,
    parent_tool_use_id: null,
    message: { id, content: [{ type: "text", text }] },
    ...fields,
  });
  const lines = (messages: object[]) => {
    const renderer = new Renderer();
    return visibleLines(
      messages.map((message) => renderer.render(message as unknown as SDKMessage)).join(""),
    );
  };

  test("marks the last line of a reply cut off, and a reply that replaces it", () => {
    expect(
      lines([
        reply("u1", "m1", "The tests pass.\nSo I will now upd", { aborted: true }),
        reply("u2", "m2", "So I will now update the README.", { supersedes: ["u1"] }),
      ]),
    ).toEqual([
      "● The tests pass.",
      "  So I will now upd (cut off)",
      "· replaces an earlier reply",
      "● So I will now update the README.",
      "",
    ]);
  });

  test("counts a reply's blocks, each its own message, as one reply", () => {
    const replaced = lines([
      reply("u1", "m1", "Reading the file."),
      reply("u2", "m1", "Then the tests."),
      reply("u3", "m2", "Reading it again."),
      reply("u4", "m3", "Done.", { supersedes: ["u1", "u2", "u3"] }),
    ]);
    expect(replaced).toContain("· replaces 2 earlier replies");
  });

  test("claims no more than earlier messages when one it replaces was not a reply", () => {
    const replaced = lines([
      reply("u1", "m1", "Running the tests."),
      {
        type: "user",
        uuid: "u2",
        parent_tool_use_id: null,
        message: { content: "Retrying." },
      },
      reply("u3", "m2", "Done.", { supersedes: ["u1", "u2"] }),
    ]);
    expect(replaced).toContain("· replaces earlier messages");
  });
});

// A subagent's results come without tool_use_result. Each main-thread result here has both.
describe("a result without tool_use_result", () => {
  const messagesOf = (name: string) =>
    fixture(name)
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const toLog = (messages: unknown[]) =>
    messages.map((message) => JSON.stringify(message)).join("\n");

  test("renders a Read, and a Write that creates a file, as it would with it", async () => {
    let stripped = 0;
    for (const name of fixtures) {
      const messages = messagesOf(name);
      for (const message of messages) {
        const result = message.type === "user" ? message.tool_use_result : undefined;
        if (result?.type === "text" || result?.type === "create") {
          delete message.tool_use_result;
          stripped++;
        }
      }
      expect(await render(toLog(messages)), name).toBe(await render(fixture(name)));
    }
    expect(stripped).toBeGreaterThan(10);
  });

  test("shows an Edit as its old and new text", async () => {
    const messages = messagesOf("edit-and-bash");
    for (const message of messages)
      if (message.tool_use_result?.oldString === "i <= values.length")
        delete message.tool_use_result;
    const lines = visibleLines(await render(toLog(messages)));
    const edit = lines.indexOf("● Edit(src/sum.js)");
    expect(lines.slice(edit + 1, edit + 3)).toEqual([
      "│ -i <= values.length",
      "└ +i < values.length",
    ]);
  });
});

describe("errors stay red", () => {
  test("a failed call's preview", async () => {
    const lines = (await render(fixture("edit-and-bash"))).split("\n");
    const isCall = (line: string) => visibleLines(line)[0] === "● Bash(npm test)";
    const failed = lines.findIndex(isCall);
    const passed = lines.findLastIndex(isCall);
    const preview = (start: number) => lines.slice(start + 1, start + 4);
    for (const line of preview(failed)) expect(line).toContain(errorColor);
    for (const line of preview(passed)) expect(line).not.toContain(errorColor);
  });

  test("a background task that failed", async () => {
    const lines = (await render(fixture("background-bash"))).split("\n");
    const ends = lines.filter((line) => visibleLines(line)[0]?.startsWith("└ Background command"));
    expect(ends).toHaveLength(2);
    expect(ends.filter((line) => line.includes(errorColor))).toEqual([
      expect.stringContaining("failed with exit code 1"),
    ]);
  });

  test("a run that ends in an error", async () => {
    const lines = (await render(fixture("max-turns"))).split("\n");
    expect(lines.some((line) => line.startsWith(red("✘ Failed: turn limit")))).toBe(true);
  });
});

describe("hostile output", () => {
  test("holds commands the runner would run if printed as is", () => {
    const strings = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : typeof value === "object" && value !== null
          ? Object.values(value).flatMap(strings)
          : [];
    const messages = fixture("hostile-output")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(liveCommands(strings(messages).join("\n")).length).toBeGreaterThan(20);
    expect(viewerMarkers(strings(messages).join("\n")).length).toBeGreaterThan(5);
  });

  test("renders to no live command but the renderer's own", async () => {
    const commands = liveCommands(await render(fixture("hostile-output")));
    const names = commands.map(({ name }) => name);
    expect(names.filter((name) => name !== "group" && name !== "endgroup")).toEqual([]);
    expect(names.join(" ")).toMatch(/^(group endgroup ?)+$/);
  });

  test("renders to no line GitHub's log viewer draws as a marker", async () => {
    expect(viewerMarkers(await render(fixture("hostile-output")))).toEqual([]);
  });
});

describe("a SessionStart hook", () => {
  const line = (stdout: string, outcome = "success") =>
    visibleLines(
      new Renderer().render({
        type: "system",
        subtype: "hook_response",
        hook_event: "SessionStart",
        hook_name: "SessionStart:startup",
        stdout,
        outcome,
      } as unknown as SDKMessage),
    )[0];
  const message = JSON.stringify({ systemMessage: "The cache is cold." });

  test("shows what it tells the user", () => {
    expect(line(message)).toBe("· SessionStart:startup says: The cache is cold.");
  });

  test("shows how it ended when it tells the user nothing, or failed", () => {
    for (const stdout of ["", "plain text", "null", "{}"]) {
      expect(line(stdout)).toBe("· hook SessionStart:startup: success");
    }
    expect(line(message, "error")).toBe("· hook SessionStart:startup: error");
  });
});

describe("an API retry", () => {
  const line = (fields: object) =>
    visibleLines(
      new Renderer().render({
        type: "system",
        subtype: "api_retry",
        attempt: 1,
        max_retries: 10,
        retry_delay_ms: 60_000,
        error_status: 429,
        error: "rate_limit",
        ...fields,
      } as unknown as SDKMessage),
    )[0];

  test("that waits for the usage limit says when it resets, in UTC", () => {
    const usage_limit = { rate_limit_type: "five_hour", resets_at: 1798260000 };
    expect(line({ usage_limit })).toBe(
      "· API retry 1/10 (429): rate_limit · five_hour limit resets 2026-12-26 04:40 UTC",
    );
    expect(line({ usage_limit: { resets_at: 1798260000 } })).toBe(
      "· API retry 1/10 (429): rate_limit · limit resets 2026-12-26 04:40 UTC",
    );
  });

  test("that does not is the attempt and the error", () => {
    expect(line({})).toBe("· API retry 1/10 (429): rate_limit");
  });
});

describe("a message the build does not know", () => {
  // One visible line, not in the error color: the run did not fail.
  const expectOneLine = (message: unknown, text: string) => {
    const log = new Renderer().render(message as unknown as SDKMessage);
    expect(visibleLines(log)).toEqual([text, ""]);
    expect(log).not.toContain(errorColor);
  };

  test("prints one line for an unknown type", () => {
    expectOneLine({ type: "from_a_newer_sdk" }, "· from_a_newer_sdk (unknown message type)");
  });

  test("prints one line for an unknown system subtype", () => {
    expectOneLine(
      { type: "system", subtype: "from_a_newer_sdk" },
      "· system/from_a_newer_sdk (unknown subtype)",
    );
  });

  test("prints one line for a message of a known type in a shape it does not know", () => {
    expectOneLine(
      { type: "assistant", message: null },
      "· unrenderable assistant message (TypeError)",
    );
  });

  // The dependency PR's real run fails on these lines; a reworded one would pass it silently.
  test("is what the dependency check finds, and nothing in a run it knows", async () => {
    const found = (log: string) => {
      const file = join(mkdtempSync(join(tmpdir(), "unknown-")), "rendered.log");
      writeFileSync(file, log);
      return execFileSync("bash", [".github/scripts/unknown-messages.sh", file], {
        encoding: "utf8",
      });
    };
    const renderer = new Renderer();
    const unknown = [
      { type: "from_a_newer_sdk" },
      { type: "system", subtype: "from_a_newer_sdk" },
      { type: "system", subtype: "from_a_newer_sdk" },
      { type: "assistant", message: null },
    ].map((message) => renderer.render(message as unknown as SDKMessage));
    expect(found(unknown.join(""))).toBe(
      "`from_a_newer_sdk` ×1, `system/from_a_newer_sdk` ×2, `unrenderable assistant message (TypeError)` ×1",
    );
    expect(found(await render(fixture("subagent")))).toBe("");
  });
});
