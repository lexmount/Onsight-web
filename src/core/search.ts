/**
 * Host-side web search client for a caller-supplied endpoint.
 * Runs solely in the host process so `apiKey` never enters the untrusted JS worker/sandbox.
 */

export const DEFAULT_SEARCH_TIMEOUT_MS = 25_000;

export const LLMAPI_SEARCH_PROMPT_JS = `Web search: await search(queryOrQueries, numResults = 8) is preloaded in the JavaScript REPL (pass a single query string <=128 chars or an array of 2-8 queries to search concurrently in one turn; max numResults 20). Returns {results:[{title, url, snippet, summary}]} (or an array of result objects for batch queries); open primary pages in Chrome or http_get_batch to verify full content.`;

export interface SearchHitSummary {
  title: unknown;
  url: unknown;
}

export interface SearchTelemetryEvent {
  call: number;
  query: string;
  count: number;
  seconds: number;
  http_status?: number;
  hits?: SearchHitSummary[];
  error?: string;
}

export interface SearchArchivePayload {
  query: string;
  count: number;
  http_status: number;
  data: Record<string, unknown>;
}

export interface LlmapiSearchOptions {
  apiKey: string;
  url: string;
  timeoutMs?: number;
  fetchFn?: typeof globalThis.fetch;
  onSearch?: (event: SearchTelemetryEvent) => void;
  onResult?: (callNumber: number, payload: SearchArchivePayload) => void;
}

export class LlmapiSearchClient {
  private readonly apiKey: string;
  readonly url: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly onSearch: ((event: SearchTelemetryEvent) => void) | undefined;
  private readonly onResult: ((callNumber: number, payload: SearchArchivePayload) => void) | undefined;

  calls = 0;
  seconds = 0;

  constructor(options: LlmapiSearchOptions) {
    if (!options.apiKey || /\s/.test(options.apiKey)) {
      throw new Error('search apiKey must be nonempty ASCII without whitespace.');
    }
    this.apiKey = options.apiKey;
    const url = options.url?.trim();
    if (!url || !/^https?:$/.test(new URL(url).protocol)) {
      throw new Error('Search requires an explicit HTTP(S) endpoint URL.');
    }
    this.url = url.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.onSearch = options.onSearch;
    this.onResult = options.onResult;
  }

  private redactKey(text: string): string {
    return this.apiKey ? text.split(this.apiKey).join('[redacted]') : text;
  }

  private reason(data: Record<string, unknown>): string {
    const err = data.error;
    let detail = '';
    if (err && typeof err === 'object' && !Array.isArray(err)) {
      const rec = err as Record<string, unknown>;
      detail = ['code', 'message']
        .filter((k) => Boolean(rec[k]))
        .map((k) => String(rec[k]))
        .join(': ');
    } else if (data.message !== undefined) {
      detail = String(data.message);
    }
    return this.redactKey(detail).slice(0, 300) || 'no detail';
  }

  async search(query: string, numResults?: number | null): Promise<Record<string, unknown>> {
    if (typeof query !== 'string' || !query.trim()) {
      throw new Error('search(query) requires nonempty query text.');
    }
    const rawCount =
      numResults === undefined || numResults === null || !Number.isFinite(numResults)
        ? 8
        : Math.trunc(numResults);
    const count = Math.min(Math.max(rawCount, 1), 20);
    this.calls += 1;
    const callNumber = this.calls;
    const started = performance.now();

    let status = 0;
    let data: Record<string, unknown> = {};
    try {
      const response = await this.fetchFn(this.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ query, count }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = response.status;
      const rawText = await response.text();
      try {
        const parsed = JSON.parse(rawText);
        data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch {
        data = { message: rawText };
      }
      if (status !== 200 || !Array.isArray(data.results)) {
        throw new Error(`Search failed: HTTP ${status}: ${this.reason(data)}`);
      }
    } catch (error) {
      const elapsed = (performance.now() - started) / 1000;
      this.seconds += elapsed;
      const msg =
        error instanceof Error && error.name === 'TimeoutError'
          ? `Search failed: timed out after ${Math.round(this.timeoutMs / 1000)} s.`
          : error instanceof Error && error.message.startsWith('Search failed:')
            ? this.redactKey(error.message)
            : `Search failed: ${this.redactKey(error instanceof Error ? `${error.name}: ${error.message}` : String(error))}`;
      this.onSearch?.({ call: callNumber, query, count, seconds: elapsed, error: msg });
      throw new Error(msg);
    }

    const elapsed = (performance.now() - started) / 1000;
    this.seconds += elapsed;
    const hits: SearchHitSummary[] = (data.results as unknown[])
      .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object'))
      .map((h) => ({ title: h.title ?? null, url: h.url ?? null }));

    this.onSearch?.({
      call: callNumber,
      query,
      count,
      seconds: elapsed,
      http_status: status,
      hits,
    });
    try {
      this.onResult?.(callNumber, { query, count, http_status: status, data });
    } catch {
      // Archiving failure must never fail an already successful search call.
    }
    return data;
  }
}
