import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import type { ITurnOriginRepository } from '../repositories/turn-origin.repository';
import type { OriginEnrollment, OriginTurn, OriginReceipt } from '../types';
import {
  checkReceipt,
  requireOrigin,
  walkOrigin,
} from '../utils/turn-origin.utils';
import { isRecord } from '../utils/chatgpt-export.utils';

type View = ReturnType<typeof checkReceipt>;
export interface ITurnOriginService {
  accept(
    home: string,
    trusted: OriginEnrollment,
    authenticatedAccount: string,
    text: string,
    turn: OriginTurn,
    signature: string,
  ): View;
  reopen(
    home: string,
    trusted: OriginEnrollment,
    text: string,
    id: string,
  ): View;
  trace(
    hits: unknown[],
    phrase?: string,
  ): (ReturnType<typeof walkOrigin> & {
    matches: { start: number; end: number }[];
  })[];
}

@injectable()
export class TurnOriginService implements ITurnOriginService {
  constructor(
    @inject(CHRONICLE_TOKENS.TurnOriginRepository)
    private readonly _store: ITurnOriginRepository,
  ) {}
  accept(
    home: string,
    trusted: OriginEnrollment,
    authenticatedAccount: string,
    text: string,
    turn: OriginTurn,
    signature: string,
  ) {
    requireOrigin(
      trusted.active === true && authenticatedAccount === trusted.account,
    );
    const row: OriginReceipt = JSON.parse(
      JSON.stringify({ turn, signature, receivedAt: new Date().toISOString() }),
    );
    const result = checkReceipt(row, text, trusted);
    this._store.append(home, row);
    return result;
  }
  reopen(home: string, trusted: OriginEnrollment, text: string, id: string) {
    const row = this._store.read(home, id);
    requireOrigin(row.turn.id === id);
    return checkReceipt(row, text, trusted);
  }
  trace(hits: unknown[], phrase?: string) {
    requireOrigin(phrase === undefined || phrase.length > 0);
    return hits.flatMap((h) => {
      requireOrigin(isRecord(h) && typeof h.text === 'string');
      const text = h.text;
      const matches: { start: number; end: number }[] = [];
      if (phrase) {
        for (
          let start = text.indexOf(phrase);
          start >= 0;
          start = text.indexOf(phrase, start + phrase.length)
        ) {
          matches.push({ start, end: start + phrase.length });
        }
        if (!matches.length) return [];
      }
      return [{ ...walkOrigin(h), matches }];
    });
  }
}
