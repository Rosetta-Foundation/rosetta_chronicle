import 'reflect-metadata';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  realpathSync,
  appendFileSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  readFileSync,
  readdirSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { Container } from 'inversify';
import { buildContainer, getObserveHandler, getRecallHandler } from '../index';
import { RecallHandler } from '../recall.handler';
import { RecallService } from '../services/recall.service';
import { CHRONICLE_TOKENS as T } from '../tokens';
import { ObserveConfigRepository } from '../repositories/observe-config.repository';
import { ObservationReceiptRepository } from '../repositories/observation-receipt.repository';
import { SourceVaultRepository } from '../repositories/source-vault.repository';
import { conversation } from './fixtures/context-packet/build';
import { RecallResult, RECALL_VERSION } from '../types';

let dataDir: string;
const base = () => ({ schemaVersion: RECALL_VERSION, dataDir, scopes: ['a'] });
const recall = (options: object = {}) =>
  getRecallHandler().handle({
    ...base(),
    selectors: ['violet kite'],
    ...options,
  });
const reopen = (ref: unknown, options: object = {}) =>
  getRecallHandler().handle({ ...base(), ref, ...options });
const observe = async (scopeId: string, relative: string, text: string) => {
  const filePath = join(dataDir, 'input', scopeId, relative);
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, text);
  const handler = getObserveHandler();
  await handler.handle({ op: 'init', dataDir, scopeId, filePath });
  await handler.handle({ op: 'observe', dataDir, scopeId });
  return filePath;
};
const chat = (body: unknown[], scopeId = 'a') =>
  observe(scopeId, 'conversations-000.json', JSON.stringify(body));
const cursor = (messages: string[], scope = 'a', id = 'session') =>
  observe(
    scope,
    'agent-transcripts/' + id + '/' + id + '.jsonl',
    messages
      .map(
        (content, i) =>
          JSON.stringify({
            role: i % 2 ? 'assistant' : 'user',
            message: { content },
          }) + '\n',
      )
      .join(''),
  );
const turns = [
  'Decision: violet kite in bay 1',
  'Suggestion: violet kite in bay 3',
  'Correction: violet kite in bay 2',
];
const decision = conversation('c', [{ id: 'd', role: 'user', text: turns[0] }]);
const snapshot = () =>
  readdirSync(dataDir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => [f.name, readFileSync(join(f.parentPath, f.name), 'utf8')]);

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'recall-test-'));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

it('ranks across projects, preserves roles, clocks and contradictory expressions, and reopens every hit', async () => {
  await chat([
    decision,
    conversation('second', [
      {
        id: 'idea',
        role: 'assistant',
        text: 'Hypothesis: violet kite lost.',
        time: '2024-01-10T00:00:00Z',
      },
      {
        id: 'q',
        role: 'user',
        text: 'Open question: violet kite budget?',
        parent: 'idea',
        time: '2024-01-20T00:00:00Z',
      },
    ]),
  ]);
  await cursor(
    [
      '<timestamp>2027</timestamp><user_query>' + turns[2] + '</user_query>',
      turns[1],
    ],
    'b',
  );
  await cursor(['unrequested violet kite'], 'other');
  const before = snapshot();
  const result = await recall({ scopes: ['a', 'b'] });
  expect(result.status).toBe('ok');
  expect(result.evidence).toHaveLength(5);
  expect(result.evidence[0]).toMatchObject({
    source: 'cursor',
    role: 'user',
    marker: 'correction',
    eventTime: null,
    eventTimeStatus: 'unknown',
    excerpt: turns[2],
  });
  expect(result.evidence).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        marker: 'decision',
        role: 'user',
        excerpt: turns[0],
      }),
      expect.objectContaining({
        marker: 'suggestion',
        role: 'assistant',
        excerpt: turns[1],
      }),
      expect.objectContaining({ marker: 'hypothesis', role: 'assistant' }),
      expect.objectContaining({
        marker: 'open question',
        eventTime: '2024-01-20T00:00:00.000Z',
      }),
    ]),
  );
  expect(JSON.stringify(result)).not.toMatch(
    /unrequested|<timestamp>|agent-transcripts|\.jsonl/,
  );
  for (const item of result.evidence) {
    const page = await reopen(item.ref, { scopes: [item.ref.scopeId] });
    expect(page.evidence).toEqual([
      { ...item, reason: 'reopen', matchedIndexes: [] },
    ]);
  }
  expect(snapshot()).toEqual(before);
});

it('distinguishes quoted headings from labels without promoting assistant decisions', async () => {
  await cursor([
    'I quote "Decision: violet kite"',
    'Decision: violet kite',
    'Open question: violet kite?',
  ]);
  expect(
    (await recall({ markers: ['decision'] })).evidence.map((e) => e.role),
  ).toEqual(['assistant']);
  expect(
    (await recall({ markers: ['open question'] })).evidence.map(
      (e) => e.ref.nodeId,
    ),
  ).toEqual(['L3:B0']);
  expect(
    (await recall()).evidence.find((e) => e.ref.nodeId === 'L1:B0')?.marker,
  ).toBeNull();
});

it('recovers separated words, resists repetition, and keeps explicit selectors literal', async () => {
  await cursor([
    'kitten',
    'violet '.repeat(80),
    'Kite — painted violet',
    'violet kite',
    'VIOLET .*',
  ]);
  const result = await getRecallHandler().handle({
    ...base(),
    query: 'violet kite',
  });
  expect(result.terms).toEqual(['violet', 'kite']);
  expect(result.evidence.map((e) => e.ref.nodeId)).toEqual([
    'L4:B0',
    'L3:B0',
    'L5:B0',
    'L2:B0',
  ]);
  expect(
    (await recall({ selectors: ['.*'] })).evidence.map((e) => e.excerpt),
  ).toEqual(['VIOLET .*']);
  expect((await recall({ selectors: ['purple wings'] })).limitations).toContain(
    'no-match',
  );
});

it('surfaces an adjacent correction even when its anchor was seen and unchanged in an appended snapshot', async () => {
  await cursor([turns[0]]);
  const first = (await recall()).evidence[0];
  const seen = [first.eventId];
  await cursor([turns[0], 'Correction: bay 7']);
  const delta = await recall({ seen, neighbors: true });
  expect(delta.coverage).toMatchObject({ seenCount: 1, candidateCount: 2 });
  expect(delta.evidence).toEqual([
    expect.objectContaining({
      reason: 'neighbor',
      marker: 'correction',
      relatedTo: first.eventId,
      role: 'assistant',
    }),
  ]);
  expect(
    (
      await recall({
        seen: [...seen, delta.evidence[0].eventId],
        neighbors: true,
      })
    ).evidence,
  ).toEqual([]);
  await cursor([turns[2]]);
  expect((await recall({ seen })).evidence.map((e) => e.excerpt)).toEqual([
    turns[2],
  ]);
  expect((await reopen(first.ref)).evidence[0].excerpt).toBe(turns[0]);
});

it('keeps equal bytes in different sessions distinct and refuses forged coordinates', async () => {
  await cursor(turns);
  await cursor(turns, 'b', 'different');
  const result = await recall({ scopes: ['a', 'b'] });
  expect(new Set(result.evidence.map((e) => e.eventId)).size).toBe(6);
  const ref = result.evidence.find((e) => e.ref.scopeId === 'a')!.ref;
  for (const change of [
    { nodeId: 'L9:B0' },
    { contentHash: '0'.repeat(64) },
    { conversationId: 'different' },
    { observationId: 'x' },
  ]) {
    expect(await reopen({ ...ref, ...change })).toMatchObject({
      status: 'not-found',
      evidence: [],
    });
  }
  expect((await reopen(ref, { scopes: ['b'] })).status).toBe('invalid');
});

it('uses the exact parent, never a guessed child at a fork or a neighboring conversation', async () => {
  await chat([
    conversation('fork', [
      { id: 'a', role: 'user', text: 'parent' },
      { id: 'b', role: 'assistant', text: turns[1], parent: 'a' },
      { id: 'c', role: 'user', text: 'one', parent: 'b' },
      { id: 'd', role: 'user', text: 'two', parent: 'b' },
    ]),
    conversation('different', [{ id: 'a', role: 'user', text: 'other' }]),
  ]);
  expect(
    (await recall({ neighbors: true })).evidence.map((e) => e.excerpt),
  ).toEqual([turns[1], 'parent']);
});

it('drains only emitted IDs under byte and item pressure and pages through extracted text', async () => {
  const text = 'α'.repeat(300) + 'violet kite 🪁' + 'β'.repeat(450);
  await cursor([text, text, text]);
  const budgets = { maxPacketBytes: 1500, maxExcerptChars: 55 };
  const first = await recall({ budgets });
  expect(first.status).toBe('partial');
  expect(first.coverage).toMatchObject({ scanComplete: true, omittedCount: 2 });
  expect(Buffer.byteLength(JSON.stringify(first)) + 1).toBeLessThanOrEqual(
    1500,
  );
  const item = first.evidence[0];
  expect(item.excerpt).toContain('violet kite');
  const rest = await recall({
    seen: [item.eventId],
    budgets: { maxEvidenceItems: 2 },
  });
  expect(rest.evidence).toHaveLength(2);
  expect(rest.evidence.map((e) => e.eventId)).not.toContain(item.eventId);
  let rebuilt = '';
  for (let i = 0; i < 20; i++) {
    const page = (await reopen(item.ref, { budgets, offset: rebuilt.length }))
      .evidence[0];
    rebuilt += page.excerpt;
    expect(page.end).toBe(rebuilt.length);
    if (!page.hasMore) break;
  }
  expect(rebuilt).toBe(text);
  expect((await recall({ budgets: { maxPacketBytes: 180 } })).evidence).toEqual(
    [],
  );
});

it('rechecks receipt loss between scan and delivery', async () => {
  await cursor(turns);
  const container = new Container();
  container.bind(T.SourceVaultRepository).to(SourceVaultRepository);
  container.bind(T.ObserveConfigRepository).to(ObserveConfigRepository);
  container
    .bind(T.ObservationReceiptRepository)
    .to(ObservationReceiptRepository)
    .inSingletonScope();
  container.bind(T.RecallService).to(RecallService);
  const repo = container.get<ObservationReceiptRepository>(
    T.ObservationReceiptRepository,
  );
  const read = repo.listResolvedNoFollow.bind(repo);
  jest
    .spyOn(repo, 'listResolvedNoFollow')
    .mockImplementationOnce(async (...args) => {
      const inventory = await read(...args);
      await repo.deleteByScope(dataDir, 'a');
      return inventory;
    });
  container.bind(T.RecallCodexReader).toConstantValue({ handle: jest.fn() });
  container.bind(T.RecallHandler).to(RecallHandler);
  const result = await container
    .get<RecallHandler>(T.RecallHandler)
    .handle({ ...base(), query: 'violet' });
  expect(result).toMatchObject({ status: 'stale-scope', evidence: [] });
  expect(JSON.stringify(result)).not.toContain('violet');
});

it('does not open symlinks, corrupt content or ambiguous conversations', async () => {
  await chat([decision, decision]);
  expect((await recall()).limitations).toContain('ambiguous-conversation');
  const path = await cursor(turns, 'b');
  const scopes = ['b'];
  const { ref } = (await recall({ scopes })).evidence[0];
  const object = join(
    dataDir,
    'vault',
    'objects',
    'sha256',
    ref.contentHash.slice(0, 2),
    ref.contentHash,
  );
  writeFileSync(object, 'bad');
  expect(await reopen(ref, { scopes })).toMatchObject({
    status: 'partial',
    evidence: [],
    limitations: expect.arrayContaining(['hash-mismatch']),
  });
  rmSync(object);
  symlinkSync(path, object);
  expect((await recall({ scopes })).limitations).toContain('symlink');
});

it.each([
  { schemaVersion: 'recall/2' },
  { dataDir: '' },
  { scopes: [] },
  { query: 'kite' },
  { budgets: { maxEvidenceItems: 13 } },
  { budgets: { maxToken: 3 } },
  { markers: ['belief'] },
  { seen: ['plaintext'] },
  { neighbors: 'false' },
  { offset: 1 },
  { scope: 'other' },
])('rejects ambiguous requests before reads %j', async (input) => {
  expect(await recall(input)).toMatchObject({
    status: 'invalid',
    evidence: [],
  });
});

it('enforces bounded scan and CLI exit contracts, STOP, and scope revocation', async () => {
  await cursor(turns);
  const cli = (raw: unknown, code: number): RecallResult => {
    const run = spawnSync(
      process.execPath,
      [join(__dirname, '../../dist/bin/cli.js'), 'recall', '--request', '-'],
      {
        input: JSON.stringify(raw),
        encoding: 'utf8',
        env: { HOME: dataDir },
        cwd: dataDir,
      },
    );
    expect(run.stderr).toBe('');
    expect(run.status).toBe(code);
    return JSON.parse(run.stdout);
  };
  const request = { ...base(), selectors: ['violet kite'] };
  const partial = cli({ ...request, budgets: { maxCandidates: 1 } }, 2);
  expect(partial.coverage?.scanComplete).toBe(false);
  expect(partial.limitations).toContain('candidate-cap');
  const ref = partial.evidence[0].ref;
  await getObserveHandler().handle({ op: 'stop', dataDir, scopeId: 'a' });
  expect(cli({ ...base(), ref }, 0).evidence[0].ref).toEqual(ref);
  await getObserveHandler().handle({
    op: 'forget-scope',
    dataDir,
    scopeId: 'a',
  });
  const result = cli({ ...base(), ref }, 1);
  expect(result).toMatchObject({ status: 'withheld', evidence: [] });
  expect(JSON.stringify(result)).not.toContain(ref.contentHash);
  expect(cli({ ...request, scopes: ['missing'] }, 1).status).toBe('not-found');
  expect(cli({ ...request, dataDir: undefined }, 1).status).toBe('invalid');
});

it('fails closed without a Codex provider and integrates the v1 reader when present', async () => {
  const dir = realpathSync(dataDir);
  const session = 'aaaaaaaa-bbbb-4ccc-8ddd-aaaaaaaaaaaa';
  const id = 'codex-v1-' + session;
  const filePath = join(
    dir,
    'rollout-2026-01-01T00-00-00-' + session + '.jsonl',
  );
  const row = (type: string, payload: object) =>
    JSON.stringify({
      type,
      payload,
      timestamp: '2026-01-01T01:02:03.125-06:00',
    }) + '\n';
  writeFileSync(
    filePath,
    row('session_meta', { id: session, source: 'cli' }) +
      row('response_item', {
        type: 'message',
        role: 'user',
        content: 'violet kite injection',
      }) +
      row('event_msg', { type: 'agent_message', message: turns[1] }),
  );
  await chat([decision]);
  await getObserveHandler().handle({
    op: 'init',
    dataDir: dir,
    scopeId: id,
    filePath,
  });
  const options = { dataDir: dir, scopes: ['a', id] };
  const provider = buildContainer();
  if (!('CodexService' in T)) {
    expect(await recall(options)).toMatchObject({
      status: 'withheld',
      evidence: [],
      limitations: ['codex-unavailable'],
    });
    return;
  }
  const codex = provider.get<{
    handle(input: unknown): Promise<{ status: string }>;
  }>(T.RecallCodexReader);
  const capture = () =>
    codex.handle({ version: 1, dataDir: dir, scopeId: id, op: 'capture' });
  expect((await capture()).status).toBe('stored');
  const first = await recall(options);
  expect(first.evidence.map((e) => e.excerpt)).toEqual([turns[0], turns[1]]);
  appendFileSync(
    filePath,
    row('compacted', {}) +
      row('event_msg', { type: 'user_message', message: turns[2] }),
  );
  expect((await capture()).status).toBe('stored');
  const delta = await recall({
    ...options,
    seen: first.evidence.map((e) => e.eventId),
  });
  expect(delta.evidence).toHaveLength(1);
  expect(delta.evidence[0]).toMatchObject({
    role: 'user',
    source: 'codex',
    marker: 'correction',
    eventTime: '2026-01-01T01:02:03.125-06:00',
    excerpt: turns[2],
  });
  const ref = delta.evidence[0].ref;
  expect((await reopen(ref, options)).evidence[0].excerpt).toBe(turns[2]);
  await getObserveHandler().handle({
    op: 'forget-scope',
    dataDir: dir,
    scopeId: id,
  });
  expect(await reopen(ref, options)).toMatchObject({
    status: 'withheld',
    evidence: [],
  });
});

it('dispatches only versioned reads and rejects mismatched or missing provider evidence', async () => {
  const session = 'aaaaaaaa-bbbb-4ccc-8ddd-aaaaaaaaaaaa';
  const id = 'codex-v1-' + session;
  const data = realpathSync(dataDir);
  const filePath = join(
    data,
    'rollout-2026-01-01T00-00-00-' + session + '.jsonl',
  );
  writeFileSync(filePath, 'raw bytes must never become a message');
  await getObserveHandler().handle({
    op: 'init',
    dataDir: data,
    scopeId: id,
    filePath,
  });
  const provider = buildContainer();
  const receipt = {
    observationId: 'test',
    scopeId: id,
    contentHash: '4'.repeat(64),
    sourceKind: 'file' as const,
    sourcePath: filePath,
    bytes: 100,
    clockClass: 'meta' as const,
    duplicate: false,
    capturedAt: '2025-02-05T01:00:00Z',
  };
  await provider
    .get<ObservationReceiptRepository>(T.ObservationReceiptRepository)
    .append(data, receipt);
  const hit = {
    scopeId: id,
    sessionId: session,
    role: 'user',
    text: turns[0],
    sequence: 1,
    line: 2,
    block: 0,
    contentHash: receipt.contentHash,
    observationId: 'test',
    eventTime: null,
    eventTimeStatus: 'unknown',
  };
  const response = {
    version: 1,
    status: 'ok',
    hits: [hit],
    scanComplete: true,
    truncated: false,
  };
  const handle = jest.fn().mockResolvedValue(response);
  provider.rebindSync(T.RecallCodexReader).toConstantValue({ handle });
  const handler = provider.get<RecallHandler>(T.RecallHandler);
  const request = { ...base(), dataDir: data, scopes: [id] };
  const search = () =>
    handler.handle({ ...request, selectors: ['violet kite'] });
  const [item] = (await search()).evidence;
  expect(item).toMatchObject({
    source: 'codex',
    excerpt: turns[0],
    ref: { nodeId: 'S1:L2:B0' },
  });
  expect(
    (await handler.handle({ ...request, ref: item.ref })).evidence[0].eventId,
  ).toBe(item.eventId);
  expect(handle.mock.calls.map(([arg]) => arg.op)).toEqual(['scan', 'resolve']);
  handle.mockResolvedValueOnce({
    ...response,
    hits: [{ ...hit, observationId: 'wrong' }],
  });
  expect(await search()).toMatchObject({ status: 'withheld', evidence: [] });
  handle.mockRejectedValueOnce(Error('sensitive details'));
  expect(await search()).toMatchObject({
    status: 'withheld',
    evidence: [],
    limitations: ['codex-unavailable'],
  });
});

it('charges a long Codex rollout once for eight alternatives and reopens a late correction', async () => {
  const session = 'aaaaaaaa-bbbb-4ccc-8ddd-aaaaaaaaaaaa';
  const id = 'codex-v1-' + session;
  const data = realpathSync(dataDir);
  const filePath = join(
    data,
    'rollout-2026-01-01T00-00-00-' + session + '.jsonl',
  );
  writeFileSync(filePath, 'synthetic');
  await getObserveHandler().handle({
    op: 'init',
    dataDir: data,
    scopeId: id,
    filePath,
  });
  const provider = buildContainer();
  const inventory = provider.get<ObservationReceiptRepository>(
    T.ObservationReceiptRepository,
  );
  const handle = jest.fn();
  provider.rebindSync(T.RecallCodexReader).toConstantValue({ handle });
  const handler = provider.get<RecallHandler>(T.RecallHandler);
  const selectors = [
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'lantern',
  ];
  for (let count = 1; count <= 257; count++) {
    const receipt = {
      observationId: 'r' + count,
      scopeId: id,
      contentHash: '4'.repeat(64),
      sourceKind: 'file' as const,
      sourcePath: filePath,
      bytes: 100,
      clockClass: 'meta' as const,
      duplicate: false,
      capturedAt: '2025-02-05T01:00:00Z',
    };
    await inventory.append(data, receipt);
    if (![32, 33, 256, 257].includes(count)) continue;
    const hit = {
      scopeId: id,
      sessionId: session,
      role: 'user',
      text: 'Correction: lantern EAST',
      sequence: count,
      line: count + 1,
      block: 0,
      contentHash: receipt.contentHash,
      observationId: receipt.observationId,
      eventTime: null,
      eventTimeStatus: 'unknown',
    };
    handle
      .mockReset()
      .mockResolvedValue({
        version: 1,
        status: 'ok',
        hits: [hit],
        scanComplete: true,
        truncated: false,
      });
    const request = { ...base(), dataDir: data, scopes: [id] };
    const result = await handler.handle({
      ...request,
      selectors,
      budgets: { maxShards: 1, maxScanBytes: count * 100 },
    });
    expect(result.status).toBe('ok');
    expect(result.evidence[0].excerpt).toBe(hit.text);
    expect(result.coverage).toMatchObject({
      scannedObjects: 1,
      scannedBytes: count * 100,
    });
    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle.mock.calls[0][0]).toMatchObject({
      op: 'scan',
      terms: selectors,
      expectedBytes: count * 100,
    });
    expect(handle.mock.calls[0][0].receiptIds).toHaveLength(count);
    expect(
      (await handler.handle({ ...request, ref: result.evidence[0].ref }))
        .evidence[0].excerpt,
    ).toBe(hit.text);
    expect(
      await handler.handle({
        ...request,
        selectors,
        budgets: { maxScanBytes: count * 100 - 1 },
      }),
    ).toMatchObject({ status: 'partial', evidence: [] });
    expect(handle).toHaveBeenCalledTimes(2);
  }
}, 20000);
