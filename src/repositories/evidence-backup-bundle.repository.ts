import { inject, injectable } from 'inversify';
import { join } from 'path';
import { CHRONICLE_TOKENS } from '../tokens';
import { PortableEvidenceManifest } from '../types';
import {
  MAX_EVIDENCE_BACKUP_BYTES,
  MAX_EVIDENCE_BACKUP_MANIFEST_BYTES,
  MAX_EVIDENCE_BACKUP_RECEIPT_BYTES,
  isEvidenceBackupHash,
  isSafeObservationId,
  parsePortableEvidenceManifest,
} from '../utils/evidence-backup.utils';
import type { IPrivateExclusiveFileRepository } from './private-exclusive-file.repository';

export type BundleReadManifest =
  | { ok: true; manifest: PortableEvidenceManifest }
  | {
      ok: false;
      reason: 'missing' | 'invalid-manifest' | 'symlink' | 'oversize';
    };

export type BundleInventory =
  | { ok: true; objectHashes: string[]; receiptIds: string[] }
  | { ok: false; reason: 'symlink' | 'invalid-manifest' };

/**
 * Portable evidence backup directory. Layout:
 * `manifest.json`, `objects/sha256/<aa>/<hash>`,
 * `receipts/<observationId>.json`.
 *
 * Resource access only. Does not decide selection or restore policy.
 */
export interface IEvidenceBackupBundleRepository {
  manifestPath(backupDir: string): string;
  objectPath(backupDir: string, contentHash: string): string;
  receiptPath(backupDir: string, observationId: string): string;
  createRoot(
    backupDir: string,
  ): ReturnType<IPrivateExclusiveFileRepository['ensurePrivateDir']>;
  writeManifest(
    backupDir: string,
    manifest: PortableEvidenceManifest,
  ): ReturnType<IPrivateExclusiveFileRepository['writeExclusiveFile']>;
  writeObject(
    backupDir: string,
    contentHash: string,
    bytes: Buffer,
  ): ReturnType<IPrivateExclusiveFileRepository['writeExclusiveFile']>;
  writeReceipt(
    backupDir: string,
    observationId: string,
    bytes: Buffer,
  ): ReturnType<IPrivateExclusiveFileRepository['writeExclusiveFile']>;
  readManifest(backupDir: string): BundleReadManifest;
  readObject(
    backupDir: string,
    contentHash: string,
  ): ReturnType<IPrivateExclusiveFileRepository['readNoFollow']>;
  readReceipt(
    backupDir: string,
    observationId: string,
  ): ReturnType<IPrivateExclusiveFileRepository['readNoFollow']>;
  /**
   * List object hashes and receipt ids actually present. Refuses
   * symlink custody directories, including hash shards.
   */
  inventory(backupDir: string): BundleInventory;
}

/**
 * Writes a new bundle with exclusive private files. Reads refuse
 * symlink objects, receipts, and intermediate custody directories.
 * Manifest is written last by the caller so an unfinished directory
 * stays unusable.
 */
@injectable()
export class EvidenceBackupBundleRepository implements IEvidenceBackupBundleRepository {
  constructor(
    @inject(CHRONICLE_TOKENS.PrivateExclusiveFileRepository)
    private readonly _files: IPrivateExclusiveFileRepository,
  ) {}

  /** @inheritDoc */
  manifestPath(backupDir: string): string {
    return join(backupDir, 'manifest.json');
  }

  /** @inheritDoc */
  objectPath(backupDir: string, contentHash: string): string {
    return join(
      backupDir,
      'objects',
      'sha256',
      contentHash.slice(0, 2),
      contentHash,
    );
  }

  /** @inheritDoc */
  receiptPath(backupDir: string, observationId: string): string {
    return join(backupDir, 'receipts', `${observationId}.json`);
  }

  /** @inheritDoc */
  createRoot(
    backupDir: string,
  ): ReturnType<IPrivateExclusiveFileRepository['ensurePrivateDir']> {
    const created = this._files.ensurePrivateDir(backupDir);
    if (!created.ok) return created;
    const objects = this._files.ensurePrivateTree(backupDir, 'objects/sha256');
    if (!objects.ok) return objects;
    return this._files.ensurePrivateTree(backupDir, 'receipts');
  }

  /** @inheritDoc */
  writeManifest(
    backupDir: string,
    manifest: PortableEvidenceManifest,
  ): ReturnType<IPrivateExclusiveFileRepository['writeExclusiveFile']> {
    const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    return this._files.writeExclusiveFile(this.manifestPath(backupDir), bytes);
  }

  /** @inheritDoc */
  writeObject(
    backupDir: string,
    contentHash: string,
    bytes: Buffer,
  ): ReturnType<IPrivateExclusiveFileRepository['writeExclusiveFile']> {
    const shard = this._files.ensurePrivateTree(
      backupDir,
      join('objects', 'sha256', contentHash.slice(0, 2)),
    );
    if (!shard.ok) return shard;
    const dest = this.objectPath(backupDir, contentHash);
    const safe = this._files.assertSafeUnderRoot(backupDir, dest);
    if (!safe.ok) return safe;
    return this._files.writeExclusiveFile(dest, bytes);
  }

  /** @inheritDoc */
  writeReceipt(
    backupDir: string,
    observationId: string,
    bytes: Buffer,
  ): ReturnType<IPrivateExclusiveFileRepository['writeExclusiveFile']> {
    const receipts = this._files.ensurePrivateTree(backupDir, 'receipts');
    if (!receipts.ok) return receipts;
    const dest = this.receiptPath(backupDir, observationId);
    const safe = this._files.assertSafeUnderRoot(backupDir, dest);
    if (!safe.ok) return safe;
    return this._files.writeExclusiveFile(dest, bytes);
  }

  /** @inheritDoc */
  readManifest(backupDir: string): BundleReadManifest {
    const rootKind = this._files.kind(backupDir);
    if (rootKind === 'symlink') return { ok: false, reason: 'symlink' };
    const raw = this._files.readNoFollow(
      this.manifestPath(backupDir),
      MAX_EVIDENCE_BACKUP_MANIFEST_BYTES,
    );
    if (!raw.ok) {
      if (raw.reason === 'symlink') return { ok: false, reason: 'symlink' };
      if (raw.reason === 'oversize') return { ok: false, reason: 'oversize' };
      return { ok: false, reason: 'missing' };
    }
    try {
      const parsed: unknown = JSON.parse(raw.bytes.toString('utf8'));
      const manifest = parsePortableEvidenceManifest(parsed);
      if (!manifest) return { ok: false, reason: 'invalid-manifest' };
      return { ok: true, manifest };
    } catch {
      return { ok: false, reason: 'invalid-manifest' };
    }
  }

  /** @inheritDoc */
  readObject(
    backupDir: string,
    contentHash: string,
  ): ReturnType<IPrivateExclusiveFileRepository['readNoFollow']> {
    const dest = this.objectPath(backupDir, contentHash);
    const safe = this._files.assertSafeUnderRoot(backupDir, dest);
    if (!safe.ok) {
      return { ok: false, reason: 'symlink' };
    }
    return this._files.readNoFollow(dest, MAX_EVIDENCE_BACKUP_BYTES);
  }

  /** @inheritDoc */
  readReceipt(
    backupDir: string,
    observationId: string,
  ): ReturnType<IPrivateExclusiveFileRepository['readNoFollow']> {
    const dest = this.receiptPath(backupDir, observationId);
    const safe = this._files.assertSafeUnderRoot(backupDir, dest);
    if (!safe.ok) {
      return { ok: false, reason: 'symlink' };
    }
    return this._files.readNoFollow(dest, MAX_EVIDENCE_BACKUP_RECEIPT_BYTES);
  }

  /** @inheritDoc */
  inventory(backupDir: string): BundleInventory {
    const rootSafe = this._files.assertSafeUnderRoot(backupDir, backupDir);
    if (!rootSafe.ok) return { ok: false, reason: 'symlink' };
    const objectsRoot = join(backupDir, 'objects', 'sha256');
    const objectsSafe = this._files.assertSafeUnderRoot(backupDir, objectsRoot);
    if (!objectsSafe.ok) return { ok: false, reason: 'symlink' };
    const receiptsRoot = join(backupDir, 'receipts');
    const receiptsSafe = this._files.assertSafeUnderRoot(
      backupDir,
      receiptsRoot,
    );
    if (!receiptsSafe.ok) return { ok: false, reason: 'symlink' };

    const objectHashes: string[] = [];
    if (this._files.kind(objectsRoot) === 'directory') {
      for (const shard of this._files.listNames(objectsRoot)) {
        const shardPath = join(objectsRoot, shard);
        const shardSafe = this._files.assertSafeUnderRoot(backupDir, shardPath);
        if (!shardSafe.ok) return { ok: false, reason: 'symlink' };
        if (this._files.kind(shardPath) !== 'directory') {
          return { ok: false, reason: 'invalid-manifest' };
        }
        for (const name of this._files.listNames(shardPath)) {
          const objectPath = join(shardPath, name);
          if (this._files.kind(objectPath) === 'symlink') {
            return { ok: false, reason: 'symlink' };
          }
          if (!isEvidenceBackupHash(name) || name.slice(0, 2) !== shard) {
            return { ok: false, reason: 'invalid-manifest' };
          }
          objectHashes.push(name);
        }
      }
    }

    const receiptIds: string[] = [];
    if (this._files.kind(receiptsRoot) === 'directory') {
      for (const name of this._files.listNames(receiptsRoot)) {
        const receiptPath = join(receiptsRoot, name);
        if (this._files.kind(receiptPath) === 'symlink') {
          return { ok: false, reason: 'symlink' };
        }
        if (!name.endsWith('.json')) {
          return { ok: false, reason: 'invalid-manifest' };
        }
        const observationId = name.slice(0, -'.json'.length);
        if (!isSafeObservationId(observationId)) {
          return { ok: false, reason: 'invalid-manifest' };
        }
        receiptIds.push(observationId);
      }
    }
    return {
      ok: true,
      objectHashes: objectHashes.sort(),
      receiptIds: receiptIds.sort(),
    };
  }
}
