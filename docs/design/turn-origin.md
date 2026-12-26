# Inspect a turn's origin

After building, pipe the private operator's existing walk JSON into
`node dist/bin/cli.js origin --request -`. No archive is opened by this command.
For an exact search, add a top-level phrase string. Matches are case-sensitive
UTF-16 offsets, end exclusive. The response includes private evidence IDs,
operator annotations and recorded times. Keep it private. Exit 2 means partial
coverage even if a matching record was found. Exit 1 means invalid input.

With the optional Personal Chronicle walk operator installed, one local shortcut
reads a phrase directly from stdin. Avoid secrets in shell history.

```sh
umask 077
pbpaste | python3 -I scripts/trace-phrase.py --html > reading.html
```

Review the clipboard before running. The HTML is a private plaintext file
containing full matched turns. Use a new file in an owner-only directory.
Omit --html for JSON without turn bodies. The helper never writes to the
vault. Links from copiedFrom and inspiredBy are reports, not deductions from
matching words. A match is not proof of creative origin. Neither clocks nor
screen contents establish reading time. This utility does not perform OCR.

## Trusted client integration

The library exposes signTurn and textDigest in utils/turn-origin.utils and
TurnOriginService through the container. See the synthetic turn-origin tests
for the client, host and recovery paths. Use Node 22.13+ with node:sqlite.
The host must independently authenticate the submitting account, authorize
capture, and resolve the active enrollment for that account, room, session
and device from a trusted registry. Never accept that registry or a storage
path from the message. Use unique, immutable enrollment IDs per binding.
Reject revoked keys on intake. Preserve historical bindings for lookup.

The client signs an Ed25519 envelope binding the UTF-8 text digest, event ID,
account and enrollment, room, session, client clock, hops, claims and spans.
Sign after assembling the envelope. Each downstream transformation needs
a new ID with source references. Signed claims remain claims. A key proves
possession under the supplied enrollment, not physical hardware, speaker,
human authorship, consent, or truth. The host records receipt time separately.
Its clock and local SQLite integrity are trusted. Do not use this same store
for untrusted input imports. Duplicate IDs fail at the primary key.
The walk reader never inserts records, trusts a device label or inherits
account/device from a quoted span. Multiple reports remain visible on conflict.

Use one host-selected, private directory per trust boundary and owner-only
umask. The database includes sensitive metadata, not message bodies.
Back up the closed database, bindings and original text separately using
approved encrypted storage. Reopen with the exact text and historical
binding to verify again. A rollback also rolls back replay protection.
The separate receipt database is not in the current personal snapshot.

No guest API, device enrollment, upstream client change, sharing or retention
scheduler is installed. Capture, audience, retention and publication are
independent claims and grant no rights. After independent authorization,
guestOrigin exposes only a coarse device status. Never forward private views
or low-level errors to guests. Keep host permission decisions outside the
signed client payload.

Run bun run test:coverage and python3 -B scripts/test_trace_phrase.py.
