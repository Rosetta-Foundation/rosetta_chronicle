import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  fstatSync,
  writeFileSync,
  writeSync,
} from 'fs';
import { randomUUID } from 'node:crypto';
import { tryLock } from 'fs-native-extensions';
import { setTimeout as pause } from 'node:timers/promises';
import { join } from 'path';
import { injectable } from 'inversify';
import { ObserveConfig, ObserveScope } from '../types';
import { isRecord } from '../utils/chatgpt-export.utils';

export type ObserveConfigReadResolved =
  | { ok: true; config: ObserveConfig }
  | { ok: false; reason: 'missing' | 'unreadable' | 'invalid-shape' };

export type ObserveConfigExclusiveWrite =
  { ok: true } | { ok: false; reason: 'exists' | 'symlink' | 'unwritable' };

/**
 * Reads and writes the V1 observe config beside the private vault.
 *
 * Resource access only. Does not decide STOP/forget policy.
 */
export interface IObserveConfigRepository {
  /** Serialize config changes, forget and rollout publication across processes. */
  withWriter<T>(dataDir: string, operation: () => Promise<T>): Promise<T>;
  pathFor(dataDir: string): string;
  read(dataDir: string): Promise<ObserveConfig | null>;
  /**
   * Diagnostic read. Successful JSON parse is not enough — the
   * document must be a v1 config with shaped scopes. Legacy `read`
   * is unchanged.
   */
  readResolved(dataDir: string): Promise<ObserveConfigReadResolved>;
  write(dataDir: string, config: ObserveConfig): Promise<void>;
  /**
   * Create config.json only when it is absent. Never overwrites,
   * never follows a symlink, and never merges into an existing file.
   */
  writeExclusive(
    dataDir: string,
    config: ObserveConfig,
  ): Promise<ObserveConfigExclusiveWrite>;
}

const isScope = (value: unknown): value is ObserveScope => {
  if (!isRecord(value)) return false;
  return (
    typeof value['id'] === 'string' &&
    value['id'].length > 0 &&
    (value['kind'] === 'file' || value['kind'] === 'directory') &&
    typeof value['path'] === 'string' &&
    typeof value['stopped'] === 'boolean' &&
    typeof value['forgotten'] === 'boolean'
  );
};

export const isObserveConfigShape = (
  value: unknown,
): value is ObserveConfig => {
  if (!isRecord(value)) return false;
  if (value['version'] !== 1) return false;
  if (typeof value['stopped'] !== 'boolean') return false;
  if (!Array.isArray(value['scopes'])) return false;
  return value['scopes'].every(isScope);
};

/**
 * `config.json` in the operator-chosen data directory.
 */
@injectable()
export class ObserveConfigRepository implements IObserveConfigRepository {
  async withWriter<T>(
    dataDir: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const fd = openSync(
      join(dataDir, '.observe.lock'),
      constants.O_RDWR |
        constants.O_CREAT |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    );
    try {
      if (!fstatSync(fd).isFile()) throw Error('invalid lock');
      for (let retry = 0; !tryLock(fd); retry++) {
        if (retry >= 200) throw Error('store busy');
        await pause(25);
      }
      return await operation();
    } finally {
      closeSync(fd);
    }
  }

  /** @inheritDoc */
  pathFor(dataDir: string): string {
    return join(dataDir, 'config.json');
  }

  /** @inheritDoc */
  async read(dataDir: string): Promise<ObserveConfig | null> {
    const p = this.pathFor(dataDir);
    if (!existsSync(p)) return null;
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as ObserveConfig;
    } catch {
      return null;
    }
  }

  /** @inheritDoc */
  async readResolved(dataDir: string): Promise<ObserveConfigReadResolved> {
    const p = this.pathFor(dataDir);
    let st;
    try {
      st = lstatSync(p);
    } catch {
      return { ok: false, reason: 'missing' };
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      return { ok: false, reason: 'unreadable' };
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(p, 'utf8'));
      if (!isObserveConfigShape(parsed)) {
        return { ok: false, reason: 'invalid-shape' };
      }
      return { ok: true, config: parsed };
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
  }

  /** @inheritDoc */
  async write(dataDir: string, config: ObserveConfig): Promise<void> {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const temp = join(dataDir, '.config-' + randomUUID());
    writeFileSync(temp, JSON.stringify(config, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    renameSync(temp, this.pathFor(dataDir));
  }

  /** @inheritDoc */
  async writeExclusive(
    dataDir: string,
    config: ObserveConfig,
  ): Promise<ObserveConfigExclusiveWrite> {
    const dest = this.pathFor(dataDir);
    try {
      const dirSt = lstatSync(dataDir);
      if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
        return { ok: false, reason: 'unwritable' };
      }
    } catch {
      return { ok: false, reason: 'unwritable' };
    }
    try {
      const st = lstatSync(dest);
      if (st.isSymbolicLink()) return { ok: false, reason: 'symlink' };
      return { ok: false, reason: 'exists' };
    } catch {
      // absent is the exclusive-create path
    }
    const bytes = Buffer.from(`${JSON.stringify(config, null, 2)}\n`, 'utf8');
    const flags =
      constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      (constants.O_NOFOLLOW ?? 0);
    let fd: number | undefined;
    try {
      fd = openSync(dest, flags, 0o600);
      let offset = 0;
      while (offset < bytes.length) {
        offset += writeSync(fd, bytes, offset, bytes.length - offset);
      }
      fsyncSync(fd);
      return { ok: true };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'ELOOP') {
        try {
          if (lstatSync(dest).isSymbolicLink()) {
            return { ok: false, reason: 'symlink' };
          }
        } catch {
          return { ok: false, reason: 'unwritable' };
        }
        return { ok: false, reason: 'exists' };
      }
      return { ok: false, reason: 'unwritable' };
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}
