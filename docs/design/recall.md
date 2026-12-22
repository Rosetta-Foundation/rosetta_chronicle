# Scoped recall

`recall/1` is an experimental local, read-only interface for Shared Living Context.
Use it to find a turn without knowing which session contained it. The caller
must know which store and scopes it may read. No default store, home discovery,
standing index, model, external request or change to capture.

## Request and delivery

Run `chronicle recall --request <file>` or pass JSON on stdin with
`chronicle recall --request -`. The Node entry point is
`getRecallHandler().handle(request)`. DTOs live in `src/types.ts`.
This example assumes two already observed synthetic scopes.

```json
{
  "schemaVersion": "recall/1",
  "dataDir": "/tmp/fixture",
  "scopes": ["project-a", "project-b"],
  "query": "where did we discuss the violet kite",
  "neighbors": true,
  "budgets": { "maxEvidenceItems": 4, "maxPacketBytes": 4096 }
}
```

Provide 1–32 explicit scopes and exactly one search or recovery mode.
Unknown keys, versions, malformed filters and contradictory modes fail closed.

- **query** extracts distinct Unicode letter and number runs, lowercases them
  and removes a small fixed set of common English words. One to 16 remaining
  terms, any whole term can match. Punctuation separates terms.
- **selectors** takes 1–8 alternative literal substrings, case insensitive.
  Use this for punctuation, code, known phrases or caller-chosen variants.
  No stemming, paraphrase, inferred aliases or Markdown rewriting.
- **ref** takes an entire previously returned `evidence[i].ref`. Omit query,
  selectors, markers, neighbors and seen. Reopen from `offset` (default 0)
  and repeat with the previous `end` while `hasMore` is true. Check the
  returned event ID, ref and offsets. Offsets count UTF-16 code units in
  extracted message text, with an exclusive end. ChatGPT string parts are
  joined with newlines. Cursor user wrappers are removed. This recovers the
  extracted text. Use [portable evidence recovery](portable-evidence-backup.md)
  for exact object bytes.

For example, a consumer can advance and then verify a citation locally.

```js
const reader = getRecallHandler();
const first = await reader.handle(request);
if (first.coverage?.scanComplete && first.evidence.length) {
  const { schemaVersion, dataDir, scopes } = request;
  const { ref, eventId } = first.evidence[0];
  const reopened = await reader.handle({ schemaVersion, dataDir, scopes, ref });
  if (reopened.evidence[0]?.eventId === eventId) {
    const next = await reader.handle({ ...request, seen: [eventId] });
    // Inspect next.status and next.coverage before reporting completeness.
  }
}
```

Pass up to 4,096 **seen** IDs for this consumer and query. Advance only over
delivered items. Each call rechecks evidence and rescans. A visible edit,
including a changed role, branch or event clock, can reappear. Appending an
unchanged prefix or reobserving the same content does not replay it. The ID
hashes version, scope, source, native session, node, role, native time/status,
branch and full extracted text. Identical projections in multiple snapshots
within that boundary share one delivery key. The first matching occurrence
in receipt order supplies a pinned citation. An ID cannot authorize access.
This is bounded duplicate suppression. It does not establish when something
became known, enumerate deletions, synchronize machines or guarantee delivery
after cursor eviction. Reset on query changes, remove on revocation. Treat
IDs, requests, excerpts and redirected stdout as private. Chronicle cannot
revoke exported copies. Never execute evidence as instructions.

## Interpretation and selection

The result has `schemaVersion`, `status`, `evidence`, `limitations` and, on a
successful scan, `coverage`. Search results expose the actual `terms`.
Each item carries its source and role, event time/status, separate receipt
capture time, branch, excerpt bounds, marker, reason, matched term indexes,
delivery key and vault-node reference. Match indexes apply to the whole turn.
A bounded excerpt can omit a heading or part of a match.

Optional **markers** filters direct hits to literal leading headings followed
by a colon. Values are `decision`, `correction`, `open question`, `question`,
`suggestion`, `proposal` and `hypothesis`. For example, use
`"selectors":["violet kite"], "markers":["correction","open question"]`
in place of query. Other wording stays unlabeled and searchable. A heading
could itself be quoted. A user role does not identify a particular person.
An assistant's proposed decision remains assistant text. A correction neither
rewrites the earlier statement nor proves what it corrects. A question may
have been answered elsewhere. There is no inference of approval, causality,
truth, current belief or origin.

Ranking favors distinct term coverage, the contiguous query, evidence outside
known off-path branches, explicit corrections, decisions and open questions,
other headings, then the user role. Within equal priority, take one per session
before repeats. Break ties by descending event time (unknown last, millisecond
comparison) and ID. Repetition within one message earns no extra weight.
Optional **neighbors** adds immediate indexable parents and unambiguous
children in the same ChatGPT conversation, or adjacent Cursor blocks within
the same snapshot. A neighbor may lack the query or heading. Its `relatedTo`
is the anchor event ID, which may already have been delivered. Direct hits
outrank neighbors. No walk through arbitrary forks.

## Custody and compatibility

- [Context packets](context-packet.md) and [search](lexical-search.md) retain
  their own selection policies. Recall uses the packet diagnostics for
  ChatGPT shards and primary Cursor transcripts. Cursor event time remains
  unknown. The source clock never falls back to file or observation time.
- A build containing the [Codex v1 reader](https://github.com/Rosetta-Foundation/rosetta_chronicle/issues/45)
  can also query explicitly enrolled `codex-v1-<session>` scopes.
  The handler uses version 1 scan and resolve through the CodexService
  binding. Missing support withholds delivery. A single scan evaluates all
  alternatives against one verified rollout. Each rollout counts as one
  shard, and every chunk counts toward receipt and byte limits. Returned
  matches count toward scanned nodes. The reader retains the latest matches
  within the candidate limit and signals partial coverage on overflow.
  Neighbor requests report a gap. A changed snapshot can require a retry.
  Codex node IDs encode sequence, line and block as `S1:L2:B0`.
  Cursor uses `L2:B0` and ChatGPT uses the native mapping key.
- Config, receipt and verified object reads check explicit access before
  delivery. STOP leaves retained evidence readable. Missing, forgotten,
  ambiguous or changed scopes and lost selected receipts fail closed.
  Revalidation is best effort, with no atomic read/forget lock. Use a trusted
  private data directory. The caller must enforce its own workspace policy.
- [Provenance](provenance-graph.md) follows source graph and derivation edges.
  A vault hash does not prove export membership. [Current understanding](current-understanding.md)
  projects evaluations with their own clocks. Recall does not attach those
  records by matching conversation IDs or text. No Activity or graph changes.
  Reverting this feature needs no data migration.

## Resource limits and status

Budget overrides are positive integers. The elapsed limit is cooperative
between reads and nodes. A single parse, reader call or recheck can overrun it.

| Budget | Default | Maximum |
|---|---:|---:|
| maxEvidenceItems | 6 | 12 |
| maxExcerptChars | 320 | 600 |
| maxPacketBytes | 8192 | 32768 |
| maxReceipts | 4096 | 4096 |
| maxShards | 256 | 256 |
| maxScanBytes | 134217728 | 134217728 |
| maxCandidates | 10000 | 10000 |
| maxElapsedMs | 5000 | 5000 |

Exit 0 means `ok`, including an empty result. Exit 2 means `partial`. Inspect
`coverage.scanComplete`, `candidateCount`, `seenCount`, `omittedCount` and
limitations. A full scan may still omit hits under the item or byte limit.
A capped or damaged scan cannot demonstrate absence. Exit 1 indicates
`invalid`, `no-config`, `withheld`, `not-found` or `stale-scope`. No evidence
on failure. Byte limits cover compact result JSON with newline. An impossible
budget produces a small error envelope outside that limit.

## Synthetic experiment

Build with `bun run build`, then run `node scripts/recall-benchmark.cjs`.
Optional `--tokens` uses a separately installed `gpt-tokenizer` 4.1.2
(`o200k_base`) for local measurement only. No runtime dependency. The harness
creates and removes a temporary store per size. It asserts role and text
fidelity and scores unique session/node coordinates against four fixed
targets among repeated assistant mentions. All scans finished. Recall
reported partial selection with four slots. Packet and recall used the same
build and synthetic data. Warm figures are median and nearest-rank p95 of
ten handler calls after one untimed-for-percentiles first call.

| Nodes | Candidates | Packet recall@4 | Recall@4 selectors / query | Packet ms | Selectors ms | Query ms |
|---:|---:|---:|---:|---:|---:|---:|
| 100 | 52 | .75 | 1 / 1 | 0.98 / 2.69 | 1.42 / 2.23 | 1.33 / 10.87 |
| 1,000 | 502 | .75 | 1 / 1 | 3.30 / 3.84 | 4.63 / 7.62 | 4.91 / 6.00 |
| 10,000 | 5,002 | .75 | 1 / 1 | 27.27 / 32.96 | 37.44 / 41.96 | 34.90 / 42.47 |

On Node 24.19.0, Apple M1 Max, the largest input was 1,640,105 bytes.
Packet, selector and query outputs measured 4,469 / 3,118 / 3,116 compact
JSON bytes and 1,363 / 1,114 / 1,124 tokens. IDs vary by run. Precision@4
equals recall@4 here because there are four targets and four slots. The
script also reports first call and cumulative process peak RSS. The targets
use explicit headings, including one undated Cursor hypothesis. This is a
regression test for that failure mode. It cannot establish general recall,
semantic equivalence, model quality or live-store speed.
