import 'reflect-metadata';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { getTemporalHandler } from '../index';
import type { IntervalView } from '../temporal/types';

const at = (ms: number) => new Date(ms).toISOString();
const windowOf = (records: unknown[], end = 100) => ({
  schemaVersion: 'temporal-intervals/1',
  start: at(0),
  end: at(end),
  records,
});
const handle = (request: unknown) => getTemporalHandler().handle(request);
function view(records: unknown[], end = 100) {
  const result = handle(windowOf(records, end));
  expect(result.status).toBe('ok');
  return result as IntervalView;
}
const ref = { source: 'a', activity: 'x' };
const fg = (id: string, a: number, b: number) => ({
  ...ref,
  kind: 'foreground',
  id,
  start: at(a),
  end: at(b),
});
const point = (id: string, n: number) => ({
  ...ref,
  id,
  kind: 'event',
  at: at(n),
});
const report = (id: string, a: number, b: number) => ({
  ...fg(id, a, b),
  kind: 'report',
  state: 'engaged',
  recordedAt: at(500),
});
const invalid = { status: 'invalid' };

test('the example distinguishes focused, silent, interrupted and concurrent periods', () => {
  const data = JSON.parse(
    readFileSync(
      join(__dirname, '../../examples/temporal-intervals.json'),
      'utf8',
    ),
  );
  const run = (count: number) =>
    handle({ ...data, records: data.records.slice(0, count) }) as IntervalView;
  const before = run(3);
  expect(before.totals).toMatchObject({
    foregroundMs: 480000,
    unreportedMs: 480000,
    reportedEngagedMs: 0,
    interactionMs: 0,
  });
  expect(before.events[1].sincePriorEventMs).toBe(479000);
  expect(run(4).totals).toEqual(before.totals);
  expect(run(7).totals).toMatchObject({
    reportedEngagedMs: 300000,
    reportedAwayMs: 180000,
  });
  const result = run(8);
  expect(result.concurrentEngagementMs).toBe(60000);
  expect(result.totals.reportedEngagedMs).toBe(480000);
  expect(result.activities.map((x) => x.reportedEngagedMs)).toEqual([
    300000, 240000,
  ]);
  expect(result.segments.map((s) => s.durationMs)).toEqual([
    120000, 180000, 60000, 120000,
  ]);
  expect(result.records).toEqual(data.records);
});

test('empty windows have no human accounting and no artificial engagement', () => {
  const result = view([]);
  expect(result.segments).toEqual([
    {
      start: at(0),
      end: at(100),
      durationMs: 100,
      recordIds: [],
      engaged: [],
      away: [],
      conflicted: [],
    },
  ]);
  expect(result.totals.unreportedMs).toBe(100);
});

test('nested, abutting and repeated intervals are each counted once per metric', () => {
  const r = view([
    fg('a', 10, 90),
    fg('b', 20, 40),
    fg('c', 40, 60),
    fg('d', 10, 90),
    { ...fg('e', 30, 70), kind: 'interaction' },
    { ...fg('f', 40, 65), kind: 'interaction' },
    report('g', 30, 70),
  ]);
  expect(r.totals).toEqual({
    foregroundMs: 80,
    interactionMs: 40,
    reportedEngagedMs: 40,
    reportedAwayMs: 0,
    unreportedMs: 60,
    conflictingMs: 0,
  });
  expect(r.segments.find((s) => s.start === at(40))!.recordIds).toEqual([
    'a',
    'c',
    'd',
    'e',
    'f',
    'g',
  ]);
  expect(r.segments.at(-1)!.recordIds).toEqual([]);
});

test('simultaneous points are stable, ordered, and give no interval coverage', () => {
  const r = view([point('b', 90), point('a', 0), point('c', 90)]);
  expect(r.events).toEqual([
    { id: 'a', offsetMs: 0, sincePriorEventMs: null },
    { id: 'b', offsetMs: 90, sincePriorEventMs: 90 },
    { id: 'c', offsetMs: 90, sincePriorEventMs: 0 },
  ]);
  expect(r.totals.unreportedMs).toBe(100);
  expect(r.totals.interactionMs).toBe(0);
});

test('conflicting testimony remains visible and never counts as certain engagement', () => {
  const r = view([
    report('a', 10, 70),
    { ...report('b', 35, 90), state: 'away', source: 'b' },
    report('c', 15, 65),
  ]);
  expect(r.totals).toMatchObject({
    conflictingMs: 35,
    reportedEngagedMs: 25,
    reportedAwayMs: 20,
    unreportedMs: 20,
  });
  expect(r.segments.find((s) => s.start === at(35))!.conflicted).toEqual(['x']);
  expect(r.concurrentEngagementMs).toBe(0);
});

test('later corrections replace entire claims while preserving originals and their clocks', () => {
  const initial = Object.freeze(report('one', 0, 100));
  const r = view([
    initial,
    { ...report('two', 0, 30), supersedes: 'one', recordedAt: at(501) },
    { ...report('three', 0, 20), supersedes: 'two', recordedAt: at(502) },
  ]);
  expect(r.records[0]).toEqual(initial);
  expect(r.totals.unreportedMs).toBe(80);
  expect(r.segments.map((s) => s.recordIds)).toEqual([['three'], []]);
  expect(r.records).toHaveLength(3);
});

test('crosses a DST fold using explicit offsets and preserves supplied strings', () => {
  const start = '2026-11-01T01:30:00-05:00',
    end = '2026-11-01T01:30:00-06:00';
  expect(handle({ ...windowOf([]), start, end })).toMatchObject({
    elapsedMs: 3600000,
    start,
    end,
  });
});

test.each(
  [
    [null],
    [{}],
    [{ ...point('a', 1), key: 'private' }],
    [{ ...point('a', 1), at: 1 }],
    [point('a', 100)],
    [point('a', -1)],
    [fg('a', 0, 101)],
    [fg('a', 20, 20)],
    [fg('a', 90, 10)],
    [fg('a', -1, 40)],
    [fg('a', 0, 90), point('a', 0)],
    [{ ...fg('a', 2, 50), end: null }],
    [{ ...report('a', 0, 10), recordedAt: at(9) }],
    [{ ...report('a', 0, 10), state: 'confused' }],
    [{ ...report('a', 0, 10), source: '' }],
    [{ ...point('a', 1), kind: 'keystroke' }],
    [{ ...report('b', 0, 10), supersedes: 'a' }],
    [fg('a', 0, 10), { ...report('b', 0, 10), supersedes: 'a' }],
    ...[
      { source: 'b' },
      { activity: 'y' },
      { kind: 'hypothesis' },
      { recordedAt: at(490) },
    ].map((extra) => [
      report('a', 0, 10),
      { ...report('b', 1, 11), ...extra, supersedes: 'a' },
    ]),
    [
      report('a', 1, 10),
      { ...report('b', 0, 10), supersedes: 'a' },
      { ...report('c', 5, 20), supersedes: 'a' },
    ],
  ].map((records) => ({ records })),
)('rejects malformed or contradictory record structure %#', ({ records }) => {
  expect(handle(windowOf(records))).toEqual(invalid);
});

test.each([
  { start: '2026-02-29T00:00:00Z' },
  { start: '1970-01-01T00:00:00.0001Z' },
  { start: '1970-01-01T00:00:00' },
  { start: at(100) },
  { records: null },
  { records: Array(257).fill({}) },
  { text: 'private' },
])('fails closed on invalid envelope %#', (extra) => {
  expect(handle({ ...windowOf([]), ...extra })).toEqual(invalid);
});

test('CLI file and stdin support, with no echo on failure', () => {
  const cli = join(__dirname, '../../dist/bin/cli.js');
  const path = join(__dirname, '../../examples/temporal-intervals.json');
  const run = (file: string, input = '') =>
    spawnSync(process.execPath, [cli, 'temporal', '--request', file], {
      input,
      encoding: 'utf8',
    });
  const file = run(path);
  expect(file.status).toBe(0);
  expect(JSON.parse(file.stdout).concurrentEngagementMs).toBe(60000);
  const good = run('-', JSON.stringify(windowOf([])));
  expect(good.status).toBe(0);
  const bad = run(
    '-',
    JSON.stringify(windowOf([{ ...point('a', 0), key: 'PRIVATE' }])),
  );
  expect(bad.status).toBe(1);
  expect(bad.stdout + bad.stderr).not.toContain('PRIVATE');
});

test('every pair of short spans agrees with an independent millisecond count', () => {
  const spans = [];
  for (let a = 0; a < 5; a++)
    for (let b = a + 1; b <= 5; b++) spans.push({ a, b });
  for (const x of spans)
    for (const y of spans) {
      const data = [
        report('one', x.a, x.b),
        { ...report('two', y.a, y.b), activity: 'other' },
      ];
      const r = view(data, 5);
      const counts = [0, 1, 2, 3, 4].map(
        (t) => [x, y].filter(({ a, b }) => a <= t && t < b).length,
      );
      expect(r.totals.reportedEngagedMs).toBe(
        counts.filter((n) => n > 0).length,
      );
      expect(r.concurrentEngagementMs).toBe(counts.filter((n) => n > 1).length);
      expect(r.segments.reduce((sum, s) => sum + s.durationMs, 0)).toBe(5);
    }
});
