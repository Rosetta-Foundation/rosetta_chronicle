import { execFileSync } from 'child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PrivateExclusiveFileRepository } from '../repositories/private-exclusive-file.repository';

describe('PrivateExclusiveFileRepository', () => {
  let dir: string;
  const repo = new PrivateExclusiveFileRepository();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'priv-fs-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('writes exclusively and refuses overwrite or symlink destinations', () => {
    const target = join(dir, 'out.bin');
    expect(repo.writeExclusiveFile(target, Buffer.from('one')).ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('one');
    const again = repo.writeExclusiveFile(target, Buffer.from('two'));
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.reason).toBe('destination-exists');
    expect(readFileSync(target, 'utf8')).toBe('one');

    const link = join(dir, 'link.bin');
    symlinkSync(target, link);
    const linked = repo.writeExclusiveFile(link, Buffer.from('nope'));
    expect(linked.ok).toBe(false);
    if (!linked.ok) expect(linked.reason).toBe('destination-symlink');
    expect(readFileSync(target, 'utf8')).toBe('one');
  });

  it('refuses a missing or symlink parent and reads without following', () => {
    const missingParent = repo.writeExclusiveFile(
      join(dir, 'no-such', 'file'),
      Buffer.from('x'),
    );
    expect(missingParent.ok).toBe(false);
    if (!missingParent.ok) {
      expect(missingParent.reason).toBe('destination-parent-missing');
    }

    const real = join(dir, 'real');
    mkdirSync(real);
    const parentLink = join(dir, 'parent-link');
    symlinkSync(real, parentLink);
    const viaParent = repo.writeExclusiveFile(
      join(parentLink, 'file'),
      Buffer.from('x'),
    );
    expect(viaParent.ok).toBe(false);
    if (!viaParent.ok) {
      expect(viaParent.reason).toBe('destination-parent-symlink');
    }

    const file = join(dir, 'plain');
    writeFileSync(file, 'abc');
    const read = repo.readNoFollow(file);
    expect(read.ok).toBe(true);
    const link = join(dir, 'plain-link');
    symlinkSync(file, link);
    const linkedRead = repo.readNoFollow(link);
    expect(linkedRead.ok).toBe(false);
    if (!linkedRead.ok) expect(linkedRead.reason).toBe('symlink');
  });

  it('creates a private directory only when the parent is a real directory', () => {
    const created = repo.ensurePrivateDir(join(dir, 'bundle'));
    expect(created.ok).toBe(true);
    expect(repo.kind(join(dir, 'bundle'))).toBe('directory');
    const again = repo.ensurePrivateDir(join(dir, 'bundle'));
    expect(again.ok).toBe(true);

    const asFile = join(dir, 'file-not-dir');
    writeFileSync(asFile, 'x');
    const notDir = repo.ensurePrivateDir(asFile);
    expect(notDir.ok).toBe(false);

    const link = join(dir, 'dir-link');
    symlinkSync(join(dir, 'bundle'), link);
    const linked = repo.ensurePrivateDir(link);
    expect(linked.ok).toBe(false);
    if (!linked.ok) expect(linked.reason).toBe('destination-symlink');
  });

  it('rejects symlink components under a chosen root', () => {
    const root = join(dir, 'root');
    mkdirSync(root);
    mkdirSync(join(root, 'objects'));
    const outside = join(dir, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(root, 'objects', 'sha256'));
    const unsafe = repo.assertSafeUnderRoot(
      root,
      join(root, 'objects', 'sha256', 'aa'),
    );
    expect(unsafe.ok).toBe(false);
    const escape = repo.assertSafeUnderRoot(root, join(dir, 'outside'));
    expect(escape.ok).toBe(false);
    expect(repo.listNames(root)).toContain('objects');
    expect(repo.listNames(join(dir, 'missing-dir'))).toEqual([]);
  });

  it('creates nested private directories one level at a time', () => {
    const root = join(dir, 'tree-root');
    mkdirSync(root);
    expect(repo.ensurePrivateTree(root, 'objects/sha256').ok).toBe(true);
    expect(repo.kind(join(root, 'objects', 'sha256'))).toBe('directory');
    const outside = join(dir, 'tree-outside');
    mkdirSync(outside);
    symlinkSync(outside, join(root, 'linked'));
    const linked = repo.ensurePrivateTree(root, 'linked/child');
    expect(linked.ok).toBe(false);
    expect(repo.ensurePrivateTree(join(dir, 'missing-root'), 'a').ok).toBe(
      false,
    );
    expect(repo.ensurePrivateTree(root, '../escape').ok).toBe(false);
  });

  it('checks length before reading when a bound is set', () => {
    const file = join(dir, 'bounded');
    writeFileSync(file, 'abcdef');
    const oversize = repo.readNoFollow(file, 3);
    expect(oversize.ok).toBe(false);
    if (!oversize.ok) expect(oversize.reason).toBe('oversize');
    const ok = repo.readNoFollow(file, 6);
    expect(ok.ok).toBe(true);
  });

  it('classifies missing, directory, and non-file paths', () => {
    expect(repo.kind(join(dir, 'nope'))).toBe('missing');
    expect(repo.readNoFollow(join(dir, 'nope')).ok).toBe(false);
    expect(repo.readNoFollow(dir).ok).toBe(false);
    const fifo = join(dir, 'pipe');
    execFileSync('mkfifo', [fifo]);
    expect(repo.kind(fifo)).toBe('other');
    const parentFile = join(dir, 'not-a-dir');
    writeFileSync(parentFile, 'x');
    const writeParent = repo.writeExclusiveFile(
      join(parentFile, 'child'),
      Buffer.from('x'),
    );
    expect(writeParent.ok).toBe(false);
    const empty = repo.writeExclusiveFile(join(dir, 'empty'), Buffer.alloc(0));
    expect(empty.ok).toBe(true);
  });

  it('refuses ensurePrivateDir when the parent is missing, a file, or a symlink', () => {
    const missingParent = repo.ensurePrivateDir(join(dir, 'no', 'child'));
    expect(missingParent.ok).toBe(false);
    if (!missingParent.ok) {
      expect(missingParent.reason).toBe('destination-parent-missing');
    }
    const parentFile = join(dir, 'parent-file');
    writeFileSync(parentFile, 'x');
    const fileParent = repo.ensurePrivateDir(join(parentFile, 'child'));
    expect(fileParent.ok).toBe(false);
    const real = join(dir, 'real-parent');
    mkdirSync(real);
    const link = join(dir, 'parent-link-dir');
    symlinkSync(real, link);
    const linkedParent = repo.ensurePrivateDir(join(link, 'child'));
    expect(linkedParent.ok).toBe(false);
    if (!linkedParent.ok) {
      expect(linkedParent.reason).toBe('destination-parent-symlink');
    }
  });

  it('checks root identity for assertSafeUnderRoot', () => {
    const root = join(dir, 'safe-root');
    mkdirSync(root);
    expect(repo.assertSafeUnderRoot(root, root).ok).toBe(true);
    const fileRoot = join(dir, 'file-root');
    writeFileSync(fileRoot, 'x');
    expect(repo.assertSafeUnderRoot(fileRoot, fileRoot).ok).toBe(false);
    const linkRoot = join(dir, 'link-root');
    symlinkSync(root, linkRoot);
    expect(repo.assertSafeUnderRoot(linkRoot, join(linkRoot, 'a')).ok).toBe(
      false,
    );
  });
});
