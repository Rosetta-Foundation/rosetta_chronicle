# Personal Chronicle v1

A private, local Codex operator. The authorized unit is an **entire primary
session**, including tools, runtime instructions, attachments present in
the JSONL, future turns and sensitive material. A session can refer to files
whose bytes are absent. Consult the [custody limits](codex-rollout.md).
Never put the policy, vault, output, reports or backup in a project or shared room.
Installation alone grants no scope. The CLI makes no network or model calls.

## Operator

Use a trusted local account and filesystem, Python 3.10+, Node 22+, Bun and
optionally age. Run `bun install --frozen-lockfile && bun run build` in the
checkout. For independent dispatch, use absolute paths to a stable installation.
The operator resolves its adjacent build independent of the current directory.

```sh
umask 077
home="$HOME/.local/share/chronicle-personal"
mkdir -m 700 "$home"
driver="$PWD/scripts/personal.py"
# Create $home/policy.json with the shape below before running plan.
python3 -I "$driver" "$home" plan
# Only after approving every matching existing and future primary rollout
python3 -I "$driver" "$home" capture
printf %s 'blue star' | python3 -I "$driver" "$home" search
printf %s '["blue star","paper boat"]' | python3 -I "$driver" "$home" walk
```

Example policy, mode 0600 in the dedicated 0700 directory

```json
{"version":1,"workspaces":["/absolute/path/one","/absolute/path/two"]}
```

Plan reads first records under ~/.codex/sessions/YYYY/MM/DD. Only exact
canonical starting cwd matches count. No descendants, archive, forks, linked
files or other providers. The header is a source claim, not device identity.
Capture enrolls matches individually and reuses Chronicle's append receipts.
Each run samples the eligible files, so cost grows with their total size.
Use a single operator. Schedule capture locally if desired. Stop the schedule
before changing policy or using lower-level maintenance commands. Removing a
workspace excludes it from operator access, without erasing evidence or revoking
direct local access to the underlying store. Existing snapshots persist.
Missing originals drop out of operator results. Use restore for offline recovery.
Inspect eligibleNotEnrolled and inactiveOrMissing. A partial result exits 2.
Never interpret partial or empty results as proof of absence.

Walk takes up to 12 literal alternatives on stdin. It merges by evidence ID,
orders by event time with undated events last, and returns matching source
blocks and coordinates. Ties are display order only. Scope reads happen
sequentially, without a global point-in-time guarantee. A single query is capped
at 100 hits per scope, 2,000 total and 8 Mi UTF-16 units of text. Consult
scan coverage. Native record time, capture time and reader experience differ.

## Evidence and reporting

For a search hit, feed the exact substring on stdin and use
`trace --target <hit-id>` to return earlier exact candidates and UTF-16
offsets. Unknown times do not establish order. IDs identify one observation,
even when multiple messages share a turn. Matching words prove neither a copy
operation nor original authorship. Use `preview --target <hit-id>` to stage
only an exact excerpt on stdout. No destination, consent, publication,
transcription or cross-room access is implied. Review text and permissions
independently. No automatic posting.

Use `report` with JSON on stdin for a later operator assertion. Obtain both IDs
from search. The evidence must be a submitted user block. The tool checks
citation availability, not truth or whether the passage supports the claim.

```json
{"field":"draftedBy","value":"suggested by client","subject":{"id":"REPLACE","query":"blue star"},"evidence":{"id":"REPLACE","query":"used a suggestion"}}
```

Allowed fields are device, draftedBy, inputMethod, inspiredBy and copiedFrom.
Reports append to private reports.jsonl. Contradictions coexist. Search and
walk display them separately while the evidence scope remains active. Inspect
the original using the report's scope and resolve coordinates. No device,
account, authorship or read receipt is verified by role or client ID.

## Recovery

For optional `snapshot`, place a previously verified single native age public
recipient in recipient.txt and its independently checked file SHA-256 hex in
recipient.sha256, both private. Retain the matching secret separately. Snapshot
requires the full matching active set. It stages a portable bundle, restores
and reads every scope, then atomically replaces latest.tar.gz.age with a local
encrypted archive of the bundle, policy and optional reports. Allow room for
two private plaintext staging copies and ciphertext. This is one rotating
local snapshot. No off-device backup is configured. Test key recovery separately.
Decrypt into a fresh private directory with age and inspect the tar before
extracting. Use [restore](portable-evidence-backup.md) on the bundle into a
different directory. Restored scopes are stopped. Use codex search or resolve
against them. Never replace the live store with the restored copy.

## Engine and verification

`chronicle personal --request -` accepts an exact JSON object with version 1,
absolute dataDir, explicit scopes (1–512 enrolled active Codex IDs) and op
(capture, search, trace or preview). All except capture require query. Trace
and preview also require target. This lower-level API uses its own explicit
allowlist, separate from the workspace operator. It never discovers files.

Run `bun run test:coverage` and `python3 -I scripts/test_personal.py` after
building. Synthetic recovery uses a disposable key if age is installed.

## Mobile Inbox

The Python operator optionally imports from **one** trusted, owner-only,
canonical directory named Inbox. Install personal.py, mobile_inbox.py and
inbox_format.py together in scripts/ alongside the built CLI. To enable,
add an absolute path as the optional `inbox` field in the private policy.
The existing workspaces and live Codex prerequisites still apply. Example:

```json
{"version":1,"workspaces":["/absolute/project"],"inbox":"/absolute/mobile/Inbox"}
```

Run `plan` to check eligibility, then reuse the existing `capture` schedule.
No second timer or write access to the source is needed. Source files must
first sync to the host. Sleep, hydration and privacy permissions can delay
capture. An iCloud source remains subject to its existing cloud sync settings.
No new external service, speech recognition, publishing or device authentication
is involved.

* Only direct Phone-UUID.txt (Notebook or Audio, 00-voice) and
  Siri-8digits-8digits.txt (Chronicle header) are eligible. No topic sync.
  A Siri filename contains random numbers. Only the offset-bearing header
  supplies eventTime. capturedAt is the local ingestion receipt clock.
  Neither proves when a thought was conceived, who authored it or what
  hardware submitted it. Notes have a distinct note role.
* Source records are immutable by contract. The UTF-8 body and original
  bytes are preserved. Limits are 4 MiB text and 64 MiB audio. Missing or
  mismatched media, invalid entries and linked files stay pending. Audio
  and transcript commit together after hash verification. A changed note
  under the same name counts as a conflict. Reissue it under a new ID.
  A partial capture returns exit 2 and counts. Existing entries survive
  removals. The operator never edits, deletes or renames inbox files.
* `inbox` reads the private local archive in source time order, including
  full text. `search` and `walk` include these entries with a separate
  per-query limit of 100 mobile hits and 8 Mi characters. `report` accepts
  their IDs. A mobile citation uses scopeId, sourceFile and contentHash.
  Raw engine requests, trace and preview remain Codex-only. A search covers
  committed records. Check capture results separately for pending files.
* The private mobile-v1-* directory is keyed by source path. Each entry
  contains a receipt and original bytes. The hourly job, if scheduled,
  includes verified entries under that directory in the encrypted snapshot,
  separate from the Codex bundle. For recovery inspect the decrypted archive
  in a fresh private directory, keeping mobile-v1-* together with its original
  policy. Do not pass it to Codex restore. Removing the inbox field disables
  mobile access, import and inclusion of mobile entries in future snapshots.
  This does not erase archived files or prior reports. Preserve an independent
  backup before changing scope or rotating snapshots.

Run `python3 -I scripts/test_inbox_format.py` and `python3 -I scripts/test_personal.py`
for synthetic parser, custody, replay and recovery checks.
