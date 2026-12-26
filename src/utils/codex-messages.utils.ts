import { createHash } from 'node:crypto';
import {
  CodexMessageV1,
  CodexReceiptV1,
  CodexRequestV1,
  CodexResultV1,
} from '../types';
import { isRecord } from './chatgpt-export.utils';
import { codexClock } from './codex-clock.utils';
import { digest, parseLine, rolloutMode } from './codex.utils';
import { lexicalIndexOf } from './lexical-search.utils';

type Block = Pick<CodexMessageV1, 'source' | 'role' | 'text' | 'block'>;

/** Project only conversational events. Model input can repeat turns, inject
 * runtime instructions in a user role, or contain replacement history. */
function messages(
  row: Record<string, unknown>,
  mode: string,
  session: string,
): Block[] | null {
  if (row.type !== 'event_msg' || !isRecord(row.payload)) return [];
  const p = row.payload;
  if (
    mode === 'legacy' &&
    (p.type === 'user_message' || p.type === 'agent_message')
  ) {
    if (typeof p.message !== 'string') return null;
    return [
      {
        source: p.type,
        role: p.type === 'user_message' ? 'user' : 'assistant',
        text: p.message,
        block: 0,
      },
    ];
  }
  if (mode !== 'paginated' || p.type !== 'item_completed') return [];
  if (p.thread_id !== session || !isRecord(p.item)) return null;
  const item = p.item;
  if (item.type !== 'UserMessage' && item.type !== 'AgentMessage') return [];
  if (!Array.isArray(item.content)) return null;
  const out: Block[] = [];
  for (const [block, part] of item.content.entries()) {
    if (!isRecord(part)) return null;
    if (part.type !== (item.type === 'UserMessage' ? 'text' : 'Text')) continue;
    if (typeof part.text !== 'string') return null;
    out.push({
      source: item.type,
      role: item.type === 'UserMessage' ? 'user' : 'assistant',
      text: part.text,
      block,
    });
  }
  return out;
}

export function* lines(bytes: Buffer) {
  let start = 0;
  while (start < bytes.length) {
    const end = bytes.indexOf(10, start) + 1;
    if (!end) throw Error('incomplete');
    const raw = bytes.subarray(start, end);
    yield { start, end, raw, row: parseLine(raw) };
    start = end;
  }
}

/** Reconstruct generation prefixes while scanning. Replays of identical raw
 * events after a rewrite coalesce by occurrence number, never text alone. */
export async function readCodex(
  request: Exclude<CodexRequestV1, { op: 'capture' }>,
  chunks: AsyncIterable<{ receipt: CodexReceiptV1; bytes: Buffer }>,
  personal = false,
): Promise<CodexResultV1> {
  const hits: CodexMessageV1[] = [];
  const ref =
    request.op === 'resolve'
      ? request.ref
      : request.op === 'search'
        ? request.after
        : undefined;
  // Match the same Unicode literal alternatives as recall. Ranking, word
  // boundaries and marker filters are applied by the consumer.
  const patterns =
    request.op === 'scan'
      ? request.terms.map(
          (t) => new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu'),
        )
      : [];
  let oldest = 0;
  let passed = !ref;
  let line = 0,
    malformedLines = 0,
    compactions = 0;
  let truncated = false;
  let prefix = createHash('sha256');
  let mode = 'legacy';
  let workspace: string | null = null;
  const seen = new Set<string>();
  const occurrences = new Map<string, number>();
  let responseOnly = false,
    modelMessages = false,
    conversation = false;
  for await (const { receipt: r, bytes } of chunks) {
    const { sessionId, generation, offset, sequence, prefixHash } = r.codex;
    if (!offset) {
      responseOnly ||= modelMessages && !conversation;
      modelMessages = false;
      conversation = false;
      mode = rolloutMode(bytes, sessionId);
      line = 0;
      prefix = createHash('sha256');
      occurrences.clear();
    }
    if (prefix.update(bytes).copy().digest('hex') !== prefixHash)
      throw Error('prefix');
    for (const { start, end, raw, row } of lines(bytes)) {
      line++;
      if (personal && line === 1) {
        const meta = row?.payload;
        workspace =
          isRecord(meta) && typeof meta.cwd === 'string' ? meta.cwd : null;
      }
      if (!row) {
        malformedLines++;
        continue;
      }
      if (
        row.type === 'session_meta' &&
        line !== 1 &&
        rolloutMode(raw, sessionId) !== mode
      )
        throw Error('mixed session');
      if (row.type === 'compacted') {
        compactions++;
        continue;
      }
      const p = row.payload;
      if (
        row.type === 'response_item' &&
        isRecord(p) &&
        p.type === 'message' &&
        (p.role === 'user' || p.role === 'assistant')
      )
        modelMessages = true;
      const blocks = messages(row, mode, sessionId);
      if (!blocks) {
        malformedLines++;
        continue;
      }
      if (!blocks.length) continue;
      conversation = true;
      const lineHash = digest(raw);
      const ordinal = (occurrences.get(lineHash) ?? 0) + 1;
      occurrences.set(lineHash, ordinal);
      const key = lineHash + ':' + ordinal;
      const replay = seen.has(key);
      seen.add(key);
      for (const block of blocks) {
        const exact =
          ref &&
          ref.sequence === sequence &&
          ref.contentHash === r.contentHash &&
          ref.line === line &&
          ref.block === block.block;
        if (exact) passed = true;
        if (request.op === 'resolve') {
          if (!exact) continue;
        } else {
          if (
            replay ||
            !passed ||
            exact ||
            (request.op === 'scan'
              ? !patterns.some((p) => p.test(block.text))
              : lexicalIndexOf(block.text, request.query) < 0)
          )
            continue;
          if (hits.length >= (request.limit ?? 20)) {
            truncated = true;
            if (request.op !== 'scan') continue;
          }
        }
        const hit: CodexMessageV1 = {
          ...block,
          ...(personal
            ? {
                personalOrigin: {
                  workspace,
                  turnId:
                    isRecord(p) && typeof p.turn_id === 'string'
                      ? p.turn_id
                      : null,
                  itemId:
                    isRecord(p) &&
                    isRecord(p.item) &&
                    typeof p.item.id === 'string'
                      ? p.item.id
                      : null,
                },
              }
            : {}),
          scopeId: r.scopeId,
          sessionId,
          generation,
          sequence,
          line,
          lineHash,
          byteStart: offset + start,
          byteEnd: offset + end,
          observationId: r.observationId,
          capturedAt: r.capturedAt,
          contentHash: r.contentHash,
          ...codexClock(row.timestamp),
        };
        // Keep the newest matches on overload, with explicit partial coverage.
        if (request.op === 'scan' && hits.length === request.limit) {
          hits[oldest] = hit;
          oldest = (oldest + 1) % request.limit;
        } else hits.push(hit);
      }
    }
  }
  if (!passed) return { version: 1, status: 'not-found' };
  return {
    version: 1,
    status: 'ok',
    hits: oldest ? hits.slice(oldest).concat(hits.slice(0, oldest)) : hits,
    compactions,
    malformedLines,
    truncated,
    scanComplete:
      !malformedLines &&
      !truncated &&
      !responseOnly &&
      !(modelMessages && !conversation),
  };
}
