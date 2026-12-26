import { injectable } from 'inversify';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { OriginReceipt } from '../types';

export interface ITurnOriginRepository {
  append(home: string, row: OriginReceipt): void;
  read(home: string, id: string): OriginReceipt;
}

@injectable()
export class TurnOriginRepository implements ITurnOriginRepository {
  private withStore<T>(
    home: string,
    write: boolean,
    op: (db: import('node:sqlite').DatabaseSync) => T,
  ): T {
    // Host-selected, private directory. Do not load sqlite on unrelated CLI paths.
    const info = lstatSync(home);
    if (
      !info.isDirectory() ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o077
    )
      throw Error('Private directory required');
    const path = join(home, 'turn-origin.sqlite');
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.uid !== info.uid))
      throw Error('Invalid receipt store');
    const { DatabaseSync } =
      require('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(path, { readOnly: !write });
    try {
      if (write)
        db.exec(
          'CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT',
        );
      return op(db);
    } finally {
      db.close();
    }
  }
  append(home: string, row: OriginReceipt) {
    this.withStore(home, true, (db) =>
      db
        .prepare('INSERT INTO receipts VALUES (?,?)')
        .run(row.turn.id, JSON.stringify(row)),
    );
  }
  read(home: string, id: string): OriginReceipt {
    return this.withStore(home, false, (db) => {
      const row = db.prepare('SELECT body FROM receipts WHERE id=?').get(id);
      if (typeof row?.body !== 'string') throw Error('No receipt');
      return JSON.parse(row.body);
    });
  }
}
