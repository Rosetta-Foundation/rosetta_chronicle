# ADR-0001: Portable local evidence backup and verified recovery

**Status:** Proposed
**Date:** 2026-12-19
**Scope:** `rosetta_chronicle` only

## Context

V1 already preserves allowlisted source bytes in a private
content-addressed vault and records observation receipts. The Build
Charter says vault objects cannot be rebuilt and that sending private
source to a new external provider is RED. Operators still need a
portable local copy of **explicitly selected** evidence, plus a
verified way to recover the original bytes.

This ADR records the V1 default for that local slice. It does not
authorize remote replication, application encryption, native session
snapshots, or attachment-specific capture.

## Decision

1. Backup copies vault objects and original receipt files for
   operator-named scopes, optionally narrowed by content hash.
2. The portable bundle is a local directory:
   `manifest.json`, `objects/sha256/<aa>/<hash>`,
   `receipts/<observationId>.json`.
3. Restore verifies digest and size, then writes into a destination
   data-dir without re-observing live sources.
4. Recover writes original vault bytes for one cited hash. It does
   not interpret ChatGPT, Cursor, or other conversation content.
5. Writes are private (`0700`/`0600`), exclusive, and refuse
   overwrite. Destination symlinks, symlink parents, and symlink
   custody directories, including hash shards, are refused.
6. Commands require an explicit `--data-dir`. They do not inherit
   the live default vault.
7. Failure stdout is a status, error code, and hint. It does not
   dump paths or source bodies.
8. Restored scopes are stopped and use `restored:<scopeId>`
   locators so restore cannot silently resume live observe.
9. Restore refuses an existing live, forgotten, or unrelated
   config before writing evidence. It exclusive-creates config
   only when absent, and it never merges into a live data-dir.
   A repeated restore may proceed only against a matching stopped
   synthetic config, without rewriting those bytes.
10. Backup writes the manifest last. An incomplete backup stays
    on disk without a usable manifest. The operator path is not
    recursively deleted.

## Consequences

- Canonical evidence remains the vault object plus receipt.
- Search and cite can use a restored data-dir because receipts keep
  original `sourcePath` provenance.
- Live observe after restore requires a fresh `observe-init`.
- Restore into the original live vault is refused. Use a new
  data-dir, or a previous matching stopped restore.
- This slice is not a disaster-recovery product and not encrypted
  beyond host OS disk encryption.

## Parity checklist

This local slice is **not** equivalent to later backup designs.
The table records the gap. It is not a claim of parity.

| Capability | This slice | Future scheduled encrypted remote replication | Native snapshots | Attachments | Receipt + original verification |
| --- | --- | --- | --- | --- | --- |
| Operator-initiated local copy of selected vault objects | Yes | Not this slice | Not this slice | Not this slice | Yes, for selected objects |
| Original observation receipt bytes preserved | Yes | Not this slice | Not this slice | Not this slice | Yes |
| SHA-256 and byte-length verification | Yes | Not this slice | Not this slice | Not this slice | Yes |
| No-overwrite private restore, including symlink refusal | Yes | Not this slice | Not this slice | Not this slice | Recover uses the same write rule |
| Re-observe live sources during restore | No | Must stay no unless separately authorized | Must stay no | Must stay no | No |
| Scheduled unattended runs | No | Not implemented | Not implemented | Not implemented | No |
| Application encryption / recovery keys | No | Not implemented; key handling would be RED without explicit authorization | Not implemented | Not implemented | No |
| Remote upload or third-party custody | No | Not implemented; new external provider is RED | No | No | No |
| Native session snapshot format | No | Not this slice | Not implemented | Not this slice | No |
| Attachment-specific capture or unpack | No | Not this slice | Not this slice | Not implemented; vault stores observed file bytes only | Bytes only if already vaulted |
| Conversation interpretation | No | No | No | No | Original bytes only |

## Out of scope

Remote replication, encryption, scheduling, native snapshots,
attachment pipelines, live mutation of operator vaults, Activity,
and interpretation.
