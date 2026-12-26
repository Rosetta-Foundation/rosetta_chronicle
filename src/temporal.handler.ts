import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from './tokens';
import type { TemporalRequest, TemporalFrame } from './types';
import type { ITemporalService } from './services/temporal.service';
import { isRecord } from './utils/chatgpt-export.utils';
import type { IntervalView } from './temporal/types';
import { parseIntervalRequest } from './utils/temporal-intervals.utils';

export interface ITemporalHandler {
  handle(input: unknown): TemporalFrame | IntervalView | { status: 'invalid' };
}

/** Accept only explicit timing records. Never echo arbitrary inputs or error details. */
@injectable()
export class TemporalHandler implements ITemporalHandler {
  constructor(
    @inject(CHRONICLE_TOKENS.TemporalService)
    private readonly _service: ITemporalService,
  ) {}
  handle(input: unknown): ReturnType<ITemporalHandler['handle']> {
    if (isRecord(input) && input.schemaVersion === 'temporal-intervals/1') {
      try {
        return this._service.intervals(parseIntervalRequest(input));
      } catch {
        return { status: 'invalid' };
      }
    }
    if (
      !isRecord(input) ||
      input.schemaVersion !== 'temporal/1' ||
      typeof input.timeZone !== 'string' ||
      !/^[a-zA-Z][a-zA-Z0-9_+./-]{0,79}$/.test(input.timeZone) ||
      typeof input.now !== 'string' ||
      input.now.length > 64 ||
      !Object.keys(input).every((k) =>
        [
          'schemaVersion',
          'timeZone',
          'now',
          'previousPrompt',
          'previousResponse',
        ].includes(k),
      ) ||
      [input.previousPrompt, input.previousResponse].some(
        (x) => x != null && (typeof x !== 'string' || x.length > 64),
      )
    )
      return { status: 'invalid' };
    try {
      return this._service.frame(input as unknown as TemporalRequest);
    } catch {
      return { status: 'invalid' };
    }
  }
}
