import {
  cursorCiteNeighbor,
  findCursorCiteTurn,
  isSearchCiteBlock,
  isSearchCiteLine,
  matchingCursorCitationReceipt,
} from '../utils/search-cite.utils';
import { ObservationReceipt } from '../types';

const receipt = (
  over: Partial<ObservationReceipt> &
    Pick<ObservationReceipt, 'scopeId' | 'sourcePath' | 'contentHash'>,
): ObservationReceipt => ({
  observationId: 'obs-1',
  sourceKind: 'file',
  capturedAt: '2026-01-01T00:00:00.000Z',
  bytes: 12,
  clockClass: 'meta',
  duplicate: false,
  ...over,
});

describe('search-cite utils', () => {
  it('accepts 1-based lines and 0-based blocks only', () => {
    expect(isSearchCiteLine(1)).toBe(true);
    expect(isSearchCiteLine(0)).toBe(false);
    expect(isSearchCiteLine(1.5)).toBe(false);
    expect(isSearchCiteBlock(0)).toBe(true);
    expect(isSearchCiteBlock(-1)).toBe(false);
  });

  it('matches the exact scope, session, and hash receipt', () => {
    const hash = 'a'.repeat(64);
    const receipts = [
      receipt({
        scopeId: 'live',
        contentHash: hash,
        sourcePath: '/tmp/agent-transcripts/sess-a/sess-a.jsonl',
      }),
      receipt({
        scopeId: 'live',
        contentHash: 'b'.repeat(64),
        sourcePath: '/tmp/agent-transcripts/sess-a/sess-a.jsonl',
      }),
      receipt({
        scopeId: 'other',
        contentHash: hash,
        sourcePath: '/tmp/agent-transcripts/sess-a/sess-a.jsonl',
      }),
      receipt({
        scopeId: 'live',
        contentHash: hash,
        sourcePath: '/tmp/agent-transcripts/sess-b/sess-b.jsonl',
      }),
    ];
    const match = matchingCursorCitationReceipt(
      receipts,
      'live',
      'sess-a',
      hash,
    );
    expect(match?.sourcePath).toContain('sess-a');
    expect(match?.contentHash).toBe(hash);
    expect(
      matchingCursorCitationReceipt(receipts, 'live', 'sess-a', 'c'.repeat(64)),
    ).toBeUndefined();
    expect(
      matchingCursorCitationReceipt(
        [
          receipt({
            scopeId: 'live',
            contentHash: hash,
            sourcePath: '/tmp/notes.jsonl',
          }),
        ],
        'live',
        'sess-a',
        hash,
      ),
    ).toBeUndefined();
  });

  it('finds an indexable turn and maps a neighbor', () => {
    const turns = [
      {
        sessionId: 'sess-a',
        line: 1,
        block: 0,
        role: 'user' as const,
        text: 'hello',
      },
      {
        sessionId: 'sess-a',
        line: 2,
        block: 0,
        role: 'assistant' as const,
        text: 'reply',
      },
    ];
    const found = findCursorCiteTurn(turns, 'sess-a', 2, 0);
    expect(found?.index).toBe(1);
    expect(found?.turn.text).toBe('reply');
    expect(findCursorCiteTurn(turns, 'sess-a', 9, 0)).toBeUndefined();
    expect(cursorCiteNeighbor(turns[0]!).nodeId).toBe('L1:B0');
  });
});
