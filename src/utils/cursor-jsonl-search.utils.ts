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
const INJECTED_TAGS = [
  'external_links',
  'attached_files',
  'image_files',
  'user_info',
  'system_reminder',
  'system_notification',
  'timestamp',
  'rules',
  'agent_transcripts',
  'agent_skills',
  'environment',
  'command_context',
  'transcript_location',
] as const;

const INJECTED_TAG_ALT = INJECTED_TAGS.join('|');
const INJECTED_CLOSED_RE = new RegExp(
  `<(${INJECTED_TAG_ALT})>[\\s\\S]*?<\\/\\1>`,
  'gi',
);
const INJECTED_OPEN_RE = new RegExp(`<(${INJECTED_TAG_ALT})\\b[^>]*>`, 'i');
const USER_QUERY_RE = /<user_query>([\s\S]*?)<\/user_query>/gi;
const USER_QUERY_OPEN_RE = /<user_query\b[^>]*>/i;

export interface CursorJsonlTurn {
  sessionId: string;
  line: number;
  block: number;
  role: 'user' | 'assistant';
  text: string;
}

export interface CursorJsonlInspection {
  turns: CursorJsonlTurn[];
  malformedLineCount: number;
  partialFinalLine: boolean;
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

const stripClosedInjectedWrappers = (text: string): string => {
  let current = text;
  let previous = '';
  while (current !== previous) {
    previous = current;
    current = current.replace(INJECTED_CLOSED_RE, '');
  }
  return current;
};

const dropUnclosedInjectedWrappers = (text: string): string => {
  const match = INJECTED_OPEN_RE.exec(text);
  if (match === null || match.index === undefined) return text;
  return text.slice(0, match.index);
};

/**
 * Extract searchable user text. Injected outer runtime wrappers are
 * removed before `<user_query>` extraction so quoted queries inside
 * notices cannot masquerade as user speech. Unclosed envelopes are
 * dropped conservatively. Plain user messages remain searchable.
 */
export const extractCursorUserText = (raw: string): string => {
  const withoutClosed = stripClosedInjectedWrappers(raw);
  const stripped = dropUnclosedInjectedWrappers(withoutClosed).trim();
  if (stripped.length === 0) return '';
  const queries: string[] = [];
  USER_QUERY_RE.lastIndex = 0;
  let match: RegExpExecArray | null = USER_QUERY_RE.exec(stripped);
  while (match !== null) {
    const body = (match[1] ?? '').trim();
    if (body.length > 0) queries.push(body);
    match = USER_QUERY_RE.exec(stripped);
  }
  if (queries.length > 0) return queries.join('\n');
  if (USER_QUERY_OPEN_RE.test(stripped)) return '';
  if (INJECTED_OPEN_RE.test(stripped)) return '';
  return stripped;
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

const splitJsonlLines = (
  bytes: Buffer,
): { lines: string[]; endsWithNl: boolean } => {
  const raw = bytes.toString('utf8');
  if (raw.length === 0) return { lines: [], endsWithNl: true };
  const endsWithNl = raw.endsWith('\n');
  const lines = raw.split('\n').map((line) => line.replace(/\r$/, ''));
  if (endsWithNl && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return { lines, endsWithNl };
};

type InspectedLine =
  | { kind: 'empty' }
  | { kind: 'malformed' }
  | { kind: 'status' }
  | {
      kind: 'turn';
      role: 'user' | 'assistant';
      parsed: Record<string, unknown>;
    };

const inspectLine = (line: string): InspectedLine => {
  if (line.trim().length === 0) return { kind: 'empty' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { kind: 'malformed' };
  }
  if (!isRecord(parsed)) return { kind: 'malformed' };
  const role = parsed['role'];
  if (role !== 'user' && role !== 'assistant') return { kind: 'status' };
  return { kind: 'turn', role, parsed };
};

/**
 * Inspect a primary Cursor transcript. Later valid lines are kept.
 * Malformed JSON and a partial final line are reported separately
 * from legitimate non-conversational status events.
 */
export const inspectCursorJsonl = (
  bytes: Buffer,
  sessionId: string,
): CursorJsonlInspection => {
  const { lines, endsWithNl } = splitJsonlLines(bytes);
  const turns: CursorJsonlTurn[] = [];
  let malformedLineCount = 0;
  let partialFinalLine = false;
  lines.forEach((line, index) => {
    const inspected = inspectLine(line);
    const isLast = index === lines.length - 1;
    if (inspected.kind === 'empty' || inspected.kind === 'status') return;
    if (inspected.kind === 'malformed') {
      if (isLast && !endsWithNl) partialFinalLine = true;
      else malformedLineCount += 1;
      return;
    }
    const blocks = textBlocksOf(inspected.parsed['message']);
    for (const item of blocks) {
      const text = searchableText(inspected.role, item.text);
      if (text.length === 0) continue;
      turns.push({
        sessionId,
        line: index + 1,
        block: item.block,
        role: inspected.role,
        text,
      });
    }
  });
  return { turns, malformedLineCount, partialFinalLine };
};

/**
 * Walk indexable user/assistant text blocks in a primary Cursor
 * transcript. Does not invent timestamps or a vendor graph.
 */
export const walkCursorJsonlTurns = (
  bytes: Buffer,
  sessionId: string,
): CursorJsonlTurn[] => inspectCursorJsonl(bytes, sessionId).turns;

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
 * Status events are not counted as unsupported content.
 */
export const parseCursorJsonlDiagnostics = (
  bytes: Buffer,
  sessionId: string,
): ShardParseResult => {
  const inspected = inspectCursorJsonl(bytes, sessionId);
  const nodes: DiagnosticNode[] = [];
  let prevId: string | null = null;
  for (const turn of inspected.turns) {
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
    unsupportedNodes: 0,
    cyclicOrMissingParent: false,
    malformedLineCount: inspected.malformedLineCount,
    partialFinalLine: inspected.partialFinalLine,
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
