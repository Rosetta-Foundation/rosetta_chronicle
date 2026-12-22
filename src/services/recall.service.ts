import { join } from 'path';
import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import type { IObserveConfigRepository } from '../repositories/observe-config.repository';
import type { IObservationReceiptRepository } from '../repositories/observation-receipt.repository';
import type { ISourceVaultRepository } from '../repositories/source-vault.repository';
import type {
  RecallResult,
  RecallRead,
  RecallReply,
  RecallCoordinate,
} from '../types';
import {
  codexCoordinate,
  codexNode,
  coordinateOf,
} from '../utils/recall-codex.utils';
import { parseShardDiagnostics } from '../utils/context-packet-extract.utils';
import {
  parseCursorJsonlDiagnostics,
  sessionIdFromCursorTranscriptPath,
} from '../utils/cursor-jsonl-search.utils';
import { isConversationShardPath } from '../utils/lexical-search.utils';
import {
  planRecall,
  RecallPlan,
  recallString,
} from '../utils/recall-request.utils';
import {
  collectRecall,
  RecallCandidates,
  recallFailure,
  recallMatchers,
  renderRecall,
} from '../utils/recall.utils';

type RecallScan = AsyncGenerator<
  RecallRead,
  RecallResult,
  RecallReply | undefined
>;

export interface IRecallService {
  recall(request: unknown): RecallScan;
}

/** Bounded scan over retained evidence. No source locators are opened.
 * Ref resolution must independently pass the same custody and scope gates. */
@injectable()
export class RecallService implements IRecallService {
  constructor(
    @inject(CHRONICLE_TOKENS.ObserveConfigRepository)
    private readonly _config: IObserveConfigRepository,
    @inject(CHRONICLE_TOKENS.ObservationReceiptRepository)
    private readonly _receipts: IObservationReceiptRepository,
    @inject(CHRONICLE_TOKENS.SourceVaultRepository)
    private readonly _vault: ISourceVaultRepository,
  ) {}

  async *recall(request: unknown): RecallScan {
    try {
      const plan = planRecall(structuredClone(request));
      if (!plan) return recallFailure('invalid', 'invalid-request');
      return yield* this.scan(plan);
    } catch {
      return recallFailure('withheld', 'read-failed');
    }
  }

  private async *scan(plan: RecallPlan): RecallScan {
    const { dataDir, scopes, ref, budgets } = plan;
    const deadline = performance.now() + budgets.maxElapsedMs;
    const expired = () => performance.now() >= deadline;
    const config = await this._config.readResolved(dataDir);
    if (!config.ok) return recallFailure('no-config', 'config-unavailable');
    const requested = config.config.scopes.filter((s) => scopes.includes(s.id));
    for (const id of scopes) {
      const matches = requested.filter((s) => s.id === id);
      if (!matches.length) return recallFailure('not-found', 'unknown-scope');
      if (matches.length !== 1 || matches[0].forgotten)
        return recallFailure('withheld', 'scope-unavailable');
    }
    const inventory = () =>
      this._receipts.listResolvedNoFollow(dataDir, budgets.maxReceipts, 65536);
    const before = await inventory();
    const gaps = new Set<string>();
    if (before.invalid) gaps.add('invalid-receipts');
    if (before.truncated) gaps.add('receipt-cap');
    const ids = new Set<string>();
    const duplicates = new Set<string>();
    for (const r of before.receipts) {
      if (ids.has(r.observationId)) duplicates.add(r.observationId);
      ids.add(r.observationId);
    }
    if (duplicates.size) gaps.add('ambiguous-receipt');
    const candidates: RecallCandidates = new Map();
    const patterns = recallMatchers(plan);
    const scan = { scannedBytes: 0, scannedObjects: 0, scannedNodes: 0 };
    const scanned = new Set<string>();
    for (const receipt of before.receipts) {
      const { sourcePath, observationId, scopeId, contentHash } = receipt;
      if (
        !scopes.includes(scopeId) ||
        duplicates.has(observationId) ||
        scopeId.startsWith('codex-v1-')
      )
        continue;
      if (
        ref &&
        (ref.scopeId !== scopeId ||
          ref.observationId !== observationId ||
          ref.contentHash !== contentHash)
      )
        continue;
      const session = sessionIdFromCursorTranscriptPath(sourcePath);
      if (!session && !isConversationShardPath(sourcePath)) continue;
      if (session && ref && session !== ref.conversationId) continue;
      const key = JSON.stringify([scopeId, session, contentHash]);
      if (scanned.has(key)) continue;
      if (expired()) {
        gaps.add('elapsed-budget');
        break;
      }
      if (scanned.size >= budgets.maxShards) {
        gaps.add('shard-cap');
        break;
      }
      scanned.add(key);
      scan.scannedObjects++;
      const object = await this._vault.getVerifiedNoFollow(
        join(dataDir, 'vault'),
        contentHash,
        budgets.maxScanBytes - scan.scannedBytes,
      );
      if (!object.ok) {
        if (object.reason === 'hash-mismatch')
          scan.scannedBytes += object.byteLength ?? 0;
        gaps.add(object.reason);
        continue;
      }
      scan.scannedBytes += object.byteLength;
      const parsed = session
        ? parseCursorJsonlDiagnostics(object.bytes, session)
        : parseShardDiagnostics(object.bytes);
      if (
        parsed.malformedJson ||
        parsed.malformedConversations ||
        parsed.malformedLineCount ||
        parsed.partialFinalLine
      )
        gaps.add('malformed-source');
      if (parsed.cyclicOrMissingParent) gaps.add('broken-topology');
      if (parsed.unsupportedNodes) gaps.add('unsupported-content');
      const conversations = new Set(
        parsed.conversations.map((c) => c.conversationId),
      );
      if (conversations.size !== parsed.conversations.length) {
        gaps.add('ambiguous-conversation');
        continue;
      }
      if (
        !recallString(observationId) ||
        parsed.nodes.some(
          (n) => !recallString(n.conversationId) || !recallString(n.nodeId),
        )
      ) {
        gaps.add('invalid-coordinate');
        continue;
      }
      scan.scannedNodes += parsed.nodes.length;
      const reason = collectRecall(
        plan,
        patterns,
        candidates,
        receipt,
        session ? 'cursor' : 'chatgpt',
        parsed.nodes,
        expired,
      );
      if (reason) {
        gaps.add(reason);
        break;
      }
    }
    // The separately versioned reader verifies generation chains and raw
    // bytes. Charge each requested pass against the shared scan allowance.
    const codexScopes = [...new Set(scopes)].filter(
      (id) => id.startsWith('codex-v1-') && (!ref || ref.scopeId === id),
    );
    codex: for (const scopeId of codexScopes) {
      if (before.invalid || before.truncated || duplicates.size)
        return recallFailure('withheld', 'incomplete-inventory');
      const rows = before.receipts.filter((r) => r.scopeId === scopeId);
      const bytes = rows.reduce((n, r) => n + r.bytes, 0);
      const receipts = new Map(rows.map((r) => [r.observationId, r]));
      const target = ref ? codexCoordinate(ref) : undefined;
      if (ref && !target)
        return recallFailure('not-found', 'unresolved-reference');
      if (plan.neighbors) gaps.add('codex-neighbors-unavailable');
      for (const query of ref ? [''] : plan.terms) {
        let after: RecallCoordinate | undefined;
        for (;;) {
          if (expired()) {
            gaps.add('elapsed-budget');
            break codex;
          }
          if (
            scan.scannedBytes + bytes > budgets.maxScanBytes ||
            scan.scannedObjects + rows.length > budgets.maxShards
          ) {
            gaps.add('codex-scan-cap');
            break codex;
          }
          const common = { version: 1 as const, dataDir, scopeId };
          const reply: RecallReply | undefined = yield target
            ? { ...common, op: 'resolve', ref: target }
            : {
                ...common,
                op: 'search',
                query,
                limit: 100,
                ...(after ? { after } : {}),
              };
          if (target && reply?.version === 1 && reply.status === 'not-found')
            return recallFailure('not-found', 'unresolved-reference');
          if (
            reply?.version !== 1 ||
            reply.status !== 'ok' ||
            !Array.isArray(reply.hits)
          )
            return recallFailure('withheld', 'codex-unavailable');
          scan.scannedBytes += bytes;
          scan.scannedObjects += rows.length;
          scan.scannedNodes += reply.hits.length;
          if (reply.malformedLines || !reply.scanComplete)
            gaps.add('codex-incomplete');
          for (const hit of reply.hits) {
            const receipt = receipts.get(hit.observationId);
            const node = codexNode(hit);
            if (
              !receipt ||
              receipt.contentHash !== hit.contentHash ||
              hit.scopeId !== scopeId ||
              'codex-v1-' + hit.sessionId !== scopeId ||
              !['user', 'assistant'].includes(hit.role)
            )
              return recallFailure('withheld', 'codex-mismatch');
            if (
              ref &&
              (ref.observationId !== receipt.observationId ||
                ref.conversationId !== node.conversationId ||
                ref.nodeId !== node.nodeId ||
                ref.contentHash !== receipt.contentHash)
            )
              return recallFailure('not-found', 'unresolved-reference');
            const reason = collectRecall(
              plan,
              patterns,
              candidates,
              receipt,
              'codex',
              [node],
              expired,
            );
            if (reason) {
              gaps.add(reason);
              break codex;
            }
          }
          if (target || !reply.truncated) break;
          const last = reply.hits.at(-1);
          if (!last || !rows.length)
            return recallFailure('withheld', 'codex-invalid-page');
          after = coordinateOf(last);
        }
      }
    }
    if (expired()) gaps.add('elapsed-budget');
    const result = renderRecall(plan, candidates, scan, gaps);
    // A forget can remove receipts before updating config. Recheck both.
    const after = await inventory();
    const recheck = await this._config.readResolved(dataDir);
    if (
      !recheck.ok ||
      JSON.stringify(requested) !==
        JSON.stringify(
          recheck.config.scopes.filter((s) => scopes.includes(s.id)),
        ) ||
      result.evidence.some((e) => {
        const receipts = after.receipts.filter(
          (r) => r.observationId === e.ref.observationId,
        );
        const prior = before.receipts.find(
          (r) => r.observationId === e.ref.observationId,
        );
        return (
          receipts.length !== 1 ||
          JSON.stringify(prior) !== JSON.stringify(receipts[0])
        );
      })
    )
      return recallFailure('stale-scope', 'eligibility-changed');
    if (ref && !candidates.size && !gaps.size)
      return recallFailure('not-found', 'unresolved-reference');
    return result;
  }
}
