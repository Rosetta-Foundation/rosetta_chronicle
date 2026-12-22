# Codex rollout capture and evidence v1

**Fixture-tested, opt-in.** One private file scope authorizes the entire
named primary rollout, including existing history, future appends, tool
records, embedded content and runtime instructions. Obtain separate operator
authorization before enrolling any live file. A backup policy grants no
Chronicle enrollment. Do not point a directory scope, older watcher or older
CLI at this store. They lack the reserved scope guard.

## Synthetic round trip

Build with Bun and run with Node (20.10+ on a local macOS or Linux filesystem).
These commands create a disposable fixture and a separate private store.
All paths and output, including observe config, are private.

```sh
umask 077
root=$(mktemp -d)
root=$(cd "$root" && pwd -P)
store="$root/store"
id=00000000-0000-4000-8000-000000000001
scope="codex-v1-$id"
file="$root/rollout-2026-01-01T00-00-00-$id.jsonl"
printf '{"type":"session_meta","payload":{"id":"%s","source":"cli"}}\n' "$id" > "$file"
printf '%s\n' '{"timestamp":"2026-01-01T01:02:03.000123Z","type":"event_msg","payload":{"type":"user_message","message":"Blue lamp"}}' >> "$file"
node dist/bin/cli.js observe-init --data-dir "$store" --scope "$scope" --path "$file"
printf '{"version":1,"dataDir":"%s","scopeId":"%s","op":"capture"}\n' "$store" "$scope" > "$root/pass.json"
node dist/bin/cli.js codex --request "$root/pass.json"
printf '%s\n' '{"type":"event_msg","payload":{"type":"agent_message","message":"Lamp received"}}' >> "$file"
node dist/bin/cli.js codex --request "$root/pass.json"
printf '{"version":1,"dataDir":"%s","scopeId":"%s","op":"search","query":"lamp"}\n' "$store" "$scope" | node dist/bin/cli.js codex --request -
```

Expect two hits. The second has unknown event time. To poll this fixture,
run `node dist/bin/cli.js codex-watch --request "$root/pass.json"`.
It parses the request once and runs a pass immediately and five seconds
after each completion. One foreground watcher per named session. Interrupt
with Ctrl-C. There is no daemon installation, automatic restart or discovery.

- Use `observe-stop --data-dir "$store" --scope "$scope"` to stop capture.
  Omit the scope for global STOP. Reads remain available. Use
  `observe-resume` with the same flags and restart the watcher. Changes
  made during STOP can be included. STOP cannot selectively redact turns.
- `forget-scope --data-dir "$store" --scope "$scope"` withholds the scope
  first, reconciles pending publication and removes local receipts and
  objects unshared with any remaining scope. Retry an interrupted purge.
  A corrupt store may require private recovery. The stopped, forgotten
  config stays, including its locator. Re-enrollment under that ID is
  refused. Original files, encrypted backups, portable copies and
  previously delivered output are outside this operation.

## Versioned consumer interface

`getCodexHandler().handle(request)` and `codex --request <file|->` accept
the same `CodexRequestV1` and emit `CodexResultV1` (see
[`src/types.ts`](../../src/types.ts)). A dash reads JSON from stdin.
Always supply numeric `version: 1`, canonical absolute `dataDir`,
`scopeId: "codex-v1-<lowercase UUID>"` and one `op`. No default store.
Use a dedicated owner-only directory and one request per scope. The read
port for downstream retrieval comprises search and resolve only.

| op | Additional input | Output |
| --- | --- | --- |
| capture | none | stored or unchanged, bytesAdded, partialFinalLine and recovered. Counts refer to the new pass after pending recovery. |
| search | query (1–4096 UTF-16 units, nonblank), optional limit (1–100, default 20), optional after coordinate | Case-insensitive literal matches in observation order. Each hit carries the complete original text block. |
| resolve | ref coordinate | Reverify and return the one exact block without matching text. |

Read success returns `status: "ok"`, hits, compactions (raw compacted
records), malformedLines, truncated and scanComplete. Use the same scope
and the last hit's **sequence, contentHash, line, block** as an object in
`after` or `ref`. Never use a hash alone as authorization or a global event
ID. A page cap, malformed input or a generation with only model message
representations makes scanComplete false. Coverage refers to committed
recognized conversational events. A no-hit cannot establish absence from
the original session. Raw output can be large. Bound it separately before
any authorized downstream delivery.

- Hits carry sessionId, scopeId, role, source event variant, exact text,
  eventTime and eventTimeStatus (dated, invalid or unknown), capturedAt,
  observationId and generation. The outer rollout timestamp is the native
  **record** clock. Preserve offset and precision. It cannot establish
  when someone composed the message. No fallback to mtime, session start,
  adjacent events or observation time. A role describes the source event
  and cannot prove who authored quoted or injected material.
- line is one-based in its generation, block zero-based in the event.
  byteStart inclusive and byteEnd exclusive address the entire original
  line including LF or CRLF within that generation. lineHash covers those
  exact bytes. contentHash covers the stored chunk. Each observation's
  offset in the receipt maps the source coordinates back to that chunk.
- Errors omit evidence. Invalid request, withheld scope, stopped capture,
  unstable sample, not-found coordinate or unavailable storage/source
  return nonzero (2 for result errors). The watcher retries unstable
  samples, exits normally on STOP and exits on other errors. Inspect
  status and coverage even on exit 0. Check config, permissions, supported
  source shape and integrity privately before retrying. No silent repair.
- Reads verify receipt ordering, chunk bytes and reconstructed prefix
  hashes, buffer output and recheck scope eligibility. The final check
  cannot revoke output already delivered. No model calls, persistent text
  index, Activity, graph changes, linked-file traversal or remote writes.

## Source and storage contract

The reserved prefix bypasses general observe, watch and start. Existing
search and context-packet commands keep their own formats. Codex capture
checks a single regular, unlinked canonical file named
`rollout-YYYY-MM-DDTHH-MM-SS-UUID.jsonl`. Its first complete record must
be session_meta with matching payload.id and source cli or vscode. Forks,
inherited history bases, conflicting headers and unsupported history modes
fail closed. No workspace-wide enrollment. The file and its parent
directories must remain under trusted operator control.

The [upstream persistence policy](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/policy.rs)
distinguishes legacy and paginated histories. For legacy (also the absent
mode), project only event_msg user_message and agent_message payload.message.
For paginated histories, project matching-thread item_completed
[UserMessage and AgentMessage items](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/items.rs)
using text and Text blocks respectively. Preserve response_item, reasoning,
tools, nontext content and compacted replacement history only in raw custody.
Never expand them into attributed turns. A compaction cannot erase earlier
observations. Repeated records in a generation remain distinct. Across
rewrites search shows the first occurrence of each identical raw line hash
and occurrence number. This is a replay policy, not a claim about intent.
The raw generations retain all copies. No active-branch inference.

Each stable pass re-reads the file (maximum 128 MiB) and hashes the
previous prefix. **Storage is incremental.** Only newline-complete suffix
bytes become new vault objects. Even malformed complete lines remain
available as evidence. An unfinished final record waits for LF. A changed
prefix or shorter complete history starts a new generation at offset zero.
Empty/incomplete headers do not advance the cursor. A rewrite or deletion
between samples can lose unobserved history. This is sampled preservation.

The existing observation receipt adds a `codex` object with version,
sessionId, sequence (one-based per scope), generation (one-based), offset,
prefixHash through this chunk and previous observation ID. Its deterministic
ID binds these fields to scope, locator, capture time, byte length and chunk
hash. This detects inconsistency, not malicious replacement of an entire
store or loss of its tail. A receipt commits the cursor. Inventory is
limited to 100,000 receipts of up to 1 MiB each per store. Reads scan
retained chunks, including earlier generations. Size and latency grow with
history. Use smaller dedicated stores for independent pilots.

Config changes, forget and Codex writers serialize via a process-released
advisory file lock (`fs-native-extensions`, five-second contention limit).
A flushed intent precedes the private raw stage. Exclusive hard links
publish verified content-addressed bytes and then the receipt. A retry
finishes complete stages and discards short writes before resampling.
The protocol targets interrupted processes on a local filesystem supporting
hard links and advisory locks. No distributed writer or power-loss guarantee.
Keep other tools and older builds from mutating the same store.

Use the existing [portable backup](portable-evidence-backup.md) on a
quiescent store with **whole scopes** within that command's limits. Selecting
only some hashes can sever the chain. Restore retains raw receipts and
creates stopped synthetic locators, so read operations work without live
enrollment. Local bytes and temporary stages rely on account permissions
and OS disk encryption. Keep backups private. Roll back by stopping the
watcher, retaining the isolated store and removing the new CLI from use.
No pre-existing receipt migration or backup job change is needed.

### Internal recall scan

The in-process v1 reader accepts a read-only `scan` for up to 16 literal
alternatives over one enrolled rollout. It checks the expected receipt IDs
and byte total before reading. A concurrent append that changes this snapshot
withholds the read. The next request can retry with a fresh inventory.
The reader verifies the chain once and keeps the latest matching blocks in
observation order (at most 10,000). Overflow reports incomplete coverage.
The public CLI retains its existing paginated search and rejects `scan`.
