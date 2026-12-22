import 'reflect-metadata';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { getTemporalHandler } from '../index';

const input = {
  schemaVersion: 'temporal/1',
  now: '2026-12-22T04:15:03Z',
  timeZone: 'America/Chicago',
};
const frame = (extra: Record<string, unknown> = {}) =>
  getTemporalHandler().handle({ ...input, ...extra });

test('UTC Tuesday is still Monday evening in Chicago', () => {
  expect(frame()).toMatchObject({
    localDate: '2026-12-21',
    weekday: 'Monday',
    localTime: '22:15:03',
    offset: 'GMT-06:00',
    previousPrompt: { status: 'unknown' },
    previousResponse: { status: 'unknown' },
  });
});
test('tracks two independent gaps across a weekend', () => {
  expect(
    frame({
      now: '2026-12-21T15:00:00Z',
      previousPrompt: '2026-12-18T23:00:00Z',
      previousResponse: '2026-12-20T18:00:00Z',
    }),
  ).toMatchObject({
    previousPrompt: { elapsedMs: 230400000, calendarDays: 3 },
    previousResponse: { elapsedMs: 75600000, calendarDays: 1 },
  });
});
test.each([
  ['2026-03-08T01:59:00-06:00', '2026-03-08T03:01:00-05:00', 120000, 0],
  ['2026-11-01T01:30:00-05:00', '2026-11-01T01:30:00-06:00', 3600000, 0],
  ['2026-11-01T00:00:00-05:00', '2026-11-02T00:00:00-06:00', 90000000, 1],
  ['2026-12-31T23:59:00-06:00', '2027-01-01T00:01:00-06:00', 120000, 1],
  ['2024-02-28T00:00:00-06:00', '2024-03-01T00:00:00-06:00', 172800000, 2],
])(
  'calendar and elapsed time from %s',
  (previousPrompt, now, elapsedMs, calendarDays) => {
    expect(frame({ previousPrompt, now })).toMatchObject({
      previousPrompt: {
        status: 'dated',
        instant: previousPrompt,
        elapsedMs,
        calendarDays,
      },
    });
  },
);
test('preserves precision, flags clock rollback and refuses to invent a prior date', () => {
  const prior = '2026-12-21T22:15:04.123456-06:00';
  expect(
    frame({ previousPrompt: prior, previousResponse: '2026-02-29T12:00:00Z' }),
  ).toMatchObject({
    previousPrompt: { status: 'future', instant: prior, elapsedMs: -1123 },
    previousResponse: { status: 'invalid' },
  });
});
test.each([
  { timeZone: 'No/Such_Place' },
  { now: '2026-12-21' },
  { schemaVersion: 'temporal/2' },
  { previousResponse: 123 },
  { prompt: 'private' },
])('rejects invalid request %#', (extra) => {
  expect(frame(extra)).toEqual({ status: 'invalid' });
});
test('CLI uses stdin, rejects additional fields without echoing content', () => {
  const run = (value: unknown) =>
    spawnSync(
      process.execPath,
      [join(__dirname, '../../dist/bin/cli.js'), 'temporal', '--request', '-'],
      { input: JSON.stringify(value), encoding: 'utf8' },
    );
  expect(JSON.parse(run(input).stdout)).toEqual(frame());
  const bad = run({ ...input, transcript: 'PRIVATE' });
  expect(bad.status).toBe(1);
  expect(bad.stdout + bad.stderr).not.toContain('PRIVATE');
});
