import { resolve } from 'path';
import {
  evidenceBackupFail,
  isEvidenceBackupHash,
  isPathInside,
  isSafeObservationId,
  isSafeScopeId,
  isMatchedStoppedSyntheticConfig,
  parsePortableEvidenceManifest,
  portableManifestIntegrityError,
  receiptCitesSelection,
  restoredObserveConfig,
  restoredScopePath,
  uniqueSorted,
  MAX_EVIDENCE_BACKUP_RECEIPTS,
} from '../utils/evidence-backup.utils';

describe('evidence backup utils', () => {
  it('validates hashes, ids, and unique sorting', () => {
    expect(isEvidenceBackupHash('a'.repeat(64))).toBe(true);
    expect(isEvidenceBackupHash('A'.repeat(64))).toBe(false);
    expect(isSafeObservationId('obs-1')).toBe(true);
    expect(isSafeObservationId('../x')).toBe(false);
    expect(isSafeObservationId('')).toBe(false);
    expect(isSafeScopeId('scope-a')).toBe(true);
    expect(isSafeScopeId('a/b')).toBe(false);
    expect(uniqueSorted(['b', 'a', 'a'])).toEqual(['a', 'b']);
    expect(restoredScopePath('live')).toBe('restored:live');
  });

  it('detects path containment without following links', () => {
    const root = resolve('/tmp/vault-root');
    expect(isPathInside(root, root)).toBe(true);
    expect(isPathInside(root, resolve('/tmp/vault-root/out'))).toBe(true);
    expect(isPathInside(root, resolve('/tmp/other'))).toBe(false);
  });

  it('returns operator hints without embedding a caller path', () => {
    const failed = evidenceBackupFail('conflict', 'destination-exists');
    expect(failed.status).toBe('conflict');
    expect(failed.hint).toContain('never overwrites');
    expect(failed.hint).not.toContain('/tmp');
    const unknown = evidenceBackupFail('invalid', 'not-a-real-code');
    expect(unknown.hint).toContain('explicit selectors');
  });

  it('parses a v1 manifest and rejects incomplete documents', () => {
    const manifest = {
      version: 1,
      kind: 'chronicle-portable-evidence-backup',
      createdAt: '2026-12-19T00:00:00.000Z',
      selection: { scopeIds: ['live'], contentHashes: null },
      scopes: [
        {
          id: 'live',
          kind: 'file',
          stopped: false,
          forgotten: false,
        },
      ],
      objects: [{ contentHash: 'a'.repeat(64), bytes: 4 }],
      receipts: [
        {
          observationId: 'obs-1',
          scopeId: 'live',
          contentHash: 'a'.repeat(64),
          bytes: 4,
          sha256: 'b'.repeat(64),
        },
      ],
    };
    expect(parsePortableEvidenceManifest(manifest)?.kind).toBe(
      'chronicle-portable-evidence-backup',
    );
    expect(parsePortableEvidenceManifest(null)).toBeNull();
    expect(
      parsePortableEvidenceManifest({ ...manifest, version: 2 }),
    ).toBeNull();
    expect(
      parsePortableEvidenceManifest({
        ...manifest,
        selection: { scopeIds: ['live'], contentHashes: ['nope'] },
      }),
    ).toBeNull();
    expect(
      parsePortableEvidenceManifest({
        ...manifest,
        objects: [{ contentHash: 'zz', bytes: 1 }],
      }),
    ).toBeNull();
    expect(
      parsePortableEvidenceManifest({ ...manifest, createdAt: '' }),
    ).toBeNull();
    expect(
      parsePortableEvidenceManifest({
        ...manifest,
        selection: { scopeIds: 'live', contentHashes: null },
      }),
    ).toBeNull();
    expect(
      parsePortableEvidenceManifest({
        ...manifest,
        selection: { scopeIds: ['a/b'], contentHashes: null },
      }),
    ).toBeNull();
    expect(
      parsePortableEvidenceManifest({
        ...manifest,
        selection: { scopeIds: ['live'], contentHashes: 'x' },
      }),
    ).toBeNull();
    expect(
      parsePortableEvidenceManifest({
        ...manifest,
        scopes: [
          { id: 'live', kind: 'other', stopped: false, forgotten: false },
        ],
      }),
    ).toBeNull();
    expect(
      parsePortableEvidenceManifest({
        ...manifest,
        receipts: [{ observationId: '../x' }],
      }),
    ).toBeNull();
    expect(isSafeObservationId('..')).toBe(false);
    expect(isSafeScopeId('')).toBe(false);
    expect(isPathInside(resolve('/tmp/vault-root'), resolve('/tmp'))).toBe(
      false,
    );
  });

  it('filters receipts by selected scopes and optional hashes', () => {
    const receipt = {
      observationId: 'obs-1',
      scopeId: 'live',
      sourceKind: 'file' as const,
      sourcePath: 'conversations-000.json',
      capturedAt: '2026-12-19T00:00:00.000Z',
      contentHash: 'a'.repeat(64),
      bytes: 4,
      clockClass: 'meta' as const,
      duplicate: false,
    };
    expect(receiptCitesSelection(receipt, new Set(['live']), null)).toBe(true);
    expect(receiptCitesSelection(receipt, new Set(['other']), null)).toBe(
      false,
    );
    expect(
      receiptCitesSelection(
        receipt,
        new Set(['live']),
        new Set(['b'.repeat(64)]),
      ),
    ).toBe(false);
  });

  it('matches only a stopped synthetic restore config', () => {
    const scopes = [
      {
        id: 'live',
        kind: 'file' as const,
        stopped: false,
        forgotten: false,
      },
    ];
    const restored = restoredObserveConfig(scopes);
    expect(isMatchedStoppedSyntheticConfig(restored, scopes)).toBe(true);
    expect(
      isMatchedStoppedSyntheticConfig({ ...restored, stopped: false }, scopes),
    ).toBe(false);
    expect(
      isMatchedStoppedSyntheticConfig(
        {
          ...restored,
          scopes: [
            {
              ...restored.scopes[0]!,
              forgotten: true,
            },
          ],
        },
        scopes,
      ),
    ).toBe(false);
    expect(
      isMatchedStoppedSyntheticConfig({ ...restored, scopes: [] }, scopes),
    ).toBe(false);
    expect(
      isMatchedStoppedSyntheticConfig(
        {
          ...restored,
          scopes: [{ ...restored.scopes[0]!, id: 'other' }],
        },
        scopes,
      ),
    ).toBe(false);
    expect(
      isMatchedStoppedSyntheticConfig(
        {
          ...restored,
          scopes: [{ ...restored.scopes[0]!, kind: 'directory' }],
        },
        scopes,
      ),
    ).toBe(false);
    expect(
      isMatchedStoppedSyntheticConfig(
        {
          ...restored,
          scopes: [{ ...restored.scopes[0]!, path: '/live' }],
        },
        scopes,
      ),
    ).toBe(false);
    expect(
      isMatchedStoppedSyntheticConfig(
        {
          ...restored,
          scopes: [{ ...restored.scopes[0]!, stopped: false }],
        },
        scopes,
      ),
    ).toBe(false);
    expect(MAX_EVIDENCE_BACKUP_RECEIPTS).toBeLessThan(Number.MAX_SAFE_INTEGER);
  });

  it('rejects stray, duplicate, forgotten, and unknown manifest rows', () => {
    const manifest = {
      version: 1 as const,
      kind: 'chronicle-portable-evidence-backup' as const,
      createdAt: '2026-12-19T00:00:00.000Z',
      selection: { scopeIds: ['live'], contentHashes: null },
      scopes: [
        {
          id: 'live',
          kind: 'file' as const,
          stopped: false,
          forgotten: false,
        },
      ],
      objects: [{ contentHash: 'a'.repeat(64), bytes: 4 }],
      receipts: [
        {
          observationId: 'obs-1',
          scopeId: 'live',
          contentHash: 'a'.repeat(64),
          bytes: 4,
          sha256: 'b'.repeat(64),
        },
      ],
    };
    expect(portableManifestIntegrityError(manifest)).toBeNull();
    expect(
      portableManifestIntegrityError({
        ...manifest,
        objects: [
          { contentHash: 'a'.repeat(64), bytes: 4 },
          { contentHash: 'c'.repeat(64), bytes: 1 },
        ],
      }),
    ).toBe('manifest-integrity');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        receipts: [
          manifest.receipts[0]!,
          { ...manifest.receipts[0]!, observationId: 'obs-1' },
        ],
      }),
    ).toBe('manifest-integrity');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        scopes: [{ ...manifest.scopes[0]!, forgotten: true }],
      }),
    ).toBe('forgotten-scope');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        receipts: [{ ...manifest.receipts[0]!, scopeId: 'other' }],
      }),
    ).toBe('manifest-integrity');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        selection: { scopeIds: ['live', 'live'], contentHashes: null },
      }),
    ).toBe('manifest-integrity');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        selection: {
          scopeIds: ['live'],
          contentHashes: ['a'.repeat(64), 'a'.repeat(64)],
        },
      }),
    ).toBe('manifest-integrity');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        selection: { scopeIds: ['other'], contentHashes: null },
      }),
    ).toBe('manifest-integrity');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        receipts: [{ ...manifest.receipts[0]!, contentHash: 'c'.repeat(64) }],
      }),
    ).toBe('missing-object');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        receipts: [{ ...manifest.receipts[0]!, bytes: 3 }],
      }),
    ).toBe('size-mismatch');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        selection: {
          scopeIds: ['live'],
          contentHashes: ['a'.repeat(64)],
        },
        receipts: [{ ...manifest.receipts[0]!, contentHash: 'd'.repeat(64) }],
        objects: [{ contentHash: 'd'.repeat(64), bytes: 4 }],
      }),
    ).toBe('manifest-integrity');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        selection: {
          scopeIds: ['live'],
          contentHashes: ['a'.repeat(64), 'e'.repeat(64)],
        },
      }),
    ).toBe('hash-not-selected');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        objects: ['1', '2', '3', '4', '5'].map((n) => ({
          contentHash: n.repeat(64),
          bytes: 128 * 1024 * 1024,
        })),
        receipts: ['1', '2', '3', '4', '5'].map((n) => ({
          observationId: `obs-${n}`,
          scopeId: 'live',
          contentHash: n.repeat(64),
          bytes: 128 * 1024 * 1024,
          sha256: 'b'.repeat(64),
        })),
      }),
    ).toBe('aggregate-oversize');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        objects: [
          {
            contentHash: 'a'.repeat(64),
            bytes: 128 * 1024 * 1024 + 1,
          },
        ],
        receipts: [
          {
            ...manifest.receipts[0]!,
            bytes: 128 * 1024 * 1024 + 1,
          },
        ],
      }),
    ).toBe('oversize');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        receipts: Array.from({ length: 4097 }, (_, i) => ({
          ...manifest.receipts[0]!,
          observationId: `obs-${i}`,
        })),
      }),
    ).toBe('incomplete-inventory');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        scopes: [manifest.scopes[0]!, { ...manifest.scopes[0]!, id: 'live' }],
      }),
    ).toBe('manifest-integrity');
    expect(
      portableManifestIntegrityError({
        ...manifest,
        objects: [
          manifest.objects[0]!,
          { contentHash: 'a'.repeat(64), bytes: 4 },
        ],
      }),
    ).toBe('manifest-integrity');
  });
});
