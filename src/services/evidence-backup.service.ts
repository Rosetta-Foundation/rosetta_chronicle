import { inject, injectable } from 'inversify';
import { dirname, join, resolve } from 'path';
import { CHRONICLE_TOKENS } from '../tokens';
import {
  EvidenceBackupCommand,
  EvidenceBackupCommandResult,
  EvidenceBackupFailure,
  EvidenceBackupInput,
  EvidenceBackupResult,
  EvidenceRecoverInput,
  EvidenceRecoverResult,
  EvidenceRestoreInput,
  EvidenceRestoreResult,
  PortableEvidenceManifest,
  PortableEvidenceScope,
} from '../types';
import type { IObserveConfigRepository } from '../repositories/observe-config.repository';
import type { IObservationReceiptRepository } from '../repositories/observation-receipt.repository';
import { isObservationReceiptShape } from '../repositories/observation-receipt.repository';
import type { ISourceVaultRepository } from '../repositories/source-vault.repository';
import { sha256Bytes } from '../repositories/source-vault.repository';
import type { IEvidenceBackupBundleRepository } from '../repositories/evidence-backup-bundle.repository';
import type { IPrivateExclusiveFileRepository } from '../repositories/private-exclusive-file.repository';
import {
  MAX_EVIDENCE_BACKUP_AGGREGATE_BYTES,
  MAX_EVIDENCE_BACKUP_BYTES,
  MAX_EVIDENCE_BACKUP_RECEIPT_BYTES,
  MAX_EVIDENCE_BACKUP_RECEIPTS,
  evidenceBackupFail,
  isEvidenceBackupHash,
  isMatchedStoppedSyntheticConfig,
  isPathInside,
  isSafeObservationId,
  isSafeScopeId,
  portableManifestIntegrityError,
  receiptCitesSelection,
  restoredObserveConfig,
  uniqueSorted,
} from '../utils/evidence-backup.utils';

/**
 * Portable local backup, verified restore, and original-byte
 * recovery of explicitly selected vault evidence.
 *
 * Uses existing vault objects and observation receipts. Does not
 * re-observe live sources, interpret conversation content, or write
 * Activity. Failures stay operator-actionable and omit paths and
 * bodies.
 */
export interface IEvidenceBackupService {
  handle(command: EvidenceBackupCommand): Promise<EvidenceBackupCommandResult>;
}

const vaultRootOf = (dataDir: string): string => join(dataDir, 'vault');

const custodyPaths = (dataDir: string): string[] => [
  join(dataDir, 'config.json'),
  vaultRootOf(dataDir),
  join(dataDir, 'vault', 'objects'),
  join(dataDir, 'vault', 'objects', 'sha256'),
  join(dataDir, 'receipts'),
];

const fail = evidenceBackupFail;

type VerifiedBundle =
  | { ok: true; manifest: PortableEvidenceManifest }
  | { ok: false; failure: EvidenceBackupFailure };

/**
 * Orchestrates selection, digest/size verification, exclusive
 * writes, and restore without live ingestion.
 */
@injectable()
export class EvidenceBackupService implements IEvidenceBackupService {
  constructor(
    @inject(CHRONICLE_TOKENS.ObserveConfigRepository)
    private readonly _config: IObserveConfigRepository,
    @inject(CHRONICLE_TOKENS.ObservationReceiptRepository)
    private readonly _receipts: IObservationReceiptRepository,
    @inject(CHRONICLE_TOKENS.SourceVaultRepository)
    private readonly _vault: ISourceVaultRepository,
    @inject(CHRONICLE_TOKENS.EvidenceBackupBundleRepository)
    private readonly _bundle: IEvidenceBackupBundleRepository,
    @inject(CHRONICLE_TOKENS.PrivateExclusiveFileRepository)
    private readonly _files: IPrivateExclusiveFileRepository,
  ) {}

  /** @inheritDoc */
  async handle(
    command: EvidenceBackupCommand,
  ): Promise<EvidenceBackupCommandResult> {
    try {
      switch (command.op) {
        case 'backup':
          return await this.backup(command);
        case 'restore':
          return await this.restore(command);
        case 'recover':
          return await this.recover(command);
      }
    } catch {
      return fail('integrity', 'operation-failed');
    }
  }

  private async backup(
    input: EvidenceBackupInput,
  ): Promise<EvidenceBackupResult> {
    const dataDir = input.dataDir.trim();
    const outputDir = input.outputDir.trim();
    if (dataDir.length === 0) return fail('invalid', 'empty-data-dir');
    if (outputDir.length === 0) return fail('invalid', 'empty-output');
    const scopeIds = uniqueSorted(
      input.scopeIds.map((id) => id.trim()).filter((id) => id.length > 0),
    );
    if (scopeIds.length === 0) return fail('invalid', 'empty-scope');
    if (!scopeIds.every(isSafeScopeId)) {
      return fail('invalid', 'invalid-scope-id');
    }
    const hashes = (input.contentHashes ?? []).map((hash) =>
      hash.trim().toLowerCase(),
    );
    if (hashes.some((hash) => !isEvidenceBackupHash(hash))) {
      return fail('invalid', 'invalid-hash');
    }
    const selectedHashes = hashes.length > 0 ? uniqueSorted(hashes) : null;

    const dataKind = this._files.kind(dataDir);
    if (dataKind === 'missing') return fail('not-found', 'data-dir-missing');
    if (dataKind === 'symlink') return fail('invalid', 'data-dir-symlink');
    if (dataKind !== 'directory') return fail('invalid', 'data-dir-missing');
    const custody = this.custodySymlink(dataDir);
    if (custody) return custody;

    const outputKind = this._files.kind(outputDir);
    if (outputKind === 'symlink') return fail('conflict', 'backup-exists');
    if (outputKind !== 'missing') return fail('conflict', 'backup-exists');
    const parentKind = this._files.kind(dirname(resolve(outputDir)));
    if (parentKind === 'missing') {
      return fail('invalid', 'backup-parent-missing');
    }
    if (parentKind === 'symlink') {
      return fail('invalid', 'backup-parent-symlink');
    }
    if (isPathInside(dataDir, outputDir)) {
      return fail('invalid', 'output-inside-data-dir');
    }

    const configRead = await this._config.readResolved(dataDir);
    if (!configRead.ok) {
      if (configRead.reason === 'missing')
        return fail('no-config', 'no-config');
      return fail('invalid', 'invalid-config');
    }
    const scopes: PortableEvidenceScope[] = [];
    for (const scopeId of scopeIds) {
      const scope = configRead.config.scopes.find(
        (item) => item.id === scopeId,
      );
      if (!scope) return fail('not-found', 'unknown-scope');
      if (scope.forgotten) return fail('withheld', 'forgotten-scope');
      scopes.push({
        id: scope.id,
        kind: scope.kind,
        stopped: scope.stopped,
        forgotten: scope.forgotten,
      });
    }

    const inventory = await this._receipts.listResolvedNoFollow(
      dataDir,
      MAX_EVIDENCE_BACKUP_RECEIPTS,
      MAX_EVIDENCE_BACKUP_RECEIPT_BYTES,
    );
    if (inventory.truncated || inventory.invalid > 0) {
      return fail('integrity', 'incomplete-inventory');
    }

    const scopeSet = new Set(scopeIds);
    const hashSet = selectedHashes ? new Set(selectedHashes) : null;
    const selected = inventory.receipts.filter((receipt) =>
      receiptCitesSelection(receipt, scopeSet, hashSet),
    );
    if (selectedHashes) {
      const cited = new Set(selected.map((receipt) => receipt.contentHash));
      if (selectedHashes.some((hash) => !cited.has(hash))) {
        return fail('not-found', 'hash-not-selected');
      }
    }

    const objectSizes = new Map<string, number>();
    let aggregate = 0;
    for (const receipt of selected) {
      if (!isSafeObservationId(receipt.observationId)) {
        return fail('integrity', 'unsafe-observation-id');
      }
      const shard = this.shardSymlink(dataDir, receipt.contentHash);
      if (shard) return shard;
      const existingSize = objectSizes.get(receipt.contentHash);
      if (existingSize !== undefined) {
        if (existingSize !== receipt.bytes) {
          return fail('integrity', 'size-mismatch');
        }
        continue;
      }
      const verified = await this._vault.getVerifiedNoFollow(
        vaultRootOf(dataDir),
        receipt.contentHash,
        MAX_EVIDENCE_BACKUP_BYTES,
      );
      if (!verified.ok) {
        if (verified.reason === 'symlink') {
          return fail('integrity', 'object-symlink');
        }
        if (verified.reason === 'oversize')
          return fail('integrity', 'oversize');
        if (verified.reason === 'hash-mismatch') {
          return fail('integrity', 'hash-mismatch');
        }
        return fail('integrity', 'missing-object');
      }
      if (verified.byteLength !== receipt.bytes) {
        return fail('integrity', 'size-mismatch');
      }
      aggregate += verified.byteLength;
      if (aggregate > MAX_EVIDENCE_BACKUP_AGGREGATE_BYTES) {
        return fail('integrity', 'aggregate-oversize');
      }
      objectSizes.set(receipt.contentHash, verified.byteLength);
    }

    for (const receipt of selected) {
      const raw = this._files.readNoFollow(
        this._receipts.receiptPath(dataDir, receipt.observationId),
        MAX_EVIDENCE_BACKUP_RECEIPT_BYTES,
      );
      if (!raw.ok) {
        if (raw.reason === 'oversize') return fail('integrity', 'oversize');
        return fail('integrity', 'receipt-missing');
      }
    }

    const created = this._bundle.createRoot(outputDir);
    if (!created.ok) {
      if (created.reason === 'destination-parent-missing') {
        return fail('invalid', 'backup-parent-missing');
      }
      if (created.reason === 'destination-parent-symlink') {
        return fail('invalid', 'backup-parent-symlink');
      }
      return fail('conflict', 'backup-exists');
    }

    const receiptRefs: PortableEvidenceManifest['receipts'] = [];
    for (const [contentHash, expectedSize] of objectSizes) {
      const verified = await this._vault.getVerifiedNoFollow(
        vaultRootOf(dataDir),
        contentHash,
        MAX_EVIDENCE_BACKUP_BYTES,
      );
      if (!verified.ok || verified.byteLength !== expectedSize) {
        return fail('integrity', 'incomplete-backup');
      }
      const wrote = this._bundle.writeObject(
        outputDir,
        contentHash,
        verified.bytes,
      );
      if (!wrote.ok) {
        return fail('integrity', 'incomplete-backup');
      }
    }
    for (const receipt of selected) {
      const raw = this._files.readNoFollow(
        this._receipts.receiptPath(dataDir, receipt.observationId),
        MAX_EVIDENCE_BACKUP_RECEIPT_BYTES,
      );
      if (!raw.ok) return fail('integrity', 'incomplete-backup');
      const wrote = this._bundle.writeReceipt(
        outputDir,
        receipt.observationId,
        raw.bytes,
      );
      if (!wrote.ok) return fail('integrity', 'incomplete-backup');
      receiptRefs.push({
        observationId: receipt.observationId,
        scopeId: receipt.scopeId,
        contentHash: receipt.contentHash,
        bytes: receipt.bytes,
        sha256: sha256Bytes(raw.bytes),
      });
    }
    const manifest: PortableEvidenceManifest = {
      version: 1,
      kind: 'chronicle-portable-evidence-backup',
      createdAt: input.createdAt ?? new Date().toISOString(),
      selection: {
        scopeIds,
        contentHashes: selectedHashes,
      },
      scopes,
      objects: [...objectSizes.entries()]
        .map(([contentHash, bytes]) => ({ contentHash, bytes }))
        .sort((a, b) => a.contentHash.localeCompare(b.contentHash)),
      receipts: receiptRefs.sort((a, b) =>
        a.observationId.localeCompare(b.observationId),
      ),
    };
    const wroteManifest = this._bundle.writeManifest(outputDir, manifest);
    if (!wroteManifest.ok) {
      return fail('integrity', 'incomplete-backup');
    }
    const verified = this.verifyBundle(outputDir);
    if (!verified.ok) return verified.failure;
    return {
      status: 'ok',
      scopeCount: scopes.length,
      objectCount: objectSizes.size,
      receiptCount: receiptRefs.length,
      bytes: aggregate,
    };
  }

  private async restore(
    input: EvidenceRestoreInput,
  ): Promise<EvidenceRestoreResult> {
    const backupDir = input.backupDir.trim();
    const dataDir = input.dataDir.trim();
    if (backupDir.length === 0) return fail('invalid', 'empty-backup-dir');
    if (dataDir.length === 0) return fail('invalid', 'empty-data-dir');

    const backupKind = this._files.kind(backupDir);
    if (backupKind === 'missing') return fail('not-found', 'backup-missing');
    if (backupKind === 'symlink') return fail('invalid', 'backup-symlink');
    if (backupKind !== 'directory') return fail('invalid', 'backup-missing');
    if (isPathInside(backupDir, dataDir)) {
      return fail('invalid', 'data-dir-inside-backup');
    }

    const verified = this.verifyBundle(backupDir);
    if (!verified.ok) return verified.failure;
    const manifest = verified.manifest;

    const destKind = this._files.kind(dataDir);
    if (destKind === 'symlink') return fail('invalid', 'data-dir-symlink');
    if (destKind === 'missing') {
      const ensured = this._files.ensurePrivateDir(dataDir);
      if (!ensured.ok) {
        if (ensured.reason === 'destination-parent-symlink') {
          return fail('invalid', 'backup-parent-symlink');
        }
        return fail('invalid', 'data-dir-missing');
      }
    } else if (destKind !== 'directory') {
      return fail('invalid', 'data-dir-missing');
    }

    const configGate = await this.inspectRestoreConfig(
      dataDir,
      manifest.scopes,
    );
    if (configGate) return configGate;

    const custody = this.custodySymlink(dataDir, true);
    if (custody) return custody;
    for (const object of manifest.objects) {
      const shard = this.shardSymlink(dataDir, object.contentHash);
      if (shard) return shard;
    }

    let objectsWritten = 0;
    let objectsAlreadyPresent = 0;
    for (const object of manifest.objects) {
      const raw = this._bundle.readObject(backupDir, object.contentHash);
      if (!raw.ok) {
        if (raw.reason === 'oversize') return fail('integrity', 'oversize');
        return fail('integrity', 'missing-object');
      }
      if (sha256Bytes(raw.bytes) !== object.contentHash) {
        return fail('integrity', 'hash-mismatch');
      }
      if (raw.bytes.length !== object.bytes) {
        return fail('integrity', 'size-mismatch');
      }
      const put = await this._vault.putRestoreSafe(
        vaultRootOf(dataDir),
        object.contentHash,
        raw.bytes,
      );
      if (!put.ok) {
        if (put.reason === 'symlink')
          return fail('integrity', 'object-symlink');
        return fail('conflict', 'object-conflict');
      }
      if (put.existed) objectsAlreadyPresent += 1;
      else objectsWritten += 1;
    }

    let receiptsWritten = 0;
    let receiptsAlreadyPresent = 0;
    const receiptsDir = this._files.ensurePrivateTree(dataDir, 'receipts');
    if (!receiptsDir.ok) {
      return fail('integrity', 'destination-symlink');
    }
    for (const ref of manifest.receipts) {
      const raw = this._bundle.readReceipt(backupDir, ref.observationId);
      if (!raw.ok) return fail('integrity', 'receipt-missing');
      if (sha256Bytes(raw.bytes) !== ref.sha256) {
        return fail('integrity', 'receipt-mismatch');
      }
      const dest = this._receipts.receiptPath(dataDir, ref.observationId);
      const existing = this._files.readNoFollow(
        dest,
        MAX_EVIDENCE_BACKUP_RECEIPT_BYTES,
      );
      if (existing.ok) {
        if (!existing.bytes.equals(raw.bytes)) {
          return fail('conflict', 'receipt-conflict');
        }
        receiptsAlreadyPresent += 1;
        continue;
      }
      if (existing.reason === 'symlink') {
        return fail('integrity', 'destination-symlink');
      }
      const wrote = this._files.writeExclusiveFile(dest, raw.bytes);
      if (!wrote.ok) {
        if (wrote.reason === 'destination-symlink') {
          return fail('integrity', 'destination-symlink');
        }
        return fail('conflict', 'receipt-conflict');
      }
      receiptsWritten += 1;
    }

    const configResult = await this.finishRestoreConfig(
      dataDir,
      manifest.scopes,
    );
    if (configResult) return configResult;

    return {
      status: 'ok',
      objectCount: manifest.objects.length,
      receiptCount: manifest.receipts.length,
      objectsWritten,
      objectsAlreadyPresent,
      receiptsWritten,
      receiptsAlreadyPresent,
    };
  }

  private async recover(
    input: EvidenceRecoverInput,
  ): Promise<EvidenceRecoverResult> {
    const dataDir = input.dataDir.trim();
    const scopeId = input.scopeId.trim();
    const contentHash = input.contentHash.trim().toLowerCase();
    const outputPath = input.outputPath.trim();
    if (dataDir.length === 0) return fail('invalid', 'empty-data-dir');
    if (scopeId.length === 0) return fail('invalid', 'empty-scope');
    if (!isSafeScopeId(scopeId)) return fail('invalid', 'invalid-scope-id');
    if (outputPath.length === 0) return fail('invalid', 'empty-output');
    if (!isEvidenceBackupHash(contentHash)) {
      return fail('invalid', 'invalid-hash');
    }

    const dataKind = this._files.kind(dataDir);
    if (dataKind === 'missing') return fail('not-found', 'data-dir-missing');
    if (dataKind === 'symlink') return fail('invalid', 'data-dir-symlink');
    const custody = this.custodySymlink(dataDir);
    if (custody) return custody;
    const shard = this.shardSymlink(dataDir, contentHash);
    if (shard) return shard;

    const configRead = await this._config.readResolved(dataDir);
    if (!configRead.ok) {
      if (configRead.reason === 'missing')
        return fail('no-config', 'no-config');
      return fail('invalid', 'invalid-config');
    }
    const scope = configRead.config.scopes.find((item) => item.id === scopeId);
    if (!scope) return fail('not-found', 'unknown-scope');
    if (scope.forgotten) return fail('withheld', 'forgotten-scope');

    const inventory = await this._receipts.listResolvedNoFollow(
      dataDir,
      MAX_EVIDENCE_BACKUP_RECEIPTS,
      MAX_EVIDENCE_BACKUP_RECEIPT_BYTES,
    );
    if (inventory.truncated || inventory.invalid > 0) {
      return fail('integrity', 'incomplete-inventory');
    }
    const matching = inventory.receipts.filter(
      (receipt) =>
        receipt.scopeId === scopeId && receipt.contentHash === contentHash,
    );
    if (matching.length === 0) return fail('not-found', 'no-receipt');

    const verified = await this._vault.getVerifiedNoFollow(
      vaultRootOf(dataDir),
      contentHash,
      MAX_EVIDENCE_BACKUP_BYTES,
    );
    if (!verified.ok) {
      if (verified.reason === 'symlink') {
        return fail('integrity', 'object-symlink');
      }
      if (verified.reason === 'oversize') return fail('integrity', 'oversize');
      if (verified.reason === 'hash-mismatch') {
        return fail('integrity', 'hash-mismatch');
      }
      return fail('integrity', 'missing-object');
    }
    if (matching.some((receipt) => receipt.bytes !== verified.byteLength)) {
      return fail('integrity', 'size-mismatch');
    }

    const outputKind = this._files.kind(outputPath);
    if (outputKind === 'symlink') {
      return fail('conflict', 'destination-symlink');
    }
    if (outputKind !== 'missing') {
      return fail('conflict', 'destination-exists');
    }
    const parentKind = this._files.kind(dirname(resolve(outputPath)));
    if (parentKind === 'missing') {
      return fail('invalid', 'destination-parent-missing');
    }
    if (parentKind === 'symlink') {
      return fail('invalid', 'destination-parent-symlink');
    }

    const wrote = this._files.writeExclusiveFile(outputPath, verified.bytes);
    if (!wrote.ok) {
      if (wrote.reason === 'destination-symlink') {
        return fail('conflict', 'destination-symlink');
      }
      if (wrote.reason === 'destination-parent-missing') {
        return fail('invalid', 'destination-parent-missing');
      }
      if (wrote.reason === 'destination-parent-symlink') {
        return fail('invalid', 'destination-parent-symlink');
      }
      return fail('conflict', 'destination-exists');
    }

    const roundTrip = this._files.readNoFollow(
      outputPath,
      MAX_EVIDENCE_BACKUP_BYTES,
    );
    if (
      !roundTrip.ok ||
      sha256Bytes(roundTrip.bytes) !== contentHash ||
      roundTrip.bytes.length !== verified.byteLength
    ) {
      return fail('integrity', 'hash-mismatch');
    }

    return {
      status: 'ok',
      contentHash,
      bytes: verified.byteLength,
      observationCount: matching.length,
    };
  }

  private custodySymlink(
    dataDir: string,
    allowMissing = false,
  ): EvidenceBackupFailure | null {
    for (const path of custodyPaths(dataDir)) {
      const kind = this._files.kind(path);
      if (kind === 'symlink') {
        return fail('integrity', 'object-symlink');
      }
      if (!allowMissing && path.endsWith('config.json') && kind === 'missing') {
        continue;
      }
    }
    return null;
  }

  private shardSymlink(
    dataDir: string,
    contentHash: string,
  ): EvidenceBackupFailure | null {
    const shard = join(
      dataDir,
      'vault',
      'objects',
      'sha256',
      contentHash.slice(0, 2),
    );
    if (this._files.kind(shard) === 'symlink') {
      return fail('integrity', 'object-symlink');
    }
    return null;
  }

  private verifyBundle(backupDir: string): VerifiedBundle {
    const manifestRead = this._bundle.readManifest(backupDir);
    if (!manifestRead.ok) {
      if (manifestRead.reason === 'symlink') {
        return { ok: false, failure: fail('invalid', 'backup-symlink') };
      }
      if (manifestRead.reason === 'missing') {
        return { ok: false, failure: fail('not-found', 'backup-missing') };
      }
      if (manifestRead.reason === 'oversize') {
        return { ok: false, failure: fail('integrity', 'oversize') };
      }
      return { ok: false, failure: fail('integrity', 'invalid-manifest') };
    }
    const manifest = manifestRead.manifest;
    const relational = portableManifestIntegrityError(manifest);
    if (relational) {
      const status =
        relational === 'forgotten-scope'
          ? 'withheld'
          : relational === 'hash-not-selected'
            ? 'not-found'
            : 'integrity';
      return { ok: false, failure: fail(status, relational) };
    }
    const listed = this._bundle.inventory(backupDir);
    if (!listed.ok) {
      if (listed.reason === 'symlink') {
        return { ok: false, failure: fail('integrity', 'object-symlink') };
      }
      return { ok: false, failure: fail('integrity', 'stray-bundle-entry') };
    }
    const manifestHashes = uniqueSorted(
      manifest.objects.map((object) => object.contentHash),
    );
    const manifestReceipts = uniqueSorted(
      manifest.receipts.map((receipt) => receipt.observationId),
    );
    if (
      listed.objectHashes.length !== manifestHashes.length ||
      listed.objectHashes.some((hash, index) => hash !== manifestHashes[index])
    ) {
      return { ok: false, failure: fail('integrity', 'stray-bundle-entry') };
    }
    if (
      listed.receiptIds.length !== manifestReceipts.length ||
      listed.receiptIds.some((id, index) => id !== manifestReceipts[index])
    ) {
      return { ok: false, failure: fail('integrity', 'stray-bundle-entry') };
    }

    const objectMap = new Map(
      manifest.objects.map((object) => [object.contentHash, object.bytes]),
    );
    for (const object of manifest.objects) {
      const raw = this._bundle.readObject(backupDir, object.contentHash);
      if (!raw.ok) {
        if (raw.reason === 'symlink') {
          return { ok: false, failure: fail('integrity', 'object-symlink') };
        }
        if (raw.reason === 'oversize') {
          return { ok: false, failure: fail('integrity', 'oversize') };
        }
        return { ok: false, failure: fail('integrity', 'missing-object') };
      }
      if (sha256Bytes(raw.bytes) !== object.contentHash) {
        return { ok: false, failure: fail('integrity', 'hash-mismatch') };
      }
      if (raw.bytes.length !== object.bytes) {
        return { ok: false, failure: fail('integrity', 'size-mismatch') };
      }
    }
    for (const ref of manifest.receipts) {
      const raw = this._bundle.readReceipt(backupDir, ref.observationId);
      if (!raw.ok) {
        return { ok: false, failure: fail('integrity', 'receipt-missing') };
      }
      if (sha256Bytes(raw.bytes) !== ref.sha256) {
        return { ok: false, failure: fail('integrity', 'receipt-mismatch') };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.bytes.toString('utf8'));
      } catch {
        return { ok: false, failure: fail('integrity', 'receipt-mismatch') };
      }
      if (!isObservationReceiptShape(parsed)) {
        return { ok: false, failure: fail('integrity', 'receipt-mismatch') };
      }
      if (
        parsed.observationId !== ref.observationId ||
        parsed.scopeId !== ref.scopeId ||
        parsed.contentHash !== ref.contentHash ||
        parsed.bytes !== ref.bytes
      ) {
        return { ok: false, failure: fail('integrity', 'receipt-mismatch') };
      }
      const objectSize = objectMap.get(ref.contentHash);
      if (objectSize === undefined) {
        return { ok: false, failure: fail('integrity', 'missing-object') };
      }
      if (objectSize !== ref.bytes) {
        return { ok: false, failure: fail('integrity', 'size-mismatch') };
      }
    }
    return { ok: true, manifest };
  }

  /**
   * Refuse live, forgotten, or unrelated destination config before
   * any evidence write. A matching stopped synthetic config is the
   * only existing-config path, and it is left byte-identical.
   */
  private async inspectRestoreConfig(
    dataDir: string,
    scopes: PortableEvidenceScope[],
  ): Promise<EvidenceBackupFailure | null> {
    const configKind = this._files.kind(join(dataDir, 'config.json'));
    if (configKind === 'symlink') {
      return fail('conflict', 'config-conflict');
    }
    const existing = await this._config.readResolved(dataDir);
    if (!existing.ok && existing.reason === 'missing') return null;
    if (!existing.ok) return fail('conflict', 'config-conflict');
    if (!isMatchedStoppedSyntheticConfig(existing.config, scopes)) {
      return fail('conflict', 'config-conflict');
    }
    return null;
  }

  /**
   * Exclusive-create the stopped synthetic config when absent.
   * Never rewrite an existing matched config.
   */
  private async finishRestoreConfig(
    dataDir: string,
    scopes: PortableEvidenceScope[],
  ): Promise<EvidenceBackupFailure | null> {
    const existing = await this._config.readResolved(dataDir);
    if (existing.ok) {
      if (!isMatchedStoppedSyntheticConfig(existing.config, scopes)) {
        return fail('conflict', 'config-conflict');
      }
      return null;
    }
    if (existing.reason !== 'missing') {
      return fail('conflict', 'config-conflict');
    }
    const wrote = await this._config.writeExclusive(
      dataDir,
      restoredObserveConfig(scopes),
    );
    if (wrote.ok) return null;
    const again = await this._config.readResolved(dataDir);
    if (again.ok && isMatchedStoppedSyntheticConfig(again.config, scopes)) {
      return null;
    }
    return fail('conflict', 'config-conflict');
  }
}
