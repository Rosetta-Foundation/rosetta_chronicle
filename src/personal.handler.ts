import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS as T } from './tokens';
import type { ICodexService } from './services/codex.service';
import type { IPersonalService } from './services/personal.service';
import type { PersonalResult } from './types';
/** Dispatch bounded reads or capture through the existing Codex custody path. */
export interface IPersonalHandler {
  handle(value: unknown): Promise<PersonalResult>;
}
@injectable()
export class PersonalHandler implements IPersonalHandler {
  constructor(
    @inject(T.PersonalService) private readonly _personal: IPersonalService,
    @inject(T.CodexService) private readonly _codex: ICodexService,
  ) {}
  async handle(value: unknown) {
    const steps = this._personal.run(value);
    let step = await steps.next();
    while (!step.done)
      step = await steps.next(await this._codex.handle(step.value, true));
    return step.value;
  }
}
