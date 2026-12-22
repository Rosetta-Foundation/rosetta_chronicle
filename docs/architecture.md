# Chronicle — Architecture

## v0.1 Daily Chronicle — frozen

`Activity`, `getActivity` adapters (git, jira, claude-code, cursor, notes,
calendar), `DailyChronicleHandler`, `backfill` / `append-session`, and the
session Stop hooks are **deprecated as the source contract**. They remain
in the tree as historical record. Do not add `ActivitySource` members or
new activity adapters. New work follows the Build Charter: vault + source
graph + later views. A day may later be a view over evidence; that is not
this path and is not authorized until it has a specimen.

See [`../../rosetta_docs/process/chronicle-build-charter.md`](../../rosetta_docs/process/chronicle-build-charter.md).

## V1 raw observe (allowlisted files)

`ObserveHandler` → `ObserveService` → vault / config / receipt
repositories. `--data-dir` and `--scope`; `--data-dir` defaults to
`$CHRONICLE_DATA_DIR` or `~/.local/share/rosetta/chronicle/default`.
Copy-if-new into a
private content-addressed vault. `observe-init --path` accepts a file or
an allowlisted directory (recursive; symlink escape is skipped).
`watch --once` polls those scopes. `forget-scope` deletes Chronicle-owned
copies for that scope only. Not Activity. Not a Capture Engine. Not a
generalized daemon. OS disk encryption is the V1 at-rest boundary.

### Codex rollout v1

[CodexHandler → CodexService](design/codex-rollout.md) uses the observe
config, receipt and vault repositories plus CodexRolloutRepository for
stable samples and recoverable publication. Reserved codex-v1 scopes skip
the generic file poller. Only an explicit capture request acquires bytes.
Versioned search and resolve requests read immutable chunks.

## Long-term data flow

Chronicle sits between raw engineering activity (sources) and structured knowledge (consumers):

```
                 Git
               GitHub
                Jira
              Calendar
            Claude Code
             Confluence
                Slack
                Notes
                  │
                  ▼
           Chronicle Engine
                  │
      ┌───────────┼────────────┐
      ▼           ▼            ▼
  Career      Documentation   AI Context
  Timeline      Generation    Generation
      ▼           ▼            ▼
 Promotion     Wayfinder      Knowledge
  Evidence        UI            Graph
```

Chronicle owns **structured data**. It does not own presentation — Wayfinder and future products
consume Chronicle's output.

## Internal architecture — Handler / Service / Repository

Chronicle follows the mandatory Rosetta pattern (full ruleset:
`../.claude/rules/architecture-hsr.md`). The layers map onto Chronicle's domain as follows:

| Layer | Chronicle role | Examples |
|-------|----------------|----------|
| **Handler** | Entry points that receive a request (CLI invocation, scheduled job, future API call), dispatch to a service, and return the result. No logic. | `DailyChronicleHandler` |
| **Service** | The synthesis/orchestration logic — gather from source repositories, correlate evidence, infer tags, compose the output document. | `ChronicleService` |
| **Repository** | Source adapters — one per activity source. Resource access only. | `GitRepository`, `JiraRepository`, `ClaudeCodeRepository`, `NotesRepository` |

Do not add `ActivitySource` members. New capture is allowlisted vault
observe, not a new Daily Chronicle adapter.

ChatGPT export inventory (PRD-0027 Phase 1) follows the same layers — `ChatGptInventoryHandler` →
`ChatGptInventoryService` → `ChatGptExportRepository` — but is **not** wired into Daily Chronicle
synthesis. It makes the engine aware of a new source without writing ChatGPT content into a
Chronicle. See `docs/design/chatgpt-export-inventory.md`.

ChatGPT source-graph import (PRD-0027 Phase 2) is a second handler on the same stripped export:
`ChatGptImportHandler` → `ChatGptImportService` → `ChatGptExportRepository` + `ChatGptGraphStore`.
It persists a normalized conversation graph to a **caller-chosen** directory as
`<contentHash>.json`. That path is target-repository configuration, not an engine layout.
The record is source structure, not an archive backup and not `Activity`; it does not
enter Daily Chronicle synthesis. `chatgpt-export` stays off `ActivitySource`. See
`docs/design/chatgpt-export-source-graph.md`.

Derived records (PRD-0027) are a third handler:
`DerivedRecordHandler` → `DerivedRecordService` → `DerivedRecordStore` (+ optional
`ChatGptGraphStore.readAt` for ref checks). They persist an inspectable
transformation *event* with source-graph provenance. Content is human-created
in this phase. They are not Activity, not automatic summaries, and not
promotion. See `docs/design/derived-records.md`.

Named transformations (PRD-0027) are a fourth handler:
`TransformationHandler` → `TransformationService` → `TransformationRegistry` +
`TransformationDefinitionStore` + `TransformationExecutionStore` +
`DerivedRecordStore` (+ optional `ChatGptGraphStore.readAt`). The in-memory
registry bootstraps recipes; the definition store persists the immutable
artifact an execution cites. The compatibility helper
`transformation-provenance` walks a single execution hop (derived or
execution → definition and source refs; forward from a definition or
source hash; compare). It is not the general graph. They are not Activity
and do not summarize. See `docs/design/transformation-registry.md`.

Definitions explain the recipe. Executions explain the run. Derived records
explain the interpretation.

Provenance graph traversal (PRD-0027) is a fifth handler:
`ProvenanceHandler` → `ProvenanceService` → the existing derived, execution,
definition, and graph stores. It builds an in-memory view and walks it
backward or forward. An execution cites both its definition and its source
material; it is not a linear SourceGraph → Definition → Execution chain.
Direct `record-derived` notes participate without an execution.
Failures describe the requested subgraph only.
`transformation-provenance` stays the narrow compatibility helper. See
`docs/design/provenance-graph.md`.

Machine interpretation (PRD-0027 E4a) is a sixth handler:
`InterpretHandler` → `InterpretationService` → the existing definition,
execution, and derived stores plus `SourceContentRepository`,
`ModelInvocationRepository`, and `ExecutionOccurrenceStore`. It
resolves private source ephemerally, invokes a model, and publishes
`candidate-observation` derived records **only after** the
corresponding execution is durable. Occurrences are operational
receipts, not provenance-graph nodes. Direct human `record-derived`
lineage (`source → derived`) is unchanged. E4b measured that
committed path on a live xAI invoke (the second of two physical
specimen invocations; see
`docs/design/interpretation-policy.md`).
A local open-weight runtime, if added later, is another
`IModelInvocationRepository` adapter on this same path — not a
second interpretation feature and not E6. See
`docs/design/local-model-adapter.md`.

Human evaluation (PRD-0027 E5) is a seventh handler:
`EvaluateHandler` → `EvaluationService` → `EvaluationStore` plus a
read of `DerivedRecordStore`. It appends a `DerivedEvaluation` only
when the evaluated record (and any supplied or preceding cite)
resolves at write time. It does not mutate the evaluated record or
invoke a model. E5 measured that path against the three E4b machine
interpretations (see `docs/design/evaluation.md`).

Current understanding (PRD-0027 E6) is an eighth handler:
`CurrentUnderstandingHandler` → `CurrentUnderstandingService` →
`DerivedRecordStore.listResolved` + `EvaluationStore.listResolved`.
It computes a read-only effective event-time view. It does not
write, invoke a model, or persist a current-understanding artifact.
E6 measured that view against the E5 evaluations of the three E4b
machine interpretations (see `docs/design/current-understanding.md`).
E7 measured constructed sequential and equal-time projection
probes on that same machinery (genuine longitudinal revision not
yet observed) — not a ninth handler
(`docs/design/revision-experiment.md`).

ChatGPT conversation view is a ninth handler:
`ChatGptConversationViewHandler` → `ChatGptConversationViewService` →
`ChatGptGraphStore.listResolved`. It computes a read-only
conversation-level projection over existing source-graph snapshots.
It does not write, invoke a model, merge archives, read vault bytes,
or persist an index. The projection is rebuildable and not canonical
evidence. `chatgpt-conversation-locate` looks up one vendor id and
names the graph snapshot files (not vault objects). `chronicle start`
is the V1 turn-on alias for `watch`. See
`docs/design/chatgpt-conversation-view.md`.

Lexical conversation search is a tenth handler:
`SearchHandler` → `SearchService` → observe config + receipts + vault.
It is a read-only scan-per-query over vaulted `conversations-NNN.json`
bytes and primary Cursor transcripts identified by native layout
`agent-transcripts/<session-id>/<session-id>.jsonl`. It does not
persist an index, invoke a model, search forgotten scopes, or scan
arbitrary JSONL or subagent logs. ChatGPT branch policy is every
mapping node with text. Cursor hits terminate at content hash plus
JSONL line/block and stay attributed to the session path even when
two sessions vault identical bytes. Malformed Cursor JSONL is
reported on search coverage fields. `--role` filters hits; it is not
a new matcher.
`--match normalized` is a second inspectable lexical mode
(whitespace + `*`/`_`), not a silent change to raw. `contentHash` is
the vault object. See `docs/design/lexical-search.md`.

Cursor search-cite is a twelfth handler:
`SearchCiteHandler` → `SearchCiteService` → the same config,
receipt, and vault repositories. It reopens one previously returned
Cursor hit from `scopeId`, session id, `contentHash`, and
line/block. It matches the receipt for that exact primary
transcript object, verifies vault bytes, and returns the same
indexable text search would show. Receipts are taken from
validated inventory. Config eligibility is rechecked before
evidence is emitted. Success reports Cursor JSONL coverage
fields. It does not search, select the latest snapshot, read the
original live file, or inherit the live default data-dir.
Forgotten scopes withhold. Optional neighbors stay inside the
same vault object. `--block` is zero-based. See
`docs/design/cursor-search-cite.md`.

Context packet is an eleventh handler:
`ContextPacketHandler` → `ContextPacketService` → the same config,
receipt, and vault repositories (diagnostic/verified methods). It
assembles one bounded JSON evidence packet from explicit selectors
over the same ChatGPT shards and primary Cursor transcripts. Cursor
neighbors stay inside one transcript object. Identical Cursor bytes
under two session paths remain separately attributed. Malformed
Cursor JSONL makes the packet partial without dropping later valid
lines. It does not call
`SearchService`, persist a packet, resolve identity, invent Cursor
timestamps, or inherit the live default data-dir. Derived/evaluation
attachment is deferred until a verified vault-to-graph membership
exists. See `docs/design/context-packet.md`.

Portable local evidence backup is a thirteenth handler:
`EvidenceBackupHandler` → `EvidenceBackupService` → observe
config, receipts, vault, bundle, and exclusive-file repositories.
`chronicle backup` copies explicitly selected vault objects and
original receipt bytes into a new local directory.
`chronicle restore` verifies digest and size, then writes without
re-observing live sources. Restore refuses an existing live or
unrelated config before writing evidence and does not merge into
a live data-dir. `chronicle recover-evidence` writes
original bytes for one cited hash and does not interpret
conversation content. These commands require an explicit
`--data-dir`, refuse overwrite and symlink destinations, and do
not encrypt, schedule, or upload. They are not parity with future
remote replication, native snapshots, or attachment pipelines.
See `docs/design/portable-evidence-backup.md` and proposed
`docs/adr/0001-portable-local-evidence-backup.md`.

[`recall/1`](design/recall.md) adds a read-only entry point.
`RecallHandler` dispatches to `RecallService` using the config, receipt and
vault repositories. The service yields versioned read requests for enrolled
Codex scopes. The handler dispatches them to the Codex v1 service when bound.
Standalone builds supply an unavailable response. The handler never dispatches
capture. Both paths retain exact references, bound the final JSON and recheck
scope eligibility. Delivery state belongs to the caller.

### Dependency direction

```
DailyChronicleHandler
        │  (dispatch)
        ▼
   ChronicleService
        │  (gather evidence)
        ├──────────────┬───────────────┬──────────────┐
        ▼              ▼               ▼              ▼
  GitRepository  JiraRepository  ClaudeCode…    NotesRepository
```

The service composes repositories; repositories never call the service or each other. Pure logic
(e.g. tag inference) lives in `src/utils/`, and all boundary/DTO types live in `src/types.ts`.

## Domain model (boundary types)

Defined in `src/types.ts`:

- **Activity** — frozen v0.1 Daily Chronicle event. Not the capture
  contract for new work. Do not add sources.
- **Evidence** — a reference back to the source artifact that justifies a statement (never fabricated).
- **Tag** — an inferred category from the Rosetta tag taxonomy (see `mvp.md`).
- **DailyChronicle** — the synthesized output document (the v0.1 deliverable).
- **DerivedRecord** — an immutable interpretation *event* citing a source graph (not Activity).
- **TransformationDefinition** — persisted immutable recipe (type, version, description, flags).
- **TransformationExecution** — one run of a named recipe; cites `definitionId`.
- **InterpretationPolicy** — optional recipe fields hashed into definition identity.
- **ExecutionOccurrence** — one physical provider invocation (not a graph node).
- **DerivedEvaluation** — append-only human evaluation of one derived record (not current understanding).
- **CurrentUnderstandingView** — computed present-tense projection over derived records and evaluations (not a durable memory object).
- **Provenance graph** — in-memory walk over those artifacts (nodes + cites/produces/contains/evaluates edges).

These types are the contract between the source repositories, the synthesis service, and downstream
consumers.

## Core design principles

- **AI-native** — every component assumes AI is a first-class consumer.
- **Source-driven** — engineering activity becomes documentation automatically; no duplicated work.
- **Evidence-first** — every generated statement traces back to evidence; nothing is fabricated.
- **Durable knowledge** — reusable organizational context, not ephemeral chat history.
- **Human + AI** — outputs serve engineers, managers, and future AI agents equally.
- **Extensible** — Chronicle exposes structured data and does not own presentation.

## Development philosophy

Prefer small iterations, strong architecture, domain-first modeling, clean abstractions,
local-first development, AI-assisted implementation, and extensive automated testing. Avoid
premature optimization. Focus first on proving that engineering activity can be transformed into
durable organizational knowledge.

## Conversation time

The [Temporal Loom](design/temporal-loom.md) handler validates a clock-only
request. Its injected service computes calendar and elapsed differences
without repository access or writes. Source clocks remain part of recall.
