import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from './tokens';
import { EvidenceBackupCommand, EvidenceBackupCommandResult } from './types';
import type { IEvidenceBackupService } from './services/evidence-backup.service';

/**
 * CLI entry for portable local evidence backup, restore, and
 * original-byte recovery.
 *
 * Parses nothing beyond dispatch. Selection, verification, and
 * no-overwrite policy live in the service. Does not interpret
 * conversation content or write Activity.
 */
export interface IEvidenceBackupHandler {
  handle(command: EvidenceBackupCommand): Promise<EvidenceBackupCommandResult>;
}

/**
 * Dispatches backup commands to {@link IEvidenceBackupService}.
 */
@injectable()
export class EvidenceBackupHandler implements IEvidenceBackupHandler {
  constructor(
    @inject(CHRONICLE_TOKENS.EvidenceBackupService)
    private readonly _backup: IEvidenceBackupService,
  ) {}

  /** @inheritDoc */
  async handle(
    command: EvidenceBackupCommand,
  ): Promise<EvidenceBackupCommandResult> {
    return this._backup.handle(command);
  }
}
