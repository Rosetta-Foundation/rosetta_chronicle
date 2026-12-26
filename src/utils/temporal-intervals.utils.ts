import { codexClock } from './codex-clock.utils';
import type {
  IntervalRecord,
  IntervalRequest,
  IntervalTotals,
  IntervalView,
} from '../temporal/types';

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new RangeError('invalid interval request');
}

function requireRecord(
  value: unknown,
): asserts value is Record<string, unknown> {
  requireValid(
    typeof value === 'object' && value !== null && !Array.isArray(value),
  );
}

function exact(value: Record<string, unknown>, fields: string[]) {
  requireValid(Object.keys(value).every((k) => fields.includes(k)));
}

function label(value: unknown): asserts value is string {
  requireValid(
    typeof value === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/.test(value),
  );
}

/** No implicit local dates or sub-millisecond rounding at a shared boundary. */
function instant(value: unknown): number {
  requireValid(
    typeof value === 'string' &&
      value.length <= 29 &&
      !/\.\d{4}/.test(value) &&
      codexClock(value).eventTimeStatus === 'dated',
  );
  const ms = Date.parse(value);
  requireValid(Number.isFinite(ms));
  return ms;
}

function parseRecord(value: unknown): IntervalRecord {
  requireRecord(value);
  const { id, source, activity, kind } = value;
  label(id);
  label(source);
  label(activity);
  const base = { id, source, activity };
  const keys = [...Object.keys(base), 'kind'];
  if (kind === 'event') {
    exact(value, [...keys, 'at']);
    requireValid(typeof value.at === 'string');
    return { ...base, kind, at: value.at };
  }
  const { start, end } = value;
  requireValid(typeof start === 'string' && typeof end === 'string');
  const span = { ...base, start, end };
  keys.push('start', 'end');
  if (kind === 'foreground' || kind === 'interaction') {
    exact(value, keys);
    return { ...span, kind };
  }
  requireValid(kind === 'report' || kind === 'hypothesis');
  exact(value, [...keys, 'state', 'recordedAt', 'supersedes']);
  const { state, recordedAt, supersedes } = value;
  requireValid(state === 'engaged' || state === 'away');
  requireValid(
    typeof recordedAt === 'string' && instant(recordedAt) >= instant(end),
  );
  if (supersedes !== undefined) label(supersedes);
  return {
    ...span,
    kind,
    state,
    recordedAt,
    ...(supersedes === undefined ? {} : { supersedes }),
  };
}

/** Copy only schema fields. Bound the worst case of one partition per endpoint. */
export function parseIntervalRequest(value: unknown): IntervalRequest {
  requireRecord(value);
  exact(value, ['schemaVersion', 'start', 'end', 'records']);
  const { schemaVersion, start, end, records } = value;
  requireValid(
    schemaVersion === 'temporal-intervals/1' &&
      typeof start === 'string' &&
      typeof end === 'string',
  );
  requireValid(Array.isArray(records) && records.length <= 256);
  return {
    schemaVersion,
    start,
    end,
    records: Array.from(records, parseRecord),
  };
}

function totals(): IntervalTotals {
  return {
    foregroundMs: 0,
    interactionMs: 0,
    reportedEngagedMs: 0,
    reportedAwayMs: 0,
    conflictingMs: 0,
    unreportedMs: 0,
  };
}

/**
 * Partition one subject's window into disjoint slices. No signal from a
 * different layer may fill a missing report. Never allocate time to points.
 */
export function projectIntervals(request: IntervalRequest): IntervalView {
  const start = instant(request.start),
    end = instant(request.end);
  requireValid(start < end);
  const boundaries = new Set([start, end]);
  const records = new Map<string, IntervalRecord>();
  const retired = new Set<string>();
  const intervals = [];
  const points: { id: string; at: number }[] = [];
  const activities = new Map<string, IntervalTotals>();
  for (const record of request.records) {
    const { id, activity } = record;
    requireValid(!records.has(id));
    if (!activities.has(activity)) activities.set(activity, totals());
    if (record.kind === 'event') {
      const at = instant(record.at);
      requireValid(start <= at && at < end);
      points.push({ id, at });
    } else {
      const a = instant(record.start),
        b = instant(record.end);
      requireValid(start <= a && a < b && b <= end);
      if ('supersedes' in record && record.supersedes !== undefined) {
        const old = records.get(record.supersedes);
        requireValid(
          old &&
            'recordedAt' in old &&
            !retired.has(old.id) &&
            old.kind === record.kind &&
            old.activity === activity &&
            old.source === record.source &&
            instant(old.recordedAt) <= instant(record.recordedAt),
        );
        retired.add(old.id);
      }
      intervals.push({ record, a, b });
    }
    records.set(id, record);
  }
  const current = intervals.filter(({ record }) => !retired.has(record.id));
  for (const { a, b } of current) {
    boundaries.add(a);
    boundaries.add(b);
  }
  const cuts = [...boundaries].sort((a, b) => a - b);
  const total = totals();
  const segments: IntervalView['segments'] = [];
  let concurrentEngagementMs = 0;
  for (let i = 1; i < cuts.length; i++) {
    const left = cuts[i - 1],
      right = cuts[i],
      durationMs = right - left;
    const active = current
      .filter(({ a, b }) => a <= left && left < b)
      .map((x) => x.record);
    const foreground = new Set<string>(),
      interaction = new Set<string>();
    const yes = new Set<string>(),
      no = new Set<string>();
    for (const r of active) {
      if (r.kind === 'foreground') foreground.add(r.activity);
      if (r.kind === 'interaction') interaction.add(r.activity);
      if (r.kind === 'report')
        (r.state === 'engaged' ? yes : no).add(r.activity);
    }
    const engaged: string[] = [],
      away: string[] = [],
      conflicted: string[] = [];
    for (const [name, t] of activities) {
      if (foreground.has(name)) t.foregroundMs += durationMs;
      if (interaction.has(name)) t.interactionMs += durationMs;
      if (yes.has(name) && no.has(name)) {
        conflicted.push(name);
        t.conflictingMs += durationMs;
      } else if (yes.has(name)) {
        engaged.push(name);
        t.reportedEngagedMs += durationMs;
      } else if (no.has(name)) {
        away.push(name);
        t.reportedAwayMs += durationMs;
      } else t.unreportedMs += durationMs;
    }
    // Each global metric is a union. Away from A can overlap engagement in B.
    if (foreground.size) total.foregroundMs += durationMs;
    if (interaction.size) total.interactionMs += durationMs;
    if (engaged.length) total.reportedEngagedMs += durationMs;
    if (away.length) total.reportedAwayMs += durationMs;
    if (conflicted.length) total.conflictingMs += durationMs;
    if (!yes.size && !no.size) total.unreportedMs += durationMs;
    if (engaged.length > 1) concurrentEngagementMs += durationMs;
    segments.push({
      start: new Date(left).toISOString(),
      end: new Date(right).toISOString(),
      durationMs,
      recordIds: active.map((x) => x.id),
      engaged,
      away,
      conflicted,
    });
  }
  points.sort((a, b) => a.at - b.at);
  return {
    ...request,
    status: 'ok',
    elapsedMs: end - start,
    totals: total,
    concurrentEngagementMs,
    activities: Array.from(activities, ([activity, t]) => ({ activity, ...t })),
    segments,
    events: points.map(({ id, at }, i) => ({
      id,
      offsetMs: at - start,
      sincePriorEventMs: i === 0 ? null : at - points[i - 1].at,
    })),
  };
}
