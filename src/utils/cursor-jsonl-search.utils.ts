import { isRecord } from './chatgpt-export.utils';
import type {
  DiagnosticNode,
  ExtractedPart,
  ShardParseResult,
} from './context-packet-extract.utils';

/**
 * Injected wrappers Cursor writes around a human turn. These are not
 * conversational evidence and must not be indexed.
 */
const INJECTED_TAG_RE =
  /<(external_links|attached_files|user_info|system_reminder|system_notification|timestamp|rules|agent_transcripts|agent_skills|environment|command_context)>[\s\S]*?<\/\1>/g;

const USER_QUERY_RE = /<user_query>([\s\S]*?)<\/user_query>/g;

const HARNESS_ONLY_RE =
  /<(system_reminder|system_notification|agent_transcripts|agent_skills|environment|user_info)>/i;

export interface CursorJsonlTurn {
  sessionId: string;
  line: number;
  block: number;
  role: 'user' | 'assistant';
  text: string;
}

const pathParts = (sourcePath: string): string[] =>
  sourcePath.replace(/\\/g, '/').split('/').filter(Boolean);

/**
 * Positive identification of a primary Cursor session transcript.
 * Requires native layout `agent-transcripts/<session-id>/<session-id>.jsonl`.
 * Arbitrary JSONL, subagent logs, and metadata files do not match.
 */
export const isCursorPrimaryTranscriptPath = (sourcePath: string): boolean => {
  const parts = pathParts(sourcePath);
  if (parts.includes('subagents')) return false;
  const file = parts[parts.length - 1];
  const parent = parts[parts.length - 2];
  const grand = parts[parts.length - 3];
  if (file === undefined || parent === undefined || grand === undefined) {
    return false;
  }
  if (grand !== 'agent-transcripts') return false;
  if (!file.endsWith('.jsonl')) return false;
  const stem = file.slice(0, -'.jsonl'.length);
  return stem.length > 0 && stem === parent;
};

/**
 * Session id from a positively identified primary transcript path.
 */
export const sessionIdFromCursorTranscriptPath = (
  sourcePath: string,
): string | undefined => {
  if (!isCursorPrimaryTranscriptPath(sourcePath)) return undefined;
  const parts = pathParts(sourcePath);
  const file = parts[parts.length - 1];
  if (file === undefined) return undefined;
  return file.slice(0, -'.jsonl'.length);
};

/** Deterministic node id: 1-based JSONL line and content-block index. */
export const cursorNodeId = (line: number, block: number): string =>
  `L${line}:B${block}`;

const stripInjectedWrappers = (text: string): string =>
  text.replace(INJECTED_TAG_RE, '').trim();

/**
 * Extract searchable user text. Prefer `<user_query>` bodies. Plain
 * user messages remain searchable after wrapper stripping. Harness-only
 * user-role events with no remaining prompt text are omitted.
 */
export const extractCursorUserText = (raw: string): string => {
  const queries: string[] = [];
  USER_QUERY_RE.lastIndex = 0;
  let match: RegExpExecArray | null = USER_QUERY_RE.exec(raw);
  while (match !== null) {
    const body = (match[1] ?? '').trim();
    if (body.length > 0) queries.push(body);
    match = USER_QUERY_RE.exec(raw);
  }
  if (queries.length > 0) return queries.join('\n');
  if (HARNESS_ONLY_RE.test(raw) && stripInjectedWrappers(raw).length === 0) {
    return '';
  }
  return stripInjectedWrappers(raw);
};

const textBlocksOf = (
  message: unknown,
): Array<{ block: number; text: string }> => {
  if (!isRecord(message)) return [];
  const content = message['content'];
  if (typeof content === 'string') {
    return content.length > 0 ? [{ block: 0, text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const out: Array<{ block: number; text: string }> = [];
  content.forEach((chunk, block) => {
    if (!isRecord(chunk)) return;
    if (chunk['type'] !== 'text') return;
    const text = chunk['text'];
    if (typeof text !== 'string' || text.length === 0) return;
    out.push({ block, text });
  });
  return out;
};

const searchableText = (role: 'user' | 'assistant', raw: string): string =>
  role === 'user' ? extractCursorUserText(raw) : raw;

const splitJsonlLines = (bytes: Buffer): string[] => {
  const raw = bytes.toString('utf8');
  if (raw.length === 0) return [];
  const endsWithNl = raw.endsWith('\n');
  const lines = raw.split('\n').map((line) => line.replace(/\r$/, ''));
  if (endsWithNl && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
};

/**
 * Walk indexable user/assistant text blocks in a primary Cursor
 * transcript. Malformed lines and a partial final line are skipped.
 * Tool blocks, status lines, and wrapper-only user events are omitted.
 * Does not invent timestamps or a vendor graph.
 */
export const walkCursorJsonlTurns = (
  bytes: Buffer,
  sessionId: string,
): CursorJsonlTurn[] => {
  const lines = splitJsonlLines(bytes);
  const out: CursorJsonlTurn[] = [];
  lines.forEach((line, index) => {
    const lineNo = index + 1;
    if (line.trim().length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;
    const role = parsed['role'];
    if (role !== 'user' && role !== 'assistant') return;
    const blocks = textBlocksOf(parsed['message']);
    for (const item of blocks) {
      const text = searchableText(role, item.text);
      if (text.length === 0) continue;
      out.push({
        sessionId,
        line: lineNo,
        block: item.block,
        role,
        text,
      });
    }
  });
  return out;
};

/** Search-hit nodes for one vaulted Cursor transcript object. */
export const walkCursorJsonlNodes = (
  bytes: Buffer,
  sessionId: string,
): Array<{
  conversationId: string;
  nodeId: string;
  role: string;
  text: string;
  eventTime?: string;
  line: number;
  block: number;
}> =>
  walkCursorJsonlTurns(bytes, sessionId).map((turn) => ({
    conversationId: turn.sessionId,
    nodeId: cursorNodeId(turn.line, turn.block),
    role: turn.role,
    text: turn.text,
    line: turn.line,
    block: turn.block,
  }));

const diagnosticFromTurn = (
  turn: CursorJsonlTurn,
  parentId: string | null,
): DiagnosticNode => {
  const parts: ExtractedPart[] = [
    { index: turn.block, text: turn.text, start: 0, end: turn.text.length },
  ];
  return {
    conversationId: turn.sessionId,
    nodeId: cursorNodeId(turn.line, turn.block),
    role: turn.role,
    eventTime: null,
    eventTimeStatus: 'unknown',
    parentId,
    branch: 'unknown',
    text: turn.text,
    parts,
    unsupported: false,
  };
};

/**
 * Diagnostic walk for context packets. Sequential parent ids record
 * file order only. They are not a vendor conversation graph.
 */
export const parseCursorJsonlDiagnostics = (
  bytes: Buffer,
  sessionId: string,
): ShardParseResult => {
  const lines = splitJsonlLines(bytes);
  let unsupportedNodes = 0;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) {
        unsupportedNodes += 1;
        continue;
      }
      const role = parsed['role'];
      if (role !== 'user' && role !== 'assistant') {
        unsupportedNodes += 1;
      }
    } catch {
      unsupportedNodes += 1;
    }
  }
  const turns = walkCursorJsonlTurns(bytes, sessionId);
  const nodes: DiagnosticNode[] = [];
  let prevId: string | null = null;
  for (const turn of turns) {
    nodes.push(diagnosticFromTurn(turn, prevId));
    prevId = cursorNodeId(turn.line, turn.block);
  }
  return {
    nodes,
    conversations: [
      {
        conversationId: sessionId,
        mapping: {},
      },
    ],
    malformedJson: false,
    malformedConversations: 0,
    unsupportedNodes,
    cyclicOrMissingParent: false,
  };
};

/**
 * Previous/next indexable blocks in the same transcript object.
 * Adjacency is file order, not causation, and never crosses hashes.
 */
export const cursorSequentialNeighbors = (
  nodes: DiagnosticNode[],
  selected: DiagnosticNode,
): { parent?: DiagnosticNode; child?: DiagnosticNode } => {
  const same = nodes.filter(
    (node) => node.conversationId === selected.conversationId,
  );
  const idx = same.findIndex((node) => node.nodeId === selected.nodeId);
  if (idx < 0) return {};
  const parent = idx > 0 ? same[idx - 1] : undefined;
  const child = idx + 1 < same.length ? same[idx + 1] : undefined;
  return {
    ...(parent ? { parent } : {}),
    ...(child ? { child } : {}),
  };
};
