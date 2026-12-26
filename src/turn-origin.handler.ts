import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from './tokens';
import type { ITurnOriginService } from './services/turn-origin.service';
import { isRecord } from './utils/chatgpt-export.utils';
import { requireOrigin } from './utils/turn-origin.utils';

export interface ITurnOriginHandler {
  handle(
    input: unknown,
  ):
    | { status: 'invalid' }
    | {
        status: 'ok' | 'partial';
        hits: ReturnType<ITurnOriginService['trace']>;
      };
}
@injectable()
export class TurnOriginHandler implements ITurnOriginHandler {
  constructor(
    @inject(CHRONICLE_TOKENS.TurnOriginService)
    private readonly _service: ITurnOriginService,
  ) {}
  handle(input: unknown): ReturnType<ITurnOriginHandler['handle']> {
    try {
      requireOrigin(
        isRecord(input) &&
          Array.isArray(input.hits) &&
          (input.status === 'ok' || input.status === 'partial'),
      );
      const phrase = input.phrase;
      requireOrigin(
        phrase === undefined ||
          (typeof phrase === 'string' &&
            phrase.trim().length > 0 &&
            phrase.length <= 4096),
      );
      const status =
        input.status === 'partial' ||
        (Array.isArray(input.incomplete) && input.incomplete.length)
          ? 'partial'
          : 'ok';
      return { status, hits: this._service.trace(input.hits, phrase) };
    } catch {
      return { status: 'invalid' };
    }
  }
}
