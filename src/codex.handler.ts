import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from './tokens';
import { CodexRequestV1, CodexResultV1 } from './types';
import type { ICodexService } from './services/codex.service';

export interface ICodexHandler {
  handle(request: CodexRequestV1): Promise<CodexResultV1>;
}

/** Local versioned interface. The service validates even typed callers. */
@injectable()
export class CodexHandler implements ICodexHandler {
  constructor(
    @inject(CHRONICLE_TOKENS.CodexService)
    private readonly _service: ICodexService,
  ) {}
  handle(request: CodexRequestV1) {
    return this._service.handle(request);
  }
}
