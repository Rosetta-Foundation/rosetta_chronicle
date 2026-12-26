import { codexClock } from './codex-clock.utils';
import type {
  ArchiveTurn,
  QuoteSourceHit,
  CodexMessageV1,
  PersonalEvidence,
} from '../types';
import { digest } from './codex.utils';

export function evidence(hit: CodexMessageV1): PersonalEvidence {
  const { scopeId, sequence, contentHash, line, block } = hit;
  return {
    ...hit,
    id: digest(JSON.stringify([scopeId, sequence, contentHash, line, block])),
    // The role is a property of the event. Never promote it to identity.
    account: null,
    device: null,
    draftedBy: null,
    inputMethod: null,
    readAt: null,
    submittedBy: null,
  };
}

function instant(at: string | null) {
  if (
    !at ||
    codexClock(at).eventTimeStatus !== 'dated' ||
    at.endsWith('-00:00')
  )
    return null;
  const fraction = at.match(/\.(\d+)/)?.[1].replace(/0+$/, '') ?? '';
  const second = Date.parse(at.replace(/\.\d+/, ''));
  return Number.isFinite(second) ? { second, fraction } : null;
}

function isArchiveTurn(value: ArchiveTurn): boolean {
  return (
    typeof value.id === 'string' &&
    typeof value.text === 'string' &&
    (value.role === 'user' || value.role === 'assistant') &&
    (value.at === null || typeof value.at === 'string')
  );
}

function hasDuplicateIds(turns: readonly ArchiveTurn[]): boolean {
  const seen = new Set<string>();
  for (const turn of turns) {
    if (seen.has(turn.id)) {
      return true;
    }
    seen.add(turn.id);
  }
  return false;
}

function exactUtf16Matches(
  text: string,
  quote: string,
): Array<{ start: number; end: number }> {
  const hits: Array<{ start: number; end: number }> = [];
  let from = 0;
  while (from <= text.length - quote.length) {
    const start = text.indexOf(quote, from);
    if (start === -1) {
      break;
    }
    hits.push({ start, end: start + quote.length });
    from = start + 1;
  }
  return hits;
}

/**
 * Locate exact quote substrings in archive turns whose known RFC3339
 * timestamps are strictly earlier than the unique turn identified by beforeId.
 * Offsets are UTF-16 code units. Role is copied from the matching turn only.
 * Does not infer original author, influence, or device.
 * Fails closed (returns []) on duplicate ids, a missing target, unknown or
 * invalid target time, an empty quote, or malformed turn records.
 * Candidate turns with unknown or invalid times are omitted.
 */
export function findQuoteSources(
  quote: string,
  turns: readonly ArchiveTurn[],
  beforeId: string,
): QuoteSourceHit[] {
  if (typeof quote !== 'string' || quote.length === 0) {
    return [];
  }
  if (typeof beforeId !== 'string' || beforeId.length === 0) {
    return [];
  }
  if (Array.isArray(turns) === false) {
    return [];
  }
  for (const turn of turns) {
    if (!turn || !isArchiveTurn(turn)) {
      return [];
    }
  }
  if (hasDuplicateIds(turns)) {
    return [];
  }

  let target: ArchiveTurn | undefined;
  for (const turn of turns) {
    if (turn.id === beforeId) {
      target = turn;
      break;
    }
  }
  if (target === undefined) {
    return [];
  }
  const targetMs = instant(target.at);
  if (targetMs === null) {
    return [];
  }

  const results: QuoteSourceHit[] = [];
  for (const turn of turns) {
    if (turn.id === beforeId) {
      continue;
    }
    const turnMs = instant(turn.at);
    if (
      turnMs === null ||
      turnMs.second > targetMs.second ||
      (turnMs.second === targetMs.second &&
        turnMs.fraction >= targetMs.fraction)
    ) {
      continue;
    }
    for (const hit of exactUtf16Matches(turn.text, quote)) {
      results.push({
        id: turn.id,
        role: turn.role,
        start: hit.start,
        end: hit.end,
      });
    }
  }
  return results;
}
