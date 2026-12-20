import { isAbsolute, relative, resolve, sep } from 'path';
import {
  EvidenceBackupFailure,
  EvidenceBackupStatus,
  ObservationReceipt,
  ObserveConfig,
  PortableEvidenceManifest,
  PortableEvidenceScope,
} from '../types';
import { isRecord } from './chatgpt-export.utils';

export const EVIDENCE_BACKUP_HASH = /^[a-f0-9]{64}$/;

/** Same object bound as verified cite/packet reads. */
export const MAX_EVIDENCE_BACKUP_BYTES = 128 * 1024 * 1024;

/** Finite receipt inventory cap for one backup, restore, or recover. */
export const MAX_EVIDENCE_BACKUP_RECEIPTS = 4096;

/** Receipt JSON is provenance, not a source body. */
export const MAX_EVIDENCE_BACKUP_RECEIPT_BYTES = 1024 * 1024;

/** Manifest holds selectors, hashes, and sizes only. */
export const MAX_EVIDENCE_BACKUP_MANIFEST_BYTES = 4 * 1024 * 1024;

/**
 * Peak copy holds one object plus one receipt. This aggregate cap
 * still bounds a single operator-initiated run.
 */
export const MAX_EVIDENCE_BACKUP_AGGREGATE_BYTES = 512 * 1024 * 1024;

export const PORTABLE_EVIDENCE_KIND =
  'chronicle-portable-evidence-backup' as const;

export const RESTORED_SCOPE_PATH_PREFIX = 'restored:';

const SAFE_OBSERVATION_ID = /^[A-Za-z0-9._-]+$/;

const HINTS: Record<string, string> = {
  'empty-data-dir': 'Pass an explicit --data-dir for the private vault.',
  'empty-backup-dir': 'Pass --backup with the portable backup directory.',
  'empty-output': 'Pass --output for the backup directory or recover file.',
  'empty-scope': 'Pass at least one --scope that already exists in config.',
  'invalid-hash': 'Pass --hash as a 64-character lowercase SHA-256 hex digest.',
  'invalid-scope-id':
    'Scope ids must be non-empty and must not contain path separators.',
  'data-dir-missing':
    'Choose an existing private data-dir. Backup does not invent a vault.',
  'data-dir-symlink':
    'Refuse a symlink data-dir. Point --data-dir at the real directory.',
  'backup-missing': 'Pass --backup at a completed portable backup directory.',
  'backup-symlink':
    'Refuse a backup path that is a symlink. Use the real backup directory.',
  'backup-exists':
    'Choose a --output path that does not exist. Backup never overwrites.',
  'backup-parent-missing':
    'Create the parent directory of --output before running backup.',
  'backup-parent-symlink': 'Refuse an --output parent that is a symlink.',
  'output-inside-data-dir': 'Write the backup outside the source data-dir.',
  'data-dir-inside-backup':
    'Restore into a data-dir that is not inside the backup directory.',
  'destination-exists':
    'Choose an --output file that does not exist. Recover never overwrites.',
  'destination-symlink':
    'Refuse an --output path that is a symlink, including a dangling link.',
  'destination-parent-missing':
    'Create the parent directory of the recover --output file first.',
  'destination-parent-symlink':
    'Refuse a recover --output parent that is a symlink.',
  'no-config': 'Initialize observe config in the source data-dir first.',
  'invalid-config': 'Repair or replace unreadable observe config, then retry.',
  'unknown-scope': 'Use a --scope id that is present in observe config.',
  'forgotten-scope':
    'Forgotten scopes withhold evidence. Backup will not export them.',
  'incomplete-inventory':
    'Receipt inventory is truncated or invalid. Repair receipts, then retry.',
  'hash-not-selected':
    'Each --hash must be cited by a receipt in the selected scopes.',
  'missing-object':
    'A cited vault object is missing. Retry after the object is present.',
  'object-symlink':
    'A vault or backup object is a symlink. Canonical objects must be files.',
  'hash-mismatch':
    'Stored bytes do not match SHA-256. Treat the copy as corrupt.',
  'size-mismatch':
    'Stored byte length does not match the receipt or manifest size.',
  oversize:
    'An object exceeds the backup size bound. This slice does not copy it.',
  'receipt-missing': 'A selected observation receipt file is missing.',
  'receipt-mismatch':
    'Receipt bytes do not match the manifest digest or recorded hash/size.',
  'invalid-manifest':
    'Backup manifest is missing or not a v1 portable evidence document.',
  'receipt-conflict':
    'Destination already has a different receipt with the same observation id.',
  'object-conflict':
    'Destination vault already has different bytes at this content hash.',
  'no-receipt': 'No validated receipt in that scope cites this hash.',
  'unsafe-observation-id': 'An observation id is not a safe receipt filename.',
  'config-conflict':
    'Restore refuses an existing live, forgotten, or unrelated config.',
  'manifest-integrity':
    'Manifest selection, scopes, objects, and receipts are inconsistent.',
  'incomplete-backup':
    'Backup did not finish. The output directory has no usable manifest.',
  'operation-failed':
    'The command failed. Paths and bodies are omitted from this report.',
  'aggregate-oversize':
    'Selected evidence exceeds the backup aggregate size bound.',
  'stray-bundle-entry':
    'Backup contains objects or receipts that the manifest does not list.',
};

/**
 * Operator-facing failure. Hints stay specific and never include
 * filesystem paths or source bodies.
 */
export const evidenceBackupFail = (
  status: Exclude<EvidenceBackupStatus, 'ok'>,
  error: string,
): EvidenceBackupFailure => ({
  status,
  error,
  hint:
    HINTS[error] ?? 'Retry with explicit selectors after inspecting status.',
});

export const isEvidenceBackupHash = (value: string): boolean =>
  EVIDENCE_BACKUP_HASH.test(value);

export const isSafeObservationId = (value: string): boolean =>
  value.length > 0 &&
  SAFE_OBSERVATION_ID.test(value) &&
  value !== '.' &&
  value !== '..';

export const isSafeScopeId = (value: string): boolean =>
  value.length > 0 &&
  !value.includes('/') &&
  !value.includes('\\') &&
  value !== '.' &&
  value !== '..';

export const restoredScopePath = (scopeId: string): string =>
  `${RESTORED_SCOPE_PATH_PREFIX}${scopeId}`;

export const uniqueSorted = (values: string[]): string[] =>
  [...new Set(values)].sort();

/**
 * True when `inner` is `outer` or a path inside it, using resolved
 * strings only. Does not follow symlinks.
 */
export const isPathInside = (outer: string, inner: string): boolean => {
  const root = resolve(outer);
  const child = resolve(inner);
  if (root === child) return true;
  const rel = relative(root, child);
  return (
    rel.length > 0 &&
    !rel.startsWith(`..${sep}`) &&
    rel !== '..' &&
    !isAbsolute(rel)
  );
};

const isScopeRow = (value: unknown): value is PortableEvidenceScope => {
  if (!isRecord(value)) return false;
  return (
    typeof value['id'] === 'string' &&
    isSafeScopeId(value['id']) &&
    (value['kind'] === 'file' || value['kind'] === 'directory') &&
    typeof value['stopped'] === 'boolean' &&
    typeof value['forgotten'] === 'boolean'
  );
};

const isObjectRef = (
  value: unknown,
): value is PortableEvidenceManifest['objects'][number] => {
  if (!isRecord(value)) return false;
  return (
    typeof value['contentHash'] === 'string' &&
    isEvidenceBackupHash(value['contentHash']) &&
    typeof value['bytes'] === 'number' &&
    Number.isInteger(value['bytes']) &&
    value['bytes'] >= 0
  );
};

const isReceiptRef = (
  value: unknown,
): value is PortableEvidenceManifest['receipts'][number] => {
  if (!isRecord(value)) return false;
  return (
    typeof value['observationId'] === 'string' &&
    isSafeObservationId(value['observationId']) &&
    typeof value['scopeId'] === 'string' &&
    isSafeScopeId(value['scopeId']) &&
    typeof value['contentHash'] === 'string' &&
    isEvidenceBackupHash(value['contentHash']) &&
    typeof value['bytes'] === 'number' &&
    Number.isInteger(value['bytes']) &&
    value['bytes'] >= 0 &&
    typeof value['sha256'] === 'string' &&
    isEvidenceBackupHash(value['sha256'])
  );
};

/**
 * Parse a portable backup manifest. Successful JSON is not enough.
 */
export const parsePortableEvidenceManifest = (
  value: unknown,
): PortableEvidenceManifest | null => {
  if (!isRecord(value)) return null;
  if (value['version'] !== 1) return null;
  if (value['kind'] !== PORTABLE_EVIDENCE_KIND) return null;
  if (
    typeof value['createdAt'] !== 'string' ||
    value['createdAt'].length === 0
  ) {
    return null;
  }
  const selection = value['selection'];
  if (!isRecord(selection)) return null;
  if (!Array.isArray(selection['scopeIds'])) return null;
  if (
    !selection['scopeIds'].every(
      (id) => typeof id === 'string' && isSafeScopeId(id),
    )
  ) {
    return null;
  }
  const hashes = selection['contentHashes'];
  if (hashes !== null) {
    if (!Array.isArray(hashes)) return null;
    if (
      !hashes.every(
        (hash) => typeof hash === 'string' && isEvidenceBackupHash(hash),
      )
    ) {
      return null;
    }
  }
  if (!Array.isArray(value['scopes']) || !value['scopes'].every(isScopeRow)) {
    return null;
  }
  if (
    !Array.isArray(value['objects']) ||
    !value['objects'].every(isObjectRef)
  ) {
    return null;
  }
  if (
    !Array.isArray(value['receipts']) ||
    !value['receipts'].every(isReceiptRef)
  ) {
    return null;
  }
  return value as unknown as PortableEvidenceManifest;
};

export const receiptCitesSelection = (
  receipt: ObservationReceipt,
  scopeIds: Set<string>,
  hashes: Set<string> | null,
): boolean => {
  if (!scopeIds.has(receipt.scopeId)) return false;
  if (hashes && !hashes.has(receipt.contentHash)) return false;
  return true;
};

/**
 * Stopped synthetic config written by restore. Locators are
 * placeholders; live source paths are never restored.
 */
export const restoredObserveConfig = (
  scopes: PortableEvidenceScope[],
): ObserveConfig => ({
  version: 1,
  stopped: true,
  scopes: [...scopes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((scope) => ({
      id: scope.id,
      kind: scope.kind,
      path: restoredScopePath(scope.id),
      stopped: true,
      forgotten: false,
    })),
});

/**
 * True when destination config is exactly the stopped synthetic
 * restore of these scopes. Extra, active, or forgotten scopes fail.
 */
export const isMatchedStoppedSyntheticConfig = (
  config: ObserveConfig,
  scopes: PortableEvidenceScope[],
): boolean => {
  const expected = restoredObserveConfig(scopes);
  if (config.version !== 1 || config.stopped !== true) return false;
  if (config.scopes.length !== expected.scopes.length) return false;
  const byId = new Map(config.scopes.map((scope) => [scope.id, scope]));
  for (const want of expected.scopes) {
    const got = byId.get(want.id);
    if (!got) return false;
    if (
      got.kind !== want.kind ||
      got.path !== want.path ||
      got.stopped !== true ||
      got.forgotten !== false
    ) {
      return false;
    }
  }
  return true;
};

const uniqueCount = (values: string[]): boolean =>
  new Set(values).size === values.length;

/**
 * Relational integrity for a parsed manifest. Shape checks are not
 * enough: selection, scopes, objects, and receipts must agree, with
 * no duplicates, forgotten scopes, or stray citations.
 */
export const portableManifestIntegrityError = (
  manifest: PortableEvidenceManifest,
): string | null => {
  if (manifest.receipts.length > MAX_EVIDENCE_BACKUP_RECEIPTS) {
    return 'incomplete-inventory';
  }
  if (!uniqueCount(manifest.selection.scopeIds)) {
    return 'manifest-integrity';
  }
  if (
    manifest.selection.contentHashes &&
    !uniqueCount(manifest.selection.contentHashes)
  ) {
    return 'manifest-integrity';
  }
  const scopeIds = manifest.scopes.map((scope) => scope.id);
  if (!uniqueCount(scopeIds)) return 'manifest-integrity';
  if (manifest.scopes.some((scope) => scope.forgotten)) {
    return 'forgotten-scope';
  }
  const selected = [...manifest.selection.scopeIds].sort();
  const listed = [...scopeIds].sort();
  if (
    selected.length !== listed.length ||
    selected.some((id, index) => id !== listed[index])
  ) {
    return 'manifest-integrity';
  }
  const objectHashes = manifest.objects.map((object) => object.contentHash);
  if (!uniqueCount(objectHashes)) return 'manifest-integrity';
  const receiptIds = manifest.receipts.map((receipt) => receipt.observationId);
  if (!uniqueCount(receiptIds)) return 'manifest-integrity';
  const scopeSet = new Set(scopeIds);
  const objectMap = new Map(
    manifest.objects.map((object) => [object.contentHash, object.bytes]),
  );
  const cited = new Set<string>();
  const selectedHashes = manifest.selection.contentHashes
    ? new Set(manifest.selection.contentHashes)
    : null;
  for (const receipt of manifest.receipts) {
    if (!scopeSet.has(receipt.scopeId)) return 'manifest-integrity';
    const objectSize = objectMap.get(receipt.contentHash);
    if (objectSize === undefined) return 'missing-object';
    if (objectSize !== receipt.bytes) return 'size-mismatch';
    if (selectedHashes && !selectedHashes.has(receipt.contentHash)) {
      return 'manifest-integrity';
    }
    cited.add(receipt.contentHash);
  }
  for (const hash of objectHashes) {
    if (!cited.has(hash)) return 'manifest-integrity';
  }
  if (selectedHashes) {
    for (const hash of selectedHashes) {
      if (!objectMap.has(hash)) return 'hash-not-selected';
    }
  }
  let aggregate = 0;
  for (const object of manifest.objects) {
    if (object.bytes > MAX_EVIDENCE_BACKUP_BYTES) return 'oversize';
    aggregate += object.bytes;
    if (aggregate > MAX_EVIDENCE_BACKUP_AGGREGATE_BYTES) {
      return 'aggregate-oversize';
    }
  }
  return null;
};
