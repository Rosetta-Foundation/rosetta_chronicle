# Temporal Loom

A local time reference for a conversation turn. The caller supplies the
observation time and zone. The engine computes a reproducible view without
reading a vault, a session, the machine clock or a provider.

## Example

```sh
node dist/bin/cli.js temporal --request - <<'JSON'
{
  "schemaVersion": "temporal/1",
  "timeZone": "America/Chicago",
  "now": "2027-01-01T00:01:00-06:00",
  "previousPrompt": "2026-12-31T23:59:00-06:00",
  "previousResponse": null
}
JSON
```

The local date is Friday, January 1. The previous prompt is 120,000 ms
earlier and the local calendar date changed by one day. The prior
response is unknown. The same request can be supplied as a JSON file.

## Contract

- Supply an IANA zone and a full RFC 3339 instant with an explicit offset
  or Z. Invalid current clocks, invalid zones, extra keys or malformed
  input fail with exit 1. Successful frames use exit 0.
- The frame includes local date, weekday, 24-hour time, offset and zone.
  Both optional prior fields distinguish missing or null (`unknown`),
  malformed timestamp strings (`invalid`), valid observations (`dated`)
  and later instants (`future`). Future observations flag possible clock
  rollback. They do not establish event order.
- Elapsed milliseconds are signed differences of UTC instants at JavaScript
  millisecond precision. Original instant strings preserve finer fractions.
  Calendar days compare Gregorian dates in the supplied zone. Travel or a
  zone change projects both instants into the selected zone. Daylight saving
  transitions can make a local day 23 or 25 hours long.
- A caller observing prompt and response hooks should label these as
  observation times. They cannot tell when someone composed or read a message.
- Recall evidence keeps its original `eventTime` and `eventTimeStatus`.
  Never substitute capture time, a file modification time or the current
  frame for an undated memory. Relative words in a quotation belong to the
  source conversation. This command makes no edits to stored evidence.

## Reconstruct one window from explicit records

Use the same command with the separate `temporal-intervals/1` request.
The clock hook still sends only `temporal/1`. Neither mode starts a collector,
reads another session, or persists a report. No keyboard content, player
identifiers, window titles or extra properties are needed. Use opaque local
labels. The response includes the supplied evidence, so keep it private.

```sh
bun run build
node dist/bin/cli.js temporal --request examples/temporal-intervals.json
bun scripts/build-temporal-replay.mjs > /tmp/temporal-replay.html
```

Open the generated HTML offline. System follows the device. Light or Dark overrides it in the current browser when local storage is available. Choose System to clear the override. It bundles the same interval calculation
and synthetic input. Select each evidence layer, then move the end of the call.
The example has eight minutes of browser focus and two game events separated
by 479 seconds. A hypothesis of absence leaves all eight minutes unreported.
The player reports five minutes of play and three away from the puzzle.
A four-minute call overlaps play for one minute. The union is eight minutes.
No historical game was timed by this example.

### Request and evidence

Send a JSON object with `schemaVersion`, `start`, `end` and `records` for a
single subject on a comparable clock. Provide at most 256 records per window.
Use RFC 3339 instants with Z or explicit offsets and up to three fractional
digits. All spans are positive, bounded by the window and half-open
(start included, end excluded). A point must also fall inside the window.
Absent evidence is represented by an empty array. Split longer histories
at explicit boundaries and retain the original sources outside the projection.

Each record has a unique `id`, a `source`, an `activity` and a `kind`.
The first three are case-sensitive ASCII labels of 1–48 characters,
beginning with a letter or digit and continuing with letters, digits, dots,
underscores or hyphens. Labels do not authenticate a person or a device.

| Kind | Additional fields | Meaning |
| --- | --- | --- |
| event | at | Instantaneous interaction. No duration is assigned. |
| foreground | start, end | Observed application context. |
| interaction | start, end | Explicitly observed interaction duration, such as a drag. |
| hypothesis | start, end, recordedAt, state | A possible interpretation. Never counted as testimony. |
| report | start, end, recordedAt, state | A human account of engagement or absence for this activity. |

Use `engaged` or `away` for state. Report and hypothesis times of recording
must be at or after their stated ends. Both can optionally name a prior
record via `supersedes`. This replaces its entire claim in the projection.
Use a still-current earlier entry with the same kind, source and activity,
and a recording time no later than the replacement. Other claims coexist.
Original records and timestamps remain in the result. For a historical view,
supply only evidence available at that time. The caller retains the source
history. Invalid requests return only `{"status":"invalid"}` and exit 1.

### Reading the result

- `records` preserves submission order. `events` lists point offsets and
  time since the preceding point across the window in chronological order.
  Equal times retain input order. The first gap is null. No gap measures thought.
- `segments` partitions elapsed time at active interval boundaries and
  identifies the contributing records. Segment times are UTC. Point events
  do not manufacture intervals.
- `activities` gives per-activity milliseconds. Opposing reports for the
  same activity count only as conflicting during their intersection.
  Unreported time means there is no applicable report, even in the foreground.
- `totals` counts each metric once per slice across activities. The metrics
  can overlap. Someone can be away from one activity and engaged in another.
  Global unreported time has no report for any activity. Zero reported
  engagement means no qualifying duration was reported. Actual attention
  can still be unknown.
- `concurrentEngagementMs` counts time with uncontradicted engagement
  reports for at least two distinct activities. No foreground heuristic,
  inactivity threshold or activity score enters this calculation.
