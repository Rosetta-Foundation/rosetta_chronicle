import { inject, injectable } from 'inversify';
import { CHRONICLE_TOKENS } from './tokens';
import { SearchCiteInput, SearchCiteResult } from './types';
import type { ISearchCiteService } from './services/search-cite.service';

/**
 * Entry point for reopening one Cursor search citation.
 *
 * Parses nothing beyond dispatch. Does not write, search, or read a
 * live transcript path. Authorization and vault integrity live in
 * the service.
 */
export interface ISearchCiteHandler {
  handle(input: SearchCiteInput): Promise<SearchCiteResult>;
}

/**
 * Root handler implementation of {@link ISearchCiteHandler}.
 */
@injectable()
export class SearchCiteHandler implements ISearchCiteHandler {
  constructor(
    @inject(CHRONICLE_TOKENS.SearchCiteService)
    private readonly _cite: ISearchCiteService,
  ) {}

  /** @inheritDoc */
  async handle(input: SearchCiteInput): Promise<SearchCiteResult> {
    return this._cite.cite(input);
  }
}
