import { inject, injectable } from 'inversify';
import { isAbsolute } from 'node:path';
import { CHRONICLE_TOKENS as T } from '../tokens';
import type { IObserveConfigRepository } from '../repositories/observe-config.repository';
import type {
  PersonalResult,
  PersonalReport,
  PersonalEvidence,
  CodexRequestV1,
  CodexResultV1,
} from '../types';
import { CODEX_SCOPE } from '../utils/codex.utils';
import { isRecord } from '../utils/chatgpt-export.utils';
import { findQuoteSources, evidence } from '../utils/quote-sources.utils';

type Steps = AsyncGenerator<CodexRequestV1, PersonalResult, CodexResultV1>;
export interface IPersonalService {
  run(value: unknown): Steps;
}
/** Validate explicit local scopes before and after dispatch. Never infer identity. */
@injectable()
export class PersonalService implements IPersonalService {
  constructor(
    @inject(T.ObserveConfigRepository)
    private readonly _config: IObserveConfigRepository,
  ) {}
  private async allowed(dir: string, ids: string[]) {
    const c = await this._config.readResolved(dir);
    if (!c.ok || c.config.stopped) return false;
    return ids.every((id) => {
      const rows = c.config.scopes.filter((s) => s.id === id);
      return (
        rows.length === 1 &&
        rows[0].kind === 'file' &&
        !rows[0].forgotten &&
        !rows[0].stopped
      );
    });
  }
  async *run(v: unknown): Steps {
    const invalid = { status: 'invalid' } as const;
    const withheld = { status: 'withheld' } as const;
    if (
      !isRecord(v) ||
      v.version !== 1 ||
      typeof v.dataDir !== 'string' ||
      !isAbsolute(v.dataDir) ||
      !Array.isArray(v.scopes) ||
      !v.scopes.length ||
      v.scopes.length > 512 ||
      !v.scopes.every((s) => typeof s === 'string' && CODEX_SCOPE.test(s)) ||
      new Set(v.scopes).size !== v.scopes.length
    )
      return invalid;
    const { op, dataDir, query, target } = v;
    const scopes: string[] = [...v.scopes];
    const keys = ['op', 'version', 'dataDir', 'scopes'];
    if (op === 'search' || op === 'trace' || op === 'preview') {
      if (typeof query !== 'string' || !query.trim() || query.length > 4096)
        return invalid;
      keys.push('query');
      if (op !== 'search') {
        if (typeof target !== 'string' || !/^[a-f0-9]{64}$/.test(target))
          return invalid;
        keys.push('target');
      }
    } else if (op !== 'capture') return invalid;
    if (Object.keys(v).some((k) => !keys.includes(k))) return invalid;
    if (!(await this.allowed(dataDir, scopes))) return withheld;
    const reports: PersonalReport[] = [];
    const hits: PersonalEvidence[] = [];
    let budget = 8 * 1024 * 1024;
    for (const scopeId of scopes) {
      const base = { version: 1, dataDir, scopeId } as const;
      const result = yield op === 'capture'
        ? { ...base, op }
        : { ...base, op: 'search', query: query as string, limit: 100 };
      let complete = false;
      if (result.status === 'ok') {
        complete = result.scanComplete;
        for (const hit of result.hits) {
          if (hit.scopeId !== scopeId) return withheld;
          if (hit.text.length > budget || hits.length >= 2000) {
            complete = false;
            break;
          }
          budget -= hit.text.length;
          hits.push(evidence(hit));
        }
      } else if (result.status === 'stored' || result.status === 'unchanged')
        complete = !result.partialFinalLine;
      reports.push({ scopeId, status: result.status, complete });
    }
    if (!(await this.allowed(dataDir, scopes))) return withheld;
    const status = reports.every((r) => r.complete) ? 'ok' : 'partial';
    if (op === 'capture') return { status, reports };
    if (op === 'search') return { status, reports, hits };
    const selected = hits.filter((h) => h.id === target);
    if (
      selected.length !== 1 ||
      typeof query !== 'string' ||
      !selected[0].text.includes(query)
    )
      return withheld;
    if (op === 'preview') return { status, preview: { text: query } };
    const priorMatches = findQuoteSources(
      query,
      hits.map((h) => ({
        id: h.id,
        role: h.role,
        text: h.text,
        at: h.eventTime,
      })),
      selected[0].id,
    );
    return { status, reports, priorMatches };
  }
}
