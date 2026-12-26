import type { ArchiveTurn } from '../types';
import { findQuoteSources } from '../utils/quote-sources.utils';


/**
 * Limitations
 * - Matches are exact, case-sensitive UTF-16 substrings only; no normalization,
 *   stemming, or fuzzy search.
 * - A missing target, unknown/invalid target time, empty quote, malformed
 *   records, or any duplicate id returns [] (fail closed).
 * - Candidate turns with unknown/invalid times are omitted because they cannot
 *   be shown to be strictly prior.
 * - Equal timestamps are not strictly prior and are excluded, including the
 *   target turn itself.
 * - Returned role is the archive turn role of the matching text. This function
 *   never infers original author, influence, quotation, or device.
 * - Overlapping exact matches are all reported. Result order follows archive
 *   order, then left-to-right offsets.
 */

const archive: readonly ArchiveTurn[] = [
  {
    id: 't1',
    text: 'The archive keeps the blue notebook.',
    role: 'user',
    at: '2024-03-01T10:00:00Z',
  },
  {
    id: 't2',
    text: 'Noted: blue notebook.',
    role: 'assistant',
    at: '2024-03-01T10:01:00.000Z',
  },
  {
    id: 't3',
    text: 'Where is the blue notebook?',
    role: 'user',
    at: '2024-03-01T10:02:00Z',
  },
  {
    id: 't4',
    text: 'blue notebook later',
    role: 'assistant',
    at: '2024-03-01T10:03:00Z',
  },
];

describe('findQuoteSources', () => {
  it('returns exact prior UTF-16 matches and copies turn role only', () => {
    expect(findQuoteSources('blue notebook', archive, 't3')).toEqual([
      { id: 't1', role: 'user', start: 22, end: 35 },
      { id: 't2', role: 'assistant', start: 7, end: 20 },
    ]);
  });

  it('excludes the target turn, later turns, and equal timestamps', () => {
    const tied: readonly ArchiveTurn[] = [
      {
        id: 'a',
        text: 'keep the lamp',
        role: 'user',
        at: '2024-04-01T08:00:00Z',
      },
      {
        id: 'b',
        text: 'keep the lamp',
        role: 'assistant',
        at: '2024-04-01T09:00:00Z',
      },
      {
        id: 'c',
        text: 'keep the lamp',
        role: 'user',
        at: '2024-04-01T09:00:00Z',
      },
    ];
    expect(findQuoteSources('keep the lamp', tied, 'c')).toEqual([
      { id: 'a', role: 'user', start: 0, end: 13 },
    ]);
  });

  it('reports overlapping exact matches with UTF-16 offsets', () => {
    const turns: readonly ArchiveTurn[] = [
      {
        id: 'early',
        text: 'aaa',
        role: 'user',
        at: '2024-05-01T00:00:00Z',
      },
      {
        id: 'target',
        text: 'done',
        role: 'assistant',
        at: '2024-05-01T00:00:01Z',
      },
    ];
    expect(findQuoteSources('aa', turns, 'target')).toEqual([
      { id: 'early', role: 'user', start: 0, end: 2 },
      { id: 'early', role: 'user', start: 1, end: 3 },
    ]);
  });

  it('uses UTF-16 offsets across surrogate pairs', () => {
    const turns: readonly ArchiveTurn[] = [
      {
        id: 'early',
        text: 'A\uD83D\uDE00B',
        role: 'assistant',
        at: '2024-06-01T12:00:00Z',
      },
      {
        id: 'target',
        text: 'next',
        role: 'user',
        at: '2024-06-01T12:00:01Z',
      },
    ];
    expect(findQuoteSources('\uD83D\uDE00', turns, 'target')).toEqual([
      { id: 'early', role: 'assistant', start: 1, end: 3 },
    ]);
  });

  it('fails closed when the target timestamp is unknown or invalid', () => {
    const unknownTarget: readonly ArchiveTurn[] = [
      {
        id: 't1',
        text: 'blue notebook',
        role: 'user',
        at: '2024-03-01T10:00:00Z',
      },
      {
        id: 't3',
        text: 'Where is the blue notebook?',
        role: 'user',
        at: null,
      },
    ];
    const invalidTarget: readonly ArchiveTurn[] = [
      {
        id: 't1',
        text: 'blue notebook',
        role: 'user',
        at: '2024-03-01T10:00:00Z',
      },
      {
        id: 't3',
        text: 'Where is the blue notebook?',
        role: 'user',
        at: '2024-03-01T10:02:00-00:00',
      },
    ];
    expect(findQuoteSources('blue notebook', unknownTarget, 't3')).toEqual([]);
    expect(findQuoteSources('blue notebook', invalidTarget, 't3')).toEqual([]);
  });

  it('omits candidate turns whose times are unknown or invalid', () => {
    const turns: readonly ArchiveTurn[] = [
      {
        id: 'known',
        text: 'cedar box',
        role: 'user',
        at: '2024-07-01T01:00:00Z',
      },
      {
        id: 'unknown',
        text: 'cedar box',
        role: 'assistant',
        at: null,
      },
      {
        id: 'invalid',
        text: 'cedar box',
        role: 'user',
        at: '2024-07-01 01:00:00Z',
      },
      {
        id: 'target',
        text: 'open the cedar box',
        role: 'assistant',
        at: '2024-07-01T02:00:00Z',
      },
    ];
    expect(findQuoteSources('cedar box', turns, 'target')).toEqual([
      { id: 'known', role: 'user', start: 0, end: 9 },
    ]);
  });

  it('fails closed on duplicate id ambiguity', () => {
    const duplicateTarget: readonly ArchiveTurn[] = [
      {
        id: 'dup',
        text: 'amber key',
        role: 'user',
        at: '2024-08-01T00:00:00Z',
      },
      {
        id: 'dup',
        text: 'amber key again',
        role: 'assistant',
        at: '2024-08-01T00:01:00Z',
      },
    ];
    const duplicateOther: readonly ArchiveTurn[] = [
      {
        id: 'same',
        text: 'amber key',
        role: 'user',
        at: '2024-08-01T00:00:00Z',
      },
      {
        id: 'same',
        text: 'amber key copy',
        role: 'assistant',
        at: '2024-08-01T00:00:30Z',
      },
      {
        id: 'target',
        text: 'find the amber key',
        role: 'user',
        at: '2024-08-01T00:01:00Z',
      },
    ];
    expect(findQuoteSources('amber key', duplicateTarget, 'dup')).toEqual([]);
    expect(findQuoteSources('amber key', duplicateOther, 'target')).toEqual([]);
  });

  it('fails closed when beforeId is missing or the quote is empty', () => {
    expect(findQuoteSources('blue notebook', archive, 'missing')).toEqual([]);
    expect(findQuoteSources('', archive, 't3')).toEqual([]);
  });

  it('does not add author, influence, or device fields', () => {
    const hits = findQuoteSources('blue notebook', archive, 't3');
    expect(hits.length).toBe(2);
    for (const hit of hits) {
      expect(Object.keys(hit).sort()).toEqual(['end', 'id', 'role', 'start']);
    }
  });

  it('returns no hits when the quote is absent from prior turns', () => {
    expect(findQuoteSources('red folder', archive, 't3')).toEqual([]);
  });
});
