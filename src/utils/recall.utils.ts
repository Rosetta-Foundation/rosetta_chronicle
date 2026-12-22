import {
  ObservationReceipt,
  RecallEvidence,
  RECALL_MARKERS,
  RecallResult,
  RECALL_VERSION,
} from '../types';
import { sha256Hex } from './chatgpt-export.utils';
import { DiagnosticNode } from './context-packet-extract.utils';
import { RecallPlan } from './recall-request.utils';

export const recallFailure = (
  status: RecallResult['status'],
  reason: string,
): RecallResult => ({
  schemaVersion: RECALL_VERSION,
  status,
  evidence: [],
  limitations: [reason],
});

type Candidate = {
  item: RecallEvidence;
  phrase: boolean;
  session: string;
  time: number;
};

export type RecallCandidates = Map<string, Candidate>;

const literal = (s: string) => s.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
const marker = new RegExp('^\\s*(' + RECALL_MARKERS.join('|') + '):', 'i');
const headingOf = (text: string) => {
  const heading = marker.exec(text)?.[1]?.toLowerCase();
  return RECALL_MARKERS.find((m) => m === heading) ?? null;
};

/** Scope the delivery key to the native turn and visible version, independently
 * of append-only snapshots. The receipt and object remain the citation. */
const eventKey = (session: string, node: DiagnosticNode) =>
  sha256Hex(
    JSON.stringify([
      RECALL_VERSION,
      session,
      node.nodeId,
      node.role,
      node.eventTime,
      node.eventTimeStatus,
      node.branch,
      node.text,
    ]),
  );

export const recallMatchers = (plan: RecallPlan) =>
  plan.terms.map(
    (t) =>
      new RegExp(
        plan.query
          ? '(?<![\\p{L}\\p{N}])' + literal(t) + '(?![\\p{L}\\p{N}])'
          : literal(t),
        'iu',
      ),
  );

/** Collect one verified object at a time. An ambiguous fork has no unique
 * next turn. Never walk across conversation, snapshot or source boundaries. */
export const collectRecall = (
  plan: RecallPlan,
  patterns: RegExp[],
  candidates: RecallCandidates,
  receipt: ObservationReceipt,
  source: RecallEvidence['source'],
  nodes: DiagnosticNode[],
  expired: () => boolean,
): string | undefined => {
  const { scopeId, observationId, contentHash, capturedAt } = receipt;
  const { maxCandidates, maxExcerptChars } = plan.budgets;
  const parents = new Map<string, DiagnosticNode>();
  const children = new Map<string, DiagnosticNode | null>();
  const key = (id: string, nodeId: string) => JSON.stringify([id, nodeId]);
  if (plan.neighbors) {
    for (const node of nodes) {
      parents.set(key(node.conversationId, node.nodeId), node);
      if (node.parentId !== null) {
        const parent = key(node.conversationId, node.parentId);
        children.set(parent, children.has(parent) ? null : node);
      }
    }
  }
  const add = (
    node: DiagnosticNode,
    indexes: number[],
    at: number,
    relatedTo?: string,
  ) => {
    const {
      conversationId,
      nodeId,
      role,
      branch,
      eventTime,
      eventTimeStatus,
      text,
    } = node;
    const session = JSON.stringify([scopeId, source, conversationId]);
    const eventId = eventKey(session, node);
    const prev = candidates.get(eventId);
    if (prev && (relatedTo || prev.item.reason !== 'neighbor')) return eventId;
    if (!prev && candidates.size >= maxCandidates) return null;
    let start = plan.ref
      ? (plan.offset ?? 0)
      : Math.max(
          0,
          Math.min(
            text.length - maxExcerptChars,
            at - Math.floor(maxExcerptChars / 4),
          ),
        );
    // UTF-16 offsets can be used directly to reassemble the extracted text.
    if (!plan.ref && start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start--;
    let end = Math.min(text.length, start + maxExcerptChars);
    if (
      end > start + 1 &&
      end < text.length &&
      /[\uDC00-\uDFFF]/.test(text[end])
    )
      end--;
    const item: RecallEvidence = {
      eventId,
      source,
      ref: {
        kind: 'vault-node',
        scopeId,
        observationId,
        contentHash,
        conversationId,
        nodeId,
      },
      role,
      branch,
      eventTime,
      eventTimeStatus,
      capturedAt,
      marker: headingOf(text),
      hasMore: end < text.length,
      reason: plan.ref
        ? 'reopen'
        : relatedTo
          ? 'neighbor'
          : plan.query
            ? 'terms'
            : 'selector',
      matchedIndexes: indexes,
      ...(relatedTo ? { relatedTo } : {}),
      excerpt: text.slice(start, end),
      start,
      end,
      excerptTruncated: start > 0 || end < text.length,
    };
    candidates.set(eventId, {
      item,
      session,
      time: eventTime === null ? -Infinity : Date.parse(eventTime),
      phrase:
        !!plan.query && text.toLowerCase().includes(plan.query.toLowerCase()),
    });
    return eventId;
  };

  for (const node of nodes) {
    if (expired()) return 'elapsed-budget';
    const { conversationId, nodeId, text } = node;
    if (plan.ref) {
      if (
        conversationId === plan.ref.conversationId &&
        nodeId === plan.ref.nodeId &&
        (plan.offset ?? 0) < text.length
      )
        add(node, [], 0);
      continue;
    }
    if (plan.markers) {
      const heading = headingOf(text);
      if (!heading || !plan.markers.includes(heading)) continue;
    }
    const indexes: number[] = [];
    let at = text.length;
    patterns.forEach((pattern, i) => {
      const hit = pattern.exec(text);
      if (hit) {
        indexes.push(i);
        at = Math.min(at, hit.index);
      }
    });
    if (!indexes.length) continue;
    const anchor = add(node, indexes, at);
    if (!anchor) return 'candidate-cap';
    if (!plan.neighbors) continue;
    const parent =
      node.parentId === null
        ? null
        : parents.get(key(conversationId, node.parentId));
    const child = children.get(key(conversationId, nodeId));
    for (const other of [parent, child]) {
      if (other && other !== node && !add(other, [], 0, anchor))
        return 'candidate-cap';
    }
  }
  return undefined;
};

const priority = (item: RecallEvidence): number => {
  if (item.marker === 'correction') return 3;
  if (item.marker === 'open question' || item.marker === 'decision') return 2;
  return item.marker ? 1 : 0;
};

/** Frequency within one message cannot win by repetition. Break equal
 * quality ties across sessions before filling from the same session. */
const rank = (input: Candidate[]) => {
  const order = (a: Candidate, b: Candidate) =>
    b.item.matchedIndexes.length - a.item.matchedIndexes.length ||
    Number(b.phrase) - Number(a.phrase) ||
    Number(a.item.branch === 'off-path') -
      Number(b.item.branch === 'off-path') ||
    priority(b.item) - priority(a.item) ||
    Number(b.item.role === 'user') - Number(a.item.role === 'user');
  input.sort(
    (a, b) =>
      order(a, b) ||
      b.time - a.time ||
      (a.item.eventId < b.item.eventId
        ? -1
        : a.item.eventId === b.item.eventId
          ? 0
          : 1),
  );
  const ranked: RecallEvidence[] = [];
  let start = 0;
  while (start < input.length) {
    const sessions = new Set<string>();
    const rest: RecallEvidence[] = [];
    let i = start;
    for (; i < input.length && order(input[start], input[i]) === 0; i++) {
      const { session, item } = input[i];
      (sessions.has(session) ? rest : ranked).push(item);
      sessions.add(session);
    }
    ranked.push(...rest);
    start = i;
  }
  return ranked;
};

/** Budget the final compact wire envelope including the CLI newline. */
export const renderRecall = (
  plan: RecallPlan,
  candidates: RecallCandidates,
  scan: Pick<
    NonNullable<RecallResult['coverage']>,
    'scannedBytes' | 'scannedNodes' | 'scannedObjects'
  >,
  gaps: Set<string>,
): RecallResult => {
  const seen = new Set(plan.seen);
  const items = rank(
    [...candidates.values()].filter((c) => !seen.has(c.item.eventId)),
  );
  const coverage = {
    ...scan,
    scanComplete: !gaps.size,
    candidateCount: candidates.size,
    seenCount: candidates.size - items.length,
    omittedCount: 0,
  };
  const limitations = [
    'expression-only',
    'markers-are-text',
    'identity-unresolved',
    'no-graph-join',
    ...gaps,
  ];
  if (!candidates.size && !gaps.size) limitations.push('no-match');
  const result: RecallResult = {
    schemaVersion: RECALL_VERSION,
    status: gaps.size ? 'partial' : 'ok',
    ...(!plan.ref ? { terms: plan.terms } : {}),
    evidence: items.slice(0, plan.budgets.maxEvidenceItems),
    limitations,
    coverage,
  };
  while (true) {
    coverage.omittedCount = items.length - result.evidence.length;
    if (coverage.omittedCount) result.status = 'partial';
    if (
      Buffer.byteLength(JSON.stringify(result)) + 1 <=
      plan.budgets.maxPacketBytes
    )
      return result;
    if (result.evidence.length <= 1)
      return recallFailure('invalid', 'budget-too-small');
    result.evidence.pop();
  }
};
