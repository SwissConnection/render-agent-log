# Grok Build fixtures

Real `grok -p … --output-format streaming-messages-json` streams from Grok Build 1.0.122 with grok-4.7, plus
one hand-made stream of hostile tool output. [Claude's](../claude/README.md) are beside them.

| File | Covers |
|---|---|
| `edit-and-bash.jsonl` | The demo shop's failing test, fixed: parallel reads, commands that fail with and without output, an edit, colored test output |
| `tools.jsonl` | One call of most tools: to-do list, write, read, edit, directory, search, a background command and its output, a failing command, a web page, a foreground subagent |
| `edits.jsonl` | A read with an offset; an edit in the middle of a line; a file overwritten; an edit in many places at once |
| `subagents.jsonl` | Two foreground subagents in parallel, whose messages interleave with nothing to tell them apart |
| `web-and-errors.jsonl` | A web search inside the reply; a read and an edit that fail, which Grok does mark as errors |
| `denied.jsonl` | A call refused by a `--deny` rule, in a run that ends in success |
| `max-turns.jsonl` | `--max-turns 1`: `error_max_turns` |
| `other-format.jsonl` | `--output-format stream-json`, which is not the format the renderer reads |
| `hostile-output.jsonl` | Hand-made from the same envelopes: workflow commands in every tool output, the refusal, the web search, the thinking, the reply and the result's errors |

Shapes worth knowing:

- A tool result's `content` is a JSON string: `{"type": "<tool>", …}`, and for a tool with several outcomes
  `{"type": "<tool>", "<outcome>": …}`. A command's output is an array of bytes, colors included.
- `is_error` is false for a command that failed, and true for a read or an edit that did.
- The results of parallel calls arrive together, in one message, once all have finished.
- `parent_tool_use_id` is always null, though Grok's guide says it names the subagent's call.
- `grok -p` ran shell commands, a download and a write in its default permission mode, unasked. No capture
  here shows a call refused because nobody could approve it.

Before committing a capture, sanitize it as Claude's are, inside the JSON strings and the byte arrays too,
which a text search does not reach. Here also: `signature` and `init`'s skill and command lists are emptied.
