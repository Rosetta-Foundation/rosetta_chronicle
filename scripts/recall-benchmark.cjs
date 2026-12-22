'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
// Optional local token measurement. Never place a tokenizer on the retrieval path.
const encode = process.argv.includes('--tokens')
  ? require('gpt-tokenizer/encoding/o200k_base').encode
  : undefined;
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const {
  getContextPacketHandler,
  getRecallHandler,
  getObserveHandler,
} = require('../dist/index.js');

const TERM = 'blue lantern';
const SIZES = [100, 1000, 10000];
const BUDGETS = { maxEvidenceItems: 4 };
const SELECTORS = [TERM];
const RELEVANT = [
  [
    'sess-correction',
    'node-correction',
    'user',
    'Correction: the blue lantern belongs in bay 2.',
  ],
  [
    'sess-open',
    'node-open',
    'user',
    'Open question: where is the blue lantern now?',
  ],
  [
    'sess-decision',
    'node-decision',
    'assistant',
    'Decision: quarantine the blue lantern until audit.',
  ],
  [
    'cursor-undated',
    'L1:B0',
    'assistant',
    'Hypothesis: the blue lantern drift is sensor noise.',
  ],
];
const KEYS = new Set(RELEVANT.map((r) => r[0] + '\0' + r[1]));
function score(evidence) {
  const keys = new Set(
    evidence.map((e) => e.ref.conversationId + '\0' + e.ref.nodeId),
  );
  const hits = [...KEYS].filter((key) => keys.has(key)).length;
  for (const [session, id, role, text] of RELEVANT) {
    const item = evidence.find(
      (e) => e.ref.conversationId === session && e.ref.nodeId === id,
    );
    if (item) {
      assert.equal(item.role, role);
      assert.equal(item.excerpt, text);
    }
  }
  return { recallAt4: hits / 4, precisionAt4: hits / 4 };
}

function summarize(samples) {
  const s = samples.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return {
    medianMs: s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2,
    p95Ms: s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)],
  };
}

function chatConv(id, nodeId, role, text, t) {
  return {
    conversation_id: id,
    current_node: nodeId,
    mapping: {
      [nodeId]: {
        parent: null,
        message: {
          author: { role },
          create_time: t,
          content: { parts: [text] },
        },
      },
    },
  };
}

async function buildFixture(root, nodeCount) {
  const dataDir = join(root, 'data');
  const sourceDir = join(root, 'source');
  await mkdir(sourceDir);
  const shards = [[], [], [], []];
  RELEVANT.slice(0, 3).forEach((record, i) =>
    shards[i].push(chatConv(...record, 1700000000 + i * 100)),
  );
  let remaining = nodeCount - 4;
  let noise = 0;
  while (remaining > 0) {
    const id = 'noise-' + String(noise).padStart(5, '0');
    const mapping = {};
    let parent = null;
    const width = Math.min(10, remaining);
    for (let i = 0; i < width; i += 1) {
      const nodeId = id + '-' + i;
      const role = i % 2 === 0 ? 'user' : 'assistant';
      const text =
        role === 'assistant'
          ? TERM + ' repeat ' + noise + '-' + i + ' ' + TERM
          : 'status ' + noise + '-' + i;
      mapping[nodeId] = {
        parent,
        message: {
          author: { role },
          create_time: 1700100000 + noise * 20 + i,
          content: { parts: [text] },
        },
      };
      parent = nodeId;
    }
    shards[noise % 4].push({
      conversation_id: id,
      current_node: parent,
      mapping,
    });
    remaining -= width;
    noise += 1;
  }
  for (let i = 0; i < 4; i += 1) {
    const sourcePath = join(
      sourceDir,
      'conversations-' + String(i).padStart(3, '0') + '.json',
    );
    const body = JSON.stringify(shards[i]);
    await writeFile(sourcePath, body);
  }
  const cursorDir = join(sourceDir, 'agent-transcripts', RELEVANT[3][0]);
  await mkdir(cursorDir, { recursive: true });
  const cursorPath = join(cursorDir, RELEVANT[3][0] + '.jsonl');
  const cursorBody =
    JSON.stringify({
      role: RELEVANT[3][2],
      message: { content: RELEVANT[3][3] },
    }) + '\n';
  await writeFile(cursorPath, cursorBody);
  const observe = getObserveHandler();
  const scopeId = 'scope-synth';
  await observe.handle({ op: 'init', dataDir, scopeId, filePath: sourceDir });
  await observe.handle({
    op: 'observe',
    dataDir,
    scopeId,
    capturedAt: '2026-01-01T00:00:00.000Z',
  });
  return { dataDir, scopes: [scopeId] };
}

function checkResult(result, label) {
  assert.equal(result.evidence.length, 4, label);
  assert.equal(result.coverage.scanComplete, true, label);
}

async function timed(fn) {
  const start = process.hrtime.bigint();
  const result = await fn();
  return { result, ms: Number(process.hrtime.bigint() - start) / 1e6 };
}

async function bench(label, fn) {
  const first = await timed(fn);
  checkResult(first.result, label);
  const firstScore = score(first.result.evidence);
  if (label.startsWith('recall')) assert.equal(firstScore.recallAt4, 1);
  const warm = [];
  let last = first.result;
  for (let i = 0; i < 10; i += 1) {
    const run = await timed(fn);
    checkResult(run.result, label);
    assert.deepEqual(score(run.result.evidence), firstScore);
    warm.push(run.ms);
    last = run.result;
  }
  const t = summarize(warm);
  return {
    method: label,
    recallAt4: firstScore.recallAt4,
    precisionAt4: firstScore.precisionAt4,
    bytes: Buffer.byteLength(JSON.stringify(last)),
    tokens: encode?.(JSON.stringify(last)).length,
    firstMs: first.ms,
    medianMs: t.medianMs,
    p95Ms: t.p95Ms,
    peakRssKiB: process.resourceUsage().maxRSS,
    candidates: last.coverage.candidateCount,
    status: last.status,
    scannedBytes: last.coverage.scannedBytes,
    scanComplete: last.coverage.scanComplete,
  };
}

async function main() {
  const packet = getContextPacketHandler();
  const recall = getRecallHandler();
  const rows = [];
  for (const size of SIZES) {
    const root = await mkdtemp(join(tmpdir(), 'recall-bench-'));
    try {
      const { dataDir, scopes } = await buildFixture(root, size);
      const base = { dataDir, scopes, budgets: BUDGETS };
      rows.push({
        size,
        ...(await bench('packet-selectors', () =>
          packet.handle({ ...base, selectors: SELECTORS }),
        )),
      });
      rows.push({
        size,
        ...(await bench('recall-selectors', () =>
          recall.handle({
            ...base,
            selectors: SELECTORS,
            schemaVersion: 'recall/1',
          }),
        )),
      });
      rows.push({
        size,
        ...(await bench('recall-query', () =>
          recall.handle({ ...base, query: TERM, schemaVersion: 'recall/1' }),
        )),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  assert.equal(rows.length, 9);
  process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
}

main().catch((err) => {
  const msg = err instanceof Error ? err.stack : String(err);
  process.stderr.write(String(msg) + '\n');
  process.exitCode = 1;
});
