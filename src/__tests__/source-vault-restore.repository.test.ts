import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  SourceVaultRepository,
  sha256Bytes,
} from '../repositories/source-vault.repository';

describe('SourceVaultRepository restore-safe access', () => {
  let dir: string;
  const repo = new SourceVaultRepository();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vault-restore-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads without following a symlink object and restores exclusively', async () => {
    const bytes = Buffer.from('vault-bytes');
    const hash = sha256Bytes(bytes);
    const first = await repo.putRestoreSafe(dir, hash, bytes);
    expect(first.ok).toBe(true);
    const again = await repo.putRestoreSafe(dir, hash, bytes);
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.existed).toBe(true);

    const verified = await repo.getVerifiedNoFollow(dir, hash, 1024);
    expect(verified.ok).toBe(true);

    const path = repo.objectPath(dir, hash);
    const outside = join(dir, 'outside');
    writeFileSync(outside, bytes);
    rmSync(path);
    symlinkSync(outside, path);
    const linked = await repo.getVerifiedNoFollow(dir, hash, 1024);
    expect(linked.ok).toBe(false);
    if (!linked.ok) expect(linked.reason).toBe('symlink');
    const putLinked = await repo.putRestoreSafe(dir, hash, bytes);
    expect(putLinked.ok).toBe(false);
    if (!putLinked.ok) expect(putLinked.reason).toBe('symlink');
  });

  it('rejects invalid hashes and conflicting existing bytes', async () => {
    const bad = await repo.putRestoreSafe(dir, 'nope', Buffer.from('x'));
    expect(bad.ok).toBe(false);
    const bytes = Buffer.from('good');
    const hash = sha256Bytes(bytes);
    await repo.putRestoreSafe(dir, hash, bytes);
    writeFileSync(repo.objectPath(dir, hash), 'other');
    const conflict = await repo.putRestoreSafe(dir, hash, bytes);
    expect(conflict.ok).toBe(false);
    const mismatchRead = await repo.getVerifiedNoFollow(dir, hash, 1024);
    expect(mismatchRead.ok).toBe(false);
    const missing = await repo.getVerifiedNoFollow(dir, 'a'.repeat(64), 1024);
    expect(missing.ok).toBe(false);
    const invalid = await repo.getVerifiedNoFollow(dir, 'zz', 1024);
    expect(invalid.ok).toBe(false);
    const oversize = await repo.getVerifiedNoFollow(dir, hash, 1);
    expect(oversize.ok).toBe(false);
  });

  it('refuses a symlink hash shard before reading or creating', async () => {
    const bytes = Buffer.from('shard-bytes');
    const hash = sha256Bytes(bytes);
    mkdirSync(join(dir, 'objects', 'sha256'), { recursive: true });
    const outside = join(dir, 'outside-shard');
    mkdirSync(outside);
    symlinkSync(outside, join(dir, 'objects', 'sha256', hash.slice(0, 2)));
    const read = await repo.getVerifiedNoFollow(dir, hash, 1024);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toBe('symlink');
    const put = await repo.putRestoreSafe(dir, hash, bytes);
    expect(put.ok).toBe(false);
    if (!put.ok) expect(put.reason).toBe('symlink');
    expect(readdirSync(outside)).toEqual([]);
  });
});
