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
