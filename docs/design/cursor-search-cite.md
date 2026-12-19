# Design — Durable Cursor search citations

**Status:** Implemented read-only reopen specimen. Not a search.
**Date:** 2026-12-19

```text
SEARCH HIT             scopeId + conversationId + contentHash + line/block
        ↓
RECEIPT MATCH          exact scope, session path, and hash
        ↓
VERIFIED VAULT READ    SHA-256 of stored bytes; no live file
        ↓
INDEXABLE BLOCK        same wrapper filter as chronicle search
```

`chronicle search` selects the latest snapshot per Cursor session.
A hit returned earlier can still be reopened after that transcript
grows, is rewritten, is truncated, or disappears from the original
path, because the vault keeps the cited bytes.

This command does not change ordinary search semantics, does not
search every historical snapshot, and does not dump raw JSONL.

## What it answers

Given an explicit data-dir and the coordinates from a Cursor search
hit: what indexable text lived at that line/block in that vaulted
session object?

It does not answer whether a later snapshot still contains the same
wording.

## Locked semantics

- Requires `--data-dir` and `--scope`. Does **not** inherit
  `$CHRONICLE_DATA_DIR` or the product default data-dir.
- `--conversation-id` is the Cursor session id (`conversationId` on
  the search hit). `--hash` is the vault object hash. `--line` is
  1-based. `--block` is the zero-based content-block index.
- A matching **validated** observation receipt must exist for that
  exact scope, primary transcript path, session id, and hash.
  Malformed receipts cannot authorize a citation. Incomplete
  inventory returns `integrity` rather than a false `not-found`.
  Arbitrary JSONL, subagent logs, ChatGPT shards, and
  caller-supplied filesystem paths are rejected.
- The service never falls back to the latest snapshot, a different
  session, another scope, or the original live file.
- Identical bytes in two sessions or scopes stay separately
  attributed. Reopening one citation does not authorize the other.
  New observation IDs include a random UUID so simultaneous observations
  retain separate receipts. Writes refuse to replace an existing receipt.
  Earlier IDs remain readable; this does not reconstruct lost receipts.
- Forgotten scopes return `withheld` and omit hashes and text.
  A surviving copy under another authorized scope remains independently
  citable.
- Config and scope eligibility are rechecked immediately before
  evidence is emitted. Stale, missing, forgotten, or unreadable
  config during the read returns `stale-scope` with no evidence or
  fingerprints.
- STOP still means "no new observe," not "hide retained evidence."
- Vault bytes are read with `getVerified`. Missing objects and hash
  mismatches return `integrity` without source text.
- Returned `text` is the same indexable extract as search: user
  wrappers and `<user_query>` envelopes are stripped; tool blocks
  and wrapper-only lines are not citable.
- Success includes `malformedLineCount`, `partialFinalLine`, and
  `scanComplete` from inspecting the cited vault object. Neighbors
  skip malformed lines and never include a partial final line.
- `--neighbors` may attach the previous and next indexable blocks
  from the **same** vault object. Adjacency is file order, not
  causation, and never crosses hashes or sessions.
- Failure output carries `status` and `error` only.

## Status

`ok | invalid | not-found | no-config | withheld | integrity | stale-scope`.

Non-`ok` exits 1.

## CLI

```text
chronicle search-cite --data-dir <dir> --scope <id>
                      --conversation-id <session-id>
                      --hash <hex> --line <n> --block <n>
                      [--neighbors]
```

Synthetic round-trip:

```text
chronicle search CLI_CITE_TOKEN --data-dir /tmp/cite-fixture --scope cursor-cite
chronicle search-cite --data-dir /tmp/cite-fixture --scope cursor-cite \
  --conversation-id sess-cli-cite --hash <hit.contentHash> \
  --line 1 --block 0
```

The second command returns the vaulted indexable line even if a later
observe of `sess-cli-cite` stored different text on line 1.

## Out of scope

All-snapshot search, a standing index, ChatGPT citation reopen,
live-file fallback, and raw runtime/tool/wrapper export.
Portable vault backup is a separate command; see
`docs/design/portable-evidence-backup.md`.
