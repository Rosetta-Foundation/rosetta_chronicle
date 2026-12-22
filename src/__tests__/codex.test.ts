import 'reflect-metadata';
import {
  appendFileSync,
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { getCodexHandler, getObserveHandler, buildContainer } from '../index';
import { CHRONICLE_TOKENS as T } from '../tokens';
import { IObserveConfigRepository } from '../repositories/observe-config.repository';
import { ICodexHandler } from '../codex.handler';
import {
  CodexMessageV1,
  CodexReceiptV1,
  CodexRequestV1,
  CodexResultV1,
} from '../types';
import { digest } from '../utils/codex.utils';

const id = '00000000-0000-4000-b000-000000000001';
const other = '00000000-0000-4000-b000-000000000002';
const time = '2026-12-01T12:34:56.000120-05:00';
const line = (type: string, payload: unknown, timestamp?: unknown) =>
  JSON.stringify({ type, payload, timestamp }) + '\r\n';
const header = (session = id, extra = {}) =>
  line('session_meta', { id: session, source: 'cli', ...extra });
const message = (
  message: string,
  type = 'user_message',
  clock: unknown = time,
) => line('event_msg', { type, message }, clock);
const cli = join(__dirname, '../../dist/bin/cli.js');
let dataDir: string;
const path = (uid = id) =>
  join(dataDir, 'rollout-2026-11-01T00-00-00-' + uid + '.jsonl');
const base = (uid = id) =>
  ({ version: 1, dataDir, scopeId: 'codex-v1-' + uid }) as const;
const capture = (uid = id) =>
  getCodexHandler().handle({ ...base(uid), op: 'capture' });
const search = (query = 'lamp', uid = id) =>
  getCodexHandler().handle({ ...base(uid), op: 'search', query });
const resolve = (ref: CodexMessageV1) =>
  getCodexHandler().handle({ ...base(), op: 'resolve', ref });
function success(r: CodexResultV1) {
  if (r.status !== 'ok') throw Error(r.status);
  return r;
}
const observe = (op: 'stop' | 'resume' | 'forget-scope', uid = id) =>
  getObserveHandler().handle({ op, dataDir, scopeId: base(uid).scopeId });
async function enroll(raw: string, uid = id) {
  writeFileSync(path(uid), raw);
  await getObserveHandler().handle({
    op: 'init',
    dataDir,
    scopeId: base(uid).scopeId,
    filePath: path(uid),
  });
}
const receipts = () =>
  readdirSync(join(dataDir, 'receipts'))
    .map(
      (f) =>
        JSON.parse(
          readFileSync(join(dataDir, 'receipts', f), 'utf8'),
        ) as CodexReceiptV1,
    )
    .sort((a, b) => a.codex.sequence - b.codex.sequence);
const object = (hash: string) =>
  join(dataDir, 'vault', 'objects', 'sha256', hash.slice(0, 2), hash);
const run = (request: unknown) =>
  spawnSync(process.execPath, [cli, 'codex', '--request', '-'], {
    input: JSON.stringify(request),
    encoding: 'utf8',
    env: { CHRONICLE_DATA_DIR: dataDir },
  });
beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'archivist-')));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

it('captures complete lines only, preserves every byte and resumes across a partial UTF-8 character', async () => {
  const first = header() + message('  Lamp\n  ');
  const tail = Buffer.from(message('lamp 🪔', 'agent_message', null));
  const at = tail.indexOf('🪔') + 2;
  await enroll(first);
  appendFileSync(path(), tail.subarray(0, at));
  expect(await capture()).toMatchObject({
    status: 'stored',
    partialFinalLine: true,
    bytesAdded: Buffer.byteLength(first),
  });
  expect(await capture()).toMatchObject({ status: 'unchanged', bytesAdded: 0 });
  appendFileSync(path(), tail.subarray(at));
  expect(await capture()).toMatchObject({
    status: 'stored',
    bytesAdded: tail.length,
    partialFinalLine: false,
  });
  expect(
    Buffer.concat(receipts().map((r) => readFileSync(object(r.contentHash)))),
  ).toEqual(readFileSync(path()));
  const { hits } = success(await search());
  expect(hits).toHaveLength(2);
  expect(hits[0]).toMatchObject({
    role: 'user',
    text: '  Lamp\n  ',
    eventTime: time,
    eventTimeStatus: 'dated',
    sessionId: id,
    line: 2,
    block: 0,
    sequence: 1,
    byteStart: header().length,
    byteEnd: first.length,
  });
  expect(hits[1]).toMatchObject({
    role: 'assistant',
    text: 'lamp 🪔',
    eventTime: null,
    eventTimeStatus: 'unknown',
    line: 3,
    sequence: 2,
    contentHash: digest(tail),
    lineHash: digest(tail),
  });
  unlinkSync(path());
  expect(success(await resolve(hits[0])).hits).toEqual([hits[0]]);
  expect(
    await resolve({ ...hits[0], contentHash: hits[1].contentHash }),
  ).toMatchObject({ status: 'not-found' });
});

it('keeps distinct repeats, excludes mirrors, tool and compaction text and keeps earlier coordinates across rewrites', async () => {
  const same = message('lamp');
  const echo = line('response_item', {
    type: 'message',
    role: 'user',
    content: [{ type: 'input_text', text: 'lamp' }],
  });
  const compact = line('compacted', {
    message: 'lost lamp',
    replacement_history: [{ text: 'lamp' }],
  });
  await enroll(
    header() +
      echo +
      same +
      same +
      compact +
      line('event_msg', { type: 'exec_command_end', message: 'lamp' }),
  );
  await capture();
  const before = success(await search());
  expect(before.hits.map((h) => h.line)).toEqual([3, 4]);
  expect(before.compactions).toBe(1);
  writeFileSync(
    path(),
    header() + same + message('lamp correction', 'agent_message', 'bad'),
  );
  expect(await capture()).toMatchObject({ status: 'stored' });
  const page = success(
    await getCodexHandler().handle({
      ...base(),
      op: 'search',
      query: 'lamp',
      limit: 2,
    }),
  );
  expect(page.truncated).toBe(true);
  const next = success(
    await getCodexHandler().handle({
      ...base(),
      op: 'search',
      query: 'lamp',
      after: page.hits[1],
    }),
  );
  expect(next.hits).toHaveLength(1);
  expect(next.hits[0]).toMatchObject({
    generation: 2,
    line: 3,
    text: 'lamp correction',
    eventTimeStatus: 'invalid',
  });
  expect(success(await resolve(before.hits[1])).hits).toEqual([before.hits[1]]);
  writeFileSync(path(), header());
  await capture();
  expect(success(await search()).hits).toHaveLength(3);
});

it('reports malformed lines, handles paginated content and preserves original block indices', async () => {
  const item = (type: string, content: unknown[]) =>
    line('event_msg', {
      type: 'item_completed',
      thread_id: id,
      item: { type, content },
    });
  await enroll(
    header(id, { history_mode: 'paginated', source: 'vscode' }) +
      'bad\n' +
      item('UserMessage', [{ type: 'image' }, { type: 'text', text: 'lamp' }]) +
      item('AgentMessage', [{ type: 'Text', text: 'lamp' }]) +
      message('lamp mirror'),
  );
  await capture();
  const r = success(await search());
  expect(r.scanComplete).toBe(false);
  expect(r.malformedLines).toBe(1);
  expect(r.hits.map((h) => [h.role, h.line, h.block])).toEqual([
    ['user', 3, 1],
    ['assistant', 4, 0],
  ]);
});

it('serializes simultaneous processes and isolates simultaneous sessions, even for identical suffixes', async () => {
  await enroll(header());
  await enroll(header(other), other);
  const launch = (uid: string) =>
    new Promise<string>((res, rej) => {
      const child = spawn(process.execPath, [cli, 'codex', '--request', '-']);
      let text = '';
      child.stdout.on('data', (b) => {
        text += b;
      });
      child.on('error', rej);
      child.on('close', (code) => {
        if (code) rej(Error(text));
        else res(JSON.parse(text).status);
      });
      child.stdin.end(JSON.stringify({ ...base(uid), op: 'capture' }));
    });
  expect(
    (await Promise.all([launch(id), launch(other), launch(id)])).sort(),
  ).toEqual(['stored', 'stored', 'unchanged']);
  for (const uid of [id, other]) appendFileSync(path(uid), message('lamp'));
  await Promise.all([launch(id), launch(other)]);
  expect(receipts()).toHaveLength(4);
  await observe('forget-scope');
  expect(await search()).toMatchObject({ status: 'withheld' });
  expect(success(await search('lamp', other)).hits[0].sessionId).toBe(other);
  expect(existsSync(object(digest(message('lamp'))))).toBe(true);
  expect(await capture()).toMatchObject({ status: 'withheld' });
  await expect(enroll(header())).rejects.toThrow();
});

it('withholds generic observe, respects global and scoped STOP, removes unshared copies on forget', async () => {
  await enroll(header() + message('lamp'));
  await getObserveHandler().handle({ op: 'watch-once', dataDir });
  expect(existsSync(join(dataDir, 'vault'))).toBe(false);
  await getObserveHandler().handle({ op: 'stop', dataDir });
  expect(await capture()).toMatchObject({ status: 'stopped' });
  await getObserveHandler().handle({ op: 'resume', dataDir });
  await capture();
  await observe('stop');
  appendFileSync(path(), message('lamp'));
  expect(await capture()).toMatchObject({ status: 'stopped' });
  const h = success(await search()).hits[0];
  expect(await resolve(h)).toMatchObject({ status: 'ok' });
  await observe('resume');
  await capture();
  await observe('forget-scope');
  expect(existsSync(object(h.contentHash))).toBe(false);
  expect(receipts()).toEqual([]);
  expect(await resolve(h)).toEqual({ version: 1, status: 'withheld' });
});

it('recovers a staged transaction after a crash, retries short writes and never advances twice', async () => {
  await enroll(header() + message('lamp'));
  await capture();
  const [r] = receipts();
  const dest = object(r.contentHash);
  const pending = join(dataDir, '.' + base().scopeId);
  const receiptPath = join(dataDir, 'receipts', r.observationId + '.json');
  const simulate = (partial: boolean) => {
    writeFileSync(pending + '.pending', JSON.stringify(r));
    writeFileSync(
      pending + '.part',
      readFileSync(dest).subarray(0, partial ? 20 : r.bytes),
    );
    unlinkSync(receiptPath);
    unlinkSync(dest);
  };
  simulate(false);
  expect(await capture()).toMatchObject({
    status: 'unchanged',
    recovered: true,
  });
  expect(receipts()).toEqual([r]);
  simulate(true);
  expect(await capture()).toMatchObject({ status: 'stored', recovered: false });
  expect(receipts()).toHaveLength(1);
  expect(success(await search()).hits).toHaveLength(1);
});

it('refuses symlinks, hard links, mismatched, mixed and delegated sessions without leaks', async () => {
  await enroll(header(other) + message('private'));
  const safe = { version: 1, status: 'unavailable' };
  expect(await capture()).toEqual(safe);
  writeFileSync(path(), header(id, { source: { subagent: {} } }));
  expect(await capture()).toEqual(safe);
  writeFileSync(path(), header() + header(other));
  expect(await capture()).toMatchObject({ status: 'withheld' });
  unlinkSync(path());
  writeFileSync(path(other), header() + message('private'));
  symlinkSync(path(other), path());
  expect(await capture()).toEqual(safe);
  unlinkSync(path());
  linkSync(path(other), path());
  expect(await capture()).toEqual(safe);
  expect(existsSync(join(dataDir, 'receipts'))).toBe(false);
});

it('checks vault integrity, receipt continuity and eligibility again before returning any hit', async () => {
  await enroll(header() + message('lamp'));
  await capture();
  const c = buildContainer();
  const config = c.get<IObserveConfigRepository>(T.ObserveConfigRepository);
  const original = config.readResolved.bind(config);
  jest
    .spyOn(config, 'readResolved')
    .mockImplementationOnce(original)
    .mockResolvedValue({ ok: false, reason: 'missing' });
  c.rebindSync(T.ObserveConfigRepository).toConstantValue(config);
  expect(
    await c
      .get<ICodexHandler>(T.CodexHandler)
      .handle({ ...base(), op: 'search', query: 'lamp' }),
  ).toEqual({ version: 1, status: 'withheld' });
  const [r] = receipts();
  writeFileSync(object(r.contentHash), 'spoof lamp');
  expect(await search()).toEqual({ version: 1, status: 'unavailable' });
  writeFileSync(object(r.contentHash), readFileSync(path()));
  r.codex.offset = 1;
  writeFileSync(
    join(dataDir, 'receipts', r.observationId + '.json'),
    JSON.stringify(r),
  );
  expect(await search()).toEqual({ version: 1, status: 'unavailable' });
});

it('requires explicit version, store and scope and never logs bodies or paths during capture', async () => {
  await enroll(header() + message('secret lamp'));
  const req: CodexRequestV1 = { ...base(), op: 'capture' };
  for (const bad of [
    { ...req, version: 2 },
    { ...req, dataDir: undefined },
    { ...req, scopeId: '' },
    { ...req, dryRun: true },
  ]) {
    const result = run(bad);
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout)).toEqual({
      version: 1,
      status: 'invalid',
    });
  }
  const out = run(req);
  expect(out.status).toBe(0);
  expect(out.stdout + out.stderr).not.toMatch(/secret|lamp|rollout|codex-v1-/);
  expect(JSON.parse(run(req).stdout).status).toBe('unchanged');
  expect(
    JSON.parse(run({ ...base(), op: 'search', query: 'lamp' }).stdout).hits[0]
      .text,
  ).toBe('secret lamp');
});

it('reads restored evidence after an offline backup, without reviving a source locator', async () => {
  const dir = dataDir;
  dataDir = join(dir, 'store');
  try {
    await getObserveHandler().handle({
      op: 'init',
      dataDir,
      scopeId: 'other',
      filePath: dir,
    });
    await enroll(header() + message('lamp'));
    await capture();
    appendFileSync(path(), header() + message('lamp again'));
    await capture();
    const expected = success(await search()).hits;
    expect(expected).toHaveLength(2);
    const backup = join(dir, 'backup');
    const restored = join(dir, 'restored');
    const exec = (args: string[]) =>
      spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    expect(
      exec([
        'backup',
        '--data-dir',
        dataDir,
        '--scope',
        base().scopeId,
        '--output',
        backup,
      ]).status,
    ).toBe(0);
    expect(
      exec(['restore', '--backup', backup, '--data-dir', restored]).status,
    ).toBe(0);
    dataDir = restored;
    expect(success(await search()).hits).toEqual(expected);
    expect(await capture()).toEqual({ version: 1, status: 'withheld' });
  } finally {
    dataDir = dir;
  }
});

it('a scoped watch polls without another command, and exits at STOP', async () => {
  await enroll(header() + message('lamp'));
  const child = spawn(process.execPath, [cli, 'codex-watch', '--request', '-']);
  child.stdin.end(JSON.stringify({ ...base(), op: 'capture' }));
  const closed = new Promise((resolve) => child.on('close', resolve));
  try {
    const records: string[] = [];
    for await (const output of child.stdout) {
      const result = JSON.parse(output.toString());
      records.push(result.status);
      if (records.length === 1) appendFileSync(path(), message('lamp again'));
      if (records.length === 2) await observe('stop');
      if (records.length === 3) break;
    }
    expect(await closed).toBe(0);
    expect(records).toEqual(['stored', 'stored', 'stopped']);
    expect(success(await search()).hits).toHaveLength(2);
  } finally {
    child.kill();
  }
}, 20000);

it('defers an unstable sample without advancing the cursor and reports mirror-only coverage', async () => {
  await enroll(
    header() +
      line('response_item', { type: 'message', role: 'user', content: 'lamp' }),
  );
  const c = buildContainer();
  const source = c.get<{ sample: (path: string) => Buffer | null }>(
    T.CodexRolloutRepository,
  );
  jest.spyOn(source, 'sample').mockReturnValueOnce(null);
  c.rebindSync(T.CodexRolloutRepository).toConstantValue(source);
  expect(
    await c
      .get<ICodexHandler>(T.CodexHandler)
      .handle({ ...base(), op: 'capture' }),
  ).toEqual({ version: 1, status: 'unstable' });
  expect(existsSync(join(dataDir, 'receipts'))).toBe(false);
  await capture();
  expect(success(await search())).toMatchObject({
    hits: [],
    scanComplete: false,
  });
});

it('rejects a malformed inventory or an ambiguous allowlist even for previously captured evidence', async () => {
  await enroll(header() + message('lamp'));
  await capture();
  const config = join(dataDir, 'config.json');
  const raw = readFileSync(config, 'utf8');
  const parsed = JSON.parse(raw);
  parsed.scopes.push({ ...parsed.scopes[0], forgotten: true });
  writeFileSync(config, JSON.stringify(parsed));
  expect(await search()).toMatchObject({ status: 'withheld' });
  writeFileSync(config, raw);
  writeFileSync(join(dataDir, 'receipts', 'bad.json'), '{');
  expect(await search()).toMatchObject({ status: 'unavailable' });
});

it('scans alternatives once against a bounded receipt snapshot and keeps late corrections', async () => {
  const raw =
    header() +
    message('early lamp') +
    message('plain') +
    message('second lamp [1]') +
    message('Correction: [1] east');
  await enroll(raw);
  await capture();
  const request = {
    ...base(),
    op: 'scan' as const,
    terms: ['lamp', '[1]'],
    receiptIds: receipts().map((r) => r.observationId),
    expectedBytes: Buffer.byteLength(raw),
    limit: 2,
  };
  const reader = getCodexHandler();
  const result = success(await reader.handle(request));
  expect(result.hits.map((h) => h.text)).toEqual([
    'second lamp [1]',
    'Correction: [1] east',
  ]);
  expect(result).toMatchObject({ truncated: true, scanComplete: false });
  expect(
    success(await reader.handle({ ...request, limit: 3 })).hits,
  ).toHaveLength(3);
  expect((await reader.handle({ ...request, terms: [] })).status).toBe(
    'invalid',
  );
  expect((await reader.handle({ ...request, expectedBytes: 1 })).status).toBe(
    'withheld',
  );
  expect(run(request).status).toBe(2);
  appendFileSync(path(), message('new append'));
  await capture();
  expect((await reader.handle(request)).status).toBe('withheld');
});
