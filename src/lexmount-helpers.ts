import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import type { Runtime, Session } from 'node:inspector';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  BROWSER_HEADERS,
  CRYPTPAD_DOC_HINT_JS,
  CRYPTPAD_SHEET_HINT_JS,
  DISMISS_STORE_BANNER_JS,
  DOC_EDITOR_PREAMBLE,
  DOC_READY_PROBE,
  EXTRACT_DOM_JS,
  LIVE_DOM_JS,
  OUTER_BROKEN_JS,
  SHEET_EDITOR_PREAMBLE,
  SHEET_READY_PROBE,
  cellMatches,
  chunkDocLines,
  computeBudgetNote,
  detectBrowserNeeded,
  evaluateInlineApprovalPolicy,
  extractHeadings,
  extractStructuredExcerpt,
  htmlToMarkdown,
  isCryptpadDoc,
  isCryptpadEditor,
  isCryptpadReadonly,
  isCryptpadSheet,
  isPopulatedResearchSection,
  looksHtml,
  normalizeJsonSchema,
  normalizeMarkdown,
  normalizeTerms,
  preserveJsonLdCleanHtml,
  rectangleA1,
  rewriteOrCheckPdfUrl,
  toApprovalActionContext,
  validateGrid,
  type InlineApprovalActionInput,
  type WebExtractResult,
} from './core/index.js';
import type { CDP } from './cdp.js';
import { Page, PageNetworkTracker, type PageActionObserver, type PageApprovalRequest, type Tabs } from './page.js';
import type { CellBudgetSnapshot, WorkerConfig } from './protocol.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_MAX_OUTPUT_CHARS = 12_000;
export const DEFAULT_HEAD_CHARS = 5_400;
export const DEFAULT_TAIL_CHARS = 5_800;
const SILENT_OUTPUT_THRESHOLD = 120;
const MAX_DATA_RECEIPT_CHARS = 650;
const MAX_FULL_READ_BYTES = 2_000_000;
const MAX_SINGLE_CELL_SLEEP_MS = 15_000;
const LONG_CELL_SLEEP_TIP_S = 8.0;

const SENSITIVE_PARAM_TOKENS = [
  'token',
  'key',
  'secret',
  'password',
  'passwd',
  'pwd',
  'auth',
  'session',
  'sig',
  'code',
  'assertion',
  'credential',
  'cookie',
  'jwt',
  'bearer',
] as const;

const SECRET_PARAM_RE =
  /(?:^|[_-])(?:token|auth|key|api[_-]?key|secret|pass(?:word)?|pwd|session|sid|code|sig(?:nature)?|jwt|bearer|access|credential)s?$/i;

const UNSAFE_SCHEME_RE = /^\s*(javascript|data|blob)\s*:/i;
const URL_USERINFO_RE = /(^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@\s]+@/;
const URL_SECRET_RE =
  /([?&#](?:code|access_token|id_token|refresh_token|token|assertion|client_secret|client_info|session_state|api_?key|sig|signature|auth|authorization|password|secret)=)[^&#]+/gi;

const DOC_SUFFIXES = new Set([
  '.pdf',
  '.csv',
  '.tsv',
  '.xlsx',
  '.xls',
  '.json',
  '.jsonl',
  '.md',
  '.txt',
  '.html',
  '.xml',
  '.zip',
]);

class AsyncSemaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly capacity: number) {}

  async acquire(): Promise<() => void> {
    if (this.active < this.capacity) {
      this.active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.release();
      };
    }
    await new Promise<void>((r) => this.waiters.push(r));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.active = Math.max(0, this.active - 1);
  }
}

export function resolveWorkspaceFile(workspace: string, name: string, maxLen = 240): string {
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('Provide a non-empty relative path inside workspace.');
  }
  if (name.includes('\0') || name.length > maxLen) {
    throw new Error(`Invalid filename (max ${maxLen} characters, no null bytes).`);
  }
  const normalized = name.replace(/\\/g, '/').trim();
  if (isAbsolute(normalized) || normalized.startsWith('/')) {
    throw new Error('Use a relative path inside the workspace.');
  }
  const wsRoot = resolve(workspace);
  const resolved = resolve(wsRoot, normalized);
  const rel = relative(wsRoot, resolved);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Path ${JSON.stringify(name)} escapes workspace.`);
  }
  return resolved;
}

export async function atomicWriteFile(
  targetPath: string,
  data: string | Uint8Array,
  mode = 0o600,
): Promise<void> {
  await mkdir(dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, data, { flag: 'wx', mode });
    await rename(tmp, targetPath);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

function atomicWriteSync(targetPath: string, data: string | Uint8Array): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, targetPath);
  } catch {
    try {
      unlinkSync(tmp);
    } catch {}
  }
}

function appendJsonlSync(filePath: string, row: unknown): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    appendFileSync(filePath, `${JSON.stringify(row)}\n`, 'utf8');
  } catch {
    // Telemetry/log writes must never fail a cell.
  }
}

export function unsafeUrlScheme(rawUrl: unknown): string | null {
  if (!rawUrl) return null;
  const s = String(rawUrl).trim();
  const m = UNSAFE_SCHEME_RE.exec(s);
  return m?.[1] ? m[1].toLowerCase() : null;
}

export function scrubUrl(rawUrl: unknown, maxChars = 300): string {
  if (!rawUrl) return '';
  const raw = String(rawUrl).trim();
  if (!raw) return '';
  if (unsafeUrlScheme(raw) !== null) return '';
  try {
    const u = new URL(raw);
    const proto = u.protocol.replace(/:$/, '').toLowerCase();
    if (proto === 'javascript' || proto === 'data' || proto === 'blob') return '';
    u.username = '';
    u.password = '';
    if (u.search) {
      const kept = new URLSearchParams();
      for (const [k, v] of u.searchParams.entries()) {
        const lk = k.toLowerCase();
        if (!SENSITIVE_PARAM_TOKENS.some((tok) => lk.includes(tok))) {
          kept.append(k, v);
        }
      }
      const qs = kept.toString();
      u.search = qs ? `?${qs}` : '';
    }
    if (u.hash && u.hash.includes('=')) {
      const lh = u.hash.toLowerCase();
      if (SENSITIVE_PARAM_TOKENS.some((tok) => lh.includes(tok))) {
        u.hash = '';
      }
    }
    const cleaned = u.toString();
    return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned;
  } catch {
    const cleaned = raw
      .replace(URL_USERINFO_RE, '$1')
      .replace(URL_SECRET_RE, '$1[REDACTED]');
    return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned;
  }
}

function formatLocation(rawUrl: string): { display: string; key: string } {
  try {
    const u = new URL(rawUrl);
    if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) {
      const hostPart = u.port ? `${u.hostname}:${u.port}` : u.hostname;
      const base = `${u.protocol}//${hostPart}${u.pathname}`;
      if (!u.search) {
        const frag = u.hash ? u.hash.slice(0, 41) : '';
        return { display: base, key: `${base}${frag}` };
      }
      const pairs: string[] = [];
      for (const [k, v] of u.searchParams.entries()) {
        if (SECRET_PARAM_RE.test(k)) {
          pairs.push(`${k}=[redacted]`);
        } else {
          const clipped = v.length > 32 ? `${v.slice(0, 29)}...` : v;
          pairs.push(`${k}=${clipped}`);
        }
      }
      let safeQuery = pairs.join('&');
      if (safeQuery.length > 90) safeQuery = `${safeQuery.slice(0, 87)}...`;
      const qhash = createHash('sha256').update(u.search).digest('hex').slice(0, 12);
      const fhash = u.hash
        ? createHash('sha256').update(u.hash).digest('hex').slice(0, 8)
        : '';
      return { display: `${base}?${safeQuery}`, key: `${base}?${qhash}#${fhash}` };
    }
    return { display: u.protocol, key: u.protocol };
  } catch {
    const scheme = rawUrl.includes(':') ? `${rawUrl.split(':')[0]}:` : '';
    return { display: scheme, key: scheme };
  }
}

function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function saveSourceBodySync(
  stateDir: string,
  url: string,
  text: string,
  ext: '.txt' | '.md',
): string {
  const workspace = dirname(stateDir);
  const bodyBytes = Buffer.from(text, 'utf8');
  const fileName = `${sha256Hex(bodyBytes)}${ext}`;
  const folder = join(stateDir, 'sources');
  const fullPath = join(folder, fileName);
  if (!existsSync(fullPath)) {
    atomicWriteSync(fullPath, bodyBytes);
  }
  const sourceId = createHash('sha256')
    .update(Buffer.from(url, 'utf8'))
    .update(Buffer.from([0]))
    .update(Buffer.from(fileName, 'utf8'))
    .digest('hex');
  const pageRecord = join(folder, 'pages', `${sourceId}.json`);
  if (!existsSync(pageRecord)) {
    atomicWriteSync(pageRecord, JSON.stringify({ url, file: fileName }));
  }
  return relative(workspace, fullPath).split('\\').join('/');
}

function saveBinarySourceSync(stateDir: string, bytes: Uint8Array): string {
  const workspace = dirname(stateDir);
  const fileName = `${sha256Hex(bytes)}.bin`;
  const fullPath = join(stateDir, 'sources', fileName);
  if (!existsSync(fullPath)) {
    atomicWriteSync(fullPath, bytes);
  }
  return relative(workspace, fullPath).split('\\').join('/');
}

/** Disk-backed head + true tail stdout clipper. */
export async function headTailClip(
  text: string,
  outputFile: string | undefined,
  options?: { maxChars?: number; headChars?: number; tailChars?: number },
): Promise<string> {
  const maxChars = options?.maxChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  if (typeof text !== 'string' || text.length <= maxChars) return text;
  const headN = Math.max(500, Math.min(options?.headChars ?? DEFAULT_HEAD_CHARS, Math.floor(maxChars / 2)));
  const tailN = Math.max(
    500,
    Math.min(options?.tailChars ?? DEFAULT_TAIL_CHARS, maxChars - headN - 180),
  );

  let tailPart = text.slice(-tailN);
  let totalLen = text.length;

  if (outputFile) {
    try {
      const st = await stat(outputFile);
      if (st.isFile() && st.size > 0) {
        if (st.size <= MAX_FULL_READ_BYTES) {
          const full = await readFile(outputFile, 'utf8');
          tailPart = full.slice(-tailN);
          totalLen = Math.max(full.length, text.length);
        } else {
          const windowBytes = tailN * 4 + 128;
          const fh = await open(outputFile, 'r');
          try {
            const buf = Buffer.alloc(Math.min(st.size, windowBytes));
            const startPos = Math.max(0, st.size - buf.length);
            const { bytesRead } = await fh.read(buf, 0, buf.length, startPos);
            const decoded = buf.subarray(0, bytesRead).toString('utf8');
            tailPart = decoded.slice(-tailN);
            totalLen = Math.max(st.size, text.length);
          } finally {
            await fh.close();
          }
        }
      }
    } catch {
      // Fallback to in-memory tail if outputFile could not be read.
    }
  }

  const headPart = text.slice(0, headN);
  const omitted = Math.max(0, totalLen - headPart.length - tailPart.length);
  const pathNote = outputFile ? `; full captured output: ${outputFile}` : '';
  const marker = `\n... [Truncated. Omitted ${omitted} chars${pathNote}] ...\n`;
  return `${headPart}${marker}${tailPart}`;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  if (proto === null || proto === Object.prototype) return true;
  // Cross-realm (`vm.createContext`) plain object literals have a distinct `Object.prototype` with constructor name 'Object'.
  const ctorName = (proto as { constructor?: { name?: string } })?.constructor?.name;
  return ctorName === 'Object' && Object.getPrototypeOf(proto) === null;
}

function isResultDict(obj: unknown): obj is Record<string, unknown> {
  if (!isPlainRecord(obj)) return false;
  return (
    ('ok' in obj &&
      ['text', 'data', 'error', 'reason', 'length', 'status', 'needs_browser'].some(
        (k) => k in obj,
      )) ||
    ('url' in obj && ['text', 'data', 'error', 'length', 'status'].some((k) => k in obj))
  );
}

function formatResultItem(obj: Record<string, unknown>): string {
  const parts: string[] = [];
  if ('ok' in obj) parts.push(`ok=${String(obj.ok)}`);
  if ('status' in obj && obj.status !== null && obj.status !== undefined) {
    parts.push(`st=${String(obj.status)}`);
  }
  if (isPlainRecord(obj.data)) {
    const dkeys = Object.keys(obj.data).slice(0, 5);
    parts.push(`data_keys=${JSON.stringify(dkeys)}`);
  }
  if (typeof obj.length === 'number') {
    parts.push(`len=${obj.length}`);
  } else if (typeof obj.text === 'string') {
    parts.push(`len=${obj.text.length}`);
  }
  if (obj.truncated) parts.push('trunc=true');
  if (obj.needs_browser) parts.push('needs_browser=true');
  if (obj.reason) {
    parts.push(`reason=${String(obj.reason).slice(0, 28)}`);
  } else if (obj.error) {
    parts.push(`err=${String(obj.error).slice(0, 36)}`);
  }
  const loc = obj.url ?? obj.requested ?? obj.path ?? '';
  if (typeof loc === 'string' && loc) {
    parts.push(loc.slice(0, 58));
  }
  return parts.join(' ');
}

function summarizeValue(name: string, val: unknown): string | null {
  if (isPlainRecord(val)) {
    const keys = Object.keys(val);
    if (keys.length === 0) return null;
    if (isResultDict(val)) {
      return `${name}: {${formatResultItem(val)}}`;
    }
    const shown = keys.slice(0, 6);
    const more = keys.length > 6 ? `+${keys.length - 6}` : '';
    return `${name} (Object[${keys.length}], keys=${JSON.stringify(shown)}${more})`;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return null;
    const first = val[0];
    if (isResultDict(first)) {
      const items: string[] = [];
      for (let i = 0; i < Math.min(5, val.length); i++) {
        const elem = val[i];
        if (isPlainRecord(elem)) {
          items.push(`${i + 1}) ${formatResultItem(elem)}`);
        }
      }
      const extra = val.length > 5 ? ` (+${val.length - 5} more)` : '';
      return `${name} (Array[${val.length}]): ${items.join(' | ')}${extra}`;
    }
    if (isPlainRecord(first) && Object.keys(first).length > 0) {
      const keys = Object.keys(first).slice(0, 6);
      return `${name} (Array[${val.length}], item_keys=${JSON.stringify(keys)})`;
    }
    return `${name} (Array[${val.length}])`;
  }
  return null;
}

function valueSignature(val: unknown): string {
  if (Array.isArray(val)) {
    return `A:${val.length}:${typeof val[0]}:${typeof val[val.length - 1]}`;
  }
  if (isPlainRecord(val)) {
    const keys = Object.keys(val);
    let mini = `O:${keys.length}:${keys.slice(0, 12).join(',')}`;
    for (const k of keys.slice(0, 8)) {
      const v = val[k];
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
        mini += `|${k}=${String(v).slice(0, 24)}`;
      } else if (Array.isArray(v)) {
        mini += `|${k}=A${v.length}`;
      }
    }
    return mini;
  }
  return '';
}

export interface BindingSnapshotEntry {
  ref: unknown;
  sig: string;
}

async function listLexicalNames(
  evaluator: Session,
  executionContextId: number,
): Promise<string[]> {
  return new Promise((resolveNames) => {
    evaluator.post(
      'Runtime.globalLexicalScopeNames',
      { executionContextId },
      (err: Error | null, res?: Runtime.GlobalLexicalScopeNamesReturnType) => {
        if (err || !res || !Array.isArray(res.names)) resolveNames([]);
        else resolveNames(res.names);
      },
    );
  });
}

async function readReplBindings(
  realm: Record<string, unknown>,
  builtinKeys: ReadonlySet<string>,
  evaluator: Session,
  executionContextId: number,
): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>();
  for (const key of Object.keys(realm)) {
    if (builtinKeys.has(key) || key.startsWith('_')) continue;
    const val = realm[key];
    if (Array.isArray(val) || isPlainRecord(val)) {
      out.set(key, val);
    }
  }
  const lexical = await listLexicalNames(evaluator, executionContextId);
  const candidates = lexical.filter(
    (name) => !builtinKeys.has(name) && !name.startsWith('_') && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name),
  );
  if (candidates.length > 0) {
    // Stash lexical values temporarily on a non-enumerable slot on realm so we read their exact JS object references!
    const expr = `(() => {
      const out = Object.create(null);
      ${candidates
        .map(
          (n) =>
            `try { const v = ${n}; if (v && typeof v === 'object') out[${JSON.stringify(n)}] = v; } catch {}`,
        )
        .join('\n')}
      globalThis.__lexBindingProbe = out;
    })()`;
    await new Promise<void>((done) => {
      evaluator.post(
        'Runtime.evaluate',
        {
          expression: expr,
          contextId: executionContextId,
          returnByValue: false,
          silent: true,
        },
        () => done(),
      );
    });
    const probed = realm.__lexBindingProbe as Record<string, unknown> | undefined;
    delete realm.__lexBindingProbe;
    if (probed && typeof probed === 'object') {
      for (const name of candidates) {
        const val = probed[name];
        if (Array.isArray(val) || isPlainRecord(val)) {
          out.set(name, val);
        }
      }
    }
  }
  return out;
}

export async function snapshotReplBindings(
  realm: Record<string, unknown>,
  builtinKeys: ReadonlySet<string>,
  evaluator: Session,
  executionContextId: number,
): Promise<Map<string, BindingSnapshotEntry>> {
  const current = await readReplBindings(realm, builtinKeys, evaluator, executionContextId);
  const snap = new Map<string, BindingSnapshotEntry>();
  for (const [k, v] of current) {
    snap.set(k, { ref: v, sig: valueSignature(v) });
  }
  return snap;
}

export async function buildReplDataReceipt(
  realm: Record<string, unknown>,
  builtinKeys: ReadonlySet<string>,
  evaluator: Session,
  executionContextId: number,
  before: Map<string, BindingSnapshotEntry>,
  trimmedStdoutLen: number,
): Promise<string | null> {
  if (trimmedStdoutLen >= SILENT_OUTPUT_THRESHOLD) return null;
  const current = await readReplBindings(realm, builtinKeys, evaluator, executionContextId);
  const summaries: string[] = [];
  for (const [name, val] of current) {
    const prev = before.get(name);
    if (prev && prev.ref === val && prev.sig === valueSignature(val)) continue;
    const desc = summarizeValue(name, val);
    if (desc) summaries.push(desc);
  }
  if (summaries.length === 0) return null;
  let body = summaries.slice(-4).join('; ');
  if (body.length > MAX_DATA_RECEIPT_CHARS) {
    body = `${body.slice(0, MAX_DATA_RECEIPT_CHARS - 3)}...`;
  }
  return `[Data receipt: ${body}]`;
}

/** RFC-4180 CSV/TSV parser and serializer for Tier 1 `files` helpers. */
export function parseCsvText(
  text: string,
  options?: { delimiter?: string; headers?: boolean },
): Array<Record<string, string>> | string[][] {
  const delim = options?.delimiter ?? ',';
  if (!delim) {
    throw new Error('CSV delimiter must be a non-empty string.');
  }
  const useHeaders = options?.headers !== false;
  const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (cleaned.startsWith(delim, i)) {
      row.push(field);
      field = '';
      i += delim.length - 1;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleaned[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') rows.push(row);
  }
  if (!useHeaders) return rows;
  if (rows.length === 0) return [];
  const headerRow = rows[0]!.map((h, idx) => h.trim() || `col_${idx}`);
  return rows.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    for (let j = 0; j < headerRow.length; j++) {
      obj[headerRow[j]!] = r[j] ?? '';
    }
    return obj;
  });
}

export function serializeCsv(
  rows: readonly unknown[],
  options?: { delimiter?: string; headers?: readonly string[] },
): string {
  const delim = options?.delimiter ?? ',';
  if (!Array.isArray(rows) || rows.length === 0) {
    return options?.headers ? `${options.headers.join(delim)}\n` : '';
  }
  const quoteCell = (raw: unknown): string => {
    const s = raw === null || raw === undefined ? '' : String(raw);
    if (s.includes('"') || s.includes('\n') || s.includes('\r') || s.includes(delim)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const first = rows[0];
  if (Array.isArray(first)) {
    const lines: string[] = [];
    if (options?.headers) lines.push(options.headers.map(quoteCell).join(delim));
    for (const r of rows) {
      if (Array.isArray(r)) lines.push(r.map(quoteCell).join(delim));
    }
    return `${lines.join('\n')}\n`;
  }
  const cols =
    options?.headers ??
    [
      ...new Set(
        rows.flatMap((r) => (r && typeof r === 'object' ? Object.keys(r as object) : [])),
      ),
    ];
  const lines = [cols.map(quoteCell).join(delim)];
  for (const r of rows) {
    const rec = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    lines.push(cols.map((c) => quoteCell(rec[c])).join(delim));
  }
  return `${lines.join('\n')}\n`;
}

/** Post-compaction workspace evidence index recovery. */
function fmtSize(numBytes: number): string {
  if (numBytes < 1024) return `${numBytes}B`;
  if (numBytes < 1024 * 1024) return `${Math.max(1, Math.round(numBytes / 1024))}KB`;
  return `${(numBytes / (1024 * 1024)).toFixed(1)}MB`;
}

export function maybePostCompactionIndex(stateDir: string, maxChars = 950): string | null {
  const contextDir = join(stateDir, 'context');
  if (!existsSync(contextDir)) return null;
  let current: string[] = [];
  try {
    current = readdirSync(contextDir)
      .filter((name) => {
        if (!name.endsWith('.json')) return false;
        const full = join(contextDir, name);
        const lst = lstatSync(full);
        return lst.isFile() && !lst.isSymbolicLink();
      })
      .sort();
  } catch {
    return null;
  }
  if (current.length === 0) return null;

  const seenPath = join(stateDir, 'lexmount', 'source-index-seen.json');
  const seen = new Set<string>();
  try {
    const parsed = JSON.parse(readFileSync(seenPath, 'utf8'));
    if (Array.isArray(parsed)) {
      for (const item of parsed) if (typeof item === 'string') seen.add(item);
    }
  } catch {}

  const newFiles = current.filter((n) => !seen.has(n));
  if (newFiles.length === 0) return null;
  for (const f of newFiles) seen.add(f);
  atomicWriteSync(seenPath, JSON.stringify([...seen].sort()));

  const workspace = dirname(stateDir);
  // 1. Saved answers
  const answers: string[] = [];
  const ansDir = join(workspace, 'research-answers');
  try {
    if (existsSync(ansDir) && !lstatSync(ansDir).isSymbolicLink() && statSync(ansDir).isDirectory()) {
      const files = readdirSync(ansDir)
        .filter((f) => /^\d{3}\.json$/.test(f))
        .filter((f) => {
          const lst = lstatSync(join(ansDir, f));
          return lst.isFile() && !lst.isSymbolicLink();
        })
        .sort();
      if (files.length > 0) {
        if (files.length <= 4) answers.push(`research-answers/${files.join(', ')}`);
        else answers.push(`research-answers/${files[0]}..${files[files.length - 1]} (${files.length} files)`);
      }
    }
  } catch {}
  const partialFile = join(stateDir, 'partial.json');
  try {
    if (existsSync(partialFile) && !lstatSync(partialFile).isSymbolicLink()) {
      answers.push('.browser-use/partial.json');
    }
  } catch {}

  // 2. Workspace doc files
  const wsFiles: Array<{ mtime: number; label: string }> = [];
  const walkWs = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.') || name === 'research-answers' || name === '__pycache__') continue;
      const full = join(dir, name);
      try {
        const lst = lstatSync(full);
        if (lst.isSymbolicLink()) continue;
        if (lst.isDirectory()) {
          walkWs(full);
        } else if (lst.isFile() && lst.size > 0 && DOC_SUFFIXES.has(extname(name).toLowerCase())) {
          const rel = relative(workspace, full).split('\\').join('/');
          wsFiles.push({ mtime: lst.mtimeMs, label: `${rel} (${fmtSize(lst.size)})` });
        }
      } catch {}
    }
  };
  walkWs(workspace);
  wsFiles.sort((a, b) => b.mtime - a.mtime);
  const topFiles = wsFiles.slice(0, 8).map((x) => x.label);

  // 3. Cached PDFs
  const pdfs: string[] = [];
  const pdfDir = join(stateDir, 'sources', 'pdf');
  try {
    if (existsSync(pdfDir) && statSync(pdfDir).isDirectory()) {
      const entries: Array<{ mtime: number; source: string; textPath: string }> = [];
      for (const name of readdirSync(pdfDir)) {
        if (!name.endsWith('.json')) continue;
        const full = join(pdfDir, name);
        try {
          const lst = lstatSync(full);
          if (!lst.isFile() || lst.isSymbolicLink()) continue;
          const data = JSON.parse(readFileSync(full, 'utf8')) as { source?: string; text?: string };
          const source = String(data.source ?? '').trim();
          const textFile = String(data.text ?? '').trim();
          if (source && textFile && existsSync(join(pdfDir, textFile))) {
            entries.push({
              mtime: lst.mtimeMs,
              source,
              textPath: `.browser-use/sources/pdf/${textFile}`,
            });
          }
        } catch {}
      }
      entries.sort((a, b) => b.mtime - a.mtime);
      const seenSources = new Set<string>();
      for (const e of entries) {
        if (seenSources.has(e.source)) continue;
        seenSources.add(e.source);
        pdfs.push(`${e.textPath} <- ${e.source}`);
        if (pdfs.length >= 5) break;
      }
    }
  } catch {}

  // 4. Saved page texts
  const pages: string[] = [];
  let totalPages = 0;
  const pagesDir = join(stateDir, 'sources', 'pages');
  try {
    if (existsSync(pagesDir) && statSync(pagesDir).isDirectory()) {
      const entries: Array<{ mtime: number; url: string; fpath: string }> = [];
      for (const name of readdirSync(pagesDir)) {
        if (!name.endsWith('.json')) continue;
        const full = join(pagesDir, name);
        try {
          const lst = lstatSync(full);
          if (!lst.isFile() || lst.isSymbolicLink()) continue;
          const data = JSON.parse(readFileSync(full, 'utf8')) as { url?: string; file?: string };
          const url = String(data.url ?? '')
            .trim()
            .replace(/\n/g, ' ');
          const fname = String(data.file ?? '').trim();
          if (url && fname && existsSync(join(stateDir, 'sources', fname))) {
            entries.push({ mtime: lst.mtimeMs, url, fpath: `.browser-use/sources/${fname}` });
          }
        } catch {}
      }
      entries.sort((a, b) => b.mtime - a.mtime);
      const seenUrls = new Set<string>();
      for (const e of entries) {
        if (seenUrls.has(e.url)) continue;
        seenUrls.add(e.url);
        if (pages.length < 8) pages.push(`${e.fpath} -> ${e.url.slice(0, 85)}`);
      }
      totalPages = seenUrls.size;
    }
  } catch {}

  const counts = {
    answers: answers.length,
    files: topFiles.length,
    pdfs: pdfs.length,
    pages: totalPages,
  };
  if (!answers.length && !topFiles.length && !pdfs.length && !pages.length) return null;

  const lines = [
    '[Workspace evidence index after compaction (reuse saved local files instead of re-browsing):',
  ];
  if (answers.length) lines.push(`  Saved answers: ${answers.join('; ')}`);
  if (topFiles.length) lines.push(`  Workspace files: ${topFiles.join(', ')}`);
  if (pdfs.length) lines.push(`  Cached PDF texts: ${pdfs.join('; ')}`);
  if (pages.length) {
    const hdr =
      totalPages > pages.length
        ? `  Saved page texts (${pages.length} of ${totalPages}): `
        : '  Saved page texts: ';
    lines.push(`${hdr}${pages.join(' | ')}`);
  }
  let rendered = `${lines.join('\n')}]`;
  if (rendered.length > maxChars) {
    rendered = `${rendered.slice(0, Math.max(80, maxChars - 4)).trimEnd()}...]`;
  }

  appendJsonlSync(join(stateDir, 'lexmount', 'source-index-events.jsonl'), {
    compactions: current.length,
    new: newFiles.length,
    ...counts,
  });
  return rendered;
}

class BrokenCryptPadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrokenCryptPadError';
  }
}

export interface LexmountControllerDeps {
  config: WorkerConfig;
  getBrowser: () => CDP;
  getTabs: () => Tabs;
  getPage: () => Page;
  setPage: (page: Page) => void;
  ownTarget: (targetId: string) => void;
  askHost: (method: string, params: unknown, pauseTimer?: boolean) => Promise<unknown>;
  clean: <T>(value: T) => T;
  sendPartial: (runId: string | undefined, path: string, valueJson: string) => Promise<void>;
  getRunId: () => string | undefined;
  showImage: (path: string) => Promise<string>;
  uploadFile: (target: number | string, path: string | string[], page?: Page) => Promise<number>;
}

/** Coordinates browser helpers, action logs, health checks and inline approval. */
export class LexmountWorkerController {
  readonly stateDir: string;
  readonly networkTracker = new PageNetworkTracker();

  private activeCell = false;
  private currentCellNumber = 0;
  private currentBudget: CellBudgetSnapshot | undefined;
  private internalProbeDepth = 0;
  private recorderDepth = 0;
  private actionSeq = 0;
  private browserCallSeq = 0;
  private screenshotSeq = 0;
  private cellReadPageLogged = new Set<number>();
  private cellNotices: string[] = [];
  private cellEventLines: string[] = [];
  private subframes = new Set<string>();
  private previousTabIdentity: string | undefined;
  private previousTabIds: Set<string> | undefined;
  private cellHadBrowserActivity = false;

  private cellSleptSeconds = 0;
  private cellCappedCount = 0;
  private cellCappedMaxReqS = 0;
  private sleepTipSent = false;
  private sheetHintSent = false;
  private docHintSent = false;

  private blankTabConsumed = false;
  private anyRealNavigation = false;
  private seenUrlLedger = new Set<string>();

  constructor(private readonly deps: LexmountControllerDeps) {
    this.stateDir = join(deps.config.workspace, '.browser-use');
    this.actionSeq = this.loadLastJsonlSeq(join(this.stateDir, 'lexmount', 'actions.jsonl'));
    this.browserCallSeq = this.loadLastJsonlSeq(
      join(this.stateDir, 'lexmount', 'browser_calls.jsonl'),
    );
  }

  private loadLastJsonlSeq(filePath: string): number {
    if (!existsSync(filePath)) return 0;
    let maxN = 0;
    try {
      for (const line of readFileSync(filePath, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        const obj = JSON.parse(line) as { n?: unknown };
        if (typeof obj.n === 'number' && obj.n > maxN) maxN = obj.n;
      }
    } catch {}
    return maxN;
  }

  isRecorderEnabled(): boolean {
    return (
      this.deps.config.lexmount?.recorder === true ||
      existsSync(join(this.stateDir, 'lexmount', 'recorder.json'))
    );
  }

  isGuardEnabled(): boolean {
    return this.deps.config.lexmount?.guard === true || this.isRecorderEnabled();
  }

  private async runInternalProbe<T>(fn: () => Promise<T>): Promise<T> {
    this.internalProbeDepth += 1;
    try {
      return await fn();
    } finally {
      this.internalProbeDepth = Math.max(0, this.internalProbeDepth - 1);
    }
  }

  readonly actionObserver: PageActionObserver = {
    runAction: async <T>(
      kind: string,
      meta: Record<string, unknown>,
      work: () => Promise<T>,
      page?: Page,
    ): Promise<T> => {
      this.cellHadBrowserActivity = true;
      if (kind === 'navigate' && typeof meta.url === 'string') {
        this.recordUrlLedger('browser', meta.url);
      }
      if (!this.isRecorderEnabled()) return work();
      const prev = this.recorderDepth++;
      if (prev > 0) {
        try {
          return await work();
        } finally {
          this.recorderDepth = Math.max(0, this.recorderDepth - 1);
        }
      }

      const cell = this.currentCellNumber;
      const n = ++this.actionSeq;
      const startRec: Record<string, unknown> = {
        n,
        cell,
        phase: 'start',
        kind,
        at: Number((Date.now() / 1000).toFixed(3)),
      };
      if (kind === 'navigate' && meta.url) {
        const scheme = unsafeUrlScheme(meta.url);
        if (scheme) startRec.scheme = scheme;
        const safeUrl = scrubUrl(meta.url);
        if (safeUrl) startRec.url = safeUrl;
      }
      if (typeof meta.label === 'string' && meta.label.trim()) {
        startRec.label = meta.label.replace(/\s+/g, ' ').trim().slice(0, 40);
      }
      if (typeof meta.key === 'string' && meta.key.trim()) {
        startRec.key = meta.key.trim().slice(0, 40);
      }
      if (typeof meta.name === 'string' && meta.name.trim()) {
        startRec.name = meta.name.trim().slice(0, 80);
      }
      if (typeof meta.title === 'string' && meta.title.trim()) {
        startRec.title = meta.title.replace(/\s+/g, ' ').trim().slice(0, 40);
      }
      appendJsonlSync(join(this.stateDir, 'lexmount', 'actions.jsonl'), startRec);

      try {
        const result = await work();
        const endRec: Record<string, unknown> = {
          n,
          cell,
          phase: 'end',
          ok: true,
          at: Number((Date.now() / 1000).toFixed(3)),
        };
        if (kind === 'navigate' && startRec.url) {
          endRec.url = startRec.url;
        } else if (kind === 'switch') {
          const p = page ?? this.deps.getPage();
          try {
            const info = await this.runInternalProbe(() => p.info());
            const u = scrubUrl(info.url);
            const t = (info.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
            if (u) endRec.url = u;
            if (t) endRec.title = t;
          } catch {}
        }
        appendJsonlSync(join(this.stateDir, 'lexmount', 'actions.jsonl'), endRec);
        return result;
      } catch (err) {
        const errorType = err instanceof Error ? err.name || 'Error' : 'Error';
        appendJsonlSync(join(this.stateDir, 'lexmount', 'actions.jsonl'), {
          n,
          cell,
          phase: 'end',
          ok: false,
          error_type: errorType,
          at: Number((Date.now() / 1000).toFixed(3)),
        });
        throw err;
      } finally {
        this.recorderDepth = Math.max(0, this.recorderDepth - 1);
      }
    },

    runRead: async <T>(
      kind: string,
      meta: Record<string, unknown>,
      work: () => Promise<T>,
    ): Promise<T> => {
      if (!this.isRecorderEnabled()) return work();
      const prev = this.recorderDepth++;
      if (prev > 0) {
        try {
          return await work();
        } finally {
          this.recorderDepth = Math.max(0, this.recorderDepth - 1);
        }
      }
      const cell = this.currentCellNumber;
      let result: T;
      try {
        result = await work();
      } finally {
        this.recorderDepth = Math.max(0, this.recorderDepth - 1);
      }
      if (kind === 'read_page') {
        if (this.cellReadPageLogged.has(cell)) return result;
        this.cellReadPageLogged.add(cell);
      }
      const n = ++this.actionSeq;
      const rec: Record<string, unknown> = {
        n,
        cell,
        phase: 'read',
        kind,
        at: Number((Date.now() / 1000).toFixed(3)),
      };
      if (typeof meta.query === 'string' && meta.query.trim()) {
        rec.query = meta.query.replace(/\s+/g, ' ').trim().slice(0, 120);
      }
      if (typeof meta.host === 'string' && meta.host.trim()) {
        rec.host = meta.host.trim().slice(0, 120);
      }
      if (typeof meta.url === 'string' && meta.url.trim()) {
        const u = scrubUrl(meta.url);
        if (u) rec.url = u;
      }
      if (typeof meta.title === 'string' && meta.title.trim()) {
        rec.title = meta.title.replace(/\s+/g, ' ').trim().slice(0, 60);
      }
      appendJsonlSync(join(this.stateDir, 'lexmount', 'actions.jsonl'), rec);
      return result;
    },

    guardOnly: async <T>(work: () => Promise<T>): Promise<T> => {
      this.recorderDepth += 1;
      try {
        return await work();
      } finally {
        this.recorderDepth = Math.max(0, this.recorderDepth - 1);
      }
    },
  };

  async checkInlineApproval(input: InlineApprovalActionInput): Promise<void> {
    const policy = this.deps.config.lexmount?.inlineApproval;
    if (!policy?.enabled) return;
    const evaluation = evaluateInlineApprovalPolicy(input, policy);
    if (!evaluation.requiresApproval) return;
    const ctx = {
      ...toApprovalActionContext(input, evaluation),
      summary: evaluation.summary,
      instructions: evaluation.instructions,
    };
    const decision = (await this.deps.askHost('approval', ctx, true)) as {
      approved?: boolean;
      response?: string;
      note?: string;
    } | null;
    if (!decision?.approved) {
      const reason = (decision?.response || decision?.note || evaluation.summary).trim();
      throw new Error(`ApprovalRejectedError: User rejected action: ${reason}`);
    }
  }

  private async handlePageApproval(req: PageApprovalRequest, page: Page): Promise<void> {
    let url = req.url || page.lastKnownUrl;
    if (!url && this.deps.getBrowser().isOpen) {
      try {
        const info = await this.runInternalProbe(() => page.info());
        url = info.url;
      } catch {}
    }
    await this.checkInlineApproval({
      layer: req.layer ?? 'semantic',
      kind: req.kind,
      url,
      targetRole: req.role,
      targetLabel: req.label,
      detail: req.detail,
    });
  }

  /** Attach event, outcome, and page hooks onto a CDP connection (and re-attach after reconnect()). */
  attachBrowserHooks(browser: CDP): void {
    const prevEvent = browser.observeEvent;
    browser.observeEvent = (method, raw, sessionId) => {
      prevEvent?.(method, raw, sessionId);
      this.networkTracker.observeEvent(method, raw, sessionId);
      this.observeActionReceiptEvent(method, raw);
    };

    browser.observeOutcome = (entry) => {
      if (entry.method === 'Page.navigate') {
        const navUrl = String((entry.params as { url?: unknown })?.url ?? '');
        if (navUrl && navUrl !== 'about:blank') this.anyRealNavigation = true;
      }
      if (!this.activeCell || this.internalProbeDepth > 0) return;
      this.cellHadBrowserActivity = true;
      if (!this.isGuardEnabled()) return;
      const n = ++this.browserCallSeq;
      const timeoutS = Number((entry.timeoutMs / 1000).toFixed(3));
      const at = Number((Date.now() / 1000).toFixed(3));
      if (entry.ok) {
        let navErr: string | null = null;
        if (entry.method === 'Page.navigate' && entry.result && typeof entry.result === 'object') {
          const et = (entry.result as { errorText?: unknown }).errorText;
          if (typeof et === 'string' && et) navErr = et.slice(0, 120);
        }
        appendJsonlSync(join(this.stateDir, 'lexmount', 'browser_calls.jsonl'), {
          n,
          cell: this.currentCellNumber,
          method: entry.method,
          meta: null,
          ok: true,
          daemon_dead: false,
          nav_error: navErr,
          timeout_s: timeoutS,
          at,
        });
      } else {
        const msg = (entry.error?.message ?? 'CDP error').slice(0, 180);
        const lower = msg.toLowerCase();
        const dead =
          lower.includes('cdp connection closed') ||
          lower.includes('cdp connection is closed') ||
          lower.includes('cdp connection failed') ||
          lower.includes('could not connect to cdp') ||
          lower.includes('websocket');
        appendJsonlSync(join(this.stateDir, 'lexmount', 'browser_calls.jsonl'), {
          n,
          cell: this.currentCellNumber,
          method: entry.method,
          meta: null,
          ok: false,
          daemon_dead: dead,
          error_type: entry.error?.name || 'Error',
          error: msg,
          timeout_s: timeoutS,
          at,
        });
      }
    };

    browser.pageHooks = {
      approvalHook: (req, p) => this.handlePageApproval(req, p),
      actionObserver: this.actionObserver,
      networkTracker: this.networkTracker,
      onWaitLog: (entry) => {
        appendJsonlSync(join(this.stateDir, 'lexmount', 'wait-log.jsonl'), {
          cell: this.activeCell ? this.currentCellNumber : null,
          ...entry,
        });
      },
      onFullBodyEvaluate: (_p, data) => {
        if (data.text === null) {
          this.addNotice('[Page text empty: document has no body]');
          return;
        }
        if (typeof data.text === 'string' && data.text.length > 0) {
          try {
            const relPath = saveSourceBodySync(this.stateDir, data.url, data.text, '.txt');
            const label = scrubUrl(data.url).slice(0, 150).replace(/\n/g, ' ');
            this.addNotice(`[Page text: ${relPath} | ${label}]`);
          } catch {}
        }
      },
      onScreenshot: async (buf) => {
        const seq = String(++this.screenshotSeq).padStart(4, '0');
        const shotPath = join(this.stateDir, 'screenshots', `${seq}.jpg`);
        await atomicWriteFile(shotPath, buf).catch(() => {});
      },
      readPage: (p, opts) => this.readSinglePage(p, opts),
    };
  }

  private recordUrlLedger(via: 'browser' | 'http', rawUrl: string): void {
    if (typeof rawUrl !== 'string') return;
    const trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) return;
    let normalized = trimmed;
    try {
      const parsed = new URL(trimmed);
      parsed.hash = '';
      normalized = parsed.toString().replace(/\/+$/, '');
    } catch {
      normalized = trimmed.split('#')[0]!.replace(/\/+$/, '');
    }
    const key = `${via}|${normalized}`;
    if (this.seenUrlLedger.has(key) || this.seenUrlLedger.size >= 512) return;
    this.seenUrlLedger.add(key);
    appendJsonlSync(join(this.stateDir, 'lexmount', 'url-ledger.jsonl'), {
      via,
      url: normalized,
    });
  }

  async readSinglePage(
    targetPage?: Page,
    termsOrOpts?: unknown,
    maybeOpts?: unknown,
  ): Promise<Record<string, unknown>> {
    const p = targetPage ?? this.deps.getPage();
    const isTerms = (v: unknown): v is string | readonly string[] =>
      typeof v === 'string' || Array.isArray(v);
    const opts = (
      termsOrOpts && typeof termsOrOpts === 'object' && !isTerms(termsOrOpts)
        ? termsOrOpts
        : maybeOpts && typeof maybeOpts === 'object'
          ? maybeOpts
          : {}
    ) as {
      terms?: readonly string[] | string;
      maxChars?: number;
      max_chars?: number;
      offset?: number;
      raw?: boolean;
      save?: boolean;
    };
    const rawTerms = isTerms(termsOrOpts) ? termsOrOpts : opts.terms;
    const needles = normalizeTerms(rawTerms);
    const maxChars = Math.trunc(opts.maxChars ?? opts.max_chars ?? 6000);
    const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
    const wantRaw = opts.raw === true;
    const shouldSave = opts.save !== false;

    return this.actionObserver.runRead('read_page', {}, async () => {
      const snap = (await this.actionObserver.guardOnly(() => p.evaluate(LIVE_DOM_JS))) as {
        url?: string;
        title?: string;
        status?: number | null;
        html?: string;
        capped?: boolean;
        fallback_text?: string;
      } | null;
      if (!snap || typeof snap !== 'object') {
        throw new Error('Document not ready');
      }
      const actualUrl = String(snap.url ?? '');
      const title = String(snap.title ?? '');
      if (actualUrl) this.recordUrlLedger('browser', actualUrl);
      const liveHtml = String(snap.html ?? '');
      const fallbackText = String(snap.fallback_text ?? '');
      let fmt: 'markdown' | 'text' = 'markdown';
      let content = '';
      if (wantRaw) {
        const rawBody = await this.actionObserver.guardOnly(() =>
          p.evaluate(() => document.body?.innerText ?? ''),
        );
        content = normalizeMarkdown(String(rawBody ?? ''));
        fmt = 'text';
      } else if (liveHtml) {
        const escTitle = title
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        const docHtml = `<!doctype html><html><head><title>${escTitle}</title></head>${liveHtml}</html>`;
        content = htmlToMarkdown(docHtml, {
          baseUrl: actualUrl,
          pruneBoilerplate: true,
        }).markdown;
      }
      if (
        !wantRaw &&
        content.trim().length < 150 &&
        fallbackText.trim().length >= Math.max(300, content.trim().length * 2)
      ) {
        content = normalizeMarkdown(fallbackText);
        fmt = 'text';
      }
      const savedRel =
        shouldSave && actualUrl
          ? saveSourceBodySync(
              this.stateDir,
              actualUrl,
              content,
              fmt === 'markdown' ? '.md' : '.txt',
            )
          : '';
      const sliced = extractStructuredExcerpt(content, needles, maxChars, offset, {
        windowLines: 6,
        maxLimit: 20_000,
        maxMatches: 12,
        headTailFallback: true,
      });
      if (
        needles.length > 0 &&
        sliced.matches.length > 0 &&
        (opts as { scrollIntoView?: boolean }).scrollIntoView !== false
      ) {
        await this.actionObserver
          .guardOnly(() =>
            p.evaluate((terms: string[]) => {
              const lowerTerms = terms
                .map((t) => String(t || '').trim().toLowerCase())
                .filter((t) => t.length >= 2);
              if (!lowerTerms.length || !document.body) return false;
              const vh = window.innerHeight || 800;
              const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
              let best: Element | null = null;
              let node: Node | null;
              while ((node = walker.nextNode())) {
                const txt = (node.nodeValue || '').toLowerCase();
                if (!txt.trim()) continue;
                if (!lowerTerms.some((needle) => txt.includes(needle))) continue;
                const el = node.parentElement;
                if (!el) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) continue;
                if (rect.top >= 40 && rect.bottom <= vh - 20) {
                  // A matching element is already clearly visible inside the viewport.
                  return false;
                }
                if (!best) best = el;
              }
              if (best) {
                best.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'center', inline: 'nearest' });
                return true;
              }
              return false;
            }, needles as string[]),
          )
          .catch(() => {});
      }
      const row: Record<string, unknown> = {
        ok: true,
        url: actualUrl,
        title,
        status: snap.status ?? null,
        format: fmt,
        length: content.length,
        ...(savedRel ? { path: savedRel } : {}),
        text: sliced.text,
        truncated: sliced.truncated,
        matches: sliced.matches,
      };
      if (snap.capped) row.dom_capped = true;
      if (sliced.next_offset !== null) row.next_offset = sliced.next_offset;
      if (needles.length > 0) row.matches_total = sliced.matches_total;
      if ((sliced.truncated || needles.length > 0) && fmt === 'markdown') {
        const headings = extractHeadings(content);
        if (headings.length > 0) row.headings = headings;
      }
      return row;
    }, p);
  }

  async reuseInitialBlankTab(): Promise<string | undefined> {
    if (this.blankTabConsumed || this.anyRealNavigation || !this.deps.config.dedicatedBrowser) {
      return undefined;
    }
    const existing = await this.runInternalProbe(() => this.deps.getTabs().list()).catch(() => []);
    const emptyUrls = new Set([
      'about:blank',
      'chrome://newtab',
      'chrome://newtab/',
      'chrome://new-tab-page',
      'chrome://new-tab-page/',
    ]);
    if (existing.length === 1 && emptyUrls.has(existing[0]!.url)) {
      this.blankTabConsumed = true;
      return existing[0]!.targetId;
    }
    return undefined;
  }

  private addNotice(note: string): void {
    if (note && !this.cellNotices.includes(note)) {
      this.cellNotices.push(note);
    }
  }

  private addEventLine(line: string): void {
    const compact = line.replace(/\s+/g, ' ').trim().slice(0, 150);
    if (compact && !this.cellEventLines.includes(compact) && this.cellEventLines.length < 12) {
      this.cellEventLines.push(compact);
    }
  }

  private observeActionReceiptEvent(method: string, raw: unknown): void {
    if (!this.activeCell) return;
    const params = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (method === 'Page.frameAttached' && params.parentFrameId && typeof params.frameId === 'string') {
      this.subframes.add(params.frameId);
      if (this.subframes.size > 256) this.subframes.clear();
    } else if (method === 'Page.frameNavigated') {
      const frame = (params.frame && typeof params.frame === 'object' ? params.frame : {}) as {
        id?: string;
        parentId?: string;
      };
      if (frame.id) {
        if (frame.parentId) this.subframes.add(frame.id);
        else this.subframes.delete(frame.id);
      }
    } else if (method === 'Page.frameDetached' && typeof params.frameId === 'string') {
      this.subframes.delete(params.frameId);
    } else if (method === 'Page.javascriptDialogOpening') {
      const dtype = String(params.type ?? 'dialog');
      const dmsg = String(params.message ?? '').slice(0, 60);
      this.addEventLine(`[Dialog: ${dtype} ${dmsg}]`);
    } else if (method === 'Browser.downloadWillBegin' || method === 'Page.downloadWillBegin') {
      const fname = String(params.suggestedFilename ?? '');
      this.addEventLine(`[Download started: ${fname}]`);
    } else if (method === 'Network.responseReceived' && params.type === 'Document') {
      if (typeof params.frameId === 'string' && this.subframes.has(params.frameId)) return;
      const resp = (params.response && typeof params.response === 'object'
        ? params.response
        : {}) as { status?: number; url?: string };
      if (typeof resp.status === 'number' && resp.status >= 400) {
        const cleanU = String(resp.url ?? '').split('?')[0]?.split('#')[0] ?? '';
        this.addEventLine(`[Document HTTP ${resp.status}: ${cleanU}]`);
      }
    } else if (method === 'Network.loadingFailed' && params.type === 'Document') {
      if (
        (typeof params.frameId === 'string' && this.subframes.has(params.frameId)) ||
        params.canceled
      ) {
        return;
      }
      const errText = typeof params.errorText === 'string' ? params.errorText : '';
      if (errText && errText !== 'net::ERR_ABORTED') {
        this.addEventLine(`[Navigation failed: ${errText}]`);
      }
    }
  }

  /** Consume `<workspace>/.browser-use/lexmount/agent_tab.json` ONCE and switch `realm.page`. */
  async syncAgentTabOnce(): Promise<void> {
    const tabFile = join(this.stateDir, 'lexmount', 'agent_tab.json');
    if (!existsSync(tabFile)) return;
    let targetId: string | undefined;
    try {
      const raw = await readFile(tabFile, 'utf8');
      const parsed = JSON.parse(raw) as { target_id?: unknown };
      if (typeof parsed?.target_id === 'string' && parsed.target_id.trim()) {
        targetId = parsed.target_id.trim();
      }
    } catch {
      // Ignore malformed JSON; still consume the one-shot file.
    } finally {
      await unlink(tabFile).catch(() => {});
    }
    if (!targetId) return;
    try {
      const attached = await this.runInternalProbe(() =>
        Page.attach(this.deps.getBrowser(), targetId),
      );
      this.deps.setPage(attached);
    } catch {
      // Target may have closed; keep current page safely.
    }
  }

  async beginCell(
    outputFile: string | undefined,
    captureJson: boolean | undefined,
    budget: CellBudgetSnapshot | undefined,
  ): Promise<void> {
    if (!captureJson) {
      await this.syncAgentTabOnce();
    }
    this.currentBudget = budget;
    if (!captureJson) {
      const stem = outputFile ? basename(outputFile, extname(outputFile)) : '';
      const parsed = /^\d+$/.test(stem) ? Number.parseInt(stem, 10) : NaN;
      this.currentCellNumber = Number.isFinite(parsed) ? parsed : this.currentCellNumber + 1;
      this.activeCell = true;
      this.cellNotices = [];
      this.cellEventLines = [];
      this.cellHadBrowserActivity = false;
      this.cellSleptSeconds = 0;
      this.cellCappedCount = 0;
      this.cellCappedMaxReqS = 0;
    }
  }

  recordSleep(via: string, requestedMs: number, actualSleptMs: number, capped: boolean): void {
    if (!this.activeCell) return;
    const reqS = Number((requestedMs / 1000).toFixed(3));
    const sleptS = Number((actualSleptMs / 1000).toFixed(3));
    this.cellSleptSeconds += sleptS;
    if (capped) {
      this.cellCappedCount += 1;
      this.cellCappedMaxReqS = Math.max(this.cellCappedMaxReqS, reqS);
    }
    appendJsonlSync(join(this.stateDir, 'lexmount', 'sleep-log.jsonl'), {
      cell: this.currentCellNumber,
      via,
      requested: reqS,
      slept: sleptS,
      ...(capped ? { capped_to: MAX_SINGLE_CELL_SLEEP_MS / 1000 } : {}),
    });
  }

  async finishCell(options: {
    captureJson: boolean | undefined;
    hadError: boolean;
    dataReceipt: string | null;
  }): Promise<string[]> {
    const wasActive = this.activeCell;
    this.activeCell = false;
    if (options.captureJson || !wasActive) return [];

    const trailing: string[] = [];
    if (options.dataReceipt) trailing.push(options.dataReceipt);
    for (const notice of this.cellNotices) trailing.push(notice);

    // Active tab probe for CryptPad one-time hints & [Current tab: ...] receipt
    const browser = this.deps.getBrowser();
    let currentUrl = '';
    let tabReceipt: string | undefined;
    if (browser.isOpen && (this.cellHadBrowserActivity || options.hadError)) {
      try {
        const tabsList = await this.runInternalProbe(() => this.deps.getTabs().list());
        const ids = new Set(tabsList.map((t) => t.targetId));
        const page = this.deps.getPage();
        let activeId = page.targetId;
        let activeTitle = '';
        if (activeId && ids.has(activeId)) {
          try {
            const info = await this.runInternalProbe(() => page.info());
            currentUrl = info.url;
            activeTitle = info.title;
          } catch {
            const tinfo = tabsList.find((t) => t.targetId === activeId);
            currentUrl = tinfo?.url ?? '';
            activeTitle = tinfo?.title ?? '';
          }
        } else if (tabsList.length > 0) {
          const lastTab = tabsList[tabsList.length - 1]!;
          activeId = lastTab.targetId;
          currentUrl = lastTab.url;
          activeTitle = lastTab.title;
        }

        if (currentUrl) {
          this.recordUrlLedger('browser', currentUrl);
        }

        if (this.deps.config.lexmount?.cryptpadSkill !== false && currentUrl) {
          if (!this.sheetHintSent && isCryptpadSheet(currentUrl)) {
            this.sheetHintSent = true;
            trailing.push(CRYPTPAD_SHEET_HINT_JS);
          }
          if (!this.docHintSent && isCryptpadDoc(currentUrl)) {
            this.docHintSent = true;
            trailing.push(CRYPTPAD_DOC_HINT_JS);
          }
        }

        if (this.deps.config.lexmount?.actionReceipts !== false && activeId) {
          const { display, key } = formatLocation(currentUrl);
          const identity = `${activeId}|${key}`;
          const changes: string[] = [];
          if (this.previousTabIds) {
            for (const id of [...ids].sort()) {
              if (!this.previousTabIds.has(id)) changes.push(`+${id}`);
            }
            for (const id of [...this.previousTabIds].sort()) {
              if (!ids.has(id)) changes.push(`-${id}`);
            }
          }
          this.previousTabIds = ids;
          if (options.hadError || identity !== this.previousTabIdentity || changes.length > 0) {
            const changePart = changes.length ? ` ${changes.join(' ')}` : '';
            tabReceipt = `[Current tab: ${activeId} | ${ids.size} tabs${changePart} | ${display} ${activeTitle.slice(0, 55)}]`.slice(
              0,
              300,
            );
          }
          this.previousTabIdentity = identity;
        }
      } catch {}
    }

    if (this.deps.config.lexmount?.actionReceipts !== false) {
      const eventBlock = [...this.cellEventLines, ...(tabReceipt ? [tabReceipt] : [])]
        .join('\n')
        .slice(0, 400);
      if (eventBlock) trailing.push(eventBlock);
    }

    // Sleep cap / wait tip notes
    if (this.cellCappedCount > 0) {
      trailing.push(
        `[Sleep capped: requested up to ${this.cellCappedMaxReqS.toFixed(1)}s (${this.cellCappedCount} call(s)), capped at ${(MAX_SINGLE_CELL_SLEEP_MS / 1000).toFixed(1)}s per call. Do not block a cell with long fixed sleeps; poll briefly (<=5s) with an exit condition, work on other requirements meanwhile, or move on if a site remains blocked.]`,
      );
    } else if (!this.sleepTipSent && this.cellSleptSeconds >= LONG_CELL_SLEEP_TIP_S) {
      this.sleepTipSent = true;
      trailing.push(
        `[Wait tip: this cell slept ${this.cellSleptSeconds.toFixed(1)}s. Avoid fixed multi-second sleeps; wait_for_load() already handles page readiness, and for dynamic updates use page.waitFor() / wait_for_element() or short 300-500ms polls.]`,
      );
    }

    // Passive clock & budget notes
    const budgetNotes = this.computeClockAndBudgetNotes();
    for (const bn of budgetNotes) trailing.push(bn);

    // Post-compaction workspace source index
    if (this.deps.config.lexmount?.sourceIndex !== false) {
      try {
        const idxNote = maybePostCompactionIndex(this.stateDir);
        if (idxNote) trailing.push(idxNote);
      } catch {}
    }

    return trailing;
  }

  private computeClockAndBudgetNotes(): string[] {
    let steps = this.currentBudget?.step ?? this.currentCellNumber;
    let maxSteps = this.currentBudget?.maxSteps ?? this.deps.config.lexmount?.maxSteps ?? 0;
    let elapsedS =
      this.currentBudget !== undefined
        ? this.currentBudget.elapsedMs / 1000
        : this.deps.config.lexmount?.startedEpochMs
          ? (Date.now() - this.deps.config.lexmount.startedEpochMs) / 1000
          : -1;
    let timeoutS =
      this.currentBudget !== undefined
        ? this.currentBudget.timeoutMs / 1000
        : this.deps.config.lexmount?.timeoutMs
          ? this.deps.config.lexmount.timeoutMs / 1000
          : 0;

    // Fallback to parent-written `.browser-use/lexmount/budget.json` if present
    const budgetJsonPath = join(this.stateDir, 'lexmount', 'budget.json');
    if ((!maxSteps || elapsedS < 0) && existsSync(budgetJsonPath)) {
      try {
        const b = JSON.parse(readFileSync(budgetJsonPath, 'utf8')) as {
          max_steps?: number;
          timeout_seconds?: number;
          started_at?: number;
          model_requests?: number;
        };
        if (typeof b.max_steps === 'number') maxSteps = b.max_steps;
        if (typeof b.timeout_seconds === 'number') timeoutS = b.timeout_seconds;
        if (typeof b.started_at === 'number' && b.started_at > 0) {
          elapsedS = Date.now() / 1000 - b.started_at;
        }
        if (typeof b.model_requests === 'number') {
          steps = Math.max(steps, b.model_requests);
        }
      } catch {}
    }

    if (!maxSteps || elapsedS < 0) return [];
    const out: string[] = [];

    const firedPath = join(this.stateDir, 'lexmount', 'budget-notes.json');
    const fired = new Set<string>();
    try {
      if (existsSync(firedPath)) {
        const arr = JSON.parse(readFileSync(firedPath, 'utf8'));
        if (Array.isArray(arr)) {
          for (const k of arr) if (typeof k === 'string') fired.add(k);
        }
      }
    } catch {}

    let totalRequirements: number | undefined;
    const reqPath = join(this.stateDir, 'lexmount', 'requirements.json');
    try {
      if (existsSync(reqPath)) {
        const items = JSON.parse(readFileSync(reqPath, 'utf8'));
        if (Array.isArray(items) && items.length > 0) totalRequirements = items.length;
      }
    } catch {}

    const savedSections: number[] = [];
    const ansDir = join(this.deps.config.workspace, 'research-answers');
    try {
      if (existsSync(ansDir) && !lstatSync(ansDir).isSymbolicLink()) {
        for (const fname of readdirSync(ansDir)) {
          if (!/^\d{3}\.json$/.test(fname)) continue;
          const full = join(ansDir, fname);
          const lst = lstatSync(full);
          if (!lst.isFile() || lst.isSymbolicLink()) continue;
          const val = JSON.parse(readFileSync(full, 'utf8'));
          if (isPopulatedResearchSection(val)) {
            savedSections.push(Number.parseInt(fname.slice(0, 3), 10));
          }
        }
      }
    } catch {}

    const hasPartial = existsSync(join(this.stateDir, 'partial.json'));
    const budgetRes = computeBudgetNote({
      steps,
      maxSteps,
      elapsedSeconds: elapsedS,
      timeoutSeconds: timeoutS,
      fired,
      hasPartial,
      savedSections,
      totalRequirements,
    });
    if (budgetRes) {
      fired.add('half');
      fired.add(budgetRes.key);
      atomicWriteSync(firedPath, JSON.stringify([...fired].sort()));
      out.push(budgetRes.note);
    }
    return out;
  }

  /** Bind page, tab, document and file helpers to the JavaScript session. */
  createReplGlobals(nativeSetTimeout: typeof setTimeout, nativeFetch: typeof fetch) {
    const workspace = this.deps.config.workspace;
    const stateDir = this.stateDir;

    // Wrapped setTimeout capping long sleeps (> 15s -> 15s) only during active cell execution.
    const wrappedSetTimeout = ((
      callback: (...args: unknown[]) => void,
      ms?: number,
      ...args: unknown[]
    ) => {
      if (!this.activeCell || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 1000) {
        return nativeSetTimeout(callback, ms, ...args);
      }
      const cellAtSchedule = this.currentCellNumber;
      const capped = ms > MAX_SINGLE_CELL_SLEEP_MS;
      const actualMs = capped ? MAX_SINGLE_CELL_SLEEP_MS : ms;
      const started = performance.now();
      return nativeSetTimeout(
        (...cbArgs: unknown[]) => {
          if (this.activeCell && this.currentCellNumber === cellAtSchedule) {
            this.recordSleep('setTimeout', ms, performance.now() - started, capped);
          }
          callback(...cbArgs);
        },
        actualMs,
        ...args,
      );
    }) as typeof setTimeout;

    // Wrapped fetch enforcing inline approval policy on non-GET requests to protected domains.
    const wrappedFetch: typeof fetch = async (input, init) => {
      const method = (
        init?.method ??
        (typeof input === 'object' && !(input instanceof URL) && 'method' in input
          ? input.method
          : 'GET')
      ).toUpperCase();
      const urlStr =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
        await this.checkInlineApproval({
          layer: 'network',
          kind: 'http_mutation',
          method,
          url: urlStr,
          detail: `fetch ${method} ${scrubUrl(urlStr, 120)}`,
        });
      }
      return nativeFetch(input, init);
    };

    const sleep = async (ms: number): Promise<void> => {
      const reqMs = Math.max(0, Number(ms) || 0);
      const capped = reqMs > MAX_SINGLE_CELL_SLEEP_MS;
      const actualMs = capped ? MAX_SINGLE_CELL_SLEEP_MS : reqMs;
      const t0 = performance.now();
      await delay(actualMs);
      this.recordSleep('sleep', reqMs, performance.now() - t0, capped);
    };

    const wait = async (seconds = 1): Promise<void> => {
      const reqMs = Math.max(0, (Number(seconds) || 0) * 1000);
      const capped = reqMs > MAX_SINGLE_CELL_SLEEP_MS;
      const actualMs = capped ? MAX_SINGLE_CELL_SLEEP_MS : reqMs;
      const t0 = performance.now();
      await delay(actualMs);
      this.recordSleep('wait', reqMs, performance.now() - t0, capped);
    };

    const waitForLoad = async (timeoutSecOrMs = 15): Promise<boolean> => {
      const n = Number(timeoutSecOrMs);
      const timeoutMs =
        !Number.isFinite(n) || n <= 0 ? 15_000 : n <= 120 ? Math.round(n * 1000) : Math.round(n);
      const res = await this.deps.getPage().waitForLoad(timeoutMs);
      return res.ready;
    };

    const waitForElement = async (
      selector: string,
      timeoutSecOrMs = 10,
    ): Promise<boolean> => {
      if (typeof selector !== 'string' || !selector.trim()) {
        throw new Error('wait_for_element(selector) requires a CSS selector string.');
      }
      const n = Number(timeoutSecOrMs);
      const timeoutMs =
        !Number.isFinite(n) || n <= 0 ? 10_000 : n <= 120 ? Math.round(n * 1000) : Math.round(n);
      await this.deps.getPage().waitFor(
        (sel: string) => Boolean(document.querySelector(sel)),
        selector,
        { timeoutMs },
      );
      return true;
    };

    // Subdirectory-safe checkpoint & artifact
    const checkpoint = async (
      name: string,
      value: unknown,
      optionsOrPartial: { partial?: boolean } | boolean = {},
    ): Promise<string> => {
      const isPartial =
        typeof optionsOrPartial === 'boolean'
          ? optionsOrPartial
          : Boolean(optionsOrPartial?.partial);
      const resolved = resolveWorkspaceFile(workspace, name);
      const cleanedVal = this.deps.clean(value);
      const valueJson = JSON.stringify(cleanedVal);
      if (typeof valueJson !== 'string') {
        throw new Error('Checkpoint must be JSON serializable.');
      }
      if (isPartial && Buffer.byteLength(valueJson) > 16_000_000) {
        throw new Error(
          'Partial result exceeds 16 MB; checkpoint smaller batches or return file paths.',
        );
      }
      await atomicWriteFile(resolved, valueJson);
      if (isPartial) {
        const partialJsonPath = join(stateDir, 'partial.json');
        await atomicWriteFile(partialJsonPath, JSON.stringify({ value: cleanedVal }));
        await this.deps.sendPartial(this.deps.getRunId(), resolved, valueJson);
      }
      return resolved;
    };

    const artifact = async (name: string, data: string | Uint8Array): Promise<string> => {
      const resolved = resolveWorkspaceFile(workspace, name);
      await mkdir(dirname(resolved), { recursive: true });
      await writeFile(resolved, data, { flag: 'wx' });
      return resolved;
    };

    // Research section helpers
    const save_section = async (
      num: number | string,
      titleOrObj: string | { answer: string; source?: string; evidence?: string },
      content?: string,
      meta?: { source?: string; evidence?: string },
    ): Promise<string> => {
      const idx = Number.parseInt(String(num).replace(/^R/i, ''), 10);
      if (!Number.isInteger(idx) || idx < 1 || idx > 999) {
        throw new Error('save_section(num, ...) requires a 1-based requirement number (1..999).');
      }
      const fileRel = `research-answers/${String(idx).padStart(3, '0')}.json`;
      let payload: { answer: string; source: string; evidence: string };
      if (typeof titleOrObj === 'object' && titleOrObj !== null) {
        payload = {
          answer: String(titleOrObj.answer ?? '').trim(),
          source: String(titleOrObj.source ?? 'workspace').trim() || 'workspace',
          evidence: String(titleOrObj.evidence ?? 'verified').trim() || 'verified',
        };
      } else {
        const title = String(titleOrObj ?? '').trim();
        const body = content !== undefined ? String(content).trim() : '';
        const answer = body ? (title ? `## ${title}\n${body}` : body) : title;
        payload = {
          answer,
          source: String(meta?.source ?? (this.deps.getPage().lastKnownUrl || 'workspace')).trim(),
          evidence: String(meta?.evidence ?? (answer.slice(0, 240) || 'verified')).trim(),
        };
      }
      return checkpoint(fileRel, payload, { partial: true });
    };

    const section_draft = async (): Promise<string> => {
      const ansDir = join(workspace, 'research-answers');
      const entries = await readdir(ansDir).catch(() => [] as string[]);
      const sections: string[] = [];
      for (const fname of entries.filter((f) => /^\d{3}\.json$/.test(f)).sort()) {
        try {
          const parsed = JSON.parse(await readFile(join(ansDir, fname), 'utf8'));
          if (isPopulatedResearchSection(parsed)) {
            sections.push(parsed.answer.trim());
          }
        } catch {}
      }
      return sections.join('\n\n');
    };

    // Tab management aliases
    const list_tabs = async () => {
      const list = await this.deps.getTabs().list();
      return list.map((t) => ({ ...t, id: t.targetId }));
    };

    const current_tab = async () => {
      const p = this.deps.getPage();
      try {
        const info = await p.info();
        return { targetId: p.targetId, id: p.targetId, url: info.url, title: info.title };
      } catch {
        const list = await this.deps.getTabs().list().catch(() => []);
        const found = list.find((t) => t.targetId === p.targetId) ?? list[list.length - 1];
        return {
          targetId: found?.targetId ?? p.targetId,
          id: found?.targetId ?? p.targetId,
          url: found?.url ?? '',
          title: found?.title ?? '',
        };
      }
    };

    const resolveTabTargetId = async (target: unknown): Promise<string> => {
      let raw = target;
      if (target && typeof target === 'object') {
        const rec = target as Record<string, unknown>;
        raw = rec.targetId ?? rec.target_id ?? rec.id;
        if (!raw) throw new Error('Tab object needs targetId, target_id, or id.');
      }
      if (typeof raw !== 'string' || !raw.trim()) {
        throw new Error('Expected a tab targetId string.');
      }
      const trimmed = raw.trim();
      const list = await this.deps.getTabs().list();
      if (list.some((t) => t.targetId === trimmed)) return trimmed;
      const matches = list.filter((t) => t.targetId.startsWith(trimmed));
      if (matches.length === 1) return matches[0]!.targetId;
      const choices = list.slice(0, 16).map((t) => [t.targetId, (t.title || '').slice(0, 60)]);
      throw new Error(`Expected one tab for ${JSON.stringify(trimmed)}; current tabs: ${JSON.stringify(choices)}`);
    };

    const new_tab = async (url = 'about:blank'): Promise<string> => {
      const opened = await this.deps.getTabs().open(url);
      return opened.targetId;
    };

    const switch_tab = async (target: unknown) => {
      const tid = await resolveTabTargetId(target);
      const attached = await this.deps.getTabs().get(tid);
      return current_tab().catch(() => ({
        targetId: attached.targetId,
        id: attached.targetId,
        url: attached.lastKnownUrl,
        title: '',
      }));
    };

    const close_tab = async (target?: unknown) => {
      const current = this.deps.getPage();
      const tid = target !== undefined ? await resolveTabTargetId(target) : current.targetId;
      await this.actionObserver.runAction('close_tab', {}, async () => {
        await this.deps.getBrowser().send('Target.closeTarget', { targetId: tid });
      });
      if (tid === current.targetId) {
        const remaining = await this.deps.getTabs().list().catch(() => []);
        if (remaining.length > 0) {
          const preferred =
            remaining.find(
              (t) => t.url && t.url !== 'about:blank' && !t.url.startsWith('chrome://'),
            ) ?? remaining[0]!;
          const next = await Page.attach(this.deps.getBrowser(), preferred.targetId);
          this.deps.setPage(next);
        }
      }
      return { closed: tid };
    };

    // httpGet / http_get
    const isBinaryPayload = (contentType: string, buf: Buffer): boolean => {
      const ct = contentType.toLowerCase();
      if (
        ct.includes('application/pdf') ||
        ct.includes('application/octet-stream') ||
        ct.includes('application/zip') ||
        ct.includes('application/gzip') ||
        ct.startsWith('image/') ||
        ct.startsWith('audio/') ||
        ct.startsWith('video/') ||
        ct.startsWith('font/') ||
        ct.includes('officedocument') ||
        ct.includes('ms-excel')
      ) {
        return true;
      }
      if (
        ct.startsWith('text/') ||
        ct.includes('json') ||
        ct.includes('xml') ||
        ct.includes('javascript') ||
        ct.includes('html')
      ) {
        return false;
      }
      if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') return true;
      const checkLen = Math.min(buf.length, 512);
      for (let i = 0; i < checkLen; i++) {
        if (buf[i] === 0) return true;
      }
      return false;
    };

    const httpGet = async (
      url: string,
      optsOrHeaders?:
        | {
            headers?: Record<string, string>;
            timeout?: number;
            timeoutS?: number;
            timeoutMs?: number;
            binary?: boolean;
          }
        | Record<string, string>
        | null,
      positionalTimeoutS?: number,
    ): Promise<string | Buffer> => {
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) {
        throw new Error(`httpGet expected HTTP(S) URL, got ${JSON.stringify(url)}`);
      }
      let headers: Record<string, string> = {};
      let timeoutS = 10;
      let forceBinary = false;

      if (optsOrHeaders && typeof optsOrHeaders === 'object') {
        const maybeOpts = optsOrHeaders as Record<string, unknown>;
        const looksLikeOptions =
          'headers' in maybeOpts ||
          'timeout' in maybeOpts ||
          'timeoutS' in maybeOpts ||
          'timeoutMs' in maybeOpts ||
          'binary' in maybeOpts;
        if (looksLikeOptions && positionalTimeoutS === undefined) {
          if (maybeOpts.headers && typeof maybeOpts.headers === 'object') {
            headers = maybeOpts.headers as Record<string, string>;
          }
          if (typeof maybeOpts.timeoutMs === 'number' && Number.isFinite(maybeOpts.timeoutMs)) {
            timeoutS = maybeOpts.timeoutMs / 1000;
          } else if (typeof maybeOpts.timeoutS === 'number' && Number.isFinite(maybeOpts.timeoutS)) {
            timeoutS = maybeOpts.timeoutS;
          } else if (typeof maybeOpts.timeout === 'number' && Number.isFinite(maybeOpts.timeout)) {
            timeoutS = maybeOpts.timeout > 120 ? maybeOpts.timeout / 1000 : maybeOpts.timeout;
          }
          forceBinary = maybeOpts.binary === true;
        } else {
          headers = optsOrHeaders as Record<string, string>;
        }
      }
      if (typeof positionalTimeoutS === 'number' && Number.isFinite(positionalTimeoutS)) {
        timeoutS = positionalTimeoutS > 120 ? positionalTimeoutS / 1000 : positionalTimeoutS;
      }
      timeoutS = Math.max(0.5, timeoutS);

      const host = new URL(url.trim()).hostname;
      this.recordUrlLedger('http', url.trim());
      return this.actionObserver.runRead('http_get', { host, url }, async () => {
        const started = performance.now();
        let outcome = 'ok';
        try {
          const resp = await nativeFetch(url.trim(), {
            method: 'GET',
            headers: { ...BROWSER_HEADERS, ...headers },
            signal: AbortSignal.timeout(Math.round(timeoutS * 1000)),
          });
          if (resp.status >= 400) {
            outcome = `http_${resp.status}`;
            const err = Object.assign(new Error(`HTTPError: HTTP ${resp.status} for ${url}`), {
              status: resp.status,
              httpStatus: resp.status,
            });
            throw err;
          }
          const arrBuf = await resp.arrayBuffer();
          const buf = Buffer.from(arrBuf);
          const ct = resp.headers.get('content-type') ?? '';
          if (forceBinary || isBinaryPayload(ct, buf)) {
            return buf;
          }
          return buf.toString('utf8');
        } catch (err) {
          if (!outcome.startsWith('http_')) {
            outcome =
              err instanceof Error && (err.name === 'TimeoutError' || /timed out/i.test(err.message))
                ? 'timeout'
                : err instanceof Error
                  ? err.name || 'Error'
                  : 'Error';
          }
          throw err;
        } finally {
          appendJsonlSync(join(stateDir, 'lexmount', 'http-log.jsonl'), {
            cell: this.activeCell ? this.currentCellNumber : null,
            seconds: Number(((performance.now() - started) / 1000).toFixed(3)),
            timeout: Number(timeoutS.toFixed(3)),
            attempts: 1,
            outcome,
          });
        }
      });
    };

    const isTermsArg = (v: unknown): v is string | readonly string[] =>
      typeof v === 'string' || Array.isArray(v);

    // httpGetBatch / http_get_batch
    const httpGetBatch = async (
      urls: readonly string[],
      optsOrTerms?:
        | {
            headers?: Record<string, string>;
            timeout?: number;
            maxConcurrency?: number;
            max_concurrency?: number;
            perHostLimit?: number;
            per_host_limit?: number;
            maxChars?: number;
            max_chars?: number;
            terms?: readonly string[] | string;
            save?: boolean;
            raw?: boolean;
          }
        | readonly string[]
        | string,
    ) => {
      if (!Array.isArray(urls) || urls.length < 1 || urls.length > 32) {
        throw new Error('Pass one to 32 known HTTP(S) URLs.');
      }
      const opts = isTermsArg(optsOrTerms) ? { terms: optsOrTerms } : (optsOrTerms ?? {});
      const needles = normalizeTerms(opts.terms);
      const maxConcurrency = Math.max(
        1,
        Math.min(Math.trunc(opts.maxConcurrency ?? opts.max_concurrency ?? 4), 6, urls.length),
      );
      const perHostLimit = Math.max(
        1,
        Math.min(Math.trunc(opts.perHostLimit ?? opts.per_host_limit ?? 2), maxConcurrency),
      );
      const reqTimeoutS = Math.max(1, Math.min(Number(opts.timeout ?? 10), 30));
      const maxChars = Math.trunc(opts.maxChars ?? opts.max_chars ?? 5000);
      const save = opts.save !== false;
      const raw = opts.raw === true;

      const globalSem = new AsyncSemaphore(maxConcurrency);
      const hostSems = new Map<string, AsyncSemaphore>();
      const getHostSem = (host: string) => {
        let s = hostSems.get(host);
        if (!s) {
          s = new AsyncSemaphore(perHostLimit);
          hostSems.set(host, s);
        }
        return s;
      };

      const fetchOne = async (rawUrl: unknown): Promise<Record<string, unknown>> => {
        if (typeof rawUrl !== 'string') {
          return { url: rawUrl, ok: false, error: 'ValueError: Expected HTTP(S) URL' };
        }
        let parsed: URL;
        try {
          parsed = new URL(rawUrl);
        } catch {
          return { url: rawUrl, ok: false, error: 'ValueError: Expected HTTP(S) URL' };
        }
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
          return { url: rawUrl, ok: false, error: 'ValueError: Expected HTTP(S) URL' };
        }

        const releaseGlobal = await globalSem.acquire();
        const releaseHost = await getHostSem(parsed.hostname.toLowerCase()).acquire();
        let body: string | Buffer;
        try {
          body = await httpGet(rawUrl, {
            ...(opts.headers ? { headers: opts.headers } : {}),
            timeoutS: reqTimeoutS,
          });
        } catch (err) {
          const det = detectBrowserNeeded('', '', { error: err });
          const msg = (err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(
            0,
            220,
          );
          return {
            url: rawUrl,
            ok: false,
            error: msg,
            ...(det.needsBrowser ? { needs_browser: true } : {}),
            ...(det.needsBrowser && det.reason ? { reason: det.reason } : {}),
          };
        } finally {
          releaseHost();
          releaseGlobal();
        }

        if (Buffer.isBuffer(body)) {
          const row: Record<string, unknown> = {
            url: rawUrl,
            ok: true,
            binary: true,
            length: body.length,
          };
          if (save) {
            try {
              row.path = saveBinarySourceSync(stateDir, body);
            } catch {}
          }
          return row;
        }

        const rawText = String(body);
        let pathStr: string | undefined;
        if (save && rawText) {
          try {
            pathStr = saveSourceBodySync(stateDir, rawUrl, rawText, '.txt');
          } catch {}
        }
        const isHtml = looksHtml(rawText);
        let title = '';
        let readable = rawText;
        let needsBrowser = false;
        let reason: string | null = null;
        if (isHtml) {
          const conv = htmlToMarkdown(rawText, { baseUrl: rawUrl, pruneBoilerplate: !raw });
          title = conv.title;
          readable = conv.markdown;
          const det = detectBrowserNeeded(rawText, readable, { title });
          needsBrowser = det.needsBrowser;
          reason = det.reason;
        }
        const sliced = extractStructuredExcerpt(readable, needles, maxChars, 0, {
          windowLines: 6,
          maxLimit: 20_000,
          maxMatches: 12,
          headTailFallback: true,
        });
        const row: Record<string, unknown> = {
          url: rawUrl,
          ok: true,
          length: rawText.length,
          text: sliced.text,
          truncated: sliced.truncated,
        };
        if (title) row.title = title;
        if (pathStr !== undefined) row.path = pathStr;
        if (isHtml) row.is_html = true;
        if (needsBrowser) {
          row.needs_browser = true;
          if (reason) row.reason = reason;
        }
        if (sliced.next_offset !== null) row.next_offset = sliced.next_offset;
        if (needles.length > 0) {
          row.matches = sliced.matches;
          row.matches_total = sliced.matches_total;
        }
        if (isHtml && (sliced.truncated || needles.length > 0)) {
          const headings = extractHeadings(readable);
          if (headings.length > 0) row.headings = headings;
        }
        return row;
      };

      return Promise.all(urls.map(fetchOne));
    };

    // readPages / read_pages (2-stage concurrent tab launch + visibility-pruned Markdown)
    const readPages = async (
      urls: readonly string[],
      termsOrOpts?:
        | readonly string[]
        | string
        | {
            terms?: readonly string[] | string;
            maxChars?: number;
            max_chars?: number;
            offset?: number;
            timeoutPerPage?: number;
            timeout_per_page?: number;
          },
      maybeOpts?: {
        terms?: readonly string[] | string;
        maxChars?: number;
        max_chars?: number;
        offset?: number;
        timeoutPerPage?: number;
        timeout_per_page?: number;
      },
    ) => {
      if (!Array.isArray(urls) || urls.length < 1 || urls.length > 12) {
        throw new Error('Pass one to twelve known HTTP(S) URLs.');
      }
      const opts =
        termsOrOpts && typeof termsOrOpts === 'object' && !isTermsArg(termsOrOpts)
          ? termsOrOpts
          : (maybeOpts ?? {});
      const rawTerms = isTermsArg(termsOrOpts) ? termsOrOpts : opts.terms;
      const needles = normalizeTerms(rawTerms);
      const maxChars = Math.trunc(opts.maxChars ?? opts.max_chars ?? 5000);
      const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
      const perPageS = Math.max(
        1,
        Math.min(Number(opts.timeoutPerPage ?? opts.timeout_per_page ?? 10), 20),
      );
      const deadlineMs = performance.now() + 85_000;
      const browser = this.deps.getBrowser();

      interface LaunchedTab {
        row: Record<string, unknown>;
        page: Page;
      }
      const rows: Record<string, unknown>[] = urls.map((u) => ({ requested: u, ok: false }));
      const launched: Array<LaunchedTab | null> = Array(urls.length).fill(null);

      // Stage 1: Create targets & fire Page.navigate concurrently without awaiting waitForLoad!
      const reusedFirst = await this.reuseInitialBlankTab();
      await Promise.all(
        urls.map(async (rawUrl, idx) => {
          const row = rows[idx]!;
          try {
            if (typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl.trim())) {
              throw new Error('ValueError: Expected HTTP(S) URL');
            }
            const targetUrl = rawUrl.trim();
            let targetId: string;
            if (idx === 0 && reusedFirst) {
              targetId = reusedFirst;
            } else {
              targetId = (await browser.send('Target.createTarget', { url: 'about:blank' }))
                .targetId;
            }
            this.deps.ownTarget(targetId);
            row.tab = targetId;
            const tabPage = await Page.attach(browser, targetId);
            const nav = await this.actionObserver.runAction(
              'navigate',
              { url: targetUrl },
              () => tabPage.cdp('Page.navigate', { url: targetUrl }),
              tabPage,
            );
            if (nav.errorText) {
              throw new Error(nav.errorText);
            }
            launched[idx] = { row, page: tabPage };
          } catch (err) {
            row.error = (err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(
              0,
              220,
            );
          }
        }),
      );

      // Stage 2: Attach/activate each tab, waitForLoad, and extract visibility-pruned Markdown.
      for (const item of launched) {
        if (!item) continue;
        const { row, page: tabPage } = item;
        const remMs = deadlineMs - performance.now();
        if (remMs < 3000) {
          row.error = 'batch time budget exhausted before reading tab';
          continue;
        }
        try {
          this.deps.setPage(tabPage);
          await tabPage.waitForLoad(Math.min(perPageS * 1000, Math.max(1000, remMs)));
          const snap = (await this.actionObserver.guardOnly(() =>
            tabPage.evaluate(LIVE_DOM_JS),
          )) as {
            url?: string;
            title?: string;
            status?: number | null;
            html?: string;
            capped?: boolean;
            fallback_text?: string;
          } | null;
          if (!snap || typeof snap !== 'object' || snap.url === 'about:blank') {
            throw new Error('Document not ready');
          }
          const actualUrl = String(snap.url ?? '');
          if (actualUrl) this.recordUrlLedger('browser', actualUrl);
          const title = String(snap.title ?? '');
          const liveHtml = String(snap.html ?? '');
          const fallbackText = String(snap.fallback_text ?? '');
          let fmt: 'markdown' | 'text' = 'markdown';
          let content = '';
          if (liveHtml) {
            const escTitle = title
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;');
            const docHtml = `<!doctype html><html><head><title>${escTitle}</title></head>${liveHtml}</html>`;
            content = htmlToMarkdown(docHtml, {
              baseUrl: actualUrl,
              pruneBoilerplate: true,
            }).markdown;
          }
          if (
            content.trim().length < 150 &&
            fallbackText.trim().length >= Math.max(300, content.trim().length * 2)
          ) {
            content = normalizeMarkdown(fallbackText);
            fmt = 'text';
          }
          const savedRel = saveSourceBodySync(
            stateDir,
            actualUrl,
            content,
            fmt === 'markdown' ? '.md' : '.txt',
          );
          const sliced = extractStructuredExcerpt(content, needles, maxChars, offset, {
            windowLines: 6,
            maxLimit: 20_000,
            maxMatches: 12,
            headTailFallback: true,
          });
          Object.assign(row, {
            ok: true,
            url: actualUrl,
            title,
            status: snap.status ?? null,
            format: fmt,
            length: content.length,
            path: savedRel,
            text: sliced.text,
            truncated: sliced.truncated,
            matches: sliced.matches,
          });
          if (snap.capped) row.dom_capped = true;
          if (sliced.next_offset !== null) row.next_offset = sliced.next_offset;
          if (needles.length > 0) row.matches_total = sliced.matches_total;
          if ((sliced.truncated || needles.length > 0) && fmt === 'markdown') {
            const headings = extractHeadings(content);
            if (headings.length > 0) row.headings = headings;
          }
        } catch (err) {
          row.error = (err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(
            0,
            220,
          );
        }
      }
      return rows;
    };

    // webextract (Mode A active tab, Mode B raw HTML, Mode C 1..8 static URLs)
    const extractGlobalSem = new AsyncSemaphore(4);
    const extractHostSems = new Map<string, AsyncSemaphore>();
    const getExtractHostSem = (host: string) => {
      let s = extractHostSems.get(host);
      if (!s) {
        s = new AsyncSemaphore(2);
        extractHostSems.set(host, s);
      }
      return s;
    };

    const webextract = async (
      schema: Record<string, unknown> | readonly unknown[],
      instructionOrOpts?:
        | string
        | {
            url?: string | readonly string[];
            html?: string;
            instruction?: string;
            timeoutS?: number;
            timeout?: number;
          },
      maybeOpts?: {
        url?: string | readonly string[];
        html?: string;
        instruction?: string;
        timeoutS?: number;
        timeout?: number;
      },
    ): Promise<WebExtractResult | WebExtractResult[]> => {
      let instruction = '';
      let opts: {
        url?: string | readonly string[];
        html?: string;
        instruction?: string;
        timeoutS?: number;
        timeout?: number;
      } = {};
      if (typeof instructionOrOpts === 'string') {
        instruction = instructionOrOpts.trim();
        opts = maybeOpts ?? {};
      } else if (instructionOrOpts && typeof instructionOrOpts === 'object') {
        opts = instructionOrOpts;
        instruction = String(opts.instruction ?? '').trim();
      } else if (maybeOpts && typeof maybeOpts === 'object') {
        opts = maybeOpts;
        instruction = String(opts.instruction ?? '').trim();
      }

      const timeoutS = Math.max(5, Math.min(Number(opts.timeoutS ?? opts.timeout ?? 25), 90));
      const normSchema = normalizeJsonSchema(schema);

      // Mode B: explicit HTML string provided
      if (opts.html !== undefined) {
        const pageUrl = typeof opts.url === 'string' ? opts.url.trim() : '';
        if (typeof opts.html !== 'string' || !opts.html.trim()) {
          return {
            ok: false,
            url: pageUrl,
            data: null,
            elapsed_seconds: 0,
            needs_browser: false,
            error: 'ValueError: html must be non-empty',
          };
        }
        if (opts.html.trimStart().startsWith('%PDF-')) {
          return {
            ok: false,
            url: pageUrl,
            data: null,
            elapsed_seconds: 0,
            needs_browser: false,
            error: 'ValueError: PDF binary content cannot be parsed by WebExtract (HTML DOM only)',
          };
        }
        const cleaned = preserveJsonLdCleanHtml(opts.html, { baseUrl: pageUrl });
        return (await this.deps.askHost('webextract', {
          url: pageUrl,
          html: cleaned,
          schema: normSchema,
          instruction,
          timeoutS,
          cleanHtml: false,
        })) as WebExtractResult;
      }

      // Mode C: static URL or array of 1..8 URLs
      if (opts.url !== undefined) {
        const extractOneUrl = async (targetUrl: string): Promise<WebExtractResult> => {
          const started = performance.now();
          if (typeof targetUrl !== 'string' || !/^https?:\/\//i.test(targetUrl.trim())) {
            return {
              ok: false,
              url: String(targetUrl),
              data: null,
              elapsed_seconds: 0,
              needs_browser: false,
              error: 'ValueError: Expected HTTP(S) URL',
            };
          }
          const pdfCheck = rewriteOrCheckPdfUrl(targetUrl);
          if (pdfCheck.error || !pdfCheck.url) {
            return {
              ok: false,
              url: targetUrl,
              data: null,
              elapsed_seconds: 0,
              needs_browser: false,
              error: pdfCheck.error ?? 'ValueError: Unsupported PDF URL',
            };
          }
          const fetchUrl = pdfCheck.url;
          const rewrittenFrom = pdfCheck.rewritten ? targetUrl : undefined;
          const host = new URL(fetchUrl).hostname.toLowerCase();

          const relGlobal = await extractGlobalSem.acquire();
          const relHost = await getExtractHostSem(host).acquire();
          let fetched: string | Buffer;
          try {
            fetched = await httpGet(fetchUrl, { timeoutS: Math.max(3, Math.min(15, timeoutS)) });
          } catch (err) {
            const status = (err as { status?: number })?.status;
            if (pdfCheck.rewritten && status === 404) {
              const absUrl = fetchUrl.replace('/html/', '/abs/');
              return {
                ok: false,
                url: targetUrl,
                data: null,
                elapsed_seconds: Number(((performance.now() - started) / 1000).toFixed(4)),
                http_status: 404,
                needs_browser: false,
                error: `arXiv HTML full-text unavailable (HTTP 404 at ${fetchUrl}); try ${absUrl} or download the PDF.`,
              };
            }
            const det = detectBrowserNeeded('', '', {
              ...(status !== undefined ? { httpStatus: status } : {}),
              error: err,
            });
            return {
              ok: false,
              url: targetUrl,
              data: null,
              elapsed_seconds: Number(((performance.now() - started) / 1000).toFixed(4)),
              ...(status !== undefined ? { http_status: status } : {}),
              needs_browser: det.needsBrowser,
              ...(det.reason ? { reason: det.reason } : {}),
              error: (err instanceof Error ? err.message : String(err)).slice(0, 220),
            };
          } finally {
            relHost();
            relGlobal();
          }

          if (Buffer.isBuffer(fetched) || String(fetched).trimStart().startsWith('%PDF-')) {
            return {
              ok: false,
              url: targetUrl,
              data: null,
              elapsed_seconds: Number(((performance.now() - started) / 1000).toFixed(4)),
              needs_browser: false,
              error:
                'PDF response cannot be parsed by WebExtract (HTML DOM only); download the PDF locally instead.',
            };
          }

          const rawText = String(fetched);
          if (!rawText.trim()) {
            return {
              ok: false,
              url: fetchUrl,
              data: null,
              elapsed_seconds: Number(((performance.now() - started) / 1000).toFixed(4)),
              needs_browser: true,
              ...(rewrittenFrom ? { rewritten_from: rewrittenFrom } : {}),
              error: 'Empty response body',
            };
          }

          let htmlToClean = rawText;
          if (looksHtml(rawText)) {
            const { title, markdown } = htmlToMarkdown(rawText, {
              baseUrl: fetchUrl,
              pruneBoilerplate: true,
            });
            const det = detectBrowserNeeded(rawText, markdown, { title });
            if (det.needsBrowser) {
              return {
                ok: false,
                url: fetchUrl,
                data: null,
                elapsed_seconds: Number(((performance.now() - started) / 1000).toFixed(4)),
                needs_browser: true,
                ...(det.reason ? { reason: det.reason } : {}),
                ...(rewrittenFrom ? { rewritten_from: rewrittenFrom } : {}),
                error: `Static HTTP fetch hit ${det.reason ?? 'browser_required'}; open ${fetchUrl} in Chrome first, then call await webextract(schema, instruction) on the active tab.`,
              };
            }
          } else {
            const esc = rawText
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;');
            htmlToClean = `<!doctype html><html><body><article><pre>${esc}</pre></article></body></html>`;
          }

          const cleaned = preserveJsonLdCleanHtml(htmlToClean, { baseUrl: fetchUrl });
          const res = (await this.deps.askHost('webextract', {
            url: fetchUrl,
            html: cleaned,
            schema: normSchema,
            instruction,
            timeoutS,
            cleanHtml: false,
          })) as WebExtractResult;
          return rewrittenFrom ? { ...res, rewritten_from: rewrittenFrom } : res;
        };

        if (Array.isArray(opts.url)) {
          if (opts.url.length < 1 || opts.url.length > 8) {
            throw new Error('Pass one to eight HTTP(S) URLs for batch webextract.');
          }
          return Promise.all(opts.url.map((u) => extractOneUrl(String(u))));
        }
        return extractOneUrl(String(opts.url));
      }

      // Mode A: Active Chrome tab via EXTRACT_DOM_JS
      const domSnap = (await this.deps.getPage().evaluate(EXTRACT_DOM_JS)) as {
        ok?: boolean;
        url?: string;
        html?: string;
        is_pdf?: boolean;
        error?: string;
      } | null;
      if (!domSnap || !domSnap.ok || !domSnap.html) {
        return {
          ok: false,
          url: String(domSnap?.url ?? ''),
          data: null,
          elapsed_seconds: 0,
          needs_browser: false,
          ...(domSnap?.is_pdf ? { reason: 'is_pdf' } : {}),
          error: domSnap?.error ?? 'Failed to capture live DOM from active tab.',
        };
      }
      const cleaned = preserveJsonLdCleanHtml(domSnap.html, { baseUrl: domSnap.url ?? '' });
      return (await this.deps.askHost('webextract', {
        url: domSnap.url ?? '',
        html: cleaned,
        schema: normSchema,
        instruction,
        timeoutS,
        cleanHtml: false,
      })) as WebExtractResult;
    };

    // CryptPad `/sheet/` & `/doc/` helpers
    const cryptpadHelpers = this.createCryptpadHelpers({
      list_tabs,
      current_tab,
      new_tab,
      switch_tab,
      waitForLoad,
      workspace,
    });

    const files = {
      readText: async (path: string, encoding: BufferEncoding = 'utf8'): Promise<string> => {
        const full = resolveWorkspaceFile(workspace, path);
        return readFile(full, { encoding });
      },
      writeText: async (path: string, content: string): Promise<string> => {
        const full = resolveWorkspaceFile(workspace, path);
        await atomicWriteFile(full, String(content));
        return full;
      },
      readJson: async <T = unknown>(path: string): Promise<T> => {
        const full = resolveWorkspaceFile(workspace, path);
        return JSON.parse(await readFile(full, 'utf8')) as T;
      },
      writeJson: async (path: string, value: unknown, space = 2): Promise<string> => {
        const full = resolveWorkspaceFile(workspace, path);
        await atomicWriteFile(full, `${JSON.stringify(this.deps.clean(value), null, space)}\n`);
        return full;
      },
      parseCsv: (text: string, opts?: { delimiter?: string; headers?: boolean }) =>
        parseCsvText(text, opts),
      toCsv: (rows: readonly unknown[], opts?: { delimiter?: string; headers?: readonly string[] }) =>
        serializeCsv(rows, opts),
      htmlToMarkdown: (
        html: string,
        opts?: { baseUrl?: string; pruneBoilerplate?: boolean },
      ) => htmlToMarkdown(html, opts),
      readPdfText: async (
        path: string,
        opts?: { layout?: boolean; raw?: boolean },
      ): Promise<string> => {
        const full = resolveWorkspaceFile(workspace, path);
        const args: string[] = [];
        if (opts?.layout) args.push('-layout');
        else if (opts?.raw) args.push('-raw');
        args.push('-enc', 'UTF-8', full, '-');
        const { stdout } = await execFileAsync('pdftotext', args, {
          env: process.env,
          maxBuffer: 64 * 1024 * 1024,
          timeout: 30_000,
        });
        return stdout;
      },
    };

    const uploadFileGuarded = async (
      target: number | string,
      path: string | string[],
      targetPage?: Page,
    ): Promise<number> => {
      const p = targetPage ?? this.deps.getPage();
      const firstName = basename(String(Array.isArray(path) ? path[0] ?? 'file' : path));
      await this.checkInlineApproval({
        layer: 'semantic',
        kind: 'upload',
        url: p.lastKnownUrl,
        targetLabel: firstName,
        detail: `uploadFile(${firstName})`,
      });
      return this.actionObserver.runAction(
        'upload',
        { name: firstName },
        () => this.deps.uploadFile(target, path, p),
        p,
      );
    };

    const readPage = (termsOrOpts?: unknown, maybeOpts?: unknown) =>
      this.readSinglePage(undefined, termsOrOpts, maybeOpts);

    return {
      setTimeout: wrappedSetTimeout,
      fetch: wrappedFetch,
      sleep,
      wait,
      waitForLoad,
      wait_for_load: waitForLoad,
      waitForElement,
      wait_for_element: waitForElement,
      checkpoint,
      artifact,
      save_section,
      section_draft,
      list_tabs,
      current_tab,
      new_tab,
      switch_tab,
      close_tab,
      show_image: this.deps.showImage,
      uploadFile: uploadFileGuarded,
      upload_file: uploadFileGuarded,
      httpGet,
      http_get: httpGet,
      httpGetBatch,
      http_get_batch: httpGetBatch,
      readPage,
      read_page: readPage,
      readPages,
      read_pages: readPages,
      ...(this.deps.config.lexmount?.hostWebextract !== false ? { webextract } : {}),
      ...cryptpadHelpers,
      files,
    };
  }

  private createCryptpadHelpers(helpers: {
    list_tabs: () => Promise<Array<{ targetId: string; title: string; url: string }>>;
    current_tab: () => Promise<{ targetId: string; id: string; url: string; title: string }>;
    new_tab: (url?: string) => Promise<string>;
    switch_tab: (target: unknown) => Promise<{ targetId: string; url: string; title: string }>;
    waitForLoad: (timeoutSecOrMs?: number) => Promise<boolean>;
    workspace: string;
  }) {
    let boundSheetTabId: string | null = null;
    let boundDocTabId: string | null = null;

    const extractTabOption = (
      tabOrOpts: unknown,
      maybeOpts?: { tab?: unknown; timeout?: number; replace?: boolean },
    ): { tab?: unknown; timeout?: number; replace?: boolean } => {
      if (tabOrOpts === undefined || tabOrOpts === null) return maybeOpts ?? {};
      if (typeof tabOrOpts === 'string') return { ...maybeOpts, tab: tabOrOpts };
      if (typeof tabOrOpts === 'object') {
        const rec = tabOrOpts as Record<string, unknown>;
        if ('targetId' in rec || 'target_id' in rec || 'id' in rec) {
          return { ...maybeOpts, tab: tabOrOpts };
        }
        return tabOrOpts as { tab?: unknown; timeout?: number; replace?: boolean };
      }
      return maybeOpts ?? {};
    };

    const formatSheetTabs = (tabs: ReadonlyArray<{ targetId: string; title?: string; url?: string }>) =>
      JSON.stringify(
        tabs.slice(0, 16).map((t) => [t.targetId, (t.title ?? '').slice(0, 40), t.url ?? '']),
      );

    const resolveCryptpadTab = async (opts: {
      edit?: boolean;
      tab?: unknown;
      kind: 'sheet' | 'doc' | 'any';
    }) => {
      const matcher =
        opts.kind === 'sheet'
          ? isCryptpadSheet
          : opts.kind === 'doc'
            ? isCryptpadDoc
            : isCryptpadEditor;
      const label =
        opts.kind === 'sheet' ? 'spreadsheet' : opts.kind === 'doc' ? 'document' : 'editor';
      let current = await helpers.current_tab();

      if (opts.tab !== undefined && opts.tab !== null) {
        const raw = opts.tab;
        const tid =
          typeof raw === 'object' && raw !== null
            ? String(
                (raw as Record<string, unknown>).targetId ??
                  (raw as Record<string, unknown>).target_id ??
                  (raw as Record<string, unknown>).id ??
                  '',
              )
            : String(raw);
        if (!tid) throw new Error('Expected a tab targetId string');
        if (current.targetId !== tid) {
          await helpers.switch_tab(tid);
          current = await helpers.current_tab();
        }
        if (!matcher(current.url)) {
          throw new Error(`Selected tab is not a CryptPad ${label}`);
        }
        if (opts.edit && isCryptpadReadonly(current.url)) {
          throw new Error(`The active ${label} is read-only`);
        }
        return current;
      }

      if (matcher(current.url)) {
        if (opts.edit && isCryptpadReadonly(current.url)) {
          throw new Error(`The active ${label} is read-only`);
        }
        return current;
      }

      const allTabs = await helpers.list_tabs();
      const matched = allTabs.filter((t) => matcher(t.url));
      const bId =
        opts.kind === 'sheet'
          ? boundSheetTabId
          : opts.kind === 'doc'
            ? boundDocTabId
            : (boundSheetTabId ?? boundDocTabId);

      if (bId) {
        const bound = matched.find((t) => t.targetId === bId);
        if (bound) {
          if (opts.edit && isCryptpadReadonly(bound.url)) {
            throw new Error(`Bound CryptPad ${label} tab ${bId} is read-only`);
          }
          await helpers.switch_tab(bound.targetId);
          current = await helpers.current_tab();
          if (!matcher(current.url)) throw new Error(`Select the CryptPad ${label} tab first`);
          if (opts.edit && isCryptpadReadonly(current.url)) {
            throw new Error(`The active ${label} is read-only`);
          }
          return current;
        }
        if (opts.kind === 'sheet') boundSheetTabId = null;
        else if (opts.kind === 'doc') boundDocTabId = null;
      }

      const candidates = matched.filter((t) => !(opts.edit && isCryptpadReadonly(t.url)));
      if (candidates.length === 1) {
        await helpers.switch_tab(candidates[0]!.targetId);
        current = await helpers.current_tab();
        if (!matcher(current.url)) throw new Error(`Select the CryptPad ${label} tab first`);
        if (opts.edit && isCryptpadReadonly(current.url)) {
          throw new Error(`The active ${label} is read-only`);
        }
        return current;
      }
      if (candidates.length > 1) {
        throw new Error(
          `Select the CryptPad ${label} tab first; multiple ${label} tabs are open: ${formatSheetTabs(candidates)}`,
        );
      }
      if (opts.edit && matched.length > 0) {
        throw new Error(
          `Select the CryptPad ${label} tab first; open ${label} tabs are read-only: ${formatSheetTabs(matched)}`,
        );
      }
      throw new Error(`Select the CryptPad ${label} tab first`);
    };

    const evalInner = async <T = unknown>(
      script: string,
      opts: { edit?: boolean; tab?: unknown; bind?: boolean; kind: 'sheet' | 'doc' | 'any' },
    ): Promise<T> => {
      const active = await resolveCryptpadTab(opts);
      const page = this.deps.getPage();
      const browser = this.deps.getBrowser();
      const { root } = await page.cdp('DOM.getDocument');
      const { nodeId } = await page.cdp('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: 'iframe#sbox-iframe',
      });
      const expr = `(() => {\n${script}\n})()`;
      let value: unknown;

      if (!nodeId) {
        let host = '';
        try {
          host = new URL(active.url).hostname.toLowerCase();
        } catch {}
        if (host === 'sandbox.cryptpad.info') {
          value = await page.evaluate(expr);
        } else {
          throw new Error('Creation or loading UI is visible; inspect before proceeding');
        }
      } else {
        const [{ node }, frameTreeRes, { targetInfos }] = await Promise.all([
          page.cdp('DOM.describeNode', { nodeId }),
          page.cdp('Page.getFrameTree').catch(() => ({ frameTree: undefined })),
          browser.send('Target.getTargets'),
        ]);
        let frameId = node.frameId;
        const ft = frameTreeRes.frameTree;
        if (!frameId && ft?.childFrames?.length) {
          const sboxChild =
            ft.childFrames.find(
              (cf) =>
                !/secureiframe/i.test(cf.frame.url || '') &&
                (/sandbox\.cryptpad|\/inner\.html/i.test(cf.frame.url || '') ||
                  cf.frame.name === 'sbox-iframe'),
            ) ?? ft.childFrames.find((cf) => !/secureiframe/i.test(cf.frame.url || ''));
          if (sboxChild) frameId = sboxChild.frame.id;
        }
        const mainFrameId = ft?.frame?.id;
        const oopIframe =
          (frameId
            ? targetInfos.find((t) => t.targetId === frameId && t.type === 'iframe')
            : undefined) ??
          (ft?.childFrames
            ? targetInfos.find(
                (t) =>
                  t.type === 'iframe' &&
                  !/secureiframe/i.test(t.url || '') &&
                  ft.childFrames!.some((cf) => cf.frame.id === t.targetId),
              )
            : undefined) ??
          (mainFrameId
            ? targetInfos.find(
                (t) =>
                  t.type === 'iframe' &&
                  t.parentFrameId === mainFrameId &&
                  !/secureiframe/i.test(t.url || ''),
              )
            : undefined);
        if (oopIframe) {
          const { sessionId } = await browser.send('Target.attachToTarget', {
            targetId: oopIframe.targetId,
            flatten: true,
          });
          try {
            const reply = await browser.send(
              'Runtime.evaluate',
              { expression: expr, returnByValue: true, awaitPromise: true },
              sessionId,
            );
            if (reply.exceptionDetails) {
              throw new Error(
                reply.exceptionDetails.exception?.description ??
                  reply.exceptionDetails.text ??
                  'CryptPad iframe evaluation failed',
              );
            }
            value = reply.result.value;
          } finally {
            await browser.send('Target.detachFromTarget', { sessionId }).catch(() => {});
          }
        } else {
          const reply = await page.cdp('Runtime.evaluate', {
            expression: `(() => { const document = window.document.querySelector('#sbox-iframe').contentDocument;\n${script}\n})()`,
            returnByValue: true,
            awaitPromise: true,
          });
          if (reply.exceptionDetails) {
            throw new Error(
              reply.exceptionDetails.exception?.description ?? 'Sheet not accessible',
            );
          }
          value = reply.result.value;
        }
      }

      if (opts.edit && opts.bind !== false && active.targetId) {
        if (opts.kind === 'doc' || isCryptpadDoc(active.url)) {
          boundDocTabId = active.targetId;
        } else {
          boundSheetTabId = active.targetId;
        }
      }
      return value as T;
    };

    const outerIsBroken = async (): Promise<boolean> => {
      try {
        return (await this.deps.getPage().evaluate(OUTER_BROKEN_JS)) === true;
      } catch {
        return false;
      }
    };

    const throwBrokenTab = (): never => {
      throw new BrokenCryptPadError(
        'CryptPad connection to server broke on this tab; do NOT retry on this tab — call await cryptpad_create(url, ...) once to open a fresh CryptPad tab',
      );
    };

    const waitSheetReady = async (opts: {
      edit?: boolean;
      tab?: unknown;
      timeoutS?: number;
      bind?: boolean;
    }) => {
      const deadline = performance.now() + Math.max(0, (opts.timeoutS ?? 25) * 1000);
      let noFrameSince: number | undefined;
      let lastError: unknown;
      for (;;) {
        let status: string;
        try {
          status = await evalInner<string>(SHEET_READY_PROBE, {
            edit: opts.edit === true,
            tab: opts.tab,
            bind: false,
            kind: 'sheet',
          });
        } catch (err) {
          lastError = err;
          status = (await outerIsBroken()) ? 'broken' : 'loading';
        }
        if (status === 'ready') {
          if (opts.edit && opts.bind) {
            const cur = await helpers.current_tab();
            if (cur.targetId) boundSheetTabId = cur.targetId;
          }
          return;
        }
        if (status === 'broken' || (await outerIsBroken())) throwBrokenTab();
        if (status === 'choice') {
          throw new Error('Creation or loading UI is visible; inspect before proceeding');
        }
        if (status === 'no_frame') {
          const now = performance.now();
          noFrameSince ??= now;
          if (now - noFrameSince >= 8000) {
            throw new BrokenCryptPadError(
              "CryptPad OnlyOffice sheet iframe did not mount after loading completed; do NOT loop-retry on this tab — call await cryptpad_create('https://cryptpad.fr/sheet/', rows) once",
            );
          }
        } else {
          noFrameSince = undefined;
        }
        if (performance.now() >= deadline) {
          if (lastError instanceof Error) throw lastError;
          throw new Error('Sheet editor not ready before timeout; inspect before proceeding');
        }
        await delay(250);
      }
    };

    const waitDocReady = async (opts: {
      edit?: boolean;
      tab?: unknown;
      timeoutS?: number;
      bind?: boolean;
    }) => {
      const deadline = performance.now() + Math.max(0, (opts.timeoutS ?? 35) * 1000);
      let noFrameSince: number | undefined;
      let lastError: unknown;
      for (;;) {
        let status: string;
        try {
          status = await evalInner<string>(DOC_READY_PROBE, {
            edit: opts.edit === true,
            tab: opts.tab,
            bind: false,
            kind: 'doc',
          });
        } catch (err) {
          lastError = err;
          status = (await outerIsBroken()) ? 'broken' : 'loading';
        }
        if (status === 'ready') {
          if (opts.edit && opts.bind) {
            const cur = await helpers.current_tab();
            if (cur.targetId) boundDocTabId = cur.targetId;
          }
          return;
        }
        if (status === 'broken' || (await outerIsBroken())) throwBrokenTab();
        if (status === 'choice') {
          throw new Error('Creation or loading UI is visible; inspect before proceeding');
        }
        if (status === 'no_frame') {
          const now = performance.now();
          noFrameSince ??= now;
          if (now - noFrameSince >= 8000) {
            throw new BrokenCryptPadError(
              "CryptPad OnlyOffice editor iframe did not mount after loading completed; do NOT loop-retry on this tab — call await cryptpad_create('https://cryptpad.fr/doc/', text) once",
            );
          }
        } else {
          noFrameSince = undefined;
        }
        if (performance.now() >= deadline) {
          if (lastError instanceof Error) throw lastError;
          throw new Error('Document editor not ready before timeout; inspect before proceeding');
        }
        await delay(250);
      }
    };

    const readSheetCells = async (
      cells: string[][],
      opts?: { tab?: unknown; timeoutS?: number },
    ): Promise<string[][]> => {
      await waitSheetReady({ edit: false, tab: opts?.tab, timeoutS: opts?.timeoutS ?? 25 });
      const activeId =
        opts?.tab !== undefined ? opts.tab : (await helpers.current_tab()).targetId;
      return evalInner<string[][]>(
        `${SHEET_EDITOR_PREAMBLE}\nreturn ${JSON.stringify(cells)}.map(row => row.map(a => String(sheet.getRange2(a).getValue() ?? '')));`,
        { tab: activeId, kind: 'sheet' },
      );
    };

    const cryptpad_write = async (
      start: string,
      rows: readonly unknown[],
      tabOrOpts?: unknown,
      maybeOpts?: { tab?: unknown; timeout?: number },
    ) => {
      const opts = extractTabOption(tabOrOpts, maybeOpts);
      const cells = validateGrid(start, rows);
      const values = (rows as readonly (readonly unknown[])[]).map((row) =>
        row.map((v) => (v === null || v === undefined ? '' : String(v))),
      );
      await waitSheetReady({ edit: true, tab: opts.tab, timeoutS: opts.timeout ?? 25 });
      const active = await helpers.current_tab();
      const targetId = active.targetId;
      await evalInner(
        `${SHEET_EDITOR_PREAMBLE}\nconst cells = ${JSON.stringify(cells)}, values = ${JSON.stringify(values)};\ncells.forEach((row, i) => row.forEach((a, j) => sheet.getRange2(a).setValue(values[i][j])));\nreturn true;`,
        { edit: true, tab: targetId, kind: 'sheet' },
      );
      const actual = await readSheetCells(cells, { tab: targetId, timeoutS: 3 });
      if (
        !Array.isArray(actual) ||
        actual.length !== values.length ||
        actual.some((a, idx) => !Array.isArray(a) || a.length !== values[idx]!.length)
      ) {
        throw new Error('Sheet readback shape differs; inspect before retrying');
      }
      const diffs: Array<[string, string, string]> = [];
      for (let i = 0; i < cells.length; i++) {
        for (let j = 0; j < cells[i]!.length; j++) {
          const ref = cells[i]![j]!;
          const exp = values[i]![j]!;
          const act = actual[i]![j]!;
          if (!cellMatches(exp, act)) diffs.push([ref, exp, act]);
        }
      }
      if (diffs.length > 0) {
        const shown = diffs
          .slice(0, 5)
          .map(([r, e, a]) => `${r} (expected ${JSON.stringify(e)}, got ${JSON.stringify(a)})`)
          .join(', ');
        const extra = diffs.length > 5 ? ` (+${diffs.length - 5} more)` : '';
        throw new Error(
          `Sheet readback differs at ${diffs.length} cell(s): ${shown}${extra}; inspect before retrying`,
        );
      }
      const firstRow = cells[0]!;
      const lastRow = cells[cells.length - 1]!;
      return {
        first: firstRow[0]!,
        last: lastRow[lastRow.length - 1]!,
        verified_cells: cells.length * firstRow.length,
        ...(targetId ? { tab: targetId } : {}),
      };
    };

    const cryptpad_doc_read = async (
      tabOrOpts?: unknown,
      maybeOpts?: { tab?: unknown; timeout?: number },
    ): Promise<string> => {
      const opts = extractTabOption(tabOrOpts, maybeOpts);
      await waitDocReady({ edit: false, tab: opts.tab, timeoutS: opts.timeout ?? 35 });
      const activeId =
        opts.tab !== undefined ? opts.tab : (await helpers.current_tab()).targetId;
      const text = await evalInner<string>(
        `${DOC_EDITOR_PREAMBLE}\nreturn String(doc.GetText() ?? '');`,
        { tab: activeId, kind: 'doc' },
      );
      return String(text ?? '');
    };

    const cryptpad_doc_write = async (
      text: string,
      tabOrOpts?: unknown,
      maybeOpts?: { tab?: unknown; replace?: boolean; timeout?: number },
    ) => {
      if (typeof text !== 'string' || !text.trim()) {
        throw new Error('Pass nonempty text string to write into CryptPad document');
      }
      const opts = extractTabOption(tabOrOpts, maybeOpts);
      const replace = opts.replace !== false;
      const cappedTimeoutS = Math.min(Math.max(2, Number(opts.timeout ?? 35)), 40);
      const deadline = performance.now() + cappedTimeoutS * 1000;
      const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      const lines = normalized.split('\n');
      const nonEmpty = lines.map((ln) => ln.trim()).filter(Boolean);
      const chunks = chunkDocLines(lines, 2600);
      let tabTarget = opts.tab;

      for (let attempt = 0; attempt < 2; attempt++) {
        await waitDocReady({
          edit: true,
          tab: tabTarget,
          timeoutS: Math.max(1, (deadline - performance.now()) / 1000),
        });
        const active = await helpers.current_tab();
        const targetId = active.targetId;
        await evalInner(DISMISS_STORE_BANNER_JS, {
          edit: true,
          tab: targetId,
          bind: false,
          kind: 'doc',
        }).catch(() => {});

        try {
          for (let idx = 0; idx < chunks.length; idx++) {
            const chunk = chunks[idx]!;
            const doClear = idx === 0 && replace;
            const clearJs = doClear ? "if (typeof doc.SelectAll === 'function') doc.SelectAll();\n" : '';
            const needLeading = idx > 0 ? 'true' : 'false';
            const script =
              `${DOC_EDITOR_PREAMBLE}\n${clearJs}` +
              `const L = ${JSON.stringify(chunk)}; const needLeading = ${needLeading};\n` +
              `const nl = () => { if (typeof doc.AddNewParagraph === 'function') { doc.AddNewParagraph(); } else { doc.EnterText('\\r'); } };\n` +
              `if (needLeading) { nl(); }\n` +
              `L.forEach((ln, i) => { if (i > 0) nl(); if (ln) doc.EnterText(ln); });\n` +
              `return String(doc.GetText() ?? '').length;`;
            await evalInner(script, { edit: true, tab: targetId, kind: 'doc' });
          }
          const actual = await cryptpad_doc_read(targetId, { timeout: 5 });
          const normActual = actual.trim().split(/\s+/).join(' ');
          if (nonEmpty.length > 0) {
            const firstProbe = nonEmpty[0]!.split(/\s+/).join(' ').slice(0, 60);
            const lastProbe = nonEmpty[nonEmpty.length - 1]!.split(/\s+/).join(' ').slice(0, 60);
            if (!normActual.includes(firstProbe) || !normActual.includes(lastProbe)) {
              throw new Error('Document readback missing written content; inspect before retrying');
            }
          }
          return {
            verified_chars: actual.length,
            lines: lines.length,
            ...(targetId ? { tab: targetId } : {}),
          };
        } catch (err) {
          if (err instanceof BrokenCryptPadError) throw err;
          if (replace && attempt === 0 && performance.now() + 600 < deadline) {
            await delay(400);
            tabTarget = targetId || tabTarget;
            continue;
          }
          throw err;
        }
      }
      throw new Error('Unreachable cryptpad_doc_write retry exit');
    };

    const cryptpad_create = async (
      url: string,
      rowsOrText?: unknown,
      opts?: { timeout?: number },
    ) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('Pass the blank CryptPad /sheet/ or /doc/ creation URL');
      }
      if (parsed.hash || parsed.search || !(isCryptpadSheet(url) || isCryptpadDoc(url))) {
        throw new Error('Pass the blank CryptPad /sheet/ or /doc/ creation URL');
      }
      const timeoutS = Math.max(2, Number(opts?.timeout ?? 35));

      if (isCryptpadDoc(url)) {
        if (
          rowsOrText !== undefined &&
          rowsOrText !== null &&
          (typeof rowsOrText !== 'string' || !rowsOrText.trim())
        ) {
          throw new Error('Pass a nonempty text string for CryptPad /doc/ creation');
        }
        const createDeadline = performance.now() + timeoutS * 1000;
        const createdId = await helpers.new_tab(url);
        await helpers.waitForLoad();
        try {
          await waitDocReady({
            edit: true,
            tab: createdId,
            timeoutS: Math.max(1, (createDeadline - performance.now()) / 1000),
            bind: true,
          });
        } catch (err) {
          const curUrl = (await helpers.current_tab()).url;
          let curHash = '';
          try {
            curHash = new URL(curUrl).hash;
          } catch {}
          const canReload =
            err instanceof BrokenCryptPadError &&
            curHash.includes('/doc/') &&
            !(await outerIsBroken()) &&
            performance.now() + 3000 < createDeadline;
          if (!canReload) throw err;
          await this.deps.getPage().cdp('Page.reload');
          await helpers.waitForLoad();
          await waitDocReady({
            edit: true,
            tab: createdId,
            timeoutS: Math.max(1, (createDeadline - performance.now()) / 1000),
            bind: true,
          });
        }
        return rowsOrText !== undefined && rowsOrText !== null
          ? cryptpad_doc_write(String(rowsOrText), createdId, { timeout: 10 })
          : helpers.current_tab();
      }

      if (rowsOrText !== undefined && rowsOrText !== null) {
        validateGrid('A1', rowsOrText as readonly unknown[]);
      }
      const createDeadline = performance.now() + timeoutS * 1000;
      const createdId = await helpers.new_tab(url);
      await helpers.waitForLoad();
      try {
        await waitSheetReady({
          edit: true,
          tab: createdId,
          timeoutS: Math.max(1, (createDeadline - performance.now()) / 1000),
          bind: true,
        });
      } catch (err) {
        const curUrl = (await helpers.current_tab()).url;
        let curHash = '';
        try {
          curHash = new URL(curUrl).hash;
        } catch {}
        const canReload =
          err instanceof BrokenCryptPadError &&
          curHash.includes('/sheet/') &&
          !(await outerIsBroken()) &&
          performance.now() + 3000 < createDeadline;
        if (!canReload) throw err;
        await this.deps.getPage().cdp('Page.reload');
        await helpers.waitForLoad();
        await waitSheetReady({
          edit: true,
          tab: createdId,
          timeoutS: Math.max(1, (createDeadline - performance.now()) / 1000),
          bind: true,
        });
      }
      return rowsOrText !== undefined && rowsOrText !== null
        ? cryptpad_write('A1', rowsOrText as readonly unknown[], createdId, { timeout: 5 })
        : helpers.current_tab();
    };

    const cryptpad_title = async (
      name: string,
      tabOrOpts?: unknown,
      maybeOpts?: { tab?: unknown; timeout?: number },
    ): Promise<string> => {
      if (typeof name !== 'string' || !name.trim()) {
        throw new Error('Specify a nonempty title');
      }
      const opts = extractTabOption(tabOrOpts, maybeOpts);
      const trimmed = name.trim();
      const deadline = performance.now() + Math.max(0, (opts.timeout ?? 5) * 1000);
      for (;;) {
        try {
          await evalInner(
            `const edit = document.querySelector('.cp-toolbar-title-edit');
if (edit) {
  edit.click();
  const input = edit.parentElement.querySelector('input');
  if (!input?.getClientRects().length) throw Error('Title input not visible');
  input.value = ${JSON.stringify(trimmed)};
  edit.parentElement.querySelector('.cp-toolbar-title-save').click();
  return true;
}
const direct = [...document.querySelectorAll('input')].find(i => i.offsetParent !== null && !i.classList.contains('cp-toolbar-userlist-name-input'));
if (!direct) throw Error('Title unavailable or read-only');
direct.focus();
direct.value = ${JSON.stringify(trimmed)};
direct.dispatchEvent(new Event('input', { bubbles: true }));
direct.dispatchEvent(new Event('change', { bubbles: true }));
return true;`,
            { edit: true, tab: opts.tab, kind: 'any' },
          );
          break;
        } catch (err) {
          if (performance.now() >= deadline) throw err;
          await delay(250);
        }
      }
      const active = await helpers.current_tab();
      const until = performance.now() + 3000;
      while (performance.now() < until) {
        const title = await evalInner<string | undefined>(
          `return document.querySelector('.cp-toolbar-title-value')?.textContent || [...document.querySelectorAll('input')].find(i => i.offsetParent !== null && !i.classList.contains('cp-toolbar-userlist-name-input'))?.value;`,
          { tab: active.targetId, kind: 'any' },
        );
        if (title === trimmed) return title;
        await delay(150);
      }
      throw new Error('Title change has not been confirmed');
    };

    const cryptpad_export = async (
      start: string,
      height: number,
      width: number,
      path: string,
      tabOrOpts?: unknown,
      maybeOpts?: { tab?: unknown; timeout?: number },
    ) => {
      const opts = extractTabOption(tabOrOpts, maybeOpts);
      const target = resolveWorkspaceFile(helpers.workspace, path);
      if (existsSync(target)) {
        throw new Error('Choose a new export file within the workspace');
      }
      const rows = await readSheetCells(rectangleA1(start, height, width), {
        tab: opts.tab,
        timeoutS: opts.timeout ?? 25,
      });
      const tsvContent = serializeCsv(rows, { delimiter: '\t' });
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, tsvContent, { flag: 'wx', encoding: 'utf8' });
      return { path: target, rows: height, columns: width };
    };

    const cryptpad = {
      create: cryptpad_create,
      write: cryptpad_write,
      docWrite: cryptpad_doc_write,
      docRead: cryptpad_doc_read,
      title: cryptpad_title,
      export: cryptpad_export,
    };

    return {
      cryptpad,
      cryptpad_create,
      cryptpad_write,
      cryptpad_doc_write,
      cryptpad_doc_read,
      cryptpad_title,
      cryptpad_export,
    };
  }
}
