# rosetta_chronicle

> Transforms engineering activity into durable organizational knowledge.

Chronicle is the **memory engine** of the Rosetta platform. The v0.1 Daily
Chronicle (`Activity` + `backfill`) is **frozen historical record**. New work
follows the Build Charter: allowlisted vault observe, source graphs, and
read-only access paths over already-authorized evidence. It does not extend
`Activity`.

Chronicle is the source of truth. Everything else (Wayfinder, performance reviews, documentation
generation, knowledge graphs) consumes Chronicle. It is deliberately **not** coupled to any single
downstream product.

[Codex rollout capture](docs/design/codex-rollout.md) adds explicit
single-session capture, foreground polling, local message search and
verified citation recovery. It requires a private store and an enrolled
file scope. No live session is enrolled by installation.

[Personal Chronicle](docs/design/personal-chronicle.md) adds opt-in local
capture and retrieval across named Codex workspaces, exact quote tracing,
cited operator reports and an optional encrypted local snapshot.
The [mobile Inbox](docs/design/personal-chronicle.md#mobile-inbox) can join the
same capture schedule with a separate explicit opt-in.

## Where Chronicle sits

```
 Git · GitHub · Jira · Calendar · Claude Code · Cursor · Confluence · Slack · Notes
                              │
                              ▼
                       Chronicle Engine
                              │
        ┌─────────────────────┼─────────────────────┐
        ▼                     ▼                     ▼
   Career Timeline      Documentation          AI Context
        ▼                     ▼                     ▼
 Promotion Evidence      Wayfinder UI         Knowledge Graph
```

See [`docs/architecture.md`](docs/architecture.md) for the full architecture and design principles,
[`docs/chronicle-overview.md`](docs/chronicle-overview.md) for the Chronicle overview, and [`docs/mvp.md`](docs/mvp.md) for the
v0.1 scope. Keep those documents synchronized with the engine — see
[`docs/documentation-sync.md`](docs/documentation-sync.md).

## MVP — v0.1 Daily Chronicle

The first milestone is intentionally small: generate a **Daily Engineering Chronicle** from a day's
Git changes, Jira tickets (with parent Epic and OKR), Claude Code and Cursor agent sessions, and
manual notes. See [`docs/mvp.md`](docs/mvp.md) for the input/output spec.

## Development

```bash
bun install
bun run build   # tsc (TypeScript 7, native)
bun run test    # jest (@swc/jest transform; type-checking happens in build)
```

To put `chronicle` on your `PATH` from this checkout:

```bash
./scripts/install.sh
chronicle version
```

See [`docs/install.md`](docs/install.md). Observe/vault commands default
to `~/.local/share/rosetta/chronicle/default` when `--data-dir` and
`$CHRONICLE_DATA_DIR` are unset.

### Architecture

All TypeScript follows the **Handler / Service / Repository + InversifyJS** pattern that is mandatory
across Rosetta. See the workspace rule at `../.claude/rules/architecture-hsr.md` and the summary in
[`CLAUDE.md`](CLAUDE.md). ChatGPT export inventory, source-graph import, derived records,
transformations, provenance walks, machine interpretation (`interpret-source`),
append-only human evaluation (`evaluate-derived`),
the read-only current-understanding view, the read-only
ChatGPT conversation-level view and locate-by-id commands,
`chronicle start` (the V1 turn-on alias for `watch`), and
`chronicle search` (read-only lexical scan of vaulted ChatGPT
shards and primary Cursor session transcripts; no index),
`chronicle search-cite` (reopen one vaulted Cursor search hit by
hash and line/block; see
[`docs/design/cursor-search-cite.md`](docs/design/cursor-search-cite.md)),
`chronicle context-packet` (bounded read-only evidence packet; no
identity resolution; see
[`docs/design/context-packet.md`](docs/design/context-packet.md)),
[`chronicle recall --request <file|->`](docs/design/recall.md)
(ranked cross-session evidence, incremental delivery and exact turn recovery),
and `chronicle backup` / `chronicle restore` /
`chronicle recover-evidence` (portable local copy and verified
original-byte recovery of selected vault evidence; see
[`docs/design/portable-evidence-backup.md`](docs/design/portable-evidence-backup.md)
and proposed
[`docs/adr/0001-portable-local-evidence-backup.md`](docs/adr/0001-portable-local-evidence-backup.md))
are documented under [`docs/design/`](docs/design/).
The memory-publication invariant for machine output lives in
[`docs/design/interpretation-policy.md`](docs/design/interpretation-policy.md).

> Chronicle is the memory. Wayfinder is the guide.

## License

[Apache-2.0](LICENSE) — Copyright 2026 Rosetta Foundation.

## Temporal Loom

`chronicle temporal --request -` compares explicitly supplied wall-clock
instants and local calendar dates. See the [clock contract and example](docs/design/temporal-loom.md).

[Inspect turn origins and trace a phrase](docs/design/turn-origin.md) with local evidence.

See [Local preservation and family reading copies](docs/design/preservation.md) for optional encrypted snapshot retention and selective export.
