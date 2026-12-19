import { join } from 'path';
import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import { ObserveScope, SearchCiteInput, SearchCiteResult } from '../types';
import type { IObserveConfigRepository } from '../repositories/observe-config.repository';
import type { IObservationReceiptRepository } from '../repositories/observation-receipt.repository';
import type { ISourceVaultRepository } from '../repositories/source-vault.repository';
import {
  cursorNodeId,
  inspectCursorJsonl,
} from '../utils/cursor-jsonl-search.utils';
import {
  MAX_SEARCH_CITE_BYTES,
  MAX_SEARCH_CITE_RECEIPTS,
  SEARCH_CITE_HASH,
  cursorCiteNeighbor,
  findCursorCiteTurn,
  isSearchCiteBlock,
  isSearchCiteLine,
  matchingCursorCitationReceipt,
} from '../utils/search-cite.utils';

/**
 * Read-only reopen of one vaulted Cursor search citation.
 *
 * Requires explicit data-dir, scope, session, hash, and line/block.
 * Matches a validated receipt for that exact primary transcript
 * object. Does not search, does not select the latest snapshot, and
 * does not read the original live file. Forgotten scopes withhold
 * without evidence. Config and scope eligibility are rechecked
 * immediately before evidence is returned. Returned text is the
 * same indexable extract search uses.
 */
export interface ISearchCiteService {
  cite(input: SearchCiteInput): Promise<SearchCiteResult>;
}

const vaultRootOf = (dataDir: string): string => join(dataDir, 'vault');

const fail = (
  status: SearchCiteResult['status'],
  error: string,
): SearchCiteResult => ({ status, error });

const eligibleScope = (
  scopes: ObserveScope[],
  scopeId: string,
): SearchCiteResult | undefined => {
  const scope = scopes.find((item) => item.id === scopeId);
  if (!scope) return fail('not-found', 'unknown-scope');
  if (scope.forgotten) return fail('withheld', 'forgotten-scope');
  return undefined;
};

/**
 * Orchestrates config, validated receipt attribution, and verified
 * vault read, then extracts one indexable Cursor block. Does not
 * persist. Rechecks eligibility before emitting evidence.
 */
@injectable()
export class SearchCiteService implements ISearchCiteService {
  constructor(
    @inject(CHRONICLE_TOKENS.ObserveConfigRepository)
    private readonly _config: IObserveConfigRepository,
    @inject(CHRONICLE_TOKENS.ObservationReceiptRepository)
    private readonly _receipts: IObservationReceiptRepository,
    @inject(CHRONICLE_TOKENS.SourceVaultRepository)
    private readonly _vault: ISourceVaultRepository,
  ) {}

  /** @inheritDoc */
  async cite(input: SearchCiteInput): Promise<SearchCiteResult> {
    const dataDir = input.dataDir.trim();
    const scopeId = input.scopeId.trim();
    const conversationId = input.conversationId.trim();
    const contentHash = input.contentHash.trim().toLowerCase();
    if (dataDir.length === 0) return fail('invalid', 'empty-data-dir');
    if (scopeId.length === 0) return fail('invalid', 'empty-scope');
    if (conversationId.length === 0) {
      return fail('invalid', 'empty-conversation-id');
    }
    if (!SEARCH_CITE_HASH.test(contentHash)) {
      return fail('invalid', 'invalid-hash');
    }
    if (!isSearchCiteLine(input.line)) return fail('invalid', 'invalid-line');
    if (!isSearchCiteBlock(input.block)) {
      return fail('invalid', 'invalid-block');
    }

    const configRead = await this._config.readResolved(dataDir);
    if (!configRead.ok) {
      if (configRead.reason === 'missing') {
        return fail('no-config', 'no-config');
      }
      return fail('invalid', 'invalid-config');
    }
    const denied = eligibleScope(configRead.config.scopes, scopeId);
    if (denied) return denied;

    const inventory = await this._receipts.listResolved(
      dataDir,
      MAX_SEARCH_CITE_RECEIPTS,
    );
    const receipt = matchingCursorCitationReceipt(
      inventory.receipts,
      scopeId,
      conversationId,
      contentHash,
    );
    if (!receipt) {
      if (inventory.truncated || inventory.invalid > 0) {
        return fail('integrity', 'incomplete-inventory');
      }
      return fail('not-found', 'citation-not-found');
    }

    const verified = await this._vault.getVerified(
      vaultRootOf(dataDir),
      contentHash,
      MAX_SEARCH_CITE_BYTES,
    );
    if (!verified.ok) return fail('integrity', verified.reason);

    const inspected = inspectCursorJsonl(verified.bytes, conversationId);
    const found = findCursorCiteTurn(
      inspected.turns,
      conversationId,
      input.line,
      input.block,
    );
    if (!found) return fail('not-found', 'unknown-coordinate');

    const result: SearchCiteResult = {
      status: 'ok',
      scopeId,
      conversationId,
      contentHash,
      line: found.turn.line,
      block: found.turn.block,
      nodeId: cursorNodeId(found.turn.line, found.turn.block),
      role: found.turn.role,
      text: found.turn.text,
      malformedLineCount: inspected.malformedLineCount,
      partialFinalLine: inspected.partialFinalLine,
      scanComplete:
        inspected.malformedLineCount === 0 && !inspected.partialFinalLine,
    };

    if (input.neighbors === true) {
      const previous =
        found.index > 0 ? inspected.turns[found.index - 1] : undefined;
      const next =
        found.index + 1 < inspected.turns.length
          ? inspected.turns[found.index + 1]
          : undefined;
      result.neighbors = {
        ...(previous ? { previous: cursorCiteNeighbor(previous) } : {}),
        ...(next ? { next: cursorCiteNeighbor(next) } : {}),
      };
    }

    const recheck = await this._config.readResolved(dataDir);
    if (!recheck.ok) return fail('stale-scope', 'eligibility-changed');
    const stale = eligibleScope(recheck.config.scopes, scopeId);
    if (stale) return fail('stale-scope', 'eligibility-changed');

    return result;
  }
}
