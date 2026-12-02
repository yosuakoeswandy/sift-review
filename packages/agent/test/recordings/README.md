# Recorded event streams of Claude Code

What the real `claude -p --output-format stream-json --verbose` printed, used by `claude.test.ts` to check that each outcome is recognised. Recorded with Claude Code 2.1.332 on macOS. Paths were replaced with `/home/someone/...`, the time zone with UTC, and long lists in the first event (slash commands, skills, plugins) were removed. Nothing else was changed.

| File | How it was recorded |
|---|---|
| `success-round-0.jsonl`, `success-round-1.jsonl` | A run on the sample pull request with a repair round (`claude-sonnet-5-5`), cut to the first event, a few tool calls, the usage-window events and the result |
| `not-signed-in.jsonl` | `CLAUDE_CONFIG_DIR` set to an empty folder |
| `unknown-model.jsonl` | `--model claude-nonexistent-9` |
| `usage-limit.jsonl` | Simulated: `ANTHROPIC_BASE_URL` pointed at a local server that answers 429 with the subscription limit headers, and a dummy `CLAUDE_CODE_OAUTH_TOKEN` |

A time limit has no recording: the tool is stopped and prints no result event.
