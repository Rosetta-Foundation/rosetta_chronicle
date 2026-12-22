import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from './tokens';
import type { IRecallService } from './services/recall.service';
import type { RecallResult, RecallRead, RecallReply } from './types';

export interface IRecallCodexReader {
  handle(request: RecallRead): Promise<RecallReply>;
}

export interface IRecallHandler {
  handle(request: unknown): Promise<RecallResult>;
}

/** Accept untrusted versioned JSON, including requests from local host adapters. */
@injectable()
export class RecallHandler implements IRecallHandler {
  constructor(
    @inject(CHRONICLE_TOKENS.RecallService)
    private readonly _service: IRecallService,
    @inject(CHRONICLE_TOKENS.RecallCodexReader)
    private readonly _codex: IRecallCodexReader,
  ) {}

  async handle(request: unknown): Promise<RecallResult> {
    // The handler dispatches read operations. Neither service calls another.
    const scan = this._service.recall(request);
    let step = await scan.next();
    while (!step.done) {
      const reply = await this._codex.handle(step.value).catch(() => undefined);
      step = await scan.next(reply);
    }
    return step.value;
  }
}
