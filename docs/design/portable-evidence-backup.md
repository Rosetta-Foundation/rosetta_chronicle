# Design — Portable local evidence backup

**Status:** Implemented local specimen. Not remote replication.
**Date:** 2026-12-19
**Decision record:** [`../adr/0001-portable-local-evidence-backup.md`](../adr/0001-portable-local-evidence-backup.md)

```text
ALLOWLISTED VAULT      objects + observation receipts
        ↓
chronicle backup       explicit --data-dir, --scope, optional --hash
        ↓
PORTABLE DIRECTORY     manifest + original object and receipt bytes
        ↓
chronicle restore      verify digest/size, no-overwrite, no re-observe
        ↓
chronicle recover-evidence
                       original bytes for one cited hash
```

This is custody of already-observed evidence. It is not observe,
not search, not citation reopen, and not Activity.

## What it answers

Given an explicit private data-dir and selected scopes: can the
operator copy the cited vault objects and receipts to a new local
directory, restore them into another data-dir, and recover the
original bytes of one cited object?

It does not answer whether a later live file still matches, whether
a conversation means anything, or whether a remote replica exists.

## Locked semantics

- `backup`, `restore`, and `recover-evidence` require explicit
  `--data-dir`. They do not inherit `$CHRONICLE_DATA_DIR` or the
  product default.
- Backup requires at least one `--scope`. Repeat `--scope` to
  include more. Repeat `--hash` to copy only those objects.
  Use separate flag and value arguments. Missing or blank values,
  unsupported options (including `--dry-run`), and duplicate
  single-value options stop the command before any writes.
- Forgotten scopes withhold. STOP does not hide retained evidence.
- Backup reads vault objects with no-follow verified SHA-256 and
  checks receipt byte length. Receipt files are copied as original
  bytes.
- `--output` for backup must not exist. Restore never replaces a
  conflicting object or receipt. Identical content-addressed
  objects and identical receipt bytes are accepted as already
  present.
- Backup writes `manifest.json` last. A failed backup leaves the
  output directory in place without a usable manifest. Chronicle
  does not recursively delete that operator path.
- Restore verifies the bundle once, then writes those verified
  bytes. Receipt SHA-256 is checked on the bytes actually written.
- Restore inspects destination config **before** writing evidence.
  An existing live, forgotten, or unrelated config is refused and
  left unchanged. Restore never merges into a live data-dir.
- Restore exclusive-creates config only when it is absent. A
  second restore is allowed only when destination config already
  matches the stopped synthetic restore, and those config bytes
  are not rewritten.
- Restore and recover refuse symlink destinations, symlink
  parents, and symlink custody directories, including hash shard
  directories. Recover also refuses an existing `--output` file.
- Restore does not call observe and does not read live source
  paths. Restored config scopes are stopped and use
  `restored:<scopeId>` locators. Receipts keep original
  `sourcePath` provenance.
- One run accepts up to 4,096 receipts (1 MiB each), a 4 MiB
  manifest, and 128 MiB per object. The combined object limit is
  512 MiB. Objects are copied one at a time.
- Recover is provider-neutral. A ChatGPT shard and a Cursor JSONL
  file are the same operation: cited hash in, original bytes out.
- Success stdout is counts, hashes, and sizes. Failure stdout is
  `status`, `error`, and `hint`. Paths and bodies stay off stdout.
- This slice does not encrypt, schedule, upload, snapshot native
  sessions, or unpack attachments.

## CLI

```text
chronicle backup --data-dir <dir> --output <dir> --scope <id>
                 [--scope <id>] [--hash <hex>]
chronicle restore --backup <dir> --data-dir <dir>
chronicle recover-evidence --data-dir <dir> --scope <id>
                           --hash <hex> --output <file>
```

Synthetic round-trip uses a throwaway data-dir and a fixture
`conversations-000.json`. Tests never touch a live vault.

## Out of scope

See the parity checklist in ADR-0001. Scheduled encrypted remote
replication, native snapshots, attachment pipelines, and any live
or remote mutation are not implemented here.
