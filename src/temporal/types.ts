/** A bounded projection for one subject. Labels and source IDs are opaque. */
interface Reference {
  id: string;
  source: string;
  activity: string;
}

interface Span extends Reference {
  start: string;
  end: string;
}

export interface InteractionEvent extends Reference {
  kind: 'event';
  at: string;
}

export type IntervalRecord =
  | InteractionEvent
  | (Span & { kind: 'foreground' | 'interaction' })
  | (Span & {
      kind: 'report' | 'hypothesis';
      state: 'engaged' | 'away';
      recordedAt: string;
      supersedes?: string;
    });

export interface IntervalRequest {
  schemaVersion: 'temporal-intervals/1';
  start: string;
  end: string;
  records: IntervalRecord[];
}

export interface IntervalTotals {
  foregroundMs: number;
  interactionMs: number;
  reportedEngagedMs: number;
  reportedAwayMs: number;
  conflictingMs: number;
  unreportedMs: number;
}

export interface IntervalView extends IntervalRequest {
  status: 'ok';
  elapsedMs: number;
  concurrentEngagementMs: number;
  totals: IntervalTotals;
  activities: (IntervalTotals & { activity: string })[];
  segments: {
    start: string;
    end: string;
    durationMs: number;
    recordIds: string[];
    engaged: string[];
    away: string[];
    conflicted: string[];
  }[];
  events: { id: string; offsetMs: number; sincePriorEventMs: number | null }[];
}
