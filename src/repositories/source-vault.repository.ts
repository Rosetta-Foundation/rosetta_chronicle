import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'fs';
import { dirname, join } from 'path';
import { createHash } from 'crypto';
import { injectable } from 'inversify';

/**
 * Content-addressed store for observed source bytes.
 *
 * Objects are canonical evidence. Identity is SHA-256 of exact bytes.
 * Copy-if-new; never interprets content. Not a Git repository.
 */
export type VaultGetVerified =
  | { ok: true; bytes: Buffer; byteLength: number }
  | {
      ok: false;
      reason: 'invalid-hash' | 'missing' | 'oversize' | 'hash-mismatch';
      byteLength?: number;
    };

export interface ISourceVaultRepository {
  objectPath(vaultRoot: string, contentHash: string): string;
  putIfNew(
    vaultRoot: string,
    contentHash: string,
    bytes: Buffer,
  ): Promise<{ existed: boolean }>;
  get(vaultRoot: string, contentHash: string): Promise<Buffer | null>;
  /**
   * Bounded verified read. Stats size before allocating the body,
   * then recomputes SHA-256. A matching pathname is not proof.
   */
  getVerified(
    vaultRoot: string,
    contentHash: string,
    maxBytes: number,
  ): Promise<VaultGetVerified>;
  /**
   * Verified read that refuses a symlink object or intermediate
   * custody directory, including the hash shard. A matching
   * pathname is not proof, and a followed link is not vault custody.
   */
  getVerifiedNoFollow(
    vaultRoot: string,
    contentHash: string,
    maxBytes: number,
  ): Promise<VaultGetVerified | { ok: false; reason: 'symlink' }>;
  /**
   * Restore write: exclusive create, or accept an existing object
   * only when its verified bytes already match. Never follows or
   * replaces a symlink, including hash-shard directories.
   */
  putRestoreSafe(
    vaultRoot: string,
    contentHash: string,
    bytes: Buffer,
  ): Promise<
    | { ok: true; existed: boolean }
    | {
        ok: false;
        reason: 'invalid-hash' | 'symlink' | 'hash-mismatch' | 'not-file';
      }
  >;
  unlink(vaultRoot: string, contentHash: string): Promise<void>;
  objectCount(vaultRoot: string): Promise<number>;
}

const HASH = /^[a-f0-9]{64}$/;

/**
 * Filesystem vault: `objects/sha256/<aa>/<hash>`.
 *
 * Restricts directory mode to 0o700 when creating. Does not encrypt;
 * V1 encryption is the host OS disk.
 */
@injectable()
export class SourceVaultRepository implements ISourceVaultRepository {
  /** @inheritDoc */
  objectPath(vaultRoot: string, contentHash: string): string {
    return join(
      vaultRoot,
      'objects',
      'sha256',
      contentHash.slice(0, 2),
      contentHash,
    );
  }

  /** @inheritDoc */
  async putIfNew(
    vaultRoot: string,
    contentHash: string,
    bytes: Buffer,
  ): Promise<{ existed: boolean }> {
    if (!HASH.test(contentHash)) {
      throw new Error('invalid content hash');
    }
    const dest = this.objectPath(vaultRoot, contentHash);
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    if (existsSync(dest)) return { existed: true };
    writeFileSync(dest, bytes, { mode: 0o600 });
    return { existed: false };
  }

  /** @inheritDoc */
  async get(vaultRoot: string, contentHash: string): Promise<Buffer | null> {
    if (!HASH.test(contentHash)) return null;
    const dest = this.objectPath(vaultRoot, contentHash);
    if (!existsSync(dest)) return null;
    return readFileSync(dest);
  }

  /** @inheritDoc */
  async getVerified(
    vaultRoot: string,
    contentHash: string,
    maxBytes: number,
  ): Promise<VaultGetVerified> {
    if (!HASH.test(contentHash)) return { ok: false, reason: 'invalid-hash' };
    const dest = this.objectPath(vaultRoot, contentHash);
    if (!existsSync(dest)) return { ok: false, reason: 'missing' };
    const size = statSync(dest).size;
    if (size > maxBytes) {
      return { ok: false, reason: 'oversize', byteLength: size };
    }
    const bytes = readFileSync(dest);
    if (sha256Bytes(bytes) !== contentHash) {
      return { ok: false, reason: 'hash-mismatch', byteLength: bytes.length };
    }
    return { ok: true, bytes, byteLength: bytes.length };
  }

  /** @inheritDoc */
  async getVerifiedNoFollow(
    vaultRoot: string,
    contentHash: string,
    maxBytes: number,
  ): Promise<VaultGetVerified | { ok: false; reason: 'symlink' }> {
    if (!HASH.test(contentHash)) return { ok: false, reason: 'invalid-hash' };
    const custody = inspectCustody(vaultRoot, contentHash, false);
    if (custody === 'symlink') return { ok: false, reason: 'symlink' };
    if (custody !== 'ok') return { ok: false, reason: 'missing' };
    const dest = this.objectPath(vaultRoot, contentHash);
    let st;
    try {
      st = lstatSync(dest);
    } catch {
      return { ok: false, reason: 'missing' };
    }
    if (st.isSymbolicLink()) return { ok: false, reason: 'symlink' };
    if (!st.isFile()) return { ok: false, reason: 'missing' };
    if (st.size > maxBytes) {
      return { ok: false, reason: 'oversize', byteLength: st.size };
    }
    const bytes = readNoFollowFile(dest, maxBytes);
    if (!bytes) return { ok: false, reason: 'missing' };
    if (bytes.length > maxBytes) {
      return { ok: false, reason: 'oversize', byteLength: bytes.length };
    }
    if (sha256Bytes(bytes) !== contentHash) {
      return { ok: false, reason: 'hash-mismatch', byteLength: bytes.length };
    }
    return { ok: true, bytes, byteLength: bytes.length };
  }

  /** @inheritDoc */
  async putRestoreSafe(
    vaultRoot: string,
    contentHash: string,
    bytes: Buffer,
  ): Promise<
    | { ok: true; existed: boolean }
    | {
        ok: false;
        reason: 'invalid-hash' | 'symlink' | 'hash-mismatch' | 'not-file';
      }
  > {
    if (!HASH.test(contentHash)) {
      return { ok: false, reason: 'invalid-hash' };
    }
    if (sha256Bytes(bytes) !== contentHash) {
      return { ok: false, reason: 'hash-mismatch' };
    }
    const custody = inspectCustody(vaultRoot, contentHash, true);
    if (custody === 'symlink') return { ok: false, reason: 'symlink' };
    if (custody !== 'ok') return { ok: false, reason: 'not-file' };
    const dest = this.objectPath(vaultRoot, contentHash);
    let existing;
    try {
      existing = lstatSync(dest);
    } catch {
      existing = undefined;
    }
    if (existing) {
      if (existing.isSymbolicLink()) return { ok: false, reason: 'symlink' };
      if (!existing.isFile()) return { ok: false, reason: 'not-file' };
      const current = readNoFollowFile(dest, bytes.length);
      if (!current || sha256Bytes(current) !== contentHash) {
        return { ok: false, reason: 'hash-mismatch' };
      }
      if (current.length !== bytes.length) {
        return { ok: false, reason: 'hash-mismatch' };
      }
      return { ok: true, existed: true };
    }
    writeExclusiveNoFollow(dest, bytes);
    return { ok: true, existed: false };
  }

  /** @inheritDoc */
  async unlink(vaultRoot: string, contentHash: string): Promise<void> {
    const dest = this.objectPath(vaultRoot, contentHash);
    if (existsSync(dest)) unlinkSync(dest);
  }

  /** @inheritDoc */
  async objectCount(vaultRoot: string): Promise<number> {
    const root = join(vaultRoot, 'objects', 'sha256');
    if (!existsSync(root)) return 0;
    return readdirSync(root, { recursive: true })
      .map((n) => String(n).split('/').pop() ?? '')
      .filter((n) => HASH.test(n)).length;
  }
}

export function sha256Bytes(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const NOFOLLOW = constants.O_NOFOLLOW ?? 0;

const dirKind = (
  path: string,
): 'missing' | 'directory' | 'symlink' | 'other' => {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return 'symlink';
    if (st.isDirectory()) return 'directory';
    return 'other';
  } catch {
    return 'missing';
  }
};

const ensureDirNoFollow = (path: string): 'ok' | 'symlink' | 'not-file' => {
  const kind = dirKind(path);
  if (kind === 'symlink') return 'symlink';
  if (kind === 'directory') return 'ok';
  if (kind !== 'missing') return 'not-file';
  try {
    mkdirSync(path, { mode: 0o700 });
    return 'ok';
  } catch {
    const again = dirKind(path);
    if (again === 'symlink') return 'symlink';
    if (again === 'directory') return 'ok';
    return 'not-file';
  }
};

/**
 * Walk vault, objects, sha256, and the hash shard. `create` builds
 * missing directories one level at a time and never follows a link.
 */
const inspectCustody = (
  vaultRoot: string,
  contentHash: string,
  create: boolean,
): 'ok' | 'missing' | 'symlink' | 'not-file' => {
  const shard = contentHash.slice(0, 2);
  const chain = [
    vaultRoot,
    join(vaultRoot, 'objects'),
    join(vaultRoot, 'objects', 'sha256'),
    join(vaultRoot, 'objects', 'sha256', shard),
  ];
  for (const path of chain) {
    const kind = dirKind(path);
    if (kind === 'symlink') return 'symlink';
    if (kind === 'directory') continue;
    if (kind === 'other') return 'not-file';
    if (!create) return 'missing';
    const ensured = ensureDirNoFollow(path);
    if (ensured !== 'ok') return ensured;
  }
  return 'ok';
};

const readNoFollowFile = (path: string, maxBytes: number): Buffer | null => {
  const flags = constants.O_RDONLY | NOFOLLOW;
  let fd: number | undefined;
  try {
    fd = openSync(path, flags);
    const chunks: Buffer[] = [];
    const buf = Buffer.alloc(64 * 1024);
    let total = 0;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > maxBytes) return null;
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
};

const writeExclusiveNoFollow = (path: string, bytes: Buffer): void => {
  const flags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW;
  const fd = openSync(path, flags, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};
