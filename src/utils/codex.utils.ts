import { basename, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import {
  CodexCoordinateV1,
  CodexReceiptV1,
  CodexRequestV1,
  ObservationReceipt,
} from '../types';
import { isRecord } from './chatgpt-export.utils';
import { codexClock } from './codex-clock.utils';

export const CODEX_PREFIX = 'codex-v1-';
export const MAX_ROLLOUT_BYTES = 128 * 1024 * 1024;
export const CODEX_SCOPE =
  /^codex-v1-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const positive = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const coordinate = (v: unknown): v is CodexCoordinateV1 =>
  isRecord(v) &&
  positive(v.sequence) &&
  positive(v.line) &&
  (v.block === 0 || positive(v.block)) &&
  typeof v.contentHash === 'string' &&
  hash.test(v.contentHash);

/** Exact request shape prevents accidentally ignoring a scope or a dry run. */
export function isCodexRequest(v: unknown): v is CodexRequestV1 {
  if (
    !isRecord(v) ||
    v.version !== 1 ||
    typeof v.dataDir !== 'string' ||
    !isAbsolute(v.dataDir) ||
    typeof v.scopeId !== 'string' ||
    !CODEX_SCOPE.test(v.scopeId)
  )
    return false;
  const keys = ['version', 'dataDir', 'scopeId', 'op'];
  if (v.op === 'scan') {
    keys.push('terms', 'limit', 'expectedBytes', 'receiptIds');
    if (
      !Array.isArray(v.terms) ||
      !v.terms.length ||
      v.terms.length > 16 ||
      !Array.from(v.terms).every(
        (t) => typeof t === 'string' && t.trim() && t.length <= 1024,
      ) ||
      !positive(v.limit) ||
      v.limit > 10000 ||
      !(v.expectedBytes === 0 || positive(v.expectedBytes)) ||
      v.expectedBytes > 128 * 1024 * 1024 ||
      !Array.isArray(v.receiptIds) ||
      v.receiptIds.length > 4096 ||
      !Array.from(v.receiptIds).every(
        (id) => typeof id === 'string' && id.length > 0 && id.length <= 256,
      )
    )
      return false;
  } else if (v.op === 'search') {
    keys.push('query', 'limit', 'after');
    if (
      typeof v.query !== 'string' ||
      !v.query.trim() ||
      v.query.length > 4096 ||
      (v.limit !== undefined && (!positive(v.limit) || v.limit > 100)) ||
      (v.after !== undefined && !coordinate(v.after))
    )
      return false;
  } else if (v.op === 'resolve') {
    keys.push('ref');
    if (!coordinate(v.ref)) return false;
  } else if (v.op !== 'capture') return false;
  return Object.keys(v).every((k) => keys.includes(k));
}

export function isRollout(path: string, sessionId: string): boolean {
  const name = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-(.+)\.jsonl$/.exec(
    basename(path),
  );
  return isAbsolute(path) && name?.[1] === sessionId;
}

export function parseLine(bytes: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    );
    return isRecord(parsed) &&
      typeof parsed.type === 'string' &&
      isRecord(parsed.payload)
      ? parsed
      : null;
  } catch {
    return null;
  }
}

/** Never infer the session from a file name alone. No subagents or forks. */
export function rolloutMode(
  bytes: Buffer,
  sessionId: string,
): 'legacy' | 'paginated' {
  const head = parseLine(bytes.subarray(0, bytes.indexOf(10)));
  const meta = head?.payload;
  if (
    head?.type !== 'session_meta' ||
    !isRecord(meta) ||
    meta.id !== sessionId ||
    (meta.session_id !== undefined && meta.session_id !== sessionId) ||
    (meta.source !== 'cli' && meta.source !== 'vscode') ||
    meta.forked_from != null ||
    meta.history_base != null ||
    (meta.history_mode !== undefined &&
      meta.history_mode !== 'legacy' &&
      meta.history_mode !== 'paginated')
  )
    throw Error('session');
  return meta.history_mode === 'paginated' ? 'paginated' : 'legacy';
}

export const digest = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex');

export function receiptId(r: Omit<CodexReceiptV1, 'observationId'>): string {
  const { scopeId, sourcePath, capturedAt, contentHash, bytes, codex: c } = r;
  return (
    scopeId +
    '-' +
    c.sequence +
    '-' +
    digest(
      JSON.stringify([
        scopeId,
        sourcePath,
        capturedAt,
        contentHash,
        bytes,
        c.version,
        c.sessionId,
        c.sequence,
        c.generation,
        c.offset,
        c.prefixHash,
        c.previous,
      ]),
    )
  );
}

// Purge may be retried after only some receipts were deleted. Validate each
// remaining receipt independently before touching its object.
export function codexReceipts(
  receipts: ObservationReceipt[],
  scopeId: string,
): CodexReceiptV1[] {
  const rows = receipts.filter(
    (r) => r.scopeId === scopeId,
  ) as CodexReceiptV1[];
  for (const r of rows) {
    if (
      r.codex.version !== 1 ||
      r.codex.sessionId !== scopeId.slice(CODEX_PREFIX.length) ||
      r.observationId !== receiptId(r)
    )
      throw Error('invalid receipt');
  }
  return rows;
}

/** Reject ambiguous order, detached receipts and changes of locator. */
export function orderedReceipts(
  receipts: ObservationReceipt[],
  scopeId: string,
): CodexReceiptV1[] {
  const rows = codexReceipts(receipts, scopeId);
  rows.sort((a, b) => a.codex.sequence - b.codex.sequence);
  let prev: CodexReceiptV1 | undefined;
  for (const r of rows) {
    const c = r.codex;
    const reset = c.offset === 0;
    if (
      !isRollout(r.sourcePath, c.sessionId) ||
      (prev && r.sourcePath !== prev.sourcePath) ||
      c.sequence !== (prev?.codex.sequence ?? 0) + 1 ||
      c.previous !== (prev?.observationId ?? null) ||
      c.generation !== (prev?.codex.generation ?? 0) + (reset ? 1 : 0) ||
      (!reset && (!prev || c.offset !== prev.codex.offset + prev.bytes)) ||
      !positive(r.bytes) ||
      c.offset + r.bytes > MAX_ROLLOUT_BYTES ||
      typeof c.prefixHash !== 'string' ||
      !hash.test(c.prefixHash) ||
      codexClock(r.capturedAt).eventTimeStatus !== 'dated'
    )
      throw Error('receipt');
    prev = r;
  }
  return rows;
}
