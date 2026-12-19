import { ObservationReceipt, SearchCiteNeighbor } from '../types';
import {
  cursorNodeId,
  isCursorPrimaryTranscriptPath,
  sessionIdFromCursorTranscriptPath,
  type CursorJsonlTurn,
} from './cursor-jsonl-search.utils';

export const SEARCH_CITE_HASH = /^[a-f0-9]{64}$/;

/** Same bound as context-packet scan bytes. Cite reads one object. */
export const MAX_SEARCH_CITE_BYTES = 128 * 1024 * 1024;

/**
 * Enumerate every receipt file. Cite must not drop a valid old
 * receipt because a packet-style cap was reached.
 */
export const MAX_SEARCH_CITE_RECEIPTS = Number.MAX_SAFE_INTEGER;

/**
 * Cursor JSONL lines are 1-based, matching search hit `line`.
 */
export const isSearchCiteLine = (value: number): boolean =>
  Number.isInteger(value) && value >= 1;

/**
 * Content-block indexes are 0-based, matching search hit `block`.
 */
export const isSearchCiteBlock = (value: number): boolean =>
  Number.isInteger(value) && value >= 0;

/**
 * Validated receipt that attributes this exact hash to this scope
 * and primary Cursor session. Later snapshots of the same session
 * are ignored. Callers must pass receipts from `listResolved`.
 */
export const matchingCursorCitationReceipt = (
  receipts: ObservationReceipt[],
  scopeId: string,
  conversationId: string,
  contentHash: string,
): ObservationReceipt | undefined => {
  for (const receipt of receipts) {
    if (receipt.scopeId !== scopeId) continue;
    if (receipt.contentHash !== contentHash) continue;
    if (!isCursorPrimaryTranscriptPath(receipt.sourcePath)) continue;
    const sessionId = sessionIdFromCursorTranscriptPath(receipt.sourcePath);
    if (sessionId !== conversationId) continue;
    return receipt;
  }
  return undefined;
};

/**
 * Locate one indexable turn by session, 1-based line, and 0-based
 * block. Wrapper-only and tool blocks are absent from `turns`.
 */
export const findCursorCiteTurn = (
  turns: CursorJsonlTurn[],
  conversationId: string,
  line: number,
  block: number,
): { turn: CursorJsonlTurn; index: number } | undefined => {
  const index = turns.findIndex(
    (turn) =>
      turn.sessionId === conversationId &&
      turn.line === line &&
      turn.block === block,
  );
  if (index < 0) return undefined;
  const turn = turns[index];
  if (turn === undefined) return undefined;
  return { turn, index };
};

/**
 * Map an indexable turn onto the citation neighbor DTO. Text is
 * already wrapper-filtered by inspectCursorJsonl.
 */
export const cursorCiteNeighbor = (
  turn: CursorJsonlTurn,
): SearchCiteNeighbor => ({
  line: turn.line,
  block: turn.block,
  nodeId: cursorNodeId(turn.line, turn.block),
  role: turn.role,
  text: turn.text,
});
