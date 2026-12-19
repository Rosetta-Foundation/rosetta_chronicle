import 'reflect-metadata';
import { Container } from 'inversify';
import { CHRONICLE_TOKENS } from '../tokens';
import { SearchCiteHandler } from '../search-cite.handler';
import { SearchCiteResult } from '../types';

describe('SearchCiteHandler', () => {
  it('dispatches to the service without transforming the request', async () => {
    const cite = jest.fn(async (): Promise<SearchCiteResult> => {
      return { status: 'ok', text: 'cited' };
    });
    const container = new Container();
    container
      .bind(CHRONICLE_TOKENS.SearchCiteService)
      .toConstantValue({ cite });
    container.bind(CHRONICLE_TOKENS.SearchCiteHandler).to(SearchCiteHandler);
    const handler = container.get<SearchCiteHandler>(
      CHRONICLE_TOKENS.SearchCiteHandler,
    );
    const input = {
      dataDir: '/tmp/fixture',
      scopeId: 'live',
      conversationId: 'sess-1',
      contentHash: 'a'.repeat(64),
      line: 1,
      block: 0,
    };
    const result = await handler.handle(input);
    expect(cite).toHaveBeenCalledWith(input);
    expect(result.status).toBe('ok');
  });
});
