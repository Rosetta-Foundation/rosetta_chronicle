import {
  mkdtempSync,
  realpathSync,
  writeFileSync,
  rmSync,
  appendFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { getObserveHandler, getPersonalHandler } from '../index';

const ids = [randomUUID(), randomUUID()];
const scopes = ids.map((s) => 'codex-v1-' + s);
let dataDir: string;
const file = (id: string) =>
  join(dataDir, 'rollout-2026-01-01T00-00-00-' + id + '.jsonl');
const request = (op: string, extra = {}) =>
  getPersonalHandler().handle({ version: 1, dataDir, scopes, op, ...extra });
beforeEach(async () => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'personal-')));
  for (const [i, id] of ids.entries()) {
    const header = {
      type: 'session_meta',
      payload: { id, source: 'cli', cwd: '/sample/' + i },
    };
    const event = {
      type: 'event_msg',
      timestamp: '2026-01-01T00:00:00.00000' + i + 'Z',
      payload: {
        type: i ? 'user_message' : 'agent_message',
        message: i ? '> sample phrase' : 'private sample phrase',
      },
    };
    writeFileSync(
      file(id),
      [header, event].map((v) => JSON.stringify(v) + '\n').join(''),
    );
    await getObserveHandler().handle({
      op: 'init',
      scopeId: scopes[i],
      dataDir,
      filePath: file(id),
    });
  }
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));
it('matches records across workspaces without asserting identity or copying context into preview', async () => {
  expect((await request('capture')).status).toBe('ok');
  expect((await request('capture')).reports?.map((r) => r.status)).toEqual([
    'unchanged',
    'unchanged',
  ]);
  const query = 'sample phrase';
  const { hits } = await request('search', { query });
  expect(hits?.map((h) => h.personalOrigin?.workspace)).toEqual([
    '/sample/0',
    '/sample/1',
  ]);
  const [a, b] = hits!;
  expect(b).toMatchObject({
    role: 'user',
    draftedBy: null,
    device: null,
    account: null,
    submittedBy: null,
    readAt: null,
  });
  expect(
    (await request('trace', { target: b.id, query })).priorMatches,
  ).toEqual([{ id: a.id, role: 'assistant', start: 8, end: 21 }]);
  expect(await request('preview', { target: b.id, query })).toEqual({
    status: 'ok',
    preview: { text: query },
  });
  expect(
    (await request('preview', { target: b.id, query: 'private' })).status,
  ).toBe('withheld');
  expect(
    (await request('search', { query, scopes: [scopes[1]] })).hits,
  ).toEqual([b]);
  appendFileSync(file(ids[0]), '{"partial"');
  expect((await request('capture')).status).toBe('partial');
});
it('rejects unknown inputs and withholds stopped, forgotten and absent sources', async () => {
  expect((await request('capture', { publish: true })).status).toBe('invalid');
  expect((await request('capture', { scopes: [] })).status).toBe('invalid');
  expect(
    (await request('capture', { scopes: [scopes[0], scopes[0]] })).status,
  ).toBe('invalid');
  expect(
    (await request('capture', { scopes: ['codex-v1-' + randomUUID()] })).status,
  ).toBe('withheld');
  await request('capture');
  for (const op of ['stop', 'forget-scope'] as const) {
    await getObserveHandler().handle({ op, dataDir, scopeId: scopes[0] });
    expect(await request('search', { query: 'sample' })).toEqual({
      status: 'withheld',
    });
  }
});
