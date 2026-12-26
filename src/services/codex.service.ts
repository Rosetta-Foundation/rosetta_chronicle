import { join } from 'node:path';
import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import type { CodexRequestV1, CodexResultV1, CodexReceiptV1 } from '../types';
import type { ICodexRolloutRepository } from '../repositories/codex-rollout.repository';
import type { IObserveConfigRepository } from '../repositories/observe-config.repository';
import type { IObservationReceiptRepository } from '../repositories/observation-receipt.repository';
import type { ISourceVaultRepository } from '../repositories/source-vault.repository';
import {
  CODEX_PREFIX,
  digest,
  isCodexRequest,
  isRollout,
  orderedReceipts,
  receiptId,
  rolloutMode,
} from '../utils/codex.utils';
import { restoredScopePath } from '../utils/evidence-backup.utils';
import { lines, readCodex } from '../utils/codex-messages.utils';

export interface ICodexService {
  handle(request: CodexRequestV1, personal?: boolean): Promise<CodexResultV1>;
}

const withheld = { version: 1, status: 'withheld' } as const;

/** Scope-bound capture and ephemeral reads. The last committed receipt is
 * the only cursor. No sidecar database, session sweep or conversation cache. */
@injectable()
export class CodexService implements ICodexService {
  constructor(
    @inject(CHRONICLE_TOKENS.ObserveConfigRepository)
    private readonly _config: IObserveConfigRepository,
    @inject(CHRONICLE_TOKENS.ObservationReceiptRepository)
    private readonly _receipts: IObservationReceiptRepository,
    @inject(CHRONICLE_TOKENS.SourceVaultRepository)
    private readonly _vault: ISourceVaultRepository,
    @inject(CHRONICLE_TOKENS.CodexRolloutRepository)
    private readonly _source: ICodexRolloutRepository,
  ) {}

  async handle(
    request: CodexRequestV1,
    personal?: boolean,
  ): Promise<CodexResultV1> {
    if (!isCodexRequest(request)) return { version: 1, status: 'invalid' };
    try {
      this._source.checkStore(request.dataDir);
      if (request.op === 'capture')
        return await this._config.withWriter(request.dataDir, () =>
          this.capture(request),
        );
      const scope = await this.scope(request);
      if (!scope) return withheld;
      const rows = await this.inventory(request);
      if (request.op === 'scan') {
        // Do not read newly appended bytes outside the caller's budgeted snapshot.
        const ids = new Set(request.receiptIds);
        if (
          ids.size !== rows.length ||
          ids.size !== request.receiptIds.length ||
          rows.some((r) => !ids.has(r.observationId)) ||
          rows.reduce((n, r) => n + r.bytes, 0) !== request.expectedBytes
        )
          return withheld;
      }
      if (
        scope.path !== restoredScopePath(request.scopeId) &&
        (!isRollout(scope.path, request.scopeId.slice(CODEX_PREFIX.length)) ||
          rows.some((r) => r.sourcePath !== scope.path))
      )
        return withheld;
      const result = await readCodex(
        request,
        this.chunks(request.dataDir, rows),
        personal,
      );
      const again = await this.scope(request);
      return again?.path === scope.path ? result : withheld;
    } catch {
      return { version: 1, status: 'unavailable' };
    }
  }

  private async scope({ dataDir, scopeId }: CodexRequestV1) {
    const read = await this._config.readResolved(dataDir);
    if (!read.ok) return;
    const scopes = read.config.scopes.filter((s) => s.id === scopeId);
    const s = scopes[0];
    if (scopes.length !== 1 || s.forgotten || s.kind !== 'file') return;
    return { path: s.path, stopped: s.stopped || read.config.stopped };
  }

  private async inventory({ dataDir, scopeId }: CodexRequestV1) {
    const listing = await this._receipts.listResolvedNoFollow(
      dataDir,
      100000,
      1024 * 1024,
    );
    if (listing.invalid || listing.truncated) throw Error('inventory');
    return orderedReceipts(listing.receipts, scopeId);
  }

  private async *chunks(dir: string, rows: CodexReceiptV1[]) {
    for (const receipt of rows) {
      const read = await this._vault.getVerifiedNoFollow(
        join(dir, 'vault'),
        receipt.contentHash,
        receipt.bytes,
      );
      if (!read.ok || read.byteLength !== receipt.bytes)
        throw Error('integrity');
      yield { receipt, bytes: read.bytes };
    }
  }

  private async capture(request: CodexRequestV1): Promise<CodexResultV1> {
    const { dataDir, scopeId } = request;
    const sessionId = scopeId.slice(CODEX_PREFIX.length);
    const scope = await this.scope(request);
    if (!scope || !isRollout(scope.path, sessionId)) return withheld;
    if (scope.stopped) return { version: 1, status: 'stopped' };
    const recovered = await this._source.recover(dataDir, scopeId);
    const prev = (await this.inventory(request)).at(-1);
    if (prev && prev.sourcePath !== scope.path) return withheld;
    const raw = this._source.sample(scope.path);
    if (!raw) return { version: 1, status: 'unstable' };
    const complete = raw.subarray(0, raw.lastIndexOf(10) + 1);
    const partialFinalLine = complete.length !== raw.length;
    const unchanged = {
      version: 1,
      status: 'unchanged',
      bytesAdded: 0,
      partialFinalLine,
      recovered,
    } as const;
    if (!complete.length) return unchanged;
    const mode = rolloutMode(complete, sessionId);
    const through = prev ? prev.codex.offset + prev.bytes : 0;
    const append =
      prev &&
      complete.length >= through &&
      digest(complete.subarray(0, through)) === prev.codex.prefixHash;
    const offset = append ? through : 0;
    const chunk = complete.subarray(offset);
    if (!chunk.length) return unchanged;
    for (const { start, row, raw: record } of lines(chunk)) {
      if (offset + start !== 0 && row?.type === 'session_meta') {
        try {
          if (rolloutMode(record, sessionId) !== mode) return withheld;
        } catch {
          return withheld;
        }
      }
    }
    const contentHash = digest(chunk);
    const present = await this._vault.getVerifiedNoFollow(
      join(dataDir, 'vault'),
      contentHash,
      chunk.length,
    );
    if (!present.ok && present.reason !== 'missing')
      throw Error('vault conflict');
    const receipt: Omit<CodexReceiptV1, 'observationId'> = {
      scopeId,
      sourceKind: 'file',
      sourcePath: scope.path,
      capturedAt: new Date().toISOString(),
      contentHash,
      bytes: chunk.length,
      clockClass: 'meta',
      duplicate: present.ok,
      codex: {
        version: 1,
        sessionId,
        sequence: (prev?.codex.sequence ?? 0) + 1,
        generation: (prev?.codex.generation ?? 0) + (append ? 0 : 1),
        offset,
        prefixHash: digest(complete),
        previous: prev?.observationId ?? null,
      },
    };
    const again = await this.scope(request);
    if (!again || again.stopped || again.path !== scope.path) return withheld;
    await this._source.commit(
      dataDir,
      { ...receipt, observationId: receiptId(receipt) },
      chunk,
    );
    return {
      version: 1,
      status: 'stored',
      bytesAdded: chunk.length,
      partialFinalLine,
      recovered,
    };
  }
}
