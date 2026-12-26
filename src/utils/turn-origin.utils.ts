import {
  createHash,
  createPublicKey,
  verify,
  sign,
  type KeyObject,
} from 'node:crypto';
import type {
  OriginClaim,
  OriginField,
  OriginTurn,
  OriginEnrollment,
  OriginReceipt,
} from '../types';
import { isRecord } from './chatgpt-export.utils';

const fields: OriginField[] = [
  'creator',
  'submittedBy',
  'device',
  'inputMethod',
  'interface',
  'host',
  'assistant',
  'room',
  'session',
  'account',
  'eventTime',
  'relayTime',
  'receivedAt',
  'readAt',
  'capture',
  'audience',
  'retention',
  'publication',
];
const transforms = [
  'quote',
  'suggestion',
  'edit',
  'transcript',
  'summary',
  'relay',
  'correction',
  'paraphrase',
  'interpretation',
  'inspiration',
];

export function requireOrigin(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid turn origin');
}
function label(x: unknown): x is string {
  return (
    typeof x === 'string' &&
    x.length <= 512 &&
    !!x.trim() &&
    !/[\x00-\x1f]/.test(x)
  );
}
function instant(x: string) {
  return (
    label(x) &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(x) &&
    Number.isFinite(Date.parse(x))
  );
}
export function textDigest(text: string) {
  requireOrigin(
    typeof text === 'string' && Buffer.from(text).toString() === text,
  );
  return createHash('sha256').update(text).digest('hex');
}

// Fixed positional envelope: optional author is null. No unsigned extension
// fields are retained. Span boundaries are UTF-16 offsets in the exact body.
function payload(t: OriginTurn, text: string) {
  requireOrigin(
    typeof text === 'string' &&
      textDigest(text) === t.textHash &&
      instant(t.eventTime),
  );
  requireOrigin(
    [t.id, t.room, t.session, t.account, t.enrollment].every(label),
  );
  requireOrigin(
    [t.claims, t.spans, t.hops].every(
      (a) => Array.isArray(a) && a.length <= 256,
    ),
  );
  const claims = t.claims.map((c) => {
    requireOrigin(
      ![
        'device',
        'account',
        'room',
        'session',
        'receivedAt',
        'eventTime',
      ].includes(c.field),
    );
    requireOrigin(
      fields.includes(c.field) && label(c.value) && label(c.evidence),
    );
    return [c.field, c.value, c.evidence];
  });
  const spans = t.spans.map((s) => {
    requireOrigin(
      Number.isSafeInteger(s.start) &&
        Number.isSafeInteger(s.end) &&
        s.start >= 0 &&
        s.end > s.start &&
        s.end <= text.length,
    );
    requireOrigin(
      transforms.includes(s.transform) &&
        label(s.source) &&
        s.source !== t.id &&
        (s.author === undefined || label(s.author)),
    );
    requireOrigin(
      Buffer.from(text.slice(s.start, s.end)).toString() ===
        text.slice(s.start, s.end),
    );
    return [s.start, s.end, s.source, s.author ?? null, s.transform];
  });
  const hops = t.hops.map((h) => {
    requireOrigin(label(h.via) && instant(h.at));
    return [h.via, h.at];
  });
  return Buffer.from(
    JSON.stringify([
      'chronicle.turn/1',
      t.id,
      t.textHash,
      t.room,
      t.session,
      t.account,
      t.enrollment,
      t.eventTime,
      claims,
      spans,
      hops,
    ]),
  );
}
export function signTurn(turn: OriginTurn, text: string, key: KeyObject) {
  requireOrigin(key.asymmetricKeyType === 'ed25519');
  return sign(null, payload(turn, text), key).toString('base64');
}
function exact(item: unknown, allowed: string[]) {
  requireOrigin(
    isRecord(item) && Object.keys(item).every((k) => allowed.includes(k)),
  );
}
export function checkReceipt(
  receipt: OriginReceipt,
  text: string,
  trusted: OriginEnrollment,
) {
  const { turn: t, signature } = receipt;
  exact(receipt, ['turn', 'signature', 'receivedAt']);
  exact(t, [
    'id',
    'textHash',
    'room',
    'session',
    'account',
    'enrollment',
    'eventTime',
    'claims',
    'spans',
    'hops',
  ]);
  requireOrigin(
    instant(receipt.receivedAt) &&
      label(trusted.device) &&
      t.account === trusted.account &&
      t.room === trusted.room &&
      t.session === trusted.session &&
      t.enrollment === trusted.enrollment,
  );
  const data = payload(t, text);
  t.claims.forEach((c) => exact(c, ['field', 'value', 'evidence']));
  t.spans.forEach((s) =>
    exact(s, ['start', 'end', 'source', 'author', 'transform']),
  );
  t.hops.forEach((h) => exact(h, ['via', 'at']));
  const key = createPublicKey(trusted.publicKey);
  requireOrigin(
    key.asymmetricKeyType === 'ed25519' &&
      typeof signature === 'string' &&
      /^[A-Za-z0-9+/]{86}==$/.test(signature) &&
      verify(null, data, key, Buffer.from(signature, 'base64')),
  );
  return {
    id: t.id,
    fields: resolve(
      t.claims,
      {
        account: t.account,
        device: trusted.device,
        room: t.room,
        session: t.session,
        receivedAt: receipt.receivedAt,
      },
      t.id,
      [{ field: 'eventTime', value: t.eventTime, evidence: t.id }],
    ),
    spans: t.spans,
    hops: t.hops,
  };
}

function resolve(
  claims: OriginClaim[],
  verified: Partial<Record<OriginField, string>>,
  evidence: string,
  recorded: OriginClaim[] = [],
) {
  return Object.fromEntries(
    fields.map((field) => {
      const reports = claims.filter((c) => c.field === field);
      const facts = recorded.filter((c) => c.field === field);
      if (verified[field])
        facts.push({ field, value: verified[field]!, evidence });
      const values = new Set([...reports, ...facts].map((c) => c.value));
      const status =
        values.size > 1
          ? 'disputed'
          : verified[field]
            ? 'verified'
            : facts.length
              ? 'recorded'
              : reports.length
                ? 'reported'
                : 'unknown';
      return [field, { status, reports, facts }];
    }),
  );
}

// Personal walk JSON is evidence, never an authentication channel.
export function walkOrigin(h: unknown) {
  requireOrigin(
    isRecord(h) &&
      label(h.id) &&
      label(h.scopeId) &&
      label(h.contentHash) &&
      label(h.role),
  );
  const claims: (OriginClaim & { reportedAt: string })[] = [];
  const links: OriginClaimLink[] = [];
  const reports = h.operatorReports ?? [];
  requireOrigin(Array.isArray(reports));
  for (const r of reports) {
    requireOrigin(
      isRecord(r) &&
        r.basis === 'operator-report' &&
        isRecord(r.subject) &&
        r.subject.id === h.id &&
        r.subject.scopeId === h.scopeId &&
        r.subject.contentHash === h.contentHash &&
        isRecord(r.evidence) &&
        label(r.evidence.id) &&
        label(r.value) &&
        label(r.recordedAt) &&
        instant(r.recordedAt),
    );
    if (r.field === 'copiedFrom' || r.field === 'inspiredBy') {
      links.push({
        kind: r.field,
        source: r.evidence.id,
        note: r.value,
        reportedAt: r.recordedAt,
      });
    } else {
      requireOrigin(
        r.field === 'device' ||
          r.field === 'inputMethod' ||
          r.field === 'draftedBy',
      );
      claims.push({
        field: r.field === 'draftedBy' ? 'creator' : r.field,
        value: r.value,
        evidence: r.evidence.id,
        reportedAt: r.recordedAt,
      });
    }
  }
  const recorded: OriginClaim[] = [];
  if (label(h.eventTime) && instant(h.eventTime))
    recorded.push({ field: 'eventTime', value: h.eventTime, evidence: h.id });
  if (isRecord(h.personalOrigin) && label(h.personalOrigin.turnId))
    recorded.push({ field: 'session', value: h.scopeId, evidence: h.id });
  return {
    id: h.id,
    role: h.role,
    scopeId: h.scopeId,
    contentHash: h.contentHash,
    line: Number.isSafeInteger(h.line) ? h.line : undefined,
    fields: resolve(claims, {}, h.id, recorded),
    links,
  };
}
type OriginClaimLink = {
  kind: 'copiedFrom' | 'inspiredBy';
  source: string;
  note: string;
  reportedAt: string;
};

// Only after the host has independently authorized the release of this status.
// Do not pass through values, error messages, IDs, proof material or text.
export function guestOrigin(view: ReturnType<typeof checkReceipt>) {
  return {
    deviceProof:
      view.fields.device.status === 'verified' ? 'enrolled' : 'unknown',
  };
}
