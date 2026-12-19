import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  writeSync,
  fsyncSync,
} from 'fs';
import { dirname, join, relative, resolve, sep } from 'path';
import { injectable } from 'inversify';

export type PrivatePathKind =
  'missing' | 'file' | 'directory' | 'symlink' | 'other';

export type ExclusiveWriteFailure =
  | 'destination-exists'
  | 'destination-symlink'
  | 'destination-parent-missing'
  | 'destination-parent-symlink'
  | 'not-directory'
  | 'unsafe-path'
  | 'object-symlink';

export type ExclusiveWriteResult =
  { ok: true } | { ok: false; reason: ExclusiveWriteFailure };

export type PrivateReadResult =
  | { ok: true; bytes: Buffer }
  | {
      ok: false;
      reason: 'missing' | 'symlink' | 'not-file' | 'unreadable' | 'oversize';
    };

/**
 * Private filesystem writes that refuse overwrite and symlink
 * traversal. Resource access only.
 */
export interface IPrivateExclusiveFileRepository {
  kind(path: string): PrivatePathKind;
  /**
   * Create one directory level. Parent must already be a real
   * directory. Refuses symlink targets and parents.
   */
  ensurePrivateDir(path: string): ExclusiveWriteResult;
  /**
   * Create `root/a/b/...` one level at a time. Refuses a symlink
   * at any existing component before creating the next.
   */
  ensurePrivateTree(root: string, relativeDir: string): ExclusiveWriteResult;
  assertSafeUnderRoot(root: string, target: string): ExclusiveWriteResult;
  writeExclusiveFile(path: string, bytes: Buffer): ExclusiveWriteResult;
  /**
   * Read a regular file without following a symlink. When
   * `maxBytes` is set, size is checked before the body is read.
   */
  readNoFollow(path: string, maxBytes?: number): PrivateReadResult;
  listNames(path: string): string[];
}

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

const kindOf = (path: string): PrivatePathKind => {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return 'symlink';
    if (st.isFile()) return 'file';
    if (st.isDirectory()) return 'directory';
    return 'other';
  } catch {
    return 'missing';
  }
};

/**
 * Uses lstat and O_EXCL|O_NOFOLLOW. Never follows a destination
 * symlink. Directory mode 0o700, file mode 0o600.
 */
@injectable()
export class PrivateExclusiveFileRepository implements IPrivateExclusiveFileRepository {
  /** @inheritDoc */
  kind(path: string): PrivatePathKind {
    return kindOf(path);
  }

  /** @inheritDoc */
  ensurePrivateDir(path: string): ExclusiveWriteResult {
    const current = kindOf(path);
    if (current === 'symlink') {
      return { ok: false, reason: 'destination-symlink' };
    }
    if (current === 'directory') return { ok: true };
    if (current !== 'missing') {
      return { ok: false, reason: 'not-directory' };
    }
    const parent = dirname(path);
    const parentKind = kindOf(parent);
    if (parentKind === 'missing') {
      return { ok: false, reason: 'destination-parent-missing' };
    }
    if (parentKind === 'symlink') {
      return { ok: false, reason: 'destination-parent-symlink' };
    }
    if (parentKind !== 'directory') {
      return { ok: false, reason: 'not-directory' };
    }
    mkdirSync(path, { mode: 0o700 });
    return { ok: true };
  }

  /** @inheritDoc */
  ensurePrivateTree(root: string, relativeDir: string): ExclusiveWriteResult {
    const rootKind = kindOf(root);
    if (rootKind === 'symlink') {
      return { ok: false, reason: 'destination-symlink' };
    }
    if (rootKind !== 'directory') {
      return { ok: false, reason: 'not-directory' };
    }
    if (relativeDir.length === 0) return { ok: true };
    const parts = relativeDir.split(sep).filter((part) => part.length > 0);
    if (parts.some((part) => part === '.' || part === '..')) {
      return { ok: false, reason: 'unsafe-path' };
    }
    let current = root;
    for (const part of parts) {
      current = join(current, part);
      const created = this.ensurePrivateDir(current);
      if (!created.ok) return created;
    }
    return { ok: true };
  }

  /** @inheritDoc */
  assertSafeUnderRoot(root: string, target: string): ExclusiveWriteResult {
    const rootResolved = resolve(root);
    const targetResolved = resolve(target);
    const rootKind = kindOf(rootResolved);
    if (rootKind === 'symlink') {
      return { ok: false, reason: 'destination-symlink' };
    }
    if (rootKind !== 'directory' && rootKind !== 'missing') {
      return { ok: false, reason: 'not-directory' };
    }
    if (rootResolved === targetResolved) return { ok: true };
    const rel = relative(rootResolved, targetResolved);
    if (
      rel.startsWith(`..${sep}`) ||
      rel === '..' ||
      rel.length === 0 ||
      rel.startsWith(sep)
    ) {
      return { ok: false, reason: 'unsafe-path' };
    }
    let current = rootResolved;
    for (const part of rel.split(sep)) {
      current = join(current, part);
      const currentKind = kindOf(current);
      if (currentKind === 'symlink') {
        return { ok: false, reason: 'object-symlink' };
      }
    }
    return { ok: true };
  }

  /** @inheritDoc */
  writeExclusiveFile(path: string, bytes: Buffer): ExclusiveWriteResult {
    const parent = dirname(path);
    const parentKind = kindOf(parent);
    if (parentKind === 'missing') {
      return { ok: false, reason: 'destination-parent-missing' };
    }
    if (parentKind === 'symlink') {
      return { ok: false, reason: 'destination-parent-symlink' };
    }
    if (parentKind !== 'directory') {
      return { ok: false, reason: 'not-directory' };
    }
    const targetKind = kindOf(path);
    if (targetKind === 'symlink') {
      return { ok: false, reason: 'destination-symlink' };
    }
    if (targetKind !== 'missing') {
      return { ok: false, reason: 'destination-exists' };
    }
    const flags =
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW;
    let fd: number | undefined;
    try {
      fd = openSync(path, flags, 0o600);
      let offset = 0;
      while (offset < bytes.length) {
        offset += writeSync(fd, bytes, offset, bytes.length - offset);
      }
      fsyncSync(fd);
      return { ok: true };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'ELOOP') {
        const again = kindOf(path);
        if (again === 'symlink') {
          return { ok: false, reason: 'destination-symlink' };
        }
        return { ok: false, reason: 'destination-exists' };
      }
      throw err;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  /** @inheritDoc */
  readNoFollow(path: string, maxBytes?: number): PrivateReadResult {
    const current = kindOf(path);
    if (current === 'missing') return { ok: false, reason: 'missing' };
    if (current === 'symlink') return { ok: false, reason: 'symlink' };
    if (current !== 'file') return { ok: false, reason: 'not-file' };
    const flags = constants.O_RDONLY | NOFOLLOW;
    let fd: number | undefined;
    try {
      fd = openSync(path, flags);
      const st = fstatSync(fd);
      if (!st.isFile()) return { ok: false, reason: 'not-file' };
      if (maxBytes !== undefined && st.size > maxBytes) {
        return { ok: false, reason: 'oversize' };
      }
      const chunks: Buffer[] = [];
      const buf = Buffer.alloc(64 * 1024);
      let total = 0;
      for (;;) {
        const n = readSync(fd, buf, 0, buf.length, null);
        if (n === 0) break;
        total += n;
        if (maxBytes !== undefined && total > maxBytes) {
          return { ok: false, reason: 'oversize' };
        }
        chunks.push(Buffer.from(buf.subarray(0, n)));
      }
      return { ok: true, bytes: Buffer.concat(chunks) };
    } catch {
      return { ok: false, reason: 'unreadable' };
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  /** @inheritDoc */
  listNames(path: string): string[] {
    if (kindOf(path) !== 'directory') return [];
    return readdirSync(path).sort();
  }
}
