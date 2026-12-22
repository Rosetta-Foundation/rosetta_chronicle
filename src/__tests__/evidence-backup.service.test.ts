import 'reflect-metadata';
import { CodexRolloutRepository } from '../repositories/codex-rollout.repository';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Container } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import { ObserveService } from '../services/observe.service';
import { EvidenceBackupService } from '../services/evidence-backup.service';
import { SourceVaultRepository } from '../repositories/source-vault.repository';
import { ObserveConfigRepository } from '../repositories/observe-config.repository';
import { ObservationReceiptRepository } from '../repositories/observation-receipt.repository';
import { PrivateExclusiveFileRepository } from '../repositories/private-exclusive-file.repository';
import { EvidenceBackupBundleRepository } from '../repositories/evidence-backup-bundle.repository';
import { sha256Bytes } from '../repositories/source-vault.repository';

describe('EvidenceBackupService', () => {
  let root: string;
  let dataDir: string;
  let source: string;
  let observe: { handle: (cmd: unknown) => Promise<unknown> };
  let backup: EvidenceBackupService;
  const body = '{"conversation_id":"synth-conv","text":"ORIGINAL_BYTES"}\n';

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'ev-bak-'));
    dataDir = join(root, 'data');
    mkdirSync(dataDir);
    source = join(root, 'conversations-000.json');
    writeFileSync(source, body);
    const container = new Container();
    container
      .bind(CHRONICLE_TOKENS.SourceVaultRepository)
      .to(SourceVaultRepository);
    container
      .bind(CHRONICLE_TOKENS.ObserveConfigRepository)
      .to(ObserveConfigRepository);
    container
      .bind(CHRONICLE_TOKENS.ObservationReceiptRepository)
      .to(ObservationReceiptRepository);
    container
      .bind(CHRONICLE_TOKENS.PrivateExclusiveFileRepository)
      .to(PrivateExclusiveFileRepository);
    container
      .bind(CHRONICLE_TOKENS.EvidenceBackupBundleRepository)
      .to(EvidenceBackupBundleRepository);
    container.bind(CHRONICLE_TOKENS.CodexRolloutRepository).to(CodexRolloutRepository);
    container.bind(CHRONICLE_TOKENS.ObserveService).to(ObserveService);
    container
      .bind(CHRONICLE_TOKENS.EvidenceBackupService)
      .to(EvidenceBackupService);
    observe = container.get(CHRONICLE_TOKENS.ObserveService);
    backup = container.get(CHRONICLE_TOKENS.EvidenceBackupService);
    await observe.handle({
      op: 'init',
      dataDir,
      scopeId: 'live',
      filePath: source,
    });
    await observe.handle({
      op: 'observe',
      dataDir,
      scopeId: 'live',
      capturedAt: '2026-12-19T00:00:00.000Z',
    });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const hashOfBody = (): string => sha256Bytes(Buffer.from(body));

  it('backs up selected evidence and restores original bytes plus receipts', async () => {
    const outputDir = join(root, 'portable');
    const backed = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
      createdAt: '2026-12-19T01:00:00.000Z',
    });
    expect(backed.status).toBe('ok');
    if (backed.status === 'ok' && 'objectCount' in backed) {
      expect(backed.objectCount).toBe(1);
      expect(backed.receiptCount).toBe(1);
    }
    const dumped = JSON.stringify(backed);
    expect(dumped).not.toContain('ORIGINAL_BYTES');
    expect(dumped).not.toContain(source);

    const restoredDir = join(root, 'restored');
    const restored = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: restoredDir,
    });
    expect(restored.status).toBe('ok');

    const recoverOut = join(root, 'recovered.json');
    const recovered = await backup.handle({
      op: 'recover',
      dataDir: restoredDir,
      scopeId: 'live',
      contentHash: hashOfBody(),
      outputPath: recoverOut,
    });
    expect(recovered.status).toBe('ok');
    expect(readFileSync(recoverOut, 'utf8')).toBe(body);
    expect(JSON.stringify(recovered)).not.toContain('ORIGINAL_BYTES');
    expect(JSON.stringify(recovered)).not.toContain(recoverOut);

    const configBefore = readFileSync(join(restoredDir, 'config.json'));
    const again = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: restoredDir,
    });
    expect(again.status).toBe('ok');
    if (again.status === 'ok' && 'objectsAlreadyPresent' in again) {
      expect(again.objectsAlreadyPresent).toBe(1);
      expect(again.receiptsAlreadyPresent).toBe(1);
    }
    expect(
      readFileSync(join(restoredDir, 'config.json')).equals(configBefore),
    ).toBe(true);
  });

  it('does not re-observe the live source during restore', async () => {
    const outputDir = join(root, 'portable');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });
    writeFileSync(
      source,
      '{"conversation_id":"synth-conv","text":"CHANGED"}\n',
    );
    const restoredDir = join(root, 'restored');
    await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: restoredDir,
    });
    const recoverOut = join(root, 'recovered.json');
    const recovered = await backup.handle({
      op: 'recover',
      dataDir: restoredDir,
      scopeId: 'live',
      contentHash: hashOfBody(),
      outputPath: recoverOut,
    });
    expect(recovered.status).toBe('ok');
    expect(readFileSync(recoverOut, 'utf8')).toBe(body);
    expect(readFileSync(recoverOut, 'utf8')).not.toContain('CHANGED');
  });

  it('refuses forgotten scopes, existing outputs, and symlink destinations', async () => {
    await observe.handle({
      op: 'forget-scope',
      dataDir,
      scopeId: 'live',
    });
    const forgotten = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'nope'),
      scopeIds: ['live'],
    });
    expect(forgotten.status).toBe('withheld');

    const liveDir = join(root, 'data-2');
    mkdirSync(liveDir);
    const source2 = join(root, 'again.json');
    writeFileSync(source2, body);
    await observe.handle({
      op: 'init',
      dataDir: liveDir,
      scopeId: 'live',
      filePath: source2,
    });
    await observe.handle({ op: 'observe', dataDir: liveDir, scopeId: 'live' });
    const outputDir = join(root, 'portable-2');
    await backup.handle({
      op: 'backup',
      dataDir: liveDir,
      outputDir,
      scopeIds: ['live'],
    });
    const exists = await backup.handle({
      op: 'backup',
      dataDir: liveDir,
      outputDir,
      scopeIds: ['live'],
    });
    expect(exists.status).toBe('conflict');

    const recoverOut = join(root, 'exists.json');
    writeFileSync(recoverOut, 'keep-me');
    const noOverwrite = await backup.handle({
      op: 'recover',
      dataDir: liveDir,
      scopeId: 'live',
      contentHash: hashOfBody(),
      outputPath: recoverOut,
    });
    expect(noOverwrite.status).toBe('conflict');
    expect(readFileSync(recoverOut, 'utf8')).toBe('keep-me');

    const link = join(root, 'recover-link');
    symlinkSync(recoverOut, link);
    const linked = await backup.handle({
      op: 'recover',
      dataDir: liveDir,
      scopeId: 'live',
      contentHash: hashOfBody(),
      outputPath: link,
    });
    expect(linked.status).toBe('conflict');
    if (linked.status !== 'ok')
      expect(linked.error).toBe('destination-symlink');
    expect(readFileSync(recoverOut, 'utf8')).toBe('keep-me');
  });

  it('fails closed on hash mismatch, missing selectors, and invalid input', async () => {
    const invalid = await backup.handle({
      op: 'backup',
      dataDir: '',
      outputDir: join(root, 'x'),
      scopeIds: ['live'],
    });
    expect(invalid.status).toBe('invalid');

    const unknown = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'x'),
      scopeIds: ['missing'],
    });
    expect(unknown.status).toBe('not-found');

    const badHash = await backup.handle({
      op: 'recover',
      dataDir,
      scopeId: 'live',
      contentHash: 'not-a-hash',
      outputPath: join(root, 'out.json'),
    });
    expect(badHash.status).toBe('invalid');

    const vault = new SourceVaultRepository();
    const objectPath = vault.objectPath(join(dataDir, 'vault'), hashOfBody());
    writeFileSync(objectPath, 'tampered');
    const mismatch = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'tampered-backup'),
      scopeIds: ['live'],
    });
    expect(mismatch.status).toBe('integrity');
    if (mismatch.status !== 'ok') expect(mismatch.error).toBe('hash-mismatch');
    expect(JSON.stringify(mismatch)).not.toContain(objectPath);
  });

  it('limits backup to an explicit hash and rejects uncited hashes', async () => {
    const extra = join(root, 'other.json');
    writeFileSync(extra, '{"other":true}\n');
    await observe.handle({
      op: 'init',
      dataDir,
      scopeId: 'live',
      filePath: extra,
    });
    await observe.handle({ op: 'observe', dataDir, scopeId: 'live' });
    const selected = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'one-hash'),
      scopeIds: ['live'],
      contentHashes: [hashOfBody()],
    });
    expect(selected.status).toBe('ok');
    if (selected.status === 'ok' && 'objectCount' in selected) {
      expect(selected.objectCount).toBe(1);
    }
    const missing = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'no-hash'),
      scopeIds: ['live'],
      contentHashes: ['a'.repeat(64)],
    });
    expect(missing.status).toBe('not-found');
  });

  it('refuses restore into a symlink data-dir and a tampered backup', async () => {
    const outputDir = join(root, 'portable');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });
    const realDest = join(root, 'real-dest');
    mkdirSync(realDest);
    const destLink = join(root, 'dest-link');
    symlinkSync(realDest, destLink);
    const linked = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: destLink,
    });
    expect(linked.status).toBe('invalid');

    const vault = new SourceVaultRepository();
    writeFileSync(
      vault.objectPath(join(outputDir), hashOfBody()),
      'tampered-backup',
    );
    const tampered = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: join(root, 'restored-bad'),
    });
    expect(tampered.status).toBe('integrity');
  });

  it('covers backup selector, custody, and inventory failures', async () => {
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: '',
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'empty-scope'),
          scopeIds: ['  '],
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'bad-scope'),
          scopeIds: ['a/b'],
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'bad-hash'),
          scopeIds: ['live'],
          contentHashes: ['nope'],
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir: join(root, 'missing-data'),
          outputDir: join(root, 'out-missing'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('not-found');

    const dataLink = join(root, 'data-link');
    symlinkSync(dataDir, dataLink);
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir: dataLink,
          outputDir: join(root, 'out-link'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('invalid');

    const fileData = join(root, 'data-file');
    writeFileSync(fileData, 'x');
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir: fileData,
          outputDir: join(root, 'out-file'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('invalid');

    const outLink = join(root, 'out-symlink');
    symlinkSync(join(root, 'data'), outLink);
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: outLink,
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('conflict');

    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'missing-parent', 'bundle'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('invalid');

    const parentReal = join(root, 'parent-real');
    mkdirSync(parentReal);
    const parentLink = join(root, 'parent-link');
    symlinkSync(parentReal, parentLink);
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(parentLink, 'bundle'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('invalid');

    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(dataDir, 'inside'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('invalid');

    const noConfig = join(root, 'no-config');
    mkdirSync(noConfig);
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir: noConfig,
          outputDir: join(root, 'out-noconfig'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('no-config');

    writeFileSync(join(dataDir, 'config.json'), '{');
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'out-bad-config'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('invalid');
  });

  it('fails backup on invalid receipts, missing objects, and size mismatch', async () => {
    writeFileSync(join(dataDir, 'receipts', 'bad.json'), '{');
    const invalidReceipts = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'bad-receipts'),
      scopeIds: ['live'],
    });
    expect(invalidReceipts.status).toBe('integrity');
    unlinkSync(join(dataDir, 'receipts', 'bad.json'));

    const vault = new SourceVaultRepository();
    const objectPath = vault.objectPath(join(dataDir, 'vault'), hashOfBody());
    unlinkSync(objectPath);
    const missingObject = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'missing-object'),
      scopeIds: ['live'],
    });
    expect(missingObject.status).toBe('integrity');
    if (missingObject.status !== 'ok') {
      expect(missingObject.error).toBe('missing-object');
    }
  });

  it('covers restore and recover validation plus recover integrity', async () => {
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: '',
          dataDir: join(root, 'r1'),
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: join(root, 'no-backup'),
          dataDir: '',
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: join(root, 'no-backup'),
          dataDir: join(root, 'r2'),
        })
      ).status,
    ).toBe('not-found');

    const outputDir = join(root, 'portable-ok');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });
    const backupLink = join(root, 'backup-link');
    symlinkSync(outputDir, backupLink);
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: backupLink,
          dataDir: join(root, 'r3'),
        })
      ).status,
    ).toBe('invalid');

    const backupFile = join(root, 'backup-file');
    writeFileSync(backupFile, 'x');
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: backupFile,
          dataDir: join(root, 'r4'),
        })
      ).status,
    ).toBe('invalid');

    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(outputDir, 'nested'),
        })
      ).status,
    ).toBe('invalid');

    const destFile = join(root, 'dest-file');
    writeFileSync(destFile, 'x');
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: destFile,
        })
      ).status,
    ).toBe('invalid');

    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir: '',
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(root, 'o1'),
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: '',
          contentHash: hashOfBody(),
          outputPath: join(root, 'o2'),
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'a/b',
          contentHash: hashOfBody(),
          outputPath: join(root, 'o3'),
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: '',
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir: join(root, 'missing-recover'),
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(root, 'o4'),
        })
      ).status,
    ).toBe('not-found');
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'other',
          contentHash: hashOfBody(),
          outputPath: join(root, 'o5'),
        })
      ).status,
    ).toBe('not-found');
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: 'a'.repeat(64),
          outputPath: join(root, 'o6'),
        })
      ).status,
    ).toBe('not-found');
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(root, 'missing-parent', 'out.json'),
        })
      ).status,
    ).toBe('invalid');

    const recoverParent = join(root, 'recover-parent');
    mkdirSync(recoverParent);
    const recoverParentLink = join(root, 'recover-parent-link');
    symlinkSync(recoverParent, recoverParentLink);
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(recoverParentLink, 'out.json'),
        })
      ).status,
    ).toBe('invalid');

    await observe.handle({ op: 'forget-scope', dataDir, scopeId: 'live' });
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(root, 'forgotten-out'),
        })
      ).status,
    ).toBe('withheld');
  });

  it('detects receipt conflicts, symlink custody, and refuses live config', async () => {
    const outputDir = join(root, 'portable-conflict');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });

    const restoredDir = join(root, 'restored-conflict');
    await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: restoredDir,
    });
    const receiptName = readdirSync(join(restoredDir, 'receipts')).find((n) =>
      n.endsWith('.json'),
    );
    expect(receiptName).toBeDefined();
    writeFileSync(
      join(restoredDir, 'receipts', receiptName as string),
      '{"tampered":true}\n',
    );
    const conflict = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: restoredDir,
    });
    expect(conflict.status).toBe('conflict');

    const vaultLinkDir = join(root, 'vault-link-data');
    mkdirSync(vaultLinkDir);
    symlinkSync(join(dataDir, 'vault'), join(vaultLinkDir, 'vault'));
    mkdirSync(join(vaultLinkDir, 'receipts'));
    const vaultLinked = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: vaultLinkDir,
    });
    expect(vaultLinked.status).toBe('integrity');

    const liveDest = join(root, 'live-dest');
    mkdirSync(liveDest);
    const otherSource = join(root, 'other-scope.json');
    writeFileSync(otherSource, '{"other":true}\n');
    await observe.handle({
      op: 'init',
      dataDir: liveDest,
      scopeId: 'other',
      filePath: otherSource,
    });
    const liveConfig = readFileSync(join(liveDest, 'config.json'));
    const refused = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: liveDest,
    });
    expect(refused.status).toBe('conflict');
    if (refused.status !== 'ok') expect(refused.error).toBe('config-conflict');
    expect(readFileSync(join(liveDest, 'config.json')).equals(liveConfig)).toBe(
      true,
    );
    expect(existsSync(join(liveDest, 'vault'))).toBe(false);
    expect(JSON.stringify(refused)).not.toContain(liveDest);
  });

  it('refuses restore into the active source config without mutating it', async () => {
    const outputDir = join(root, 'portable-active');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });
    const before = readFileSync(join(dataDir, 'config.json'));
    const refused = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir,
    });
    expect(refused.status).toBe('conflict');
    if (refused.status !== 'ok') expect(refused.error).toBe('config-conflict');
    expect(readFileSync(join(dataDir, 'config.json')).equals(before)).toBe(
      true,
    );
    const recoverOut = join(root, 'still-original.json');
    const recovered = await backup.handle({
      op: 'recover',
      dataDir,
      scopeId: 'live',
      contentHash: hashOfBody(),
      outputPath: recoverOut,
    });
    expect(recovered.status).toBe('ok');
    expect(readFileSync(recoverOut, 'utf8')).toBe(body);
  });

  it('leaves an incomplete backup unusable and does not delete the output path', async () => {
    const outputDir = join(root, 'incomplete-out');
    const bundle = (
      backup as unknown as {
        _bundle: { writeObject: () => { ok: boolean } };
      }
    )._bundle;
    jest.spyOn(bundle, 'writeObject').mockReturnValueOnce({ ok: false });
    const failed = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });
    jest.restoreAllMocks();
    expect(failed.status).toBe('integrity');
    if (failed.status !== 'ok') expect(failed.error).toBe('incomplete-backup');
    expect(existsSync(outputDir)).toBe(true);
    expect(existsSync(join(outputDir, 'manifest.json'))).toBe(false);
    const restore = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: join(root, 'from-incomplete'),
    });
    expect(restore.status).toBe('not-found');
  });

  it('refuses a symlink hash shard and a stray bundle object', async () => {
    const outputDir = join(root, 'shard-backup');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });
    const dest = join(root, 'shard-dest');
    mkdirSync(dest);
    const shard = hashOfBody().slice(0, 2);
    mkdirSync(join(dest, 'vault', 'objects', 'sha256'), { recursive: true });
    const outside = join(root, 'shard-outside');
    mkdirSync(outside);
    symlinkSync(outside, join(dest, 'vault', 'objects', 'sha256', shard));
    const linked = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: dest,
    });
    expect(linked.status).toBe('integrity');
    expect(readdirSync(outside)).toEqual([]);

    writeFileSync(
      join(outputDir, 'objects', 'sha256', shard, 'b'.repeat(64)),
      'stray',
    );
    const stray = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: join(root, 'stray-dest'),
    });
    expect(stray.status).toBe('integrity');
    if (stray.status !== 'ok') expect(stray.error).toBe('stray-bundle-entry');
  });

  it('fails recover when the vault object is missing or size disagrees', async () => {
    const receiptName = readdirSync(join(dataDir, 'receipts')).find((n) =>
      n.endsWith('.json'),
    ) as string;
    const receiptPath = join(dataDir, 'receipts', receiptName);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
      bytes: number;
    };
    receipt.bytes = receipt.bytes + 1;
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
    const size = await backup.handle({
      op: 'recover',
      dataDir,
      scopeId: 'live',
      contentHash: hashOfBody(),
      outputPath: join(root, 'size-out'),
    });
    expect(size.status).toBe('integrity');

    const vault = new SourceVaultRepository();
    unlinkSync(vault.objectPath(join(dataDir, 'vault'), hashOfBody()));
    const missing = await backup.handle({
      op: 'recover',
      dataDir,
      scopeId: 'live',
      contentHash: hashOfBody(),
      outputPath: join(root, 'missing-out'),
    });
    expect(missing.status).toBe('integrity');
  });

  it('covers remaining integrity, custody, and restore conflict paths', async () => {
    await observe.handle({
      op: 'observe',
      dataDir,
      scopeId: 'live',
      capturedAt: '2026-12-19T02:00:00.000Z',
    });
    const dup = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'dup-backup'),
      scopeIds: ['live'],
    });
    expect(dup.status).toBe('ok');

    const receiptNames = readdirSync(join(dataDir, 'receipts')).filter((n) =>
      n.endsWith('.json'),
    );
    const firstReceipt = JSON.parse(
      readFileSync(
        join(dataDir, 'receipts', receiptNames[0] as string),
        'utf8',
      ),
    ) as { observationId: string; bytes: number };
    firstReceipt.observationId = 'bad/id';
    writeFileSync(
      join(dataDir, 'receipts', receiptNames[0] as string),
      `${JSON.stringify(firstReceipt, null, 2)}\n`,
    );
    const unsafe = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'unsafe-id'),
      scopeIds: ['live'],
    });
    expect(unsafe.status).toBe('integrity');
  });

  it('fails backup and recover on symlink vault objects and custody dirs', async () => {
    const vault = new SourceVaultRepository();
    const objectPath = vault.objectPath(join(dataDir, 'vault'), hashOfBody());
    const outside = join(root, 'outside-bytes');
    writeFileSync(outside, body);
    unlinkSync(objectPath);
    symlinkSync(outside, objectPath);
    const linkedBackup = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'symlink-object-backup'),
      scopeIds: ['live'],
    });
    expect(linkedBackup.status).toBe('integrity');
    const linkedRecover = await backup.handle({
      op: 'recover',
      dataDir,
      scopeId: 'live',
      contentHash: hashOfBody(),
      outputPath: join(root, 'symlink-recover'),
    });
    expect(linkedRecover.status).toBe('integrity');

    const custodyDir = join(root, 'custody');
    mkdirSync(custodyDir);
    writeFileSync(
      join(custodyDir, 'config.json'),
      readFileSync(join(dataDir, 'config.json')),
    );
    mkdirSync(join(custodyDir, 'receipts'));
    symlinkSync(join(dataDir, 'vault'), join(custodyDir, 'vault'));
    const custody = await backup.handle({
      op: 'backup',
      dataDir: custodyDir,
      outputDir: join(root, 'custody-out'),
      scopeIds: ['live'],
    });
    expect(custody.status).toBe('integrity');
  });

  it('fails restore verification on tampered receipts and recover config errors', async () => {
    const outputDir = join(root, 'verify-backup');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });
    const receiptName = readdirSync(join(outputDir, 'receipts')).find((n) =>
      n.endsWith('.json'),
    ) as string;
    writeFileSync(join(outputDir, 'receipts', receiptName), '{');
    const badReceipt = await backup.handle({
      op: 'restore',
      backupDir: outputDir,
      dataDir: join(root, 'verify-dest'),
    });
    expect(badReceipt.status).toBe('integrity');

    writeFileSync(join(dataDir, 'config.json'), '{');
    const recoverConfig = await backup.handle({
      op: 'recover',
      dataDir,
      scopeId: 'live',
      contentHash: hashOfBody(),
      outputPath: join(root, 'cfg-out'),
    });
    expect(recoverConfig.status).toBe('invalid');
  });

  it('fails restore when destination parents or custody paths are unsafe', async () => {
    const outputDir = join(root, 'restore-safe');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(root, 'no-parent', 'dest'),
        })
      ).status,
    ).toBe('invalid');

    const dest = join(root, 'receipts-link-dest');
    mkdirSync(dest);
    symlinkSync(join(dataDir, 'receipts'), join(dest, 'receipts'));
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: dest,
        })
      ).status,
    ).toBe('integrity');

    const cfgDest = join(root, 'config-link-dest');
    mkdirSync(cfgDest);
    symlinkSync(join(dataDir, 'config.json'), join(cfgDest, 'config.json'));
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: cfgDest,
        })
      ).status,
    ).toBe('conflict');

    const conflictDest = join(root, 'object-conflict-dest');
    mkdirSync(conflictDest);
    const vault = new SourceVaultRepository();
    mkdirSync(
      join(
        conflictDest,
        'vault',
        'objects',
        'sha256',
        hashOfBody().slice(0, 2),
      ),
      {
        recursive: true,
      },
    );
    writeFileSync(
      vault.objectPath(join(conflictDest, 'vault'), hashOfBody()),
      'different-bytes',
    );
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: conflictDest,
        })
      ).status,
    ).toBe('conflict');

    const parentReal = join(root, 'restore-parent-real');
    mkdirSync(parentReal);
    const parentLink = join(root, 'restore-parent-link');
    symlinkSync(parentReal, parentLink);
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(parentLink, 'dest'),
        })
      ).status,
    ).toBe('invalid');

    const badCfg = join(root, 'bad-cfg-dest');
    mkdirSync(badCfg);
    writeFileSync(join(badCfg, 'config.json'), '{');
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: badCfg,
        })
      ).status,
    ).toBe('conflict');
  });

  it('fails closed on backup size mismatch and restore bundle tampering', async () => {
    const receiptName = readdirSync(join(dataDir, 'receipts')).find((n) =>
      n.endsWith('.json'),
    ) as string;
    const receiptPath = join(dataDir, 'receipts', receiptName);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
      bytes: number;
    };
    receipt.bytes = receipt.bytes + 3;
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
    const sizeBackup = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'size-backup'),
      scopeIds: ['live'],
    });
    expect(sizeBackup.status).toBe('integrity');

    writeFileSync(
      receiptPath,
      `${JSON.stringify({ ...receipt, bytes: receipt.bytes - 3 }, null, 2)}\n`,
    );
    const outputDir = join(root, 'tamper-bundle');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });

    const missingManifest = join(root, 'missing-manifest');
    mkdirSync(missingManifest);
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: missingManifest,
          dataDir: join(root, 'mm-dest'),
        })
      ).status,
    ).toBe('not-found');

    const invalidManifest = join(root, 'invalid-manifest');
    mkdirSync(invalidManifest);
    writeFileSync(join(invalidManifest, 'manifest.json'), '{}\n');
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: invalidManifest,
          dataDir: join(root, 'im-dest'),
        })
      ).status,
    ).toBe('integrity');

    const vault = new SourceVaultRepository();
    const bundledObject = vault.objectPath(outputDir, hashOfBody());
    unlinkSync(bundledObject);
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(root, 'missing-obj-dest'),
        })
      ).status,
    ).toBe('integrity');
  });

  it('fails recover on invalid inventory and vault hash mismatch', async () => {
    writeFileSync(join(dataDir, 'receipts', 'bad.json'), '{');
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(root, 'inv-out'),
        })
      ).status,
    ).toBe('integrity');
    unlinkSync(join(dataDir, 'receipts', 'bad.json'));

    const vault = new SourceVaultRepository();
    writeFileSync(
      vault.objectPath(join(dataDir, 'vault'), hashOfBody()),
      'tampered-recover',
    );
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(root, 'hash-out'),
        })
      ).status,
    ).toBe('integrity');
  });

  it('fails restore when backup objects or receipt metadata disagree', async () => {
    const outputDir = join(root, 'meta-bundle');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });
    const vault = new SourceVaultRepository();
    const bundledObject = vault.objectPath(outputDir, hashOfBody());
    const outside = join(root, 'bundle-outside');
    writeFileSync(outside, body);
    unlinkSync(bundledObject);
    symlinkSync(outside, bundledObject);
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(root, 'sym-obj-dest'),
        })
      ).status,
    ).toBe('integrity');

    const outputDir2 = join(root, 'meta-bundle-2');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: outputDir2,
      scopeIds: ['live'],
    });
    const manifestPath = join(outputDir2, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      objects: { bytes: number }[];
      receipts: { sha256: string; bytes: number; observationId: string }[];
    };
    manifest.objects[0]!.bytes = manifest.objects[0]!.bytes + 1;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir2,
          dataDir: join(root, 'size-meta-dest'),
        })
      ).status,
    ).toBe('integrity');

    const outputDir3 = join(root, 'meta-bundle-3');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: outputDir3,
      scopeIds: ['live'],
    });
    const manifestPath3 = join(outputDir3, 'manifest.json');
    const manifest3 = JSON.parse(readFileSync(manifestPath3, 'utf8')) as {
      receipts: { sha256: string }[];
    };
    manifest3.receipts[0]!.sha256 = 'a'.repeat(64);
    writeFileSync(manifestPath3, `${JSON.stringify(manifest3, null, 2)}\n`);
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir3,
          dataDir: join(root, 'sha-meta-dest'),
        })
      ).status,
    ).toBe('integrity');
  });

  it('covers remaining verify, duplicate-size, and defensive write branches', async () => {
    await observe.handle({
      op: 'observe',
      dataDir,
      scopeId: 'live',
      capturedAt: '2026-12-19T03:00:00.000Z',
    });
    const names = readdirSync(join(dataDir, 'receipts')).filter((n) =>
      n.endsWith('.json'),
    );
    const second = JSON.parse(
      readFileSync(join(dataDir, 'receipts', names[1] as string), 'utf8'),
    ) as { bytes: number };
    second.bytes = second.bytes + 1;
    writeFileSync(
      join(dataDir, 'receipts', names[1] as string),
      `${JSON.stringify(second, null, 2)}\n`,
    );
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'dup-size'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('integrity');
    second.bytes = second.bytes - 1;
    writeFileSync(
      join(dataDir, 'receipts', names[1] as string),
      `${JSON.stringify(second, null, 2)}\n`,
    );

    const outputDir = join(root, 'branch-bundle');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });

    const manifestLinkDir = join(root, 'manifest-link-bundle');
    mkdirSync(manifestLinkDir);
    symlinkSync(
      join(outputDir, 'manifest.json'),
      join(manifestLinkDir, 'manifest.json'),
    );
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: manifestLinkDir,
          dataDir: join(root, 'manifest-link-dest'),
        })
      ).status,
    ).toBe('invalid');

    const badJsonDir = join(root, 'bad-json-bundle');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: badJsonDir,
      scopeIds: ['live'],
    });
    const receiptName = readdirSync(join(badJsonDir, 'receipts')).find((n) =>
      n.endsWith('.json'),
    ) as string;
    const badBytes = Buffer.from('{');
    writeFileSync(join(badJsonDir, 'receipts', receiptName), badBytes);
    const badManifestPath = join(badJsonDir, 'manifest.json');
    const badManifest = JSON.parse(readFileSync(badManifestPath, 'utf8')) as {
      receipts: { sha256: string }[];
    };
    badManifest.receipts[0]!.sha256 = sha256Bytes(badBytes);
    writeFileSync(badManifestPath, `${JSON.stringify(badManifest, null, 2)}\n`);
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: badJsonDir,
          dataDir: join(root, 'bad-json-dest'),
        })
      ).status,
    ).toBe('integrity');

    const shapeDir = join(root, 'shape-bundle');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: shapeDir,
      scopeIds: ['live'],
    });
    const shapeName = readdirSync(join(shapeDir, 'receipts')).find((n) =>
      n.endsWith('.json'),
    ) as string;
    const shapeBytes = Buffer.from('{"observationId":"x"}\n');
    writeFileSync(join(shapeDir, 'receipts', shapeName), shapeBytes);
    const shapeManifestPath = join(shapeDir, 'manifest.json');
    const shapeManifest = JSON.parse(
      readFileSync(shapeManifestPath, 'utf8'),
    ) as { receipts: { sha256: string }[] };
    shapeManifest.receipts[0]!.sha256 = sha256Bytes(shapeBytes);
    writeFileSync(
      shapeManifestPath,
      `${JSON.stringify(shapeManifest, null, 2)}\n`,
    );
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: shapeDir,
          dataDir: join(root, 'shape-dest'),
        })
      ).status,
    ).toBe('integrity');

    const fieldDir = join(root, 'field-bundle');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: fieldDir,
      scopeIds: ['live'],
    });
    const fieldName = readdirSync(join(fieldDir, 'receipts')).find((n) =>
      n.endsWith('.json'),
    ) as string;
    const fieldReceipt = JSON.parse(
      readFileSync(join(fieldDir, 'receipts', fieldName), 'utf8'),
    ) as { scopeId: string };
    fieldReceipt.scopeId = 'other';
    const fieldBytes = Buffer.from(
      `${JSON.stringify(fieldReceipt, null, 2)}\n`,
    );
    writeFileSync(join(fieldDir, 'receipts', fieldName), fieldBytes);
    const fieldManifestPath = join(fieldDir, 'manifest.json');
    const fieldManifest = JSON.parse(
      readFileSync(fieldManifestPath, 'utf8'),
    ) as { receipts: { sha256: string }[] };
    fieldManifest.receipts[0]!.sha256 = sha256Bytes(fieldBytes);
    writeFileSync(
      fieldManifestPath,
      `${JSON.stringify(fieldManifest, null, 2)}\n`,
    );
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: fieldDir,
          dataDir: join(root, 'field-dest'),
        })
      ).status,
    ).toBe('integrity');

    const symlinkReceiptDest = join(root, 'symlink-receipt-dest');
    mkdirSync(join(symlinkReceiptDest, 'receipts'), { recursive: true });
    const originalReceipt = readdirSync(join(outputDir, 'receipts')).find((n) =>
      n.endsWith('.json'),
    ) as string;
    symlinkSync(
      join(outputDir, 'receipts', originalReceipt),
      join(symlinkReceiptDest, 'receipts', originalReceipt),
    );
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: symlinkReceiptDest,
        })
      ).status,
    ).toBe('integrity');

    const bundle = (
      backup as unknown as {
        _bundle: {
          createRoot: (dir: string) => { ok: boolean; reason?: string };
          writeObject: () => { ok: boolean };
          writeReceipt: () => { ok: boolean };
          writeManifest: () => { ok: boolean };
        };
      }
    )._bundle;
    const files = (
      backup as unknown as {
        _files: {
          writeExclusiveFile: () => { ok: boolean; reason?: string };
          readNoFollow: (path: string) => { ok: boolean; bytes?: Buffer };
        };
      }
    )._files;

    const createSpy = jest
      .spyOn(bundle, 'createRoot')
      .mockReturnValueOnce({
        ok: false,
        reason: 'destination-parent-missing',
      })
      .mockReturnValueOnce({
        ok: false,
        reason: 'destination-parent-symlink',
      })
      .mockReturnValueOnce({ ok: false, reason: 'not-directory' });
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'spy-parent-missing'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'spy-parent-link'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('invalid');
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'spy-exists'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('conflict');
    createSpy.mockRestore();

    jest.spyOn(bundle, 'writeObject').mockReturnValueOnce({ ok: false });
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'spy-object'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    jest.spyOn(bundle, 'writeReceipt').mockReturnValueOnce({ ok: false });
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'spy-receipt'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    jest.spyOn(bundle, 'writeManifest').mockReturnValueOnce({ ok: false });
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'spy-manifest'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    jest.spyOn(bundle, 'writeManifest').mockImplementationOnce(() => {
      throw new Error('write-failed');
    });
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'spy-throw'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    const recoverOut = join(root, 'spy-recover');
    jest.spyOn(files, 'writeExclusiveFile').mockReturnValueOnce({
      ok: false,
      reason: 'destination-symlink',
    });
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: recoverOut,
        })
      ).status,
    ).toBe('conflict');
    jest.restoreAllMocks();

    jest.spyOn(files, 'writeExclusiveFile').mockReturnValueOnce({
      ok: false,
      reason: 'destination-parent-missing',
    });
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(root, 'spy-recover-parent'),
        })
      ).status,
    ).toBe('invalid');
    jest.restoreAllMocks();

    jest.spyOn(files, 'writeExclusiveFile').mockReturnValueOnce({
      ok: false,
      reason: 'destination-parent-symlink',
    });
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(root, 'spy-recover-plink'),
        })
      ).status,
    ).toBe('invalid');
    jest.restoreAllMocks();

    jest.spyOn(files, 'writeExclusiveFile').mockReturnValueOnce({
      ok: false,
      reason: 'destination-exists',
    });
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: join(root, 'spy-recover-exists'),
        })
      ).status,
    ).toBe('conflict');
    jest.restoreAllMocks();
  });

  it('covers remaining restore verify, receipt, and config race branches', async () => {
    const outputDir = join(root, 'branch-restore');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir,
      scopeIds: ['live'],
    });

    const hugeReceipt = join(dataDir, 'receipts', 'huge.json');
    writeFileSync(hugeReceipt, 'x'.repeat(1024 * 1024 + 8));
    expect(
      (
        await backup.handle({
          op: 'backup',
          dataDir,
          outputDir: join(root, 'huge-receipt-out'),
          scopeIds: ['live'],
        })
      ).status,
    ).toBe('integrity');
    unlinkSync(hugeReceipt);

    const forgottenDir = join(root, 'forgotten-bundle');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: forgottenDir,
      scopeIds: ['live'],
    });
    const forgottenPath = join(forgottenDir, 'manifest.json');
    const forgottenDoc = JSON.parse(readFileSync(forgottenPath, 'utf8')) as {
      scopes: { forgotten: boolean }[];
    };
    forgottenDoc.scopes[0]!.forgotten = true;
    writeFileSync(forgottenPath, `${JSON.stringify(forgottenDoc, null, 2)}\n`);
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: forgottenDir,
          dataDir: join(root, 'forgotten-dest'),
        })
      ).status,
    ).toBe('withheld');

    const strayReceiptDir = join(root, 'stray-receipt-bundle');
    await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: strayReceiptDir,
      scopeIds: ['live'],
    });
    writeFileSync(join(strayReceiptDir, 'receipts', 'extra.json'), '{}\n');
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: strayReceiptDir,
          dataDir: join(root, 'stray-receipt-dest'),
        })
      ).status,
    ).toBe('integrity');

    const bundle = (
      backup as unknown as {
        _bundle: {
          readObject: (
            dir: string,
            hash: string,
          ) => { ok: boolean; bytes?: Buffer; reason?: string };
          readReceipt: (
            dir: string,
            id: string,
          ) => { ok: boolean; bytes?: Buffer; reason?: string };
          inventory: (dir: string) => { ok: boolean; reason?: string };
        };
      }
    )._bundle;
    const files = (
      backup as unknown as {
        _files: {
          readNoFollow: (
            path: string,
            max?: number,
          ) => { ok: boolean; bytes?: Buffer; reason?: string };
          ensurePrivateTree: () => { ok: boolean };
        };
      }
    )._files;
    const config = (
      backup as unknown as {
        _config: {
          writeExclusive: () => Promise<{ ok: boolean; reason?: string }>;
          readResolved: (
            dir: string,
          ) => Promise<{ ok: boolean; reason?: string; config?: unknown }>;
        };
      }
    )._config;

    jest.spyOn(bundle, 'inventory').mockReturnValueOnce({
      ok: false,
      reason: 'symlink',
    });
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(root, 'inv-symlink-dest'),
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    const readObject = bundle.readObject.bind(bundle);
    let objectReads = 0;
    jest.spyOn(bundle, 'readObject').mockImplementation((dir, hash) => {
      objectReads += 1;
      if (objectReads > 1) return { ok: false, reason: 'missing' };
      return readObject(dir, hash);
    });
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(root, 'reread-missing-dest'),
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    objectReads = 0;
    jest.spyOn(bundle, 'readObject').mockImplementation((dir, hash) => {
      objectReads += 1;
      if (objectReads > 1) {
        return { ok: true, bytes: Buffer.from('nope') };
      }
      return readObject(dir, hash);
    });
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(root, 'reread-hash-dest'),
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    const readReceipt = bundle.readReceipt.bind(bundle);
    let receiptReads = 0;
    jest.spyOn(bundle, 'readReceipt').mockImplementation((dir, id) => {
      receiptReads += 1;
      if (receiptReads > 1) {
        return { ok: true, bytes: Buffer.from('{"tampered":true}\n') };
      }
      return readReceipt(dir, id);
    });
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(root, 'receipt-reread-dest'),
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    jest.spyOn(files, 'ensurePrivateTree').mockReturnValueOnce({ ok: false });
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(root, 'receipts-tree-dest'),
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    jest.spyOn(config, 'writeExclusive').mockResolvedValueOnce({
      ok: false,
      reason: 'exists',
    });
    expect(
      (
        await backup.handle({
          op: 'restore',
          backupDir: outputDir,
          dataDir: join(root, 'config-race-dest'),
        })
      ).status,
    ).toBe('conflict');
    jest.restoreAllMocks();

    const recoverOut = join(root, 'roundtrip-out');
    const readNoFollow = files.readNoFollow.bind(files);
    jest.spyOn(files, 'readNoFollow').mockImplementation((path, max) => {
      if (path === recoverOut) return { ok: false, reason: 'missing' };
      return readNoFollow(path, max);
    });
    expect(
      (
        await backup.handle({
          op: 'recover',
          dataDir,
          scopeId: 'live',
          contentHash: hashOfBody(),
          outputPath: recoverOut,
        })
      ).status,
    ).toBe('integrity');
    jest.restoreAllMocks();

    const receipts = (
      backup as unknown as {
        _receipts: {
          listResolvedNoFollow: () => Promise<{
            receipts: unknown[];
            discovered: number;
            invalid: number;
            truncated: boolean;
          }>;
        };
      }
    )._receipts;
    jest
      .spyOn(receipts, 'listResolvedNoFollow')
      .mockRejectedValueOnce(new Error('boom'));
    const thrown = await backup.handle({
      op: 'backup',
      dataDir,
      outputDir: join(root, 'throw-out'),
      scopeIds: ['live'],
    });
    expect(thrown.status).toBe('integrity');
    if (thrown.status !== 'ok') expect(thrown.error).toBe('operation-failed');
    jest.restoreAllMocks();
  });
});
