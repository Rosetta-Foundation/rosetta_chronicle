import { join } from 'path';
import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import {
  LexicalSearchHit,
  LexicalSearchInput,
  LexicalSearchMatchMode,
  LexicalSearchResult,
  LexicalSearchRole,
} from '../types';
import type { IObserveConfigRepository } from '../repositories/observe-config.repository';
import type { IObservationReceiptRepository } from '../repositories/observation-receipt.repository';
import type { ISourceVaultRepository } from '../repositories/source-vault.repository';
import {
  boundSnippet,
  isConversationShardPath,
  lexicalIndexOf,
  normalizeLexicalText,
  uniqueSearchableReceipts,
  walkShardNodes,
  type ShardNode,
} from '../utils/lexical-search.utils';
import {
  cursorNodeId,
  inspectCursorJsonl,
  isCursorPrimaryTranscriptPath,
  sessionIdFromCursorTranscriptPath,
} from '../utils/cursor-jsonl-search.utils';

/**
 * Read-only lexical scan of vaulted ChatGPT conversation shards and
 * primary Cursor session transcripts.
 *
 * No standing index. Forgotten scopes are not searchable. Stopped
 * scopes remain searchable — STOP withholds new observe, not evidence.
 * `--match normalized` rewrites query and haystack visibly; it does
 * not replace `raw`. Cursor hits use extracted conversational text
 * and line/block coordinates; they do not invent timestamps.
 * Malformed or partial Cursor JSONL is reported on the result
 * coverage fields; later valid lines are still searched.
 */
export interface ISearchService {
  search(input: LexicalSearchInput): Promise<LexicalSearchResult>;
}

const vaultRootOf = (dataDir: string): string => join(dataDir, 'vault');

const isSearchRole = (value: string): value is LexicalSearchRole =>
  value === 'user' || value === 'assistant';

const isMatchMode = (value: string): value is LexicalSearchMatchMode =>
  value === 'raw' || value === 'normalized';

const emptyResult = (
  input: LexicalSearchInput,
  status: LexicalSearchResult['status'],
  elapsedMs: number,
  extras?: { error?: string; normalizedQuery?: string },
): LexicalSearchResult => ({
  status,
  query: input.query,
  matchMode: input.matchMode ?? 'raw',
  ...(extras?.normalizedQuery !== undefined
    ? { normalizedQuery: extras.normalizedQuery }
    : {}),
  branchPolicy: 'all-mapping-nodes',
  hitCount: 0,
  hits: [],
  shardsScanned: 0,
  nodesScanned: 0,
  scopesSkippedForgotten: 0,
  elapsedMs,
  malformedLineCount: 0,
  partialFinalLine: false,
  scanComplete: true,
  ...(extras?.error ? { error: extras.error } : {}),
});

/**
 * Orchestrates config + receipts + vault reads, then applies lexical
 * match and snippet bounds. Does not persist results.
 */
@injectable()
export class SearchService implements ISearchService {
  constructor(
    @inject(CHRONICLE_TOKENS.ObserveConfigRepository)
    private readonly _config: IObserveConfigRepository,
    @inject(CHRONICLE_TOKENS.ObservationReceiptRepository)
    private readonly _receipts: IObservationReceiptRepository,
    @inject(CHRONICLE_TOKENS.SourceVaultRepository)
    private readonly _vault: ISourceVaultRepository,
  ) {}

  /** @inheritDoc */
  async search(input: LexicalSearchInput): Promise<LexicalSearchResult> {
    const started = Date.now();
    const query = input.query.trim();
    const matchMode: LexicalSearchMatchMode = input.matchMode ?? 'raw';
    const tagged = { ...input, query, matchMode };
    if (query.length === 0) {
      return emptyResult(tagged, 'invalid', Date.now() - started, {
        error: 'empty-query',
      });
    }
    if (!isMatchMode(matchMode)) {
      return emptyResult(tagged, 'invalid', Date.now() - started, {
        error: 'unknown-match-mode',
      });
    }
    if (input.role !== undefined && !isSearchRole(input.role)) {
      return emptyResult(tagged, 'invalid', Date.now() - started, {
        error: 'unknown-role',
      });
    }
    const normalizedQuery =
      matchMode === 'normalized' ? normalizeLexicalText(query) : undefined;
    if (matchMode === 'normalized' && !normalizedQuery) {
      return emptyResult(tagged, 'invalid', Date.now() - started, {
        error: 'empty-normalized-query',
        normalizedQuery: '',
      });
    }
    const config = await this._config.read(input.dataDir);
    if (!config) {
      return emptyResult(tagged, 'no-config', Date.now() - started, {
        ...(normalizedQuery !== undefined ? { normalizedQuery } : {}),
      });
    }

    let skippedForgotten = 0;
    const allowed = new Set<string>();
    for (const scope of config.scopes) {
      if (input.scopeId && scope.id !== input.scopeId) continue;
      if (scope.forgotten) {
        skippedForgotten += 1;
        continue;
      }
      allowed.add(scope.id);
    }
    if (input.scopeId && !allowed.has(input.scopeId)) {
      const named = config.scopes.find((s) => s.id === input.scopeId);
      if (!named) {
        return emptyResult(tagged, 'not-found', Date.now() - started, {
          error: 'unknown-scope',
          ...(normalizedQuery !== undefined ? { normalizedQuery } : {}),
        });
      }
    }

    const receipts = uniqueSearchableReceipts(
      await this._receipts.list(input.dataDir),
      allowed,
    );
    const hits: LexicalSearchHit[] = [];
    let nodesScanned = 0;
    let shardsScanned = 0;
    let scannedChatgpt = false;
    let scannedCursor = false;
    let malformedLineCount = 0;
    let partialFinalLine = false;
    const limit = Math.max(0, input.limit);
    const snippetChars = Math.max(0, input.snippetChars);

    for (const receipt of receipts) {
      if (hits.length >= limit) break;
      const bytes = await this._vault.get(
        vaultRootOf(input.dataDir),
        receipt.contentHash,
      );
      shardsScanned += 1;
      if (!bytes) continue;
      const cursorPath = isCursorPrimaryTranscriptPath(receipt.sourcePath);
      const sessionId = cursorPath
        ? sessionIdFromCursorTranscriptPath(receipt.sourcePath)
        : undefined;
      if (cursorPath) scannedCursor = true;
      else if (isConversationShardPath(receipt.sourcePath)) {
        scannedChatgpt = true;
      }
      let nodes: ShardNode[];
      if (cursorPath && sessionId !== undefined) {
        const inspected = inspectCursorJsonl(bytes, sessionId);
        malformedLineCount += inspected.malformedLineCount;
        if (inspected.partialFinalLine) partialFinalLine = true;
        nodes = inspected.turns.map((turn) => ({
          conversationId: turn.sessionId,
          nodeId: cursorNodeId(turn.line, turn.block),
          role: turn.role,
          text: turn.text,
          line: turn.line,
          block: turn.block,
        }));
      } else {
        nodes = walkShardNodes(bytes);
      }
      for (const node of nodes) {
        nodesScanned += 1;
        if (hits.length >= limit) break;
        const haystack =
          matchMode === 'normalized'
            ? normalizeLexicalText(node.text)
            : node.text;
        const needle = normalizedQuery ?? query;
        if (lexicalIndexOf(haystack, needle) < 0) continue;
        if (input.role && node.role !== input.role) continue;
        hits.push({
          scopeId: receipt.scopeId,
          conversationId: node.conversationId,
          nodeId: node.nodeId,
          ...(node.role ? { role: node.role } : {}),
          ...(node.eventTime ? { eventTime: node.eventTime } : {}),
          contentHash: receipt.contentHash,
          snippet: boundSnippet(haystack, needle, snippetChars),
          ...(node.line !== undefined ? { line: node.line } : {}),
          ...(node.block !== undefined ? { block: node.block } : {}),
        });
      }
    }

    const branchPolicy =
      scannedChatgpt && scannedCursor
        ? 'mixed-sources'
        : scannedCursor
          ? 'cursor-jsonl-lines'
          : 'all-mapping-nodes';

    return {
      status: 'ok',
      query,
      matchMode,
      ...(normalizedQuery !== undefined ? { normalizedQuery } : {}),
      branchPolicy,
      hitCount: hits.length,
      hits,
      shardsScanned,
      nodesScanned,
      scopesSkippedForgotten: skippedForgotten,
      elapsedMs: Date.now() - started,
      malformedLineCount,
      partialFinalLine,
      scanComplete: malformedLineCount === 0 && !partialFinalLine,
    };
  }
}
