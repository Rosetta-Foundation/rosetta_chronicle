import {
  ContextPacketBudgets,
  RECALL_VERSION,
  RECALL_MARKERS,
  RecallRequest,
} from '../types';
import { isRecord } from './chatgpt-export.utils';
import { DEFAULT_CONTEXT_PACKET_BUDGETS as defaults } from './context-packet-request.utils';

const hash = (s: unknown): boolean =>
  typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
export const recallString = (s: unknown): s is string =>
  typeof s === 'string' &&
  s.length <= 1024 &&
  s.trim() !== '' &&
  !s.includes('\0');
const list = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.length <= max && v.every(recallString);
const only = (v: Record<string, unknown>, keys: string[]): boolean =>
  Object.keys(v).every((k) => keys.includes(k));

const stopWords = new Set(
  'a an and are did do for from how i in is it of on or our that the to was we were what when where who why with you'.split(
    ' ',
  ),
);

export type RecallPlan = RecallRequest & {
  budgets: ContextPacketBudgets;
  terms: string[];
};

/** Refuse misspelled filters and ambiguous modes before touching any store. */
export const planRecall = (raw: unknown): RecallPlan | null => {
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== RECALL_VERSION ||
    !recallString(raw.dataDir) ||
    !list(raw.scopes, 32) ||
    !only(raw, [
      'schemaVersion',
      'dataDir',
      'scopes',
      'query',
      'selectors',
      'ref',
      'offset',
      'seen',
      'neighbors',
      'markers',
      'budgets',
    ])
  )
    return null;
  const budgets = {
    ...defaults,
    maxEvidenceItems: 6,
    maxExcerptChars: 320,
    maxPacketBytes: 8192,
  };
  if (raw.budgets !== undefined) {
    if (!isRecord(raw.budgets)) return null;
    for (const [name, value] of Object.entries(raw.budgets)) {
      const key = name as keyof ContextPacketBudgets;
      if (
        !Object.hasOwn(defaults, key) ||
        typeof value !== 'number' ||
        !Number.isSafeInteger(value) ||
        value < 1 ||
        value > defaults[key]
      )
        return null;
      budgets[key] = value;
    }
  }
  const { query, selectors, ref, offset, seen, markers, neighbors } = raw;
  if ([query, selectors, ref].filter((x) => x !== undefined).length !== 1)
    return null;
  let terms: string[] = [];
  if (ref !== undefined) {
    if (
      !isRecord(ref) ||
      !only(ref, [
        'kind',
        'scopeId',
        'observationId',
        'contentHash',
        'conversationId',
        'nodeId',
      ]) ||
      ref.kind !== 'vault-node' ||
      !recallString(ref.scopeId) ||
      !raw.scopes.includes(ref.scopeId) ||
      !hash(ref.contentHash) ||
      ![ref.observationId, ref.conversationId, ref.nodeId].every(
        recallString,
      ) ||
      (offset !== undefined &&
        (typeof offset !== 'number' ||
          !Number.isSafeInteger(offset) ||
          offset < 0)) ||
      seen !== undefined ||
      markers !== undefined ||
      neighbors !== undefined
    )
      return null;
  } else {
    if (
      offset !== undefined ||
      (markers !== undefined &&
        (!list(markers, RECALL_MARKERS.length) ||
          markers.some((m) => !RECALL_MARKERS.some((label) => label === m)))) ||
      (neighbors !== undefined && typeof neighbors !== 'boolean') ||
      (seen !== undefined &&
        (!Array.isArray(seen) || seen.length > 4096 || !seen.every(hash)))
    )
      return null;
    if (query !== undefined) {
      if (!recallString(query)) return null;
      const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      terms = [...new Set(words.filter((w) => !stopWords.has(w)))];
      if (!terms.length || terms.length > 16) return null;
    } else {
      if (!list(selectors, 8)) return null;
      terms = [...new Set(selectors)];
    }
  }
  return { ...(raw as unknown as RecallRequest), budgets, terms };
};
