import type {
  ContextPacketVaultNodeRef,
  RecallCoordinate,
  RecallHit,
} from '../types';
import type { DiagnosticNode } from './context-packet-extract.utils';

/** Losslessly carry the reader's sequence and generation-relative position
 * inside a standard vault-node citation. */
export const codexCoordinate = (
  ref: ContextPacketVaultNodeRef,
): RecallCoordinate | undefined => {
  const fields = /^S([1-9]\d*):L([1-9]\d*):B(0|[1-9]\d*)$/.exec(ref.nodeId);
  if (!fields) return;
  const [sequence, line, block] = fields.slice(1).map(Number);
  if (![sequence, line, block].every(Number.isSafeInteger)) return;
  return { sequence, line, block, contentHash: ref.contentHash };
};

export const coordinateOf = ({
  sequence,
  line,
  block,
  contentHash,
}: RecallHit): RecallCoordinate => ({ sequence, line, block, contentHash });

/** Use only the v1 conversational projection. Never parse raw rollout bytes
 * or infer adjacency from successive search hits. */
export const codexNode = (hit: RecallHit): DiagnosticNode => ({
  conversationId: hit.sessionId,
  nodeId: 'S' + hit.sequence + ':L' + hit.line + ':B' + hit.block,
  role: hit.role,
  eventTime: hit.eventTime,
  eventTimeStatus: hit.eventTimeStatus,
  text: hit.text,
  parentId: null,
  branch: 'unknown',
  parts: [],
  unsupported: false,
});
