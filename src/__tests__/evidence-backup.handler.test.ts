import 'reflect-metadata';
import { Container } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import { EvidenceBackupHandler } from '../evidence-backup.handler';
import { EvidenceBackupResult } from '../types';

describe('EvidenceBackupHandler', () => {
  it('dispatches to the service without transforming the request', async () => {
    const handle = jest.fn(async (): Promise<EvidenceBackupResult> => {
      return {
        status: 'ok',
        scopeCount: 1,
        objectCount: 1,
        receiptCount: 1,
        bytes: 4,
      };
    });
    const container = new Container();
    container
      .bind(CHRONICLE_TOKENS.EvidenceBackupService)
      .toConstantValue({ handle });
    container
      .bind(CHRONICLE_TOKENS.EvidenceBackupHandler)
      .to(EvidenceBackupHandler);
    const handler = container.get<EvidenceBackupHandler>(
      CHRONICLE_TOKENS.EvidenceBackupHandler,
    );
    const input = {
      op: 'backup' as const,
      dataDir: '/tmp/fixture',
      outputDir: '/tmp/backup',
      scopeIds: ['live'],
    };
    const result = await handler.handle(input);
    expect(handle).toHaveBeenCalledWith(input);
    expect(result.status).toBe('ok');
    await handler.handle({
      op: 'restore',
      backupDir: '/tmp/backup',
      dataDir: '/tmp/dest',
    });
    await handler.handle({
      op: 'recover',
      dataDir: '/tmp/fixture',
      scopeId: 'live',
      contentHash: 'a'.repeat(64),
      outputPath: '/tmp/out',
    });
    expect(handle).toHaveBeenCalledTimes(3);
  });
});
