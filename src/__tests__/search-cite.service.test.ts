import 'reflect-metadata';
import { CodexRolloutRepository } from '../repositories/codex-rollout.repository';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Container } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import { ObserveService } from '../services/observe.service';
import { SearchService } from '../services/search.service';
import { SearchCiteService } from '../services/search-cite.service';
import { SourceVaultRepository } from '../repositories/source-vault.repository';
import { ObserveConfigRepository } from '../repositories/observe-config.repository';
import { ObservationReceiptRepository } from '../repositories/observation-receipt.repository';
import { LexicalSearchHit } from '../types';

describe('SearchCiteService', () => {
  let dataDir: string;
  let observe: ObserveService;
  let search: SearchService;
  let cite: SearchCiteService;
  let vault: SourceVaultRepository;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'search-cite-'));
    const container = new Container();
    container
      .bind(CHRONICLE_TOKENS.SourceVaultRepository)
      .to(SourceVaultRepository);
    container
      .bind(CHRONICLE_TOKENS.ObserveConfigRepository)
      .to(ObserveConfigRepository);
    container
      .bind(CHRONICLE_TOKENS.ObservationReceiptRepository)
      .to(ObservationReceiptRepository);
    container.bind(CHRONICLE_TOKENS.CodexRolloutRepository).to(CodexRolloutRepository);
    container.bind(CHRONICLE_TOKENS.ObserveService).to(ObserveService);
    container.bind(CHRONICLE_TOKENS.SearchService).to(SearchService);
    container.bind(CHRONICLE_TOKENS.SearchCiteService).to(SearchCiteService);
    observe = container.get(CHRONICLE_TOKENS.ObserveService);
    search = container.get(CHRONICLE_TOKENS.SearchService);
    cite = container.get(CHRONICLE_TOKENS.SearchCiteService);
    vault = container.get(CHRONICLE_TOKENS.SourceVaultRepository);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const cursorUser = (text: string): string =>
    `${JSON.stringify({
      role: 'user',
      message: {
        content: [
          {
            type: 'text',
            text: `<timestamp>noon</timestamp>\n<user_query>${text}</user_query>`,
          },
        ],
      },
    })}\n`;

  const observeCursorTree = async (
    scopeId: string,
    files: Record<string, string>,
  ): Promise<string> => {
    const root = join(dataDir, scopeId);
    for (const [rel, body] of Object.entries(files)) {
      const path = join(root, rel);
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, body);
    }
    await observe.handle({
      op: 'init',
      dataDir,
      scopeId,
      filePath: root,
    });
    await observe.handle({
      op: 'observe',
      dataDir,
      scopeId,
      capturedAt: '2026-01-01T00:00:00.000Z',
    });
    return root;
  };

  const rewriteAndObserve = async (
    scopeId: string,
    rel: string,
    body: string,
  ): Promise<void> => {
    writeFileSync(join(dataDir, scopeId, rel), body);
    await observe.handle({
      op: 'observe',
      dataDir,
      scopeId,
      capturedAt: '2026-01-01T00:00:01.000Z',
    });
  };

  const firstHit = async (
    query: string,
    scopeId: string,
  ): Promise<LexicalSearchHit> => {
    const result = await search.search({
      dataDir,
      query,
      scopeId,
      limit: 20,
      snippetChars: 80,
    });
    expect(result.status).toBe('ok');
    expect(result.hitCount).toBeGreaterThan(0);
    const hit = result.hits[0];
    expect(hit).toBeDefined();
    return hit as LexicalSearchHit;
  };

  const citeHit = (
    hit: LexicalSearchHit,
    extras?: { neighbors?: boolean; conversationId?: string; scopeId?: string },
  ) =>
    cite.cite({
      dataDir,
      scopeId: extras?.scopeId ?? hit.scopeId,
      conversationId: extras?.conversationId ?? hit.conversationId,
      contentHash: hit.contentHash,
      line: hit.line ?? 0,
      block: hit.block ?? -1,
      ...(extras?.neighbors ? { neighbors: true } : {}),
    });

  it('round-trips a synthetic search hit after the latest line text changes', async () => {
    const sessionId = 'sess-cite-1';
    const rel = `agent-transcripts/${sessionId}/${sessionId}.jsonl`;
    await observeCursorTree('cursor-live', {
      [rel]:
        cursorUser('OLD_CITE_TOKEN lives here') +
        `${JSON.stringify({
          role: 'assistant',
          message: {
            content: [{ type: 'text', text: 'neighbor after old token' }],
          },
        })}\n`,
    });
    const hit = await firstHit('OLD_CITE_TOKEN', 'cursor-live');
    expect(hit.line).toBe(1);
    expect(hit.block).toBe(0);
    await rewriteAndObserve(
      'cursor-live',
      rel,
      cursorUser('NEW_CITE_TOKEN lives here') +
        `${JSON.stringify({
          role: 'assistant',
          message: {
            content: [{ type: 'text', text: 'neighbor after new token' }],
          },
        })}\n`,
    );
    const latest = await search.search({
      dataDir,
      query: 'OLD_CITE_TOKEN',
      scopeId: 'cursor-live',
      limit: 20,
      snippetChars: 80,
    });
    expect(latest.hitCount).toBe(0);
    const reopened = await citeHit(hit, { neighbors: true });
    expect(reopened.status).toBe('ok');
    expect(reopened.contentHash).toBe(hit.contentHash);
    expect(reopened.conversationId).toBe(sessionId);
    expect(reopened.text).toBe('OLD_CITE_TOKEN lives here');
    expect(reopened.text).not.toContain('NEW_CITE_TOKEN');
    expect(reopened.text).not.toContain('timestamp');
    expect(reopened.text).not.toContain('user_query');
    expect(reopened.neighbors?.next?.text).toBe('neighbor after old token');
    expect(reopened.scanComplete).toBe(true);
    expect(reopened.malformedLineCount).toBe(0);
    expect(reopened.partialFinalLine).toBe(false);
    const assistant = await cite.cite({
      dataDir,
      scopeId: hit.scopeId,
      conversationId: hit.conversationId,
      contentHash: hit.contentHash,
      line: 2,
      block: 0,
      neighbors: true,
    });
    expect(assistant.status).toBe('ok');
    expect(assistant.role).toBe('assistant');
    expect(assistant.neighbors?.previous?.text).toBe(
      'OLD_CITE_TOKEN lives here',
    );
  });

  it('reopens a hit after the transcript grows, truncates, or leaves the original path', async () => {
    const sessionId = 'sess-cite-grow';
    const rel = `agent-transcripts/${sessionId}/${sessionId}.jsonl`;
    const root = await observeCursorTree('cursor-grow', {
      [rel]: cursorUser('GROW_CITE_TOKEN'),
    });
    const hit = await firstHit('GROW_CITE_TOKEN', 'cursor-grow');
    await rewriteAndObserve(
      'cursor-grow',
      rel,
      cursorUser('GROW_CITE_TOKEN') + cursorUser('LATER_LINE_TOKEN'),
    );
    expect((await citeHit(hit)).text).toBe('GROW_CITE_TOKEN');
    await rewriteAndObserve(
      'cursor-grow',
      rel,
      cursorUser('TRUNCATED_OTHER_TOKEN'),
    );
    expect((await citeHit(hit)).status).toBe('ok');
    expect((await citeHit(hit)).text).toBe('GROW_CITE_TOKEN');
    rmSync(join(root, rel));
    const afterRemove = await citeHit(hit);
    expect(afterRemove.status).toBe('ok');
    expect(afterRemove.text).toBe('GROW_CITE_TOKEN');
  });

  it('does not read rewritten live bytes that were never observed', async () => {
    const sessionId = 'sess-cite-live';
    const rel = `agent-transcripts/${sessionId}/${sessionId}.jsonl`;
    await observeCursorTree('cursor-unobserved', {
      [rel]: cursorUser('VAULTED_CITE_TOKEN'),
    });
    const hit = await firstHit('VAULTED_CITE_TOKEN', 'cursor-unobserved');
    writeFileSync(
      join(dataDir, 'cursor-unobserved', rel),
      cursorUser('LIVE_ONLY_TOKEN'),
    );
    const reopened = await citeHit(hit);
    expect(reopened.status).toBe('ok');
    expect(reopened.text).toBe('VAULTED_CITE_TOKEN');
    expect(reopened.text).not.toContain('LIVE_ONLY_TOKEN');
  });

  it('keeps identical bytes attributed to the cited session and scope', async () => {
    const body = cursorUser('SAME_CITE_BYTES');
    await observeCursorTree('scope-a', {
      'agent-transcripts/sess-one/sess-one.jsonl': body,
      'agent-transcripts/sess-two/sess-two.jsonl': body,
    });
    await observeCursorTree('scope-b', {
      'agent-transcripts/sess-one/sess-one.jsonl': body,
    });
    const hits = await search.search({
      dataDir,
      query: 'SAME_CITE_BYTES',
      scopeId: 'scope-a',
      limit: 20,
      snippetChars: 80,
    });
    const one = hits.hits.find((hit) => hit.conversationId === 'sess-one');
    const two = hits.hits.find((hit) => hit.conversationId === 'sess-two');
    expect(one?.contentHash).toBe(two?.contentHash);
    const citedOne = await citeHit(one as LexicalSearchHit);
    const citedTwo = await citeHit(two as LexicalSearchHit);
    expect(citedOne.conversationId).toBe('sess-one');
    expect(citedTwo.conversationId).toBe('sess-two');
    const crossed = await citeHit(one as LexicalSearchHit, {
      conversationId: 'sess-missing',
    });
    expect(crossed.status).toBe('not-found');
    expect(crossed.text).toBeUndefined();
    const otherScope = await cite.cite({
      dataDir,
      scopeId: 'scope-b',
      conversationId: 'sess-one',
      contentHash: one?.contentHash ?? '',
      line: 1,
      block: 0,
    });
    expect(otherScope.status).toBe('ok');
    expect(otherScope.scopeId).toBe('scope-b');
  });

  it('keeps same-millisecond receipts distinct and withholds only the forgotten scope', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1767225600000);
    const body = cursorUser('FORGET_CITE_TOKEN');
    await observeCursorTree('scope-forget', {
      'agent-transcripts/sess-f/sess-f.jsonl': body,
    });
    await observeCursorTree('scope-keep', {
      'agent-transcripts/sess-k/sess-k.jsonl': body,
    });
    const hit = await firstHit('FORGET_CITE_TOKEN', 'scope-forget');
    const other = await firstHit('FORGET_CITE_TOKEN', 'scope-keep');
    expect(other.contentHash).toBe(hit.contentHash);
    expect((await citeHit(hit)).text).toBe('FORGET_CITE_TOKEN');
    await observe.handle({
      op: 'forget-scope',
      dataDir,
      scopeId: 'scope-forget',
    });
    const forgotten = await citeHit(hit);
    expect(forgotten.status).toBe('withheld');
    expect(forgotten.error).toBe('forgotten-scope');
    expect(forgotten.text).toBeUndefined();
    expect(JSON.stringify(forgotten)).not.toContain(hit.contentHash);
    expect(JSON.stringify(forgotten)).not.toContain('FORGET_CITE_TOKEN');
    const kept = await cite.cite({
      dataDir,
      scopeId: 'scope-keep',
      conversationId: 'sess-k',
      contentHash: hit.contentHash,
      line: 1,
      block: 0,
    });
    expect(kept.status).toBe('ok');
    expect(kept.text).toBe('FORGET_CITE_TOKEN');
  });

  it('fails closed for unknown scope, missing receipt, and unauthorized session', async () => {
    await observeCursorTree('cursor-auth', {
      'agent-transcripts/sess-auth/sess-auth.jsonl':
        cursorUser('AUTH_CITE_TOKEN'),
    });
    const hit = await firstHit('AUTH_CITE_TOKEN', 'cursor-auth');
    const unknown = await cite.cite({
      dataDir,
      scopeId: 'no-such-scope',
      conversationId: hit.conversationId,
      contentHash: hit.contentHash,
      line: 1,
      block: 0,
    });
    expect(unknown.status).toBe('not-found');
    expect(unknown.error).toBe('unknown-scope');
    expect(unknown.text).toBeUndefined();
    const missingHash = await cite.cite({
      dataDir,
      scopeId: 'cursor-auth',
      conversationId: hit.conversationId,
      contentHash: 'd'.repeat(64),
      line: 1,
      block: 0,
    });
    expect(missingHash.status).toBe('not-found');
    expect(missingHash.error).toBe('citation-not-found');
    const wrongSession = await citeHit(hit, { conversationId: 'sess-other' });
    expect(wrongSession.status).toBe('not-found');
  });

  it('reports vault integrity failures without returning source text', async () => {
    await observeCursorTree('cursor-bad-vault', {
      'agent-transcripts/sess-v/sess-v.jsonl': cursorUser('VAULT_CITE_TOKEN'),
    });
    const hit = await firstHit('VAULT_CITE_TOKEN', 'cursor-bad-vault');
    const objectPath = vault.objectPath(
      join(dataDir, 'vault'),
      hit.contentHash,
    );
    writeFileSync(objectPath, 'tampered-bytes');
    const corrupt = await citeHit(hit);
    expect(corrupt.status).toBe('integrity');
    expect(corrupt.error).toBe('hash-mismatch');
    expect(corrupt.text).toBeUndefined();
    expect(JSON.stringify(corrupt)).not.toContain('VAULT_CITE_TOKEN');
    unlinkSync(objectPath);
    const missing = await citeHit(hit);
    expect(missing.status).toBe('integrity');
    expect(missing.error).toBe('missing');
  });

  it('rejects invalid coordinates and wrapper or tool blocks', async () => {
    await observeCursorTree('cursor-coords', {
      'agent-transcripts/sess-c/sess-c.jsonl':
        cursorUser('COORD_CITE_TOKEN') +
        `${JSON.stringify({
          role: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'visible assistant line' },
              {
                type: 'tool_use',
                name: 'Read',
                input: { path: 'TOOL_CITE_SECRET' },
              },
            ],
          },
        })}\n` +
        `${JSON.stringify({
          role: 'user',
          message: {
            content: [
              {
                type: 'text',
                text: '<system_reminder>WRAPPER_ONLY_TOKEN</system_reminder>',
              },
            ],
          },
        })}\n`,
    });
    const hit = await firstHit('COORD_CITE_TOKEN', 'cursor-coords');
    const badLine = await cite.cite({
      dataDir,
      scopeId: hit.scopeId,
      conversationId: hit.conversationId,
      contentHash: hit.contentHash,
      line: 0,
      block: 0,
    });
    expect(badLine.status).toBe('invalid');
    const missingLine = await cite.cite({
      dataDir,
      scopeId: hit.scopeId,
      conversationId: hit.conversationId,
      contentHash: hit.contentHash,
      line: 99,
      block: 0,
    });
    expect(missingLine.status).toBe('not-found');
    expect(missingLine.error).toBe('unknown-coordinate');
    const toolBlock = await cite.cite({
      dataDir,
      scopeId: hit.scopeId,
      conversationId: hit.conversationId,
      contentHash: hit.contentHash,
      line: 2,
      block: 1,
    });
    expect(toolBlock.status).toBe('not-found');
    expect(JSON.stringify(toolBlock)).not.toContain('TOOL_CITE_SECRET');
    const wrapper = await cite.cite({
      dataDir,
      scopeId: hit.scopeId,
      conversationId: hit.conversationId,
      contentHash: hit.contentHash,
      line: 3,
      block: 0,
    });
    expect(wrapper.status).toBe('not-found');
    expect(JSON.stringify(wrapper)).not.toContain('WRAPPER_ONLY_TOKEN');
    const opened = await citeHit(hit);
    expect(opened.text).toBe('COORD_CITE_TOKEN');
    expect(opened.text).not.toContain('user_query');
  });

  it('returns invalid or no-config without leaking request hashes', async () => {
    const emptyDir = await cite.cite({
      dataDir: '  ',
      scopeId: 'live',
      conversationId: 'sess',
      contentHash: 'a'.repeat(64),
      line: 1,
      block: 0,
    });
    expect(emptyDir.status).toBe('invalid');
    const badHash = await cite.cite({
      dataDir,
      scopeId: 'live',
      conversationId: 'sess',
      contentHash: 'not-a-hash',
      line: 1,
      block: 0,
    });
    expect(badHash.status).toBe('invalid');
    expect(badHash.error).toBe('invalid-hash');
    const missingConfig = await cite.cite({
      dataDir,
      scopeId: 'live',
      conversationId: 'sess',
      contentHash: 'a'.repeat(64),
      line: 1,
      block: 0,
    });
    expect(missingConfig.status).toBe('no-config');
    writeFileSync(join(dataDir, 'config.json'), '{not json');
    const badConfig = await cite.cite({
      dataDir,
      scopeId: 'live',
      conversationId: 'sess',
      contentHash: 'a'.repeat(64),
      line: 1,
      block: 0,
    });
    expect(badConfig.status).toBe('invalid');
    expect(badConfig.error).toBe('invalid-config');
    const emptyScope = await cite.cite({
      dataDir,
      scopeId: ' ',
      conversationId: 'sess',
      contentHash: 'a'.repeat(64),
      line: 1,
      block: 0,
    });
    expect(emptyScope.error).toBe('empty-scope');
    const emptyConv = await cite.cite({
      dataDir,
      scopeId: 'live',
      conversationId: '',
      contentHash: 'a'.repeat(64),
      line: 1,
      block: 0,
    });
    expect(emptyConv.error).toBe('empty-conversation-id');
    const badBlock = await cite.cite({
      dataDir,
      scopeId: 'live',
      conversationId: 'sess',
      contentHash: 'a'.repeat(64),
      line: 1,
      block: -1,
    });
    expect(badBlock.error).toBe('invalid-block');
  });

  it('still cites a stopped scope and omits a missing previous neighbor', async () => {
    await observeCursorTree('cursor-stop', {
      'agent-transcripts/sess-s/sess-s.jsonl': cursorUser('STOP_CITE_TOKEN'),
    });
    const hit = await firstHit('STOP_CITE_TOKEN', 'cursor-stop');
    await observe.handle({
      op: 'stop',
      dataDir,
      scopeId: 'cursor-stop',
    });
    const stopped = await citeHit(hit, { neighbors: true });
    expect(stopped.status).toBe('ok');
    expect(stopped.text).toBe('STOP_CITE_TOKEN');
    expect(stopped.neighbors?.previous).toBeUndefined();
    expect(stopped.neighbors?.next).toBeUndefined();
  });

  it('withholds evidence when eligibility flips during the read', async () => {
    await observeCursorTree('cursor-stale', {
      'agent-transcripts/sess-stale/sess-stale.jsonl':
        cursorUser('STALE_CITE_TOKEN'),
    });
    const hit = await firstHit('STALE_CITE_TOKEN', 'cursor-stale');
    const config = new ObserveConfigRepository();
    const orig = config.readResolved.bind(config);
    let reads = 0;
    jest.spyOn(config, 'readResolved').mockImplementation(async (dir) => {
      reads += 1;
      const result = await orig(dir);
      if (reads >= 2 && result.ok) {
        return {
          ok: true,
          config: {
            ...result.config,
            scopes: result.config.scopes.map((scope) =>
              scope.id === 'cursor-stale'
                ? { ...scope, forgotten: true }
                : scope,
            ),
          },
        };
      }
      return result;
    });
    const container = new Container();
    container
      .bind(CHRONICLE_TOKENS.SourceVaultRepository)
      .to(SourceVaultRepository);
    container
      .bind(CHRONICLE_TOKENS.ObserveConfigRepository)
      .toConstantValue(config);
    container
      .bind(CHRONICLE_TOKENS.ObservationReceiptRepository)
      .to(ObservationReceiptRepository);
    container.bind(CHRONICLE_TOKENS.SearchCiteService).to(SearchCiteService);
    const staleCite = container.get<SearchCiteService>(
      CHRONICLE_TOKENS.SearchCiteService,
    );
    const stale = await staleCite.cite({
      dataDir,
      scopeId: hit.scopeId,
      conversationId: hit.conversationId,
      contentHash: hit.contentHash,
      line: hit.line ?? 1,
      block: hit.block ?? 0,
    });
    expect(stale.status).toBe('stale-scope');
    expect(stale.error).toBe('eligibility-changed');
    expect(stale.text).toBeUndefined();
    expect(JSON.stringify(stale)).not.toContain(hit.contentHash);
    expect(JSON.stringify(stale)).not.toContain('STALE_CITE_TOKEN');
  });

  it('returns no evidence when config becomes unreadable during the read', async () => {
    await observeCursorTree('cursor-unread', {
      'agent-transcripts/sess-un/sess-un.jsonl':
        cursorUser('UNREAD_CITE_TOKEN'),
    });
    const hit = await firstHit('UNREAD_CITE_TOKEN', 'cursor-unread');
    const config = new ObserveConfigRepository();
    const orig = config.readResolved.bind(config);
    let reads = 0;
    jest.spyOn(config, 'readResolved').mockImplementation(async (dir) => {
      reads += 1;
      if (reads >= 2) return { ok: false, reason: 'unreadable' };
      return orig(dir);
    });
    const container = new Container();
    container
      .bind(CHRONICLE_TOKENS.SourceVaultRepository)
      .to(SourceVaultRepository);
    container
      .bind(CHRONICLE_TOKENS.ObserveConfigRepository)
      .toConstantValue(config);
    container
      .bind(CHRONICLE_TOKENS.ObservationReceiptRepository)
      .to(ObservationReceiptRepository);
    container.bind(CHRONICLE_TOKENS.SearchCiteService).to(SearchCiteService);
    const unreadCite = container.get<SearchCiteService>(
      CHRONICLE_TOKENS.SearchCiteService,
    );
    const unread = await unreadCite.cite({
      dataDir,
      scopeId: hit.scopeId,
      conversationId: hit.conversationId,
      contentHash: hit.contentHash,
      line: 1,
      block: 0,
    });
    expect(unread.status).toBe('stale-scope');
    expect(unread.text).toBeUndefined();
    expect(JSON.stringify(unread)).not.toContain(hit.contentHash);
    expect(JSON.stringify(unread)).not.toContain('UNREAD_CITE_TOKEN');
  });

  it('does not treat malformed receipts as authorization or crash lookup', async () => {
    await observeCursorTree('cursor-receipts', {
      'agent-transcripts/sess-rcpt/sess-rcpt.jsonl':
        cursorUser('RECEIPT_CITE_TOKEN'),
    });
    const hit = await firstHit('RECEIPT_CITE_TOKEN', 'cursor-receipts');
    writeFileSync(join(dataDir, 'receipts', 'broken.json'), '{not json');
    writeFileSync(
      join(dataDir, 'receipts', 'unshaped.json'),
      JSON.stringify({ scopeId: 'cursor-receipts' }),
    );
    const opened = await citeHit(hit);
    expect(opened.status).toBe('ok');
    expect(opened.text).toBe('RECEIPT_CITE_TOKEN');
    const receiptsDir = join(dataDir, 'receipts');
    for (const name of readdirSync(receiptsDir)) {
      if (name === 'broken.json' || name === 'unshaped.json') continue;
      unlinkSync(join(receiptsDir, name));
    }
    const incomplete = await citeHit(hit);
    expect(incomplete.status).toBe('integrity');
    expect(incomplete.error).toBe('incomplete-inventory');
    expect(incomplete.text).toBeUndefined();
    expect(JSON.stringify(incomplete)).not.toContain(hit.contentHash);
  });

  it('does not report not-found when receipt inventory is truncated', async () => {
    await observeCursorTree('cursor-trunc', {
      'agent-transcripts/sess-tr/sess-tr.jsonl': cursorUser('TRUNC_CITE_TOKEN'),
    });
    const hit = await firstHit('TRUNC_CITE_TOKEN', 'cursor-trunc');
    const receipts = new ObservationReceiptRepository();
    jest.spyOn(receipts, 'listResolved').mockResolvedValue({
      receipts: [],
      discovered: 2,
      invalid: 0,
      truncated: true,
    });
    const container = new Container();
    container
      .bind(CHRONICLE_TOKENS.SourceVaultRepository)
      .to(SourceVaultRepository);
    container
      .bind(CHRONICLE_TOKENS.ObserveConfigRepository)
      .to(ObserveConfigRepository);
    container
      .bind(CHRONICLE_TOKENS.ObservationReceiptRepository)
      .toConstantValue(receipts);
    container.bind(CHRONICLE_TOKENS.SearchCiteService).to(SearchCiteService);
    const truncCite = container.get<SearchCiteService>(
      CHRONICLE_TOKENS.SearchCiteService,
    );
    const result = await truncCite.cite({
      dataDir,
      scopeId: hit.scopeId,
      conversationId: hit.conversationId,
      contentHash: hit.contentHash,
      line: 1,
      block: 0,
    });
    expect(result.status).toBe('integrity');
    expect(result.error).toBe('incomplete-inventory');
    expect(result.status).not.toBe('not-found');
    expect(result.text).toBeUndefined();
  });

  it('reports coverage and neighbors around malformed JSONL and a partial final line', async () => {
    await observeCursorTree('cursor-cover', {
      'agent-transcripts/sess-cv/sess-cv.jsonl':
        `not-json\n` +
        cursorUser('COVER_CITE_TOKEN') +
        `${JSON.stringify({
          role: 'assistant',
          message: {
            content: [{ type: 'text', text: 'neighbor after cover token' }],
          },
        })}\n` +
        '{"role":"user","message":{"content":[{"type":"text","text":"CUT',
    });
    const hit = await firstHit('COVER_CITE_TOKEN', 'cursor-cover');
    const opened = await citeHit(hit, { neighbors: true });
    expect(opened.status).toBe('ok');
    expect(opened.text).toBe('COVER_CITE_TOKEN');
    expect(opened.malformedLineCount).toBe(1);
    expect(opened.partialFinalLine).toBe(true);
    expect(opened.scanComplete).toBe(false);
    expect(opened.neighbors?.previous).toBeUndefined();
    expect(opened.neighbors?.next?.text).toBe('neighbor after cover token');
    expect(JSON.stringify(opened)).not.toContain('CUT');
  });
});
