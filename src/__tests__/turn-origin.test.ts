import 'reflect-metadata';
import { generateKeyPairSync } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildContainer, getTurnOriginHandler } from '../index';
import { CHRONICLE_TOKENS } from '../tokens';
import { guestOrigin, signTurn, textDigest } from '../utils/turn-origin.utils';
import type { ITurnOriginService } from '../services/turn-origin.service';
import type { OriginTurn } from '../types';

const text = 'I used a phone. So did she.';
const eventTime = '2025-12-24T00:00:00Z';
function client(device: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const common = {
    account: 'account-a',
    room: 'one',
    session: 'shared',
    enrollment: 'key-' + device,
  };
  const trusted = {
    ...common,
    active: true,
    device,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
  const turn: OriginTurn = {
    ...common,
    id: 'event-' + device,
    eventTime,
    textHash: textDigest(text),
    hops: [{ via: 'bridge', at: '2025-12-25T04:00:00Z' }],
    claims: [
      { field: 'inputMethod', value: 'typed', evidence: 'client' },
      { field: 'capture', value: 'allowed', evidence: 'agreement' },
    ],
    spans: [
      {
        start: 0,
        end: 15,
        source: 'parent',
        transform: 'quote',
        author: 'another speaker',
      },
      { start: 16, end: 27, source: 'draft', transform: 'suggestion' },
    ],
  };
  return {
    turn,
    trusted,
    privateKey,
    signature: signTurn(turn, text, privateKey),
  };
}
const store = () =>
  buildContainer().get<ITurnOriginService>(CHRONICLE_TOKENS.TurnOriginService);
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'turn-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test('late delivery on two devices, spans, separate authority and offline recovery', () => {
  const svc = store();
  for (const device of ['phone', 'laptop']) {
    const { trusted, turn, signature } = client(device);
    const view = svc.accept(home, trusted, turn.account, text, turn, signature);
    expect(view.fields.device.facts[0].value).toBe(device);
    expect(view.fields.creator.status).toBe('unknown');
    expect(view.fields.capture.status).toBe('reported');
    expect(view.fields.publication.status).toBe('unknown');
    expect(view.fields.receivedAt.facts[0].value).not.toBe(eventTime);
    expect(view.hops).toEqual(turn.hops);
    expect(view.spans).toEqual(turn.spans);
    expect(guestOrigin(view)).toEqual({ deviceProof: 'enrolled' });
    const copy = mkdtempSync(join(home, 'restore-'));
    copyFileSync(
      join(home, 'turn-origin.sqlite'),
      join(copy, 'turn-origin.sqlite'),
    );
    expect(store().reopen(copy, trusted, text, turn.id)).toEqual(view);
    expect(() => store().reopen(copy, trusted, text + '!', turn.id)).toThrow();
    expect(() =>
      store().accept(copy, trusted, turn.account, text, turn, signature),
    ).toThrow();
  }
});
test('rejects impersonation, replay, revoked grants, altered evidence and cross-room use', () => {
  const { trusted, turn, signature, privateKey } = client('phone');
  const svc = store();
  for (const t of [
    { ...trusted, room: 'elsewhere' },
    { ...trusted, active: false },
    client('other').trusted,
  ]) {
    expect(() =>
      svc.accept(home, t, turn.account, text, turn, signature),
    ).toThrow();
  }
  expect(() =>
    svc.accept(home, trusted, 'other', text, turn, signature),
  ).toThrow();
  for (const patch of [
    { spans: [] },
    { claims: [] },
    { hops: [] },
    { id: 'other' },
    { device: 'fake' },
    { textHash: 'bad' },
  ]) {
    expect(() =>
      svc.accept(
        home,
        trusted,
        turn.account,
        text,
        { ...turn, ...patch },
        signature,
      ),
    ).toThrow();
  }
  expect(() =>
    signTurn(
      { ...turn, spans: [{ ...turn.spans[0], end: 999 }] },
      text,
      privateKey,
    ),
  ).toThrow();
  expect(() =>
    signTurn(
      { ...turn, claims: [{ field: 'device', value: 'fake', evidence: 'x' }] },
      text,
      privateKey,
    ),
  ).toThrow();
  svc.accept(home, trusted, turn.account, text, turn, signature);
  const different = { ...turn, spans: [] };
  expect(() =>
    svc.accept(
      home,
      trusted,
      turn.account,
      text,
      different,
      signTurn(different, text, privateKey),
    ),
  ).toThrow();
});
const subject = { id: 'original', scopeId: 'scope', contentHash: 'digest' };
const report = {
  field: 'device',
  value: 'phone',
  basis: 'operator-report',
  subject,
  evidence: subject,
  recordedAt: eventTime,
};
const hit = {
  ...subject,
  text,
  eventTime,
  role: 'user',
  operatorReports: [report],
};
test('unsigned walk preserves corrections, distinct submitting role and quote evidence without inheriting a device', () => {
  const copy = { ...subject, id: 'copy' };
  const h = getTurnOriginHandler();
  const result = h.handle({
    status: 'partial',
    phrase: 'phone',
    hits: [
      hit,
      {
        ...hit,
        ...copy,
        account: 'fake',
        device: 'fake',
        client_id: 'fake',
        host: 'phone',
        operatorReports: [{ ...report, field: 'copiedFrom', subject: copy }],
      },
      { ...hit, operatorReports: [report, { ...report, value: 'laptop' }] },
    ],
  });
  if (result.status !== 'partial') throw Error('lost partial status');
  const [original, quote, corrected] = result.hits;
  expect(original.fields.device.status).toBe('reported');
  expect(quote.fields.device.status).toBe('unknown');
  expect(quote.fields.account.status).toBe('unknown');
  expect(quote.links[0].source).toBe(subject.id);
  expect(quote.matches).toEqual([{ start: 9, end: 14 }]);
  expect(corrected.fields.device.status).toBe('disputed');
  expect(corrected.fields.device.reports).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain(text);
  expect(h.handle({ status: 'ok', hits: [{ ...hit, id: 'wrong' }] })).toEqual({
    status: 'invalid',
  });
});

test('real CLI retains partial search and prints exact occurrences without the underlying body', () => {
  const { spawnSync } = require('node:child_process');
  const run = (input: unknown) =>
    spawnSync(
      process.execPath,
      [join(__dirname, '../../dist/bin/cli.js'), 'origin', '--request', '-'],
      { input: JSON.stringify(input), encoding: 'utf8' },
    );
  const out = run({
    status: 'ok',
    incomplete: ['another'],
    hits: [hit, { ...hit, text: 'other' }],
    phrase: 'phone',
  });
  expect(out.status).toBe(2);
  expect(JSON.parse(out.stdout).hits).toHaveLength(1);
  expect(out.stdout).not.toContain(text);
  const bad = run({ status: 'ok', hits: [hit], phrase: '' });
  expect(bad.status).toBe(1);
  expect(JSON.parse(bad.stdout)).toEqual({ status: 'invalid' });
});
