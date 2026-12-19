import 'reflect-metadata';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Container } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import { PrivateExclusiveFileRepository } from '../repositories/private-exclusive-file.repository';
import { EvidenceBackupBundleRepository } from '../repositories/evidence-backup-bundle.repository';
import { PortableEvidenceManifest } from '../types';

describe('EvidenceBackupBundleRepository', () => {
  let dir: string;
  let repo: EvidenceBackupBundleRepository;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bundle-'));
    const container = new Container();
    container
      .bind(CHRONICLE_TOKENS.PrivateExclusiveFileRepository)
      .to(PrivateExclusiveFileRepository);
    container
      .bind(CHRONICLE_TOKENS.EvidenceBackupBundleRepository)
      .to(EvidenceBackupBundleRepository);
    repo = container.get(CHRONICLE_TOKENS.EvidenceBackupBundleRepository);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const manifest = (): PortableEvidenceManifest => ({
    version: 1,
    kind: 'chronicle-portable-evidence-backup',
    createdAt: '2026-12-19T00:00:00.000Z',
    selection: { scopeIds: ['live'], contentHashes: null },
    scopes: [{ id: 'live', kind: 'file', stopped: false, forgotten: false }],
    objects: [{ contentHash: 'a'.repeat(64), bytes: 3 }],
    receipts: [
      {
        observationId: 'obs-1',
        scopeId: 'live',
        contentHash: 'a'.repeat(64),
        bytes: 3,
        sha256: 'b'.repeat(64),
      },
    ],
  });

  it('writes and reads a new bundle without following symlink objects', () => {
    const backup = join(dir, 'backup');
    expect(repo.createRoot(backup).ok).toBe(true);
    expect(
      repo.writeObject(backup, 'a'.repeat(64), Buffer.from('abc')).ok,
    ).toBe(true);
    expect(
      repo.writeReceipt(backup, 'obs-1', Buffer.from('{"ok":true}\n')).ok,
    ).toBe(true);
    expect(repo.writeManifest(backup, manifest()).ok).toBe(true);
    const read = repo.readManifest(backup);
    expect(read.ok).toBe(true);
    const object = repo.readObject(backup, 'a'.repeat(64));
    expect(object.ok).toBe(true);
    if (object.ok) expect(object.bytes.toString('utf8')).toBe('abc');

    const linked = join(dir, 'backup-link');
    symlinkSync(backup, linked);
    const linkedManifest = repo.readManifest(linked);
    expect(linkedManifest.ok).toBe(false);
    if (!linkedManifest.ok) expect(linkedManifest.reason).toBe('symlink');
  });

  it('reports missing and invalid manifests', () => {
    expect(repo.readManifest(join(dir, 'missing')).ok).toBe(false);
    const backup = join(dir, 'bad');
    expect(repo.createRoot(backup).ok).toBe(true);
    writeFileSync(join(backup, 'manifest.json'), '{');
    const bad = repo.readManifest(backup);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toBe('invalid-manifest');
  });

  it('refuses symlink object and receipt paths under the bundle root', () => {
    const backup = join(dir, 'linked-bundle');
    expect(repo.createRoot(backup).ok).toBe(true);
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    rmSync(join(backup, 'objects', 'sha256'), { recursive: true, force: true });
    symlinkSync(outside, join(backup, 'objects', 'sha256'));
    const object = repo.readObject(backup, 'a'.repeat(64));
    expect(object.ok).toBe(false);
    rmSync(join(backup, 'receipts'), { recursive: true, force: true });
    symlinkSync(outside, join(backup, 'receipts'));
    const receipt = repo.readReceipt(backup, 'obs-1');
    expect(receipt.ok).toBe(false);
    const wrote = repo.writeObject(backup, 'a'.repeat(64), Buffer.from('abc'));
    expect(wrote.ok).toBe(false);
    const wroteReceipt = repo.writeReceipt(
      backup,
      'obs-1',
      Buffer.from('{}\n'),
    );
    expect(wroteReceipt.ok).toBe(false);
  });

  it('reports a missing manifest separately from invalid JSON', () => {
    const backup = join(dir, 'empty-bundle');
    expect(repo.createRoot(backup).ok).toBe(true);
    const missing = repo.readManifest(backup);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason).toBe('missing');
    const symlinkManifest = join(dir, 'manifest-link-bundle');
    expect(repo.createRoot(symlinkManifest).ok).toBe(true);
    writeFileSync(join(dir, 'real-manifest.json'), '{}\n');
    symlinkSync(
      join(dir, 'real-manifest.json'),
      join(symlinkManifest, 'manifest.json'),
    );
    const linked = repo.readManifest(symlinkManifest);
    expect(linked.ok).toBe(false);
    if (!linked.ok) expect(linked.reason).toBe('symlink');
    expect(repo.createRoot(join(dir, 'no-parent', 'bundle')).ok).toBe(false);
  });

  it('inventories listed objects and refuses a symlink hash shard', () => {
    const backup = join(dir, 'inventory-bundle');
    expect(repo.createRoot(backup).ok).toBe(true);
    expect(
      repo.writeObject(backup, 'a'.repeat(64), Buffer.from('abc')).ok,
    ).toBe(true);
    expect(
      repo.writeReceipt(backup, 'obs-1', Buffer.from('{"ok":true}\n')).ok,
    ).toBe(true);
    const listed = repo.inventory(backup);
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.objectHashes).toEqual(['a'.repeat(64)]);
      expect(listed.receiptIds).toEqual(['obs-1']);
    }
    const shard = join(backup, 'objects', 'sha256', 'aa');
    const outside = join(dir, 'shard-out');
    mkdirSync(outside);
    rmSync(shard, { recursive: true, force: true });
    symlinkSync(outside, shard);
    const linkedWrite = repo.writeObject(
      backup,
      'a'.repeat(64),
      Buffer.from('abc'),
    );
    expect(linkedWrite.ok).toBe(false);
    const linkedInventory = repo.inventory(backup);
    expect(linkedInventory.ok).toBe(false);
  });

  it('rejects invalid inventory entries and oversize reads', () => {
    const backup = join(dir, 'inventory-bad');
    expect(repo.createRoot(backup).ok).toBe(true);
    mkdirSync(join(backup, 'objects', 'sha256', 'aa'), { recursive: true });
    writeFileSync(join(backup, 'objects', 'sha256', 'aa', 'not-a-hash'), 'x');
    expect(repo.inventory(backup).ok).toBe(false);

    const backup2 = join(dir, 'inventory-file-shard');
    expect(repo.createRoot(backup2).ok).toBe(true);
    writeFileSync(join(backup2, 'objects', 'sha256', 'bb'), 'x');
    expect(repo.inventory(backup2).ok).toBe(false);

    const backup3 = join(dir, 'inventory-receipts');
    expect(repo.createRoot(backup3).ok).toBe(true);
    writeFileSync(join(backup3, 'receipts', 'note.txt'), 'x');
    expect(repo.inventory(backup3).ok).toBe(false);
    writeFileSync(join(backup3, 'receipts', '..json'), 'x');
    expect(repo.inventory(backup3).ok).toBe(false);
    const outside = join(dir, 'receipt-out.json');
    writeFileSync(outside, '{}\n');
    symlinkSync(outside, join(backup3, 'receipts', 'obs-1.json'));
    expect(repo.inventory(backup3).ok).toBe(false);

    const backupSym = join(dir, 'inventory-receipt-link');
    expect(repo.createRoot(backupSym).ok).toBe(true);
    const receiptOut = join(dir, 'receipt-link-target.json');
    writeFileSync(receiptOut, '{}\n');
    symlinkSync(receiptOut, join(backupSym, 'receipts', 'obs-1.json'));
    const linkedReceipts = repo.inventory(backupSym);
    expect(linkedReceipts.ok).toBe(false);
    if (!linkedReceipts.ok) expect(linkedReceipts.reason).toBe('symlink');

    const backupObj = join(dir, 'inventory-object-link');
    expect(repo.createRoot(backupObj).ok).toBe(true);
    mkdirSync(join(backupObj, 'objects', 'sha256', 'aa'), { recursive: true });
    const objectOut = join(dir, 'object-link-target');
    writeFileSync(objectOut, 'abc');
    symlinkSync(
      objectOut,
      join(backupObj, 'objects', 'sha256', 'aa', 'a'.repeat(64)),
    );
    const linkedObjects = repo.inventory(backupObj);
    expect(linkedObjects.ok).toBe(false);
    if (!linkedObjects.ok) expect(linkedObjects.reason).toBe('symlink');

    const backup4 = join(dir, 'oversize-manifest');
    expect(repo.createRoot(backup4).ok).toBe(true);
    writeFileSync(
      join(backup4, 'manifest.json'),
      'x'.repeat(4 * 1024 * 1024 + 8),
    );
    const oversize = repo.readManifest(backup4);
    expect(oversize.ok).toBe(false);
    if (!oversize.ok) expect(oversize.reason).toBe('oversize');
  });
});
