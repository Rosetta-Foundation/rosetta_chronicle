# Design — Lexical conversation search

**Status:** Implemented scan-per-query specimen. Not an index.
**Date:** 2026-09-09

```text
VAULT OBJECTS          conversations-NNN.json or primary Cursor JSONL
        ↓
RECEIPTS + SCOPES      allowed, not forgotten
        ↓
chronicle search       case-insensitive substring per searchable unit
        ↓
HITS                   coordinates + bounded snippet (stdout)
```

This is a **read-only access path** over already-observed ChatGPT
conversation shards and primary Cursor session transcripts. It is
not FTS, not embeddings, not MCP, not `interpret-source`, and not a
standing plaintext index. Cursor bytes are searched in native JSONL
form. They are not rewritten as ChatGPT shards.

Use the [Codex v1 reader](codex-rollout.md) for enrolled rollout
chunks. Its coordinates include observation sequence and generation.
The generic search command does not interpret those chunks.

## What it answers

Given a query and a private data-dir: which vaulted ChatGPT mapping
nodes or Cursor transcript line/blocks contain that literal string,
with enough coordinates to terminate in canonical evidence.

It does not answer whether the hit is *relevant*, whether a paraphrase
matches, or what the operator believed.

## Locked semantics

- Scan-per-query. Nothing is persisted.
- Case-insensitive substring. Empty query is `invalid`.
- ChatGPT: only `conversations-NNN.json` shards.
- Cursor: only primary transcripts whose receipt path matches native
  layout `agent-transcripts/<session-id>/<session-id>.jsonl`. Arbitrary
  JSONL, `subagents/` logs, `meta.json`, and other allowlisted files
  are not scanned.
- **Branch policy:** ChatGPT-only scans report `all-mapping-nodes`.
  Off-current-path siblings are searched. Cursor-only scans report
  `cursor-jsonl-lines`. Mixed scans report `mixed-sources`. Cursor
  has no vendor mapping graph.
- Forgotten scopes are omitted. Stopped scopes remain searchable.
- ChatGPT `eventTime` is vendor `create_time` when present. Cursor
  transcripts have no per-line vendor clock. Injected `<timestamp>`
  wrappers are stripped and are not promoted to `eventTime`. Never
  filesystem mtime.
- `contentHash` is the vault object hash for the **shard or transcript
  file**, not a conversation, node, session, or graph-file hash. The
  same `conversationId` under two `--scope` values with different
  hashes is two snapshots, not one object.
- Cursor `conversationId` is the session id from the path.
  `nodeId` is `L<line>:B<block>` (1-based JSONL line, content-block
  index). Hits also carry `line` and `block`.
- Cursor indexes user and assistant `text` blocks only. Injected
  wrappers (`system_notification`, `system_reminder`, `rules`,
  `image_files`, `transcript_location`, and the other runtime tags)
  are removed before `<user_query>` extraction. A notice that quotes
  a fake query is not user speech. Unclosed envelopes are dropped.
  Plain user messages remain searchable after wrappers are stripped.
  Tool inputs, tool results, and harness-only user-role events are
  not indexed.
- Cursor receipts stay attributed by scope and session path even when
  two sessions vault identical bytes. Repeated snapshots of the same
  session remain one search object. ChatGPT shards stay unique by
  content hash.
- A replayed prompt after context compression and a genuine repeated
  prompt are both retained as separate line evidence. Identical bytes
  observed twice remain one vault object.
- Malformed Cursor JSONL lines are skipped, later valid lines are
  still searched, and the result reports `malformedLineCount`,
  `partialFinalLine`, and `scanComplete`. Status events such as
  `turn_ended` are not coverage holes.
- Matching is a case-insensitive **substring**, not a token or word
  boundary. `path` hits `empathy` and `paths`. Markdown markers such
  as `**` are part of the stored text and break an unformatted phrase
  in `--match raw`.
- `--match raw` (default) is the locked baseline. `--match normalized`
  is a second mode: collapse whitespace and strip `*` / `_`. It does
  not stem, expand, or mush punctuation. The rewrite is returned as
  `normalizedQuery`. `snake_case` becomes `snakecase`.
- `--role user|assistant` filters hits after the match. It does not
  change the matcher. Nodes without that role are omitted.
- Snippets are bounded (`--snippet-chars`, default 240).
- Hit cap is `--limit` (default 20).
- `elapsedMs` is measured per run. Do not promote one host's latency
  into a performance claim.

## Status

`ok | invalid | not-found | no-config`.

- Missing observe config → `no-config` (exit 1)
- Unknown `--scope` → `not-found` (exit 1)
- Empty query → `invalid` (exit 1)
- Zero hits → `ok` with `hitCount: 0` (so latency is still reported)
- Cursor JSONL parse holes keep `status: ok` and set
  `scanComplete: false`. Consumers must inspect those coverage
  fields. ChatGPT scans report `malformedLineCount: 0` and
  `scanComplete: true`.

## Out of scope (must be earned)

FTS, query expansion, embeddings, MCP, provider egress, a durable
index, word-boundary ranking, SQLite, a Cursor source graph, and
searching subagent logs or arbitrary JSONL. `--match normalized` is
not those things.

A stricter cross-conversation handoff lives in
[`context-packet.md`](context-packet.md). Search remains the hit-list
specimen; the packet does not change raw/normalized search behavior.

Reopening one previously returned Cursor hit after the latest
session snapshot changed lives in
[`cursor-search-cite.md`](cursor-search-cite.md). That path does
not change latest-snapshot search selection.

## CLI

```text
chronicle search <query> [--data-dir <dir>] [--scope <id>]
                         [--role user|assistant]
                         [--match raw|normalized]
                         [--limit <n>] [--snippet-chars <n>]
```

`<query>` may be one quoted string or several words. Flags after the
query are parsed either way — do not count spaces inside a quoted
query as extra argv tokens.

See [recall/1](recall.md) for a separate ranked interface that also
supports extracted-text recovery and consumer-managed delivery IDs.
