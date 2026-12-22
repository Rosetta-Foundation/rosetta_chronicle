import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import { CodexReceiptV1 } from '../types';
import { digest, MAX_ROLLOUT_BYTES, receiptId } from '../utils/codex.utils';
import type { ISourceVaultRepository } from './source-vault.repository';
import { isObservationReceiptShape } from './observation-receipt.repository';

/** The caller holds the store writer lock throughout staging and publication. */
export interface ICodexRolloutRepository {
  checkStore(dir: string): void;
  sample(path: string): Buffer | null;
  commit(dir: string, receipt: CodexReceiptV1, bytes: Buffer): Promise<void>;
  recover(dir: string, scope: string): Promise<boolean>;
}

function privateDir(path: string, create = false) {
  if (create) mkdirSync(path, { recursive: true, mode: 0o700 });
  const st = lstatSync(path);
  if (
    !st.isDirectory() ||
    st.mode & 0o077 ||
    realpathSync(path) !== resolve(path)
  )
    throw Error('custody');
}

function syncDir(path: string) {
  const fd = openSync(
    path,
    constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function remove(path: string) {
  try {
    unlinkSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

function staged(path: string, max: number): Buffer | undefined {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isFile() || st.size > max) throw Error('stage');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Commit protocol for one rollout suffix. A flushed intent precedes any raw
 * stage. Publish immutable bytes before the receipt, which is the cursor.
 * A retry can finish even if the original source has since disappeared.
 */
@injectable()
export class CodexRolloutRepository implements ICodexRolloutRepository {
  constructor(
    @inject(CHRONICLE_TOKENS.SourceVaultRepository)
    private readonly _vault: ISourceVaultRepository,
  ) {}

  checkStore(dir: string) {
    privateDir(dir);
    for (const sub of ['receipts', 'vault']) {
      const path = join(dir, sub);
      if (lstatSync(path, { throwIfNoEntry: false })) privateDir(path);
    }
  }

  sample(path: string) {
    const before = lstatSync(path, { bigint: true });
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      realpathSync(path) !== path ||
      before.size > MAX_ROLLOUT_BYTES
    )
      throw Error('unsafe source');
    const fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
    const stable = () => {
      const st = fstatSync(fd, { bigint: true });
      return (
        before.dev === st.dev &&
        before.ino === st.ino &&
        before.size === st.size &&
        before.ctimeNs === st.ctimeNs &&
        before.mtimeNs === st.mtimeNs
      );
    };
    try {
      if (!stable()) return null;
      const bytes = Buffer.alloc(Number(before.size));
      for (let i = 0; i < bytes.length;) {
        const n = readSync(fd, bytes, i, bytes.length - i, null);
        if (!n) return null;
        i += n;
      }
      return stable() ? bytes : null;
    } finally {
      closeSync(fd);
    }
  }

  async commit(dir: string, r: CodexReceiptV1, bytes: Buffer) {
    const base = join(dir, '.' + r.scopeId);
    writeFileSync(base + '.tmp', JSON.stringify(r), {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    renameSync(base + '.tmp', base + '.pending');
    syncDir(dir);
    writeFileSync(base + '.part', bytes, {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    if (!(await this.recover(dir, r.scopeId))) throw Error('incomplete stage');
  }

  async recover(dir: string, scope: string) {
    const base = join(dir, '.' + scope);
    remove(base + '.tmp');
    const raw = staged(base + '.pending', 65536);
    if (!raw) return false;
    const r: CodexReceiptV1 = JSON.parse(raw.toString('utf8'));
    if (
      !isObservationReceiptShape(r) ||
      r.scopeId !== scope ||
      r.observationId !== receiptId(r) ||
      !Number.isSafeInteger(r.codex.sequence) ||
      r.bytes > MAX_ROLLOUT_BYTES
    )
      throw Error('intent');
    const part = base + '.part';
    const chunk = staged(part, MAX_ROLLOUT_BYTES);
    if (!chunk || chunk.length < r.bytes) {
      // No complete staged write yet. The committed cursor hasn't moved.
      remove(part);
      remove(base + '.pending');
      return false;
    }
    if (chunk.length !== r.bytes || digest(chunk) !== r.contentHash)
      throw Error('stage integrity');
    const root = join(dir, 'vault');
    const dest = this._vault.objectPath(root, r.contentHash);
    for (const path of [
      root,
      join(root, 'objects'),
      join(root, 'objects', 'sha256'),
      dirname(dest),
      join(dir, 'receipts'),
    ])
      privateDir(path, true);
    if (!lstatSync(dest, { throwIfNoEntry: false })) {
      linkSync(part, dest);
      syncDir(dirname(dest));
    }
    const verified = await this._vault.getVerifiedNoFollow(
      root,
      r.contentHash,
      r.bytes,
    );
    if (!verified.ok) throw Error('vault integrity');
    const receipt = join(dir, 'receipts', r.observationId + '.json');
    if (!lstatSync(receipt, { throwIfNoEntry: false })) {
      linkSync(base + '.pending', receipt);
      syncDir(dirname(receipt));
    } else if (!staged(receipt, 65536)?.equals(raw))
      throw Error('receipt conflict');
    remove(part);
    remove(base + '.pending');
    syncDir(dir);
    return true;
  }
}
