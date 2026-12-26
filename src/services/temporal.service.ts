import { injectable } from 'inversify';
import type { TemporalFrame, TemporalGap, TemporalRequest } from '../types';
import { codexClock } from '../utils/codex-clock.utils';
import type { IntervalRequest, IntervalView } from '../temporal/types';
import { projectIntervals } from '../utils/temporal-intervals.utils';

export interface ITemporalService {
  /** Partition explicit records for one subject. Invalid ranges throw. */
  intervals(request: IntervalRequest): IntervalView;
  frame(request: TemporalRequest): TemporalFrame;
}

/** Compare explicit instants on the UTC timeline and their dates in one
 * Gregorian time zone. No clock reads, session lookup or filesystem access. */
@injectable()
export class TemporalService implements ITemporalService {
  intervals(request: IntervalRequest): IntervalView {
    return projectIntervals(request);
  }

  frame(request: TemporalRequest): TemporalFrame {
    const { now, timeZone } = request;
    if (
      codexClock(now).eventTimeStatus !== 'dated' ||
      !Number.isFinite(Date.parse(now))
    )
      throw new RangeError('invalid instant');
    const formatter = new Intl.DateTimeFormat('en-US', {
      calendar: 'gregory',
      numberingSystem: 'latn',
      timeZone,
      weekday: 'long',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      era: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    });
    function local(ms: number) {
      const parts = Object.fromEntries(
        formatter.formatToParts(ms).map(({ type, value }) => [type, value]),
      );
      if (parts.era !== 'AD' || parts.year.length > 4)
        throw new RangeError('unsupported date');
      const date = [parts.year.padStart(4, '0'), parts.month, parts.day].join(
        '-',
      );
      return {
        date,
        parts,
        ordinal: Date.parse(date + 'T00:00:00Z') / 86400000,
      };
    }
    const epoch = Date.parse(now);
    const { date, parts, ordinal } = local(epoch);
    function compare(value: unknown): TemporalGap {
      const clock = codexClock(value);
      if (clock.eventTimeStatus !== 'dated')
        return { status: clock.eventTimeStatus };
      const instant = clock.eventTime!;
      const ms = Date.parse(instant);
      if (!Number.isFinite(ms)) return { status: 'invalid' };
      try {
        return {
          status: ms > epoch ? 'future' : 'dated',
          instant,
          elapsedMs: epoch - ms,
          calendarDays: ordinal - local(ms).ordinal,
        };
      } catch {
        return { status: 'invalid' };
      }
    }
    return {
      schemaVersion: 'temporal/1',
      status: 'ok',
      now,
      timeZone: formatter.resolvedOptions().timeZone,
      localDate: date,
      localTime: [parts.hour, parts.minute, parts.second].join(':'),
      weekday: parts.weekday,
      offset: parts.timeZoneName,
      previousPrompt: compare(request.previousPrompt),
      previousResponse: compare(request.previousResponse),
    };
  }
}
