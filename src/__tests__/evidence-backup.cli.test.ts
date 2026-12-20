import { execFileSync, spawnSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { sha256Bytes } from '../repositories/source-vault.repository';

const CLI = join(__dirname, '../../dist/bin/cli.js');

beforeAll(() => {
  execFileSync('bun', ['run', 'build'], {
    cwd: join(__dirname, '../..'),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
});

describe('chronicle portable evidence CLI', () => {
  it('documents backup, restore, and recover-evidence in help', () => {
    const result = spawnSync(process.execPath, [CLI, '--help'], {
      encoding: 'utf-8',
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('chronicle backup');
    expect(result.stdout).toContain('chronicle restore');
    expect(result.stdout).toContain('chronicle recover-evidence');
    expect(result.stdout).toContain('--backup');
  });

  it('requires explicit selectors and does not inherit the live data-dir', () => {
    const backup = spawnSync(process.execPath, [CLI, 'backup'], {
      encoding: 'utf-8',
      env: { ...process.env, CHRONICLE_DATA_DIR: '/tmp/should-not-use' },
    });
    expect(backup.status).toBe(1);
    expect(backup.stderr).toContain('--data-dir');
    const restore = spawnSync(process.execPath, [CLI, 'restore'], {
      encoding: 'utf-8',
    });
    expect(restore.status).toBe(1);
    expect(restore.stderr).toContain('--backup');
    const recover = spawnSync(process.execPath, [CLI, 'recover-evidence'], {
      encoding: 'utf-8',
    });
    expect(recover.status).toBe(1);
    expect(recover.stderr).toContain('--data-dir');
  });

  it.each([
    ['--hash'],
    ['--hash', ''],
    ['--hash', '  '],
    ['--hash', '--scope', 'other'],
    ['--hash=private-selector'],
    ['--dry-run'],
    ['--data-dir', 'other'],
  ])('rejects unsafe backup options before writing: %j', (...options) => {
    const root = mkdtempSync(join(tmpdir(), 'cli-selection-'));
    const output = join(root, 'backup');
    try {
      const result = spawnSync(
        process.execPath,
        [
          CLI,
          'backup',
          '--data-dir',
          join(root, 'data'),
          '--output',
          output,
          '--scope',
          'live',
          ...options,
        ],
        { encoding: 'utf-8' },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/requires a value|unsupported|duplicate/);
      expect(result.stderr).not.toContain('private-selector');
      expect(existsSync(output)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('round-trips synthetic conversation bytes without interpreting them', () => {
    const root = mkdtempSync(join(tmpdir(), 'cli-portable-'));
    const dataDir = join(root, 'data');
    mkdirSync(dataDir);
    const source = join(root, 'conversations-000.json');
    const body =
      '{"conversation_id":"cli-synth","mapping":{"n1":{"message":{"content":{"parts":["CLI_ORIGINAL_BYTES"]}}}}}\n';
    writeFileSync(source, body);
    try {
      expect(
        spawnSync(
          process.execPath,
          [
            CLI,
            'observe-init',
            '--data-dir',
            dataDir,
            '--scope',
            'live',
            '--path',
            source,
          ],
          { encoding: 'utf-8' },
        ).status,
      ).toBe(0);
      expect(
        spawnSync(
          process.execPath,
          [CLI, 'observe', '--data-dir', dataDir, '--scope', 'live'],
          { encoding: 'utf-8' },
        ).status,
      ).toBe(0);

      const backupDir = join(root, 'portable');
      const backed = spawnSync(
        process.execPath,
        [
          CLI,
          'backup',
          '--data-dir',
          dataDir,
          '--output',
          backupDir,
          '--scope',
          'live',
        ],
        { encoding: 'utf-8' },
      );
      expect(backed.status).toBe(0);
      const backupBody = JSON.parse(backed.stdout) as {
        status: string;
        objectCount: number;
      };
      expect(backupBody.status).toBe('ok');
      expect(backupBody.objectCount).toBe(1);
      expect(backed.stdout).not.toContain('CLI_ORIGINAL_BYTES');
      expect(backed.stdout).not.toContain(source);
      expect(backed.stdout).not.toContain(backupDir);

      const restoredDir = join(root, 'restored');
      const restored = spawnSync(
        process.execPath,
        [CLI, 'restore', '--backup', backupDir, '--data-dir', restoredDir],
        { encoding: 'utf-8' },
      );
      expect(restored.status).toBe(0);
      expect(JSON.parse(restored.stdout).status).toBe('ok');

      const hash = sha256Bytes(Buffer.from(body));
      const recoverOut = join(root, 'recovered.json');
      const recovered = spawnSync(
        process.execPath,
        [
          CLI,
          'recover-evidence',
          '--data-dir',
          restoredDir,
          '--scope',
          'live',
          '--hash',
          hash,
          '--output',
          recoverOut,
        ],
        { encoding: 'utf-8' },
      );
      expect(recovered.status).toBe(0);
      const recoveredBody = JSON.parse(recovered.stdout) as {
        status: string;
        contentHash: string;
        bytes: number;
      };
      expect(recoveredBody.status).toBe('ok');
      expect(recoveredBody.contentHash).toBe(hash);
      expect(readFileSync(recoverOut, 'utf8')).toBe(body);
      expect(recovered.stdout).not.toContain('CLI_ORIGINAL_BYTES');
      expect(recovered.stdout).not.toContain(recoverOut);

      writeFileSync(recoverOut, 'do-not-clobber');
      const overwrite = spawnSync(
        process.execPath,
        [
          CLI,
          'recover-evidence',
          '--data-dir',
          restoredDir,
          '--scope',
          'live',
          '--hash',
          hash,
          '--output',
          recoverOut,
        ],
        { encoding: 'utf-8' },
      );
      expect(overwrite.status).toBe(1);
      expect(JSON.parse(overwrite.stdout).error).toBe('destination-exists');
      expect(readFileSync(recoverOut, 'utf8')).toBe('do-not-clobber');

      const link = join(root, 'recover-link.json');
      const decoy = join(root, 'decoy.json');
      writeFileSync(decoy, 'decoy');
      symlinkSync(decoy, link);
      const linked = spawnSync(
        process.execPath,
        [
          CLI,
          'recover-evidence',
          '--data-dir',
          restoredDir,
          '--scope',
          'live',
          '--hash',
          hash,
          '--output',
          link,
        ],
        { encoding: 'utf-8' },
      );
      expect(linked.status).toBe(1);
      expect(JSON.parse(linked.stdout).error).toBe('destination-symlink');
      expect(readFileSync(decoy, 'utf8')).toBe('decoy');

      const liveConfig = readFileSync(join(dataDir, 'config.json'), 'utf8');
      const liveRestore = spawnSync(
        process.execPath,
        [CLI, 'restore', '--backup', backupDir, '--data-dir', dataDir],
        { encoding: 'utf-8' },
      );
      expect(liveRestore.status).toBe(1);
      expect(JSON.parse(liveRestore.stdout).error).toBe('config-conflict');
      expect(readFileSync(join(dataDir, 'config.json'), 'utf8')).toBe(
        liveConfig,
      );
      expect(liveRestore.stdout).not.toContain(dataDir);
      expect(liveRestore.stderr).not.toContain(dataDir);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
