import {
  cursorNodeId,
  cursorSequentialNeighbors,
  extractCursorUserText,
  inspectCursorJsonl,
  isCursorPrimaryTranscriptPath,
  parseCursorJsonlDiagnostics,
  sessionIdFromCursorTranscriptPath,
  walkCursorJsonlNodes,
  walkCursorJsonlTurns,
} from '../utils/cursor-jsonl-search.utils';

const userLine = (text: string): string =>
  JSON.stringify({
    role: 'user',
    message: { content: [{ type: 'text', text }] },
  });

const assistantLine = (blocks: Array<Record<string, unknown>>): string =>
  JSON.stringify({
    role: 'assistant',
    message: { content: blocks },
  });

describe('isCursorPrimaryTranscriptPath', () => {
  it('accepts native primary session layout only', () => {
    expect(
      isCursorPrimaryTranscriptPath(
        '/vault/agent-transcripts/sess-1/sess-1.jsonl',
      ),
    ).toBe(true);
    expect(isCursorPrimaryTranscriptPath('/vault/notes.jsonl')).toBe(false);
    expect(
      isCursorPrimaryTranscriptPath(
        '/vault/agent-transcripts/sess-1/other.jsonl',
      ),
    ).toBe(false);
    expect(
      isCursorPrimaryTranscriptPath(
        '/vault/agent-transcripts/sess-1/subagents/sub-1.jsonl',
      ),
    ).toBe(false);
    expect(
      isCursorPrimaryTranscriptPath(
        '/vault/agent-transcripts/sess-1/meta.json',
      ),
    ).toBe(false);
  });

  it('reads the session id from a matching path', () => {
    expect(
      sessionIdFromCursorTranscriptPath('/x/agent-transcripts/abc/abc.jsonl'),
    ).toBe('abc');
    expect(sessionIdFromCursorTranscriptPath('/x/abc.jsonl')).toBeUndefined();
  });
});

describe('extractCursorUserText', () => {
  it('unwraps user_query and ignores injected wrappers', () => {
    const raw = [
      '<timestamp>Tuesday, Dec 1, 2026, 1:11 PM (UTC-6)</timestamp>',
      '<user_info>synthetic</user_info>',
      '<user_query>',
      'plain winding path',
      '</user_query>',
    ].join('\n');
    expect(extractCursorUserText(raw)).toBe('plain winding path');
  });

  it('keeps a plain user message after stripping wrappers', () => {
    expect(extractCursorUserText('plain prompt without tags')).toBe(
      'plain prompt without tags',
    );
    expect(
      extractCursorUserText('<timestamp>noon</timestamp>\nkeep this prompt'),
    ).toBe('keep this prompt');
  });

  it('omits harness-only user events', () => {
    expect(
      extractCursorUserText(
        '<system_notification>subagent finished</system_notification>',
      ),
    ).toBe('');
    expect(
      extractCursorUserText('<system_reminder>runtime only</system_reminder>'),
    ).toBe('');
    expect(
      extractCursorUserText(
        '<image_files>shot.png</image_files>\n<transcript_location>/tmp/x</transcript_location>',
      ),
    ).toBe('');
  });

  it('strips wrappers before extracting user_query bodies', () => {
    const raw = [
      '<system_notification>',
      'quoted <user_query>FAKE_QUERY_TOKEN</user_query>',
      '</system_notification>',
      '<user_query>REAL_QUERY_TOKEN</user_query>',
    ].join('\n');
    expect(extractCursorUserText(raw)).toBe('REAL_QUERY_TOKEN');
    expect(extractCursorUserText(raw)).not.toContain('FAKE_QUERY_TOKEN');
  });

  it('drops unclosed envelopes conservatively', () => {
    expect(
      extractCursorUserText(
        '<system_notification>quoted <user_query>FAKE_OPEN</user_query>',
      ),
    ).toBe('');
    expect(extractCursorUserText('<user_query>UNCLOSED_REAL')).toBe('');
  });
});

describe('walkCursorJsonlTurns', () => {
  it('indexes user and assistant text blocks and skips tools', () => {
    const body = [
      userLine(
        '<timestamp>noon</timestamp>\n<user_query>CURSOR_USER_TOKEN</user_query>',
      ),
      assistantLine([
        { type: 'text', text: 'CURSOR_ASSISTANT_TOKEN' },
        {
          type: 'tool_use',
          name: 'Read',
          input: { path: 'SECRET_TOOL_INPUT' },
        },
        { type: 'text', text: 'SECOND_BLOCK_TOKEN' },
      ]),
      JSON.stringify({ type: 'turn_ended', status: 'success' }),
    ].join('\n');
    const turns = walkCursorJsonlTurns(Buffer.from(`${body}\n`), 'sess-a');
    expect(turns.map((t) => t.text)).toEqual([
      'CURSOR_USER_TOKEN',
      'CURSOR_ASSISTANT_TOKEN',
      'SECOND_BLOCK_TOKEN',
    ]);
    expect(turns[0]?.line).toBe(1);
    expect(turns[0]?.block).toBe(0);
    expect(turns[2]?.line).toBe(2);
    expect(turns[2]?.block).toBe(2);
    expect(cursorNodeId(2, 2)).toBe('L2:B2');
    const nodes = walkCursorJsonlNodes(Buffer.from(`${body}\n`), 'sess-a');
    expect(nodes[0]?.nodeId).toBe('L1:B0');
    expect(nodes[0]?.conversationId).toBe('sess-a');
  });

  it('skips malformed lines and a partial final line', () => {
    const complete = `${userLine('<user_query>KEEP_LINE</user_query>')}\n`;
    const partial = `${complete}{"role":"user","message":{"content":[{"type":"text","text":"PARTIAL`;
    const turns = walkCursorJsonlTurns(Buffer.from(partial), 'sess-b');
    expect(turns).toHaveLength(1);
    expect(turns[0]?.text).toBe('KEEP_LINE');
    const inspectedPartial = inspectCursorJsonl(Buffer.from(partial), 'sess-b');
    expect(inspectedPartial.partialFinalLine).toBe(true);
    expect(inspectedPartial.malformedLineCount).toBe(0);
    const malformed = `not-json\n${userLine('PLAIN_OK')}\n`;
    expect(
      walkCursorJsonlTurns(Buffer.from(malformed), 'sess-b')[0]?.text,
    ).toBe('PLAIN_OK');
    const inspectedMalformed = inspectCursorJsonl(
      Buffer.from(malformed),
      'sess-b',
    );
    expect(inspectedMalformed.malformedLineCount).toBe(1);
    expect(inspectedMalformed.partialFinalLine).toBe(false);
    expect(inspectedMalformed.turns[0]?.text).toBe('PLAIN_OK');
  });

  it('indexes a string message body and skips non-object lines', () => {
    const body = [
      JSON.stringify({
        role: 'user',
        message: { content: 'PLAIN_STRING_TOKEN' },
      }),
      '[]',
      JSON.stringify({ role: 'system', message: { content: 'nope' } }),
    ].join('\n');
    const turns = walkCursorJsonlTurns(Buffer.from(`${body}\n`), 'sess-s');
    expect(turns).toHaveLength(1);
    expect(turns[0]?.text).toBe('PLAIN_STRING_TOKEN');
    const parsed = parseCursorJsonlDiagnostics(
      Buffer.from(`${body}\n`),
      'sess-s',
    );
    expect(parsed.unsupportedNodes).toBe(0);
    expect(parsed.malformedLineCount).toBe(1);
    expect(parsed.partialFinalLine).toBe(false);
  });

  it('does not treat status events as malformed coverage', () => {
    const body = [
      userLine('<user_query>STATUS_OK</user_query>'),
      JSON.stringify({ type: 'turn_ended', status: 'success' }),
    ].join('\n');
    const inspected = inspectCursorJsonl(Buffer.from(`${body}\n`), 'sess-st');
    expect(inspected.turns).toHaveLength(1);
    expect(inspected.malformedLineCount).toBe(0);
    expect(inspected.partialFinalLine).toBe(false);
  });

  it('keeps replayed prompts as separate line evidence', () => {
    const prompt = userLine('<user_query>REPLAY_TOKEN</user_query>');
    const body = `${prompt}\n${assistantLine([
      { type: 'text', text: 'ack' },
    ])}\n${prompt}\n`;
    const turns = walkCursorJsonlTurns(Buffer.from(body), 'sess-c');
    const hits = turns.filter((t) => t.text === 'REPLAY_TOKEN');
    expect(hits).toHaveLength(2);
    expect(hits[0]?.line).toBe(1);
    expect(hits[1]?.line).toBe(3);
  });
});

describe('parseCursorJsonlDiagnostics', () => {
  it('records unknown time and sequential neighbors in one file', () => {
    const body = [
      userLine('<user_query>alpha ledger</user_query>'),
      assistantLine([{ type: 'text', text: 'beta ledger' }]),
    ].join('\n');
    const parsed = parseCursorJsonlDiagnostics(
      Buffer.from(`${body}\n`),
      'sess-n',
    );
    expect(parsed.malformedJson).toBe(false);
    expect(parsed.nodes).toHaveLength(2);
    expect(parsed.nodes[0]?.eventTimeStatus).toBe('unknown');
    expect(parsed.nodes[0]?.eventTime).toBeNull();
    expect(parsed.nodes[0]?.branch).toBe('unknown');
    const neighbors = cursorSequentialNeighbors(parsed.nodes, parsed.nodes[0]!);
    expect(neighbors.child?.text).toBe('beta ledger');
    expect(neighbors.parent).toBeUndefined();
  });
});
