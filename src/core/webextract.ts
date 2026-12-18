/**
 * Host-isolated WebExtract client, JSON Schema normalizer, and live DOM serializer.
 * Zero `node:*` imports.
 */

import {
  BROWSER_HEADERS,
  detectBrowserNeeded,
  extractHeadings,
  extractStructuredExcerpt,
  htmlToMarkdown,
  looksHtml,
  preserveJsonLdCleanHtml,
} from './html-clean.js';

export const DEFAULT_WEBEXTRACT_TIMEOUT_S = 25.0;
export const MIN_WEBEXTRACT_TIMEOUT_S = 5.0;
export const MAX_WEBEXTRACT_TIMEOUT_S = 90.0;
export const DEFAULT_WEBEXTRACT_CONCURRENCY = 4;
export const MAX_WEBEXTRACT_CONCURRENCY = 8;
export const PER_HOST_WEBEXTRACT_CONCURRENCY = 2;

export const WEBEXTRACT_PROMPT_JS =
  "Structured DOM & quote extraction (preloaded — do NOT import): await webextract(schema, instruction = '', { url, html } = {}) " +
  'runs an RDM HTML extractor and returns strict JSON matching `schema` (standard JSON Schema or shorthand like ' +
  "{ price: 'Current sale price', citations: [{ topic: 'Keyword', quote: 'Exact verbatim sentence' }] }):\n" +
  '- Active Chrome tab (RECOMMENDED): call await webextract(schema, instruction) with NO url/html to extract from the live rendered DOM (0ms capture, keeps login/JS/anti-bot state) -> { ok, url, data }.\n' +
  '- Static HTML/URL(s): pass { url } (1 or 2-8 public URLs) or { html, url }; if r.needs_browser is true, open in Chrome and call webextract there. HTML DOM only — NEVER pass PDFs (for arXiv use https://arxiv.org/html/<id>).';

// Side-effect-free live Chrome DOM collector for WebExtract:
// - Keeps semantic tags, attributes (class/id/itemprop/aria-*), <title>, <meta>, JSON-LD (<=40k), and open Shadow DOM.
// - Drops executable <script>, <style>, <noscript>, <svg>, <canvas>, <template>, and data: base64 blobs.
// - Resolves <a href> to absolute URLs so extracted links are ready to use.
export const EXTRACT_DOM_JS = String.raw`(() => {
  const href = location.href || '';
  if (!href || href === 'about:blank' || href.startsWith('chrome-error://')) {
    return {ok: false, url: href, error: 'Current Chrome tab has no loaded HTML page (about:blank or error page).'};
  }
  const ctype = (document.contentType || '').toLowerCase();
  if (ctype.includes('pdf') || document.querySelector('embed[type="application/pdf"]')) {
    return {
      ok: false,
      url: href,
      is_pdf: true,
      error: 'Current tab is a PDF viewer; WebExtract parses HTML DOM only (download PDF or use HTML version).'
    };
  }
  const root = document.documentElement;
  if (!root) {
    return {ok: false, url: href, error: 'Document has no root HTML element.'};
  }

  const DROP = new Set(['STYLE', 'NOSCRIPT', 'SVG', 'CANVAS', 'TEMPLATE', 'OBJECT', 'EMBED']);
  const VOID = new Set(['AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT', 'LINK', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR']);
  const KEEP_ATTRS = new Set([
    'id', 'class', 'role', 'name', 'property', 'content', 'itemprop', 'itemtype', 'itemscope',
    'aria-label', 'aria-checked', 'aria-expanded', 'aria-selected', 'title', 'alt', 'value',
    'type', 'colspan', 'rowspan', 'datetime', 'data-testid', 'data-price', 'data-sku'
  ]);
  const MAX_CHARS = 360000;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escAttr = (s) => esc(s).replace(/"/g, '&quot;');

  const out = ['<!doctype html>'];
  let total = 15;
  let capped = false;
  const push = (s) => {
    if (!s) return;
    out.push(s);
    total += s.length;
    if (total >= MAX_CHARS) capped = true;
  };

  const walk = (node) => {
    if (!node || capped) return;
    const nt = node.nodeType;
    if (nt === 3) {
      const t = node.nodeValue;
      if (t && t.trim()) push(esc(t));
      else if (t) push(' ');
      return;
    }
    if (nt !== 1) return;
    const tag = node.tagName;
    if (!tag || DROP.has(tag)) return;
    if (tag === 'LINK') return;
    if (tag === 'SCRIPT') {
      const stype = (node.getAttribute('type') || '').trim().toLowerCase();
      if (stype === 'application/ld+json') {
        const raw = (node.textContent || '').trim();
        if (raw && raw.length <= 40000) {
          push('<script type="application/ld+json">' + raw.replace(/<\/script/gi, '<\\/script') + '</script>');
        }
      }
      return;
    }
    const lower = tag.toLowerCase();
    let attrs = '';
    if (tag === 'A') {
      const resolved = typeof node.href === 'string' ? node.href.trim() : '';
      if (resolved && !resolved.toLowerCase().startsWith('javascript:') && !resolved.toLowerCase().startsWith('data:')) {
        attrs += ' href="' + escAttr(resolved) + '"';
      }
    } else if (tag === 'IMG') {
      const src = typeof node.src === 'string' ? node.src.trim() : '';
      if (src && !src.toLowerCase().startsWith('data:') && src.length <= 500) {
        attrs += ' src="' + escAttr(src) + '"';
      }
    }
    if (node.attributes) {
      for (let i = 0; i < node.attributes.length; i++) {
        const a = node.attributes[i];
        const aname = a.name.toLowerCase();
        if (aname === 'href' || aname === 'src' || aname === 'style' || aname.startsWith('on')) continue;
        if (KEEP_ATTRS.has(aname) || aname.startsWith('data-')) {
          const aval = (a.value || '').trim();
          if (aval && !aval.toLowerCase().startsWith('data:') && aval.length <= 400) {
            attrs += ' ' + aname + '="' + escAttr(aval) + '"';
          }
        }
      }
    }
    if (VOID.has(tag)) {
      push('<' + lower + attrs + '>');
      return;
    }
    push('<' + lower + attrs + '>');
    if (node.shadowRoot) {
      for (let sc = node.shadowRoot.firstChild; sc; sc = sc.nextSibling) {
        if (capped) break;
        walk(sc);
      }
    }
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (capped) break;
      walk(c);
    }
    out.push('</' + lower + '>');
    total += lower.length + 3;
  };

  walk(root);
  return {
    ok: true,
    url: href,
    title: document.title || '',
    html: out.join(''),
    capped,
  };
})()`;

const _PRIMITIVE_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'integer', 'boolean']);
const _ARXIV_PDF_RE = /^https?:\/\/(?:export\.)?arxiv\.org\/pdf\/([^?#]+?)(?:\.pdf)?(?:[?#].*)?$/i;
const _PDF_PATH_RE = /\.pdf$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compilePropertySpec(key: string, spec: unknown): Record<string, unknown> {
  if (typeof spec === 'string') {
    const cleaned = spec.trim();
    const lower = cleaned.toLowerCase();
    if (_PRIMITIVE_TYPES.has(lower)) {
      return { type: [lower, 'null'] };
    }
    return { type: ['string', 'null'], description: cleaned };
  }

  if (Array.isArray(spec)) {
    if (spec.length !== 1) {
      throw new Error(`schema array shorthand for ${JSON.stringify(key)} must contain exactly 1 item template`);
    }
    const item = spec[0];
    if (isPlainObject(item)) {
      return { type: 'array', items: normalizeJsonSchema(item) };
    }
    if (typeof item === 'string') {
      const cleaned = item.trim();
      const lower = cleaned.toLowerCase();
      if (_PRIMITIVE_TYPES.has(lower)) {
        return { type: 'array', items: { type: lower } };
      }
      return { type: 'array', items: { type: 'string', description: cleaned } };
    }
    throw new TypeError(`schema array item for ${JSON.stringify(key)} must be an object or string`);
  }

  if (isPlainObject(spec)) {
    if (Object.keys(spec).length === 0) {
      throw new Error(`schema field ${JSON.stringify(key)} cannot be an empty object`);
    }
    if ('type' in spec || 'enum' in spec) {
      const out: Record<string, unknown> = { ...spec };
      if (out.type === 'object' && isPlainObject(out.properties)) {
        const compiledNested: Record<string, unknown> = {};
        for (const [nk, nv] of Object.entries(out.properties)) {
          compiledNested[nk] = compilePropertySpec(nk, nv);
        }
        out.properties = compiledNested;
        if (!('required' in out)) {
          out.required = Object.keys(compiledNested);
        }
      }
      if (out.type === 'array' && isPlainObject(out.items)) {
        const itemsDict = out.items;
        if (!('type' in itemsDict) && !('properties' in itemsDict)) {
          out.items = normalizeJsonSchema(itemsDict);
        } else if (itemsDict.type === 'object' && isPlainObject(itemsDict.properties)) {
          out.items = compilePropertySpec(`${key}[]`, itemsDict);
        }
      }
      return out;
    }
    // Nested shorthand object: { author: { name: 'Author name', affiliation: 'Affiliation' } }
    return normalizeJsonSchema(spec);
  }

  throw new TypeError(
    `schema field ${JSON.stringify(key)} must be a JSON Schema object, description string, or 1-item array template`,
  );
}

/**
 * Compile full JSON Schema or concise shorthand into a valid top-level object JSON Schema for WebExtract.
 */
export function normalizeJsonSchema(
  schema: Record<string, unknown> | readonly unknown[],
): Record<string, unknown> {
  if (Array.isArray(schema)) {
    if (schema.length !== 1) {
      throw new Error('top-level array schema shorthand must contain exactly 1 item template');
    }
    return {
      type: 'object',
      properties: { items: compilePropertySpec('items', schema) },
      required: ['items'],
    };
  }

  if (!isPlainObject(schema) || Object.keys(schema).length === 0) {
    throw new Error('schema must be a non-empty object');
  }

  const topType = schema.type;
  if (topType === 'object' && isPlainObject(schema.properties)) {
    const props = schema.properties;
    const keys = Object.keys(props);
    if (keys.length === 0) {
      throw new Error('top-level object schema must define at least one property');
    }
    const compiledProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      compiledProps[String(k)] = compilePropertySpec(String(k), v);
    }
    const out: Record<string, unknown> = {
      ...schema,
      type: 'object',
      properties: compiledProps,
    };
    if (!('required' in out)) {
      out.required = Object.keys(compiledProps);
    }
    return out;
  }

  if (topType === 'array' && isPlainObject(schema.items)) {
    return {
      type: 'object',
      properties: { items: compilePropertySpec('items', schema) },
      required: ['items'],
    };
  }

  const properties: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(schema)) {
    if (typeof key !== 'string' || !key.trim()) {
      throw new Error('schema field names must be non-empty strings');
    }
    const trimmed = key.trim();
    properties[trimmed] = compilePropertySpec(trimmed, spec);
  }
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
  };
}

/**
 * Rewrite `arxiv.org/pdf/<id>(.pdf)` (or `export.arxiv.org/pdf/<id>`) to `https://arxiv.org/html/<id>`.
 * Non-matching URLs are returned trimmed and unchanged.
 */
export function rewriteArxivPdfUrl(targetUrl: string): string {
  const trimmed = targetUrl.trim();
  const match = _ARXIV_PDF_RE.exec(trimmed);
  if (match?.[1]) {
    const paperId = match[1].replace(/^\/+|\/+$/g, '');
    if (paperId) {
      return `https://arxiv.org/html/${paperId}`;
    }
  }
  return trimmed;
}

export interface PdfUrlCheckResult {
  url: string | null;
  rewritten: boolean;
  error: string | null;
}

export function rewriteOrCheckPdfUrl(targetUrl: string): PdfUrlCheckResult {
  const trimmed = targetUrl.trim();
  const rewrittenUrl = rewriteArxivPdfUrl(trimmed);
  if (rewrittenUrl !== trimmed) {
    return { url: rewrittenUrl, rewritten: true, error: null };
  }
  try {
    const parsed = new URL(trimmed);
    if (_PDF_PATH_RE.test(parsed.pathname)) {
      return {
        url: null,
        rewritten: false,
        error:
          'ValueError: PDF URL cannot be parsed by WebExtract (HTML DOM only); download the PDF locally and use pdftotext instead.',
      };
    }
  } catch {
    if (_PDF_PATH_RE.test(trimmed.split(/[?#]/)[0] ?? '')) {
      return {
        url: null,
        rewritten: false,
        error:
          'ValueError: PDF URL cannot be parsed by WebExtract (HTML DOM only); download the PDF locally and use pdftotext instead.',
      };
    }
  }
  return { url: trimmed, rewritten: false, error: null };
}

/**
 * Normalize WebExtract endpoint URL, ensuring a non-empty path (default `/extract`) and `keepalive=true`.
 */
export function buildExtractEndpoint(rawUrl: string): string {
  const u = new URL(rawUrl.trim());
  let pathname = u.pathname.replace(/\/+$/, '');
  if (!pathname) {
    pathname = '/extract';
  }
  u.pathname = pathname;
  u.hash = '';
  const rawQuery = u.search.startsWith('?') ? u.search.slice(1) : u.search;
  if (!rawQuery) {
    u.search = '?keepalive=true';
  } else if (!/(?:^|&)keepalive=/.test(rawQuery)) {
    u.search = `?${rawQuery}&keepalive=true`;
  }
  return u.toString();
}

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
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release();
    };
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
    } else {
      this.active = Math.max(0, this.active - 1);
    }
  }
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest('SHA-256', bytes);
    const view = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < view.length; i++) {
      hex += view[i]!.toString(16).padStart(2, '0');
    }
    return hex;
  }
  // Deterministic FNV-1a 64-bit hex fallback for restricted runtimes without SubtleCrypto.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ b, 0x811c9dc5) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`.repeat(4);
}

function escapeHtmlBasic(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function extractJsonLdObjects(html: string): Record<string, unknown>[] {
  const objects: Record<string, unknown>[] = [];
  const re = /<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const raw = (match[1] ?? '').trim();
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isPlainObject(parsed)) {
        objects.push(parsed);
        if (Array.isArray(parsed['@graph'])) {
          for (const g of parsed['@graph']) {
            if (isPlainObject(g)) objects.push(g);
          }
        }
      } else if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (isPlainObject(item)) objects.push(item);
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks in fallback mode.
    }
  }
  return objects;
}

function extractLinksFromHtml(html: string, baseUrl: string): Array<{ text: string; url: string }> {
  const links: Array<{ text: string; url: string }> = [];
  const re = /<a\b[^>]*?\bhref\s*=\s*(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null && links.length < 50) {
    const rawHref = (match[2] ?? '').trim();
    const innerText = (match[3] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!rawHref || rawHref.toLowerCase().startsWith('javascript:')) continue;
    let resolved = rawHref;
    if (baseUrl) {
      try {
        resolved = new URL(rawHref, baseUrl).href;
      } catch {
        resolved = rawHref;
      }
    }
    links.push({ text: innerText, url: resolved });
  }
  return links;
}

function lookupCaseInsensitive(objects: readonly Record<string, unknown>[], key: string): unknown {
  const lower = key.toLowerCase();
  for (const obj of objects) {
    for (const [k, v] of Object.entries(obj)) {
      if (k.toLowerCase() === lower && v !== undefined && v !== null) {
        return v;
      }
    }
    if (isPlainObject(obj.offers)) {
      for (const [k, v] of Object.entries(obj.offers)) {
        if (k.toLowerCase() === lower && v !== undefined && v !== null) {
          return v;
        }
      }
    }
  }
  return undefined;
}

function coerceFallbackPrimitive(
  value: unknown,
  primaryType: string,
  nullable: boolean,
): unknown {
  if (value === undefined || value === null) {
    if (nullable) return null;
    if (primaryType === 'number' || primaryType === 'integer') return 0;
    if (primaryType === 'boolean') return false;
    return '';
  }
  if (primaryType === 'string') {
    return typeof value === 'string' ? value : JSON.stringify(value);
  }
  if (primaryType === 'number' || primaryType === 'integer') {
    const num = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.+-]/g, ''));
    if (Number.isFinite(num)) {
      return primaryType === 'integer' ? Math.trunc(num) : num;
    }
    return nullable ? null : 0;
  }
  if (primaryType === 'boolean') {
    if (typeof value === 'boolean') return value;
    const s = String(value).trim().toLowerCase();
    if (s === 'true' || s === '1' || s === 'yes') return true;
    if (s === 'false' || s === '0' || s === 'no') return false;
    return nullable ? null : false;
  }
  return value;
}

function buildLocalFallbackData(
  cleanedHtml: string,
  pageUrl: string,
  normSchema: Record<string, unknown>,
  instruction: string,
): Record<string, unknown> {
  const { title, markdown } = htmlToMarkdown(cleanedHtml, { baseUrl: pageUrl, pruneBoilerplate: true });
  const headings = extractHeadings(markdown);
  const jsonLd = extractJsonLdObjects(cleanedHtml);
  const links = extractLinksFromHtml(cleanedHtml, pageUrl);
  const instTerms = instruction
    .split(/[^a-zA-Z0-9]+/)
    .filter((w) => w.length >= 4)
    .slice(0, 6);
  const excerpt = extractStructuredExcerpt(markdown, instTerms, 4000, 0);

  const populateObject = (objSchema: Record<string, unknown>): Record<string, unknown> => {
    const props = isPlainObject(objSchema.properties) ? objSchema.properties : {};
    const out: Record<string, unknown> = {};
    for (const [key, rawSpec] of Object.entries(props)) {
      const spec = isPlainObject(rawSpec) ? rawSpec : {};
      const lowerKey = key.toLowerCase();
      const rawType = spec.type;
      const typeList = Array.isArray(rawType)
        ? rawType.map(String)
        : typeof rawType === 'string'
          ? [rawType]
          : ['string'];
      const nullable = typeList.includes('null');
      const primaryType = typeList.find((t) => t !== 'null') ?? 'string';

      if (primaryType === 'object' && isPlainObject(spec.properties)) {
        out[key] = populateObject(spec);
        continue;
      }

      if (primaryType === 'array') {
        const ldVal = lookupCaseInsensitive(jsonLd, key);
        if (Array.isArray(ldVal)) {
          out[key] = ldVal;
        } else if (lowerKey === 'links' || lowerKey === 'urls') {
          const itemSpec = isPlainObject(spec.items) ? spec.items : {};
          out[key] =
            itemSpec.type === 'string' ? links.map((l) => l.url) : links;
        } else if (lowerKey === 'headings' || lowerKey === 'sections') {
          const itemSpec = isPlainObject(spec.items) ? spec.items : {};
          out[key] =
            itemSpec.type === 'string' ? headings.map((h) => h.heading) : headings;
        } else {
          out[key] = [];
        }
        continue;
      }

      const ldMatch = lookupCaseInsensitive(jsonLd, key);
      if (ldMatch !== undefined && !isPlainObject(ldMatch) && !Array.isArray(ldMatch)) {
        out[key] = coerceFallbackPrimitive(ldMatch, primaryType, nullable);
        continue;
      }

      if (lowerKey === 'title' || lowerKey === 'page_title' || (lowerKey === 'name' && title)) {
        out[key] = coerceFallbackPrimitive(title || headings[0]?.heading || null, primaryType, nullable);
      } else if (lowerKey === 'url' || lowerKey === 'page_url' || lowerKey === 'source_url') {
        out[key] = coerceFallbackPrimitive(pageUrl || null, primaryType, nullable);
      } else if (
        lowerKey === 'markdown' ||
        lowerKey === 'text' ||
        lowerKey === 'content' ||
        lowerKey === 'body' ||
        lowerKey === 'excerpt' ||
        lowerKey === 'summary'
      ) {
        out[key] = coerceFallbackPrimitive(excerpt.text || null, primaryType, nullable);
      } else if (lowerKey.includes('price')) {
        const priceMatch = /(?:[$£€¥₹]\s*\d[\d,]*(?:\.\d{1,2})?|\b(?:USD|GBP|EUR|CAD|AUD|CNY|JPY)\s*\d[\d,]*(?:\.\d{1,2})?)/i.exec(
          markdown,
        );
        out[key] = coerceFallbackPrimitive(priceMatch?.[0] ?? null, primaryType, nullable);
      } else {
        out[key] = coerceFallbackPrimitive(null, primaryType, nullable);
      }
    }
    return out;
  };

  return populateObject(normSchema);
}

export type WebExtractClientMode = 'remote' | 'local-fallback';

export interface WebExtractTelemetryEvent {
  call: number;
  url: string;
  mode: WebExtractClientMode;
  html_chars: number;
  has_instruction: boolean;
  schema_fields: string[];
  ok: boolean;
  http_status: number;
  seconds: number;
  server_elapsed_seconds: number | null;
  error: string | null;
}

export interface WebExtractArchivePayload {
  call: number;
  url: string;
  mode: WebExtractClientMode;
  html_chars: number;
  html_sha256: string;
  instruction: string;
  schema: Record<string, unknown>;
  http_status: number;
  ok: boolean;
  seconds: number;
  server_elapsed_seconds: number | null;
  data: unknown;
  error: string | null;
}

export interface WebExtractClientOptions {
  apiKey?: string | undefined;
  url?: string | undefined;
  maxConcurrency?: number | undefined;
  perHostConcurrency?: number | undefined;
  fetchFn?: typeof globalThis.fetch | undefined;
  onExtract?: ((event: WebExtractTelemetryEvent) => void) | undefined;
  onArchive?: ((callNumber: number, payload: WebExtractArchivePayload) => void) | undefined;
  onResult?: ((callNumber: number, payload: WebExtractArchivePayload) => void) | undefined;
}

export interface WebExtractRequest {
  schema: Record<string, unknown> | readonly unknown[];
  url?: string | undefined;
  html?: string | undefined;
  instruction?: string | undefined;
  timeoutS?: number | undefined;
  timeout_s?: number | undefined;
  cleanHtml?: boolean | undefined;
}

export interface WebExtractBatchRequest {
  urls: readonly string[];
  schema: Record<string, unknown> | readonly unknown[];
  instruction?: string | undefined;
  timeoutS?: number | undefined;
}

export interface WebExtractResult {
  ok: boolean;
  url: string;
  data: unknown;
  elapsed_seconds: number;
  mode?: WebExtractClientMode;
  http_status?: number;
  error?: string;
  needs_browser?: boolean;
  reason?: string;
  rewritten_from?: string;
}

export interface WebExtractSummary {
  calls: number;
  ok_calls: number;
  failed_calls: number;
  seconds: number;
  server_seconds: number;
}

export class WebExtractClient {
  private readonly apiKey: string;
  readonly mode: WebExtractClientMode;
  readonly url: string;
  readonly endpoint: string;
  readonly maxConcurrency: number;
  readonly perHostConcurrency: number;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly sem: AsyncSemaphore;
  private readonly hostSems = new Map<string, AsyncSemaphore>();
  private readonly onExtract: ((event: WebExtractTelemetryEvent) => void) | undefined;
  private readonly onArchive: ((callNumber: number, payload: WebExtractArchivePayload) => void) | undefined;

  calls = 0;
  ok_calls = 0;
  failed_calls = 0;
  seconds = 0;
  server_seconds = 0;

  constructor(options: WebExtractClientOptions = {}) {
    const trimmedKey = (options.apiKey ?? '').trim();
    if (trimmedKey && /\s/.test(trimmedKey)) {
      throw new Error('webextract apiKey must not contain whitespace.');
    }
    this.apiKey = trimmedKey;
    this.mode = trimmedKey ? 'remote' : 'local-fallback';
    this.url = options.url?.trim() ?? '';
    if (trimmedKey && (!this.url || !/^https?:$/.test(new URL(this.url).protocol))) {
      throw new Error('Remote web extraction requires an explicit HTTP(S) endpoint URL.');
    }
    this.endpoint = trimmedKey ? buildExtractEndpoint(this.url) : '';
    const rawConc = options.maxConcurrency ?? DEFAULT_WEBEXTRACT_CONCURRENCY;
    this.maxConcurrency = Math.max(1, Math.min(Math.trunc(rawConc), MAX_WEBEXTRACT_CONCURRENCY));
    const rawHostConc = options.perHostConcurrency ?? PER_HOST_WEBEXTRACT_CONCURRENCY;
    this.perHostConcurrency = Math.max(1, Math.min(Math.trunc(rawHostConc), this.maxConcurrency));
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.sem = new AsyncSemaphore(this.maxConcurrency);
    this.onExtract = options.onExtract;
    this.onArchive = options.onArchive ?? options.onResult;
  }

  private redact(text: string): string {
    return this.apiKey ? text.split(this.apiKey).join('[redacted]') : text;
  }

  private getHostSemaphore(hostname: string): AsyncSemaphore {
    const key = hostname.toLowerCase();
    let sem = this.hostSems.get(key);
    if (!sem) {
      sem = new AsyncSemaphore(this.perHostConcurrency);
      this.hostSems.set(key, sem);
    }
    return sem;
  }

  async extract(request: WebExtractRequest): Promise<WebExtractResult> {
    const started = performance.now();
    const rawTimeout = request.timeoutS ?? request.timeout_s ?? DEFAULT_WEBEXTRACT_TIMEOUT_S;
    const reqTimeoutS = Math.max(
      MIN_WEBEXTRACT_TIMEOUT_S,
      Math.min(Number.isFinite(rawTimeout) ? Number(rawTimeout) : DEFAULT_WEBEXTRACT_TIMEOUT_S, MAX_WEBEXTRACT_TIMEOUT_S),
    );
    const cleanInstruction = String(request.instruction ?? '').trim();

    let normSchema: Record<string, unknown>;
    try {
      normSchema = normalizeJsonSchema(request.schema);
    } catch (err) {
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      return {
        ok: false,
        url: String(request.url ?? ''),
        data: null,
        elapsed_seconds: 0,
        error: this.redact(msg),
      };
    }

    let effectiveUrl = String(request.url ?? '').trim();
    let rewrittenFrom: string | undefined;
    let rawHtml: string;

    if (request.html !== undefined) {
      if (typeof request.html !== 'string' || !request.html.trim()) {
        return {
          ok: false,
          url: effectiveUrl,
          data: null,
          elapsed_seconds: 0,
          needs_browser: false,
          error: 'ValueError: html must be non-empty (WebExtract cannot fetch external URLs directly)',
        };
      }
      if (request.html.trimStart().startsWith('%PDF-')) {
        return {
          ok: false,
          url: effectiveUrl,
          data: null,
          elapsed_seconds: 0,
          needs_browser: false,
          error: 'ValueError: PDF binary content cannot be parsed by WebExtract (HTML DOM only)',
        };
      }
      rawHtml = request.html;
    } else if (effectiveUrl) {
      const fetched = await this.fetchStaticHtmlForExtract(effectiveUrl, reqTimeoutS, started);
      if (!fetched.ok) {
        return fetched.failure;
      }
      rawHtml = fetched.html;
      effectiveUrl = fetched.effectiveUrl;
      rewrittenFrom = fetched.rewrittenFrom;
    } else {
      return {
        ok: false,
        url: '',
        data: null,
        elapsed_seconds: 0,
        needs_browser: false,
        error: 'ValueError: Either non-empty `html` or an HTTP(S) `url` must be provided',
      };
    }

    const shouldClean = request.cleanHtml !== false;
    const cleanedHtml = shouldClean
      ? preserveJsonLdCleanHtml(rawHtml, { baseUrl: effectiveUrl })
      : rawHtml;

    if (!cleanedHtml.trim()) {
      return {
        ok: false,
        url: effectiveUrl,
        data: null,
        elapsed_seconds: Number(((performance.now() - started) / 1000).toFixed(4)),
        needs_browser: false,
        error: 'ValueError: HTML content is empty after removing non-semantic scripts/styles.',
        ...(rewrittenFrom ? { rewritten_from: rewrittenFrom } : {}),
      };
    }

    if (this.mode === 'local-fallback') {
      return this.runLocalFallback(
        cleanedHtml,
        effectiveUrl,
        normSchema,
        cleanInstruction,
        started,
        rewrittenFrom,
      );
    }

    return this.runRemoteExtract(
      cleanedHtml,
      effectiveUrl,
      normSchema,
      cleanInstruction,
      reqTimeoutS,
      started,
      rewrittenFrom,
    );
  }

  async extractBatch(request: WebExtractBatchRequest): Promise<WebExtractResult[]> {
    const urls = request.urls;
    if (!Array.isArray(urls) || urls.length < 1 || urls.length > 8) {
      throw new Error('Pass one to eight HTTP(S) URLs for batch webextract.');
    }
    // Validate schema once upfront so invalid schema fails deterministically.
    const normSchema = normalizeJsonSchema(request.schema);
    return Promise.all(
      urls.map((u) =>
        this.extract({
          url: u,
          schema: normSchema,
          ...(request.instruction !== undefined ? { instruction: request.instruction } : {}),
          ...(request.timeoutS !== undefined ? { timeoutS: request.timeoutS } : {}),
        }),
      ),
    );
  }

  private async fetchStaticHtmlForExtract(
    targetUrl: string,
    reqTimeoutS: number,
    startedMs: number,
  ): Promise<
    | { ok: true; html: string; effectiveUrl: string; rewrittenFrom: string | undefined }
    | { ok: false; failure: WebExtractResult }
  > {
    let parsedTarget: URL;
    try {
      parsedTarget = new URL(targetUrl);
    } catch {
      return {
        ok: false,
        failure: {
          ok: false,
          url: targetUrl,
          data: null,
          elapsed_seconds: 0,
          needs_browser: false,
          error: 'ValueError: Expected HTTP(S) URL',
        },
      };
    }
    if ((parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') || !parsedTarget.hostname) {
      return {
        ok: false,
        failure: {
          ok: false,
          url: targetUrl,
          data: null,
          elapsed_seconds: 0,
          needs_browser: false,
          error: 'ValueError: Expected HTTP(S) URL',
        },
      };
    }

    const pdfCheck = rewriteOrCheckPdfUrl(targetUrl);
    if (pdfCheck.error !== null || pdfCheck.url === null) {
      return {
        ok: false,
        failure: {
          ok: false,
          url: targetUrl,
          data: null,
          elapsed_seconds: 0,
          needs_browser: false,
          error: pdfCheck.error ?? 'ValueError: Unsupported PDF URL',
        },
      };
    }

    const fetchUrl = pdfCheck.url;
    const rewrittenFrom = pdfCheck.rewritten ? targetUrl : undefined;
    const fetchHost = new URL(fetchUrl).hostname.toLowerCase();
    const fetchTimeoutMs = Math.max(3.0, Math.min(15.0, reqTimeoutS)) * 1000;

    const releaseHost = await this.getHostSemaphore(fetchHost).acquire();
    let status = 0;
    let contentType = '';
    let rawText = '';
    try {
      const resp = await this.fetchFn(fetchUrl, {
        method: 'GET',
        headers: { ...BROWSER_HEADERS },
        signal: AbortSignal.timeout(fetchTimeoutMs),
      });
      status = resp.status;
      contentType = (resp.headers.get('content-type') ?? '').toLowerCase();
      if (pdfCheck.rewritten && status === 404) {
        const absUrl = fetchUrl.replace('/html/', '/abs/');
        return {
          ok: false,
          failure: {
            ok: false,
            url: targetUrl,
            data: null,
            elapsed_seconds: Number(((performance.now() - startedMs) / 1000).toFixed(4)),
            http_status: 404,
            needs_browser: false,
            error: `arXiv HTML full-text unavailable (HTTP 404 at ${fetchUrl}); try ${absUrl} or download the PDF.`,
          },
        };
      }
      if (status >= 400) {
        const det = detectBrowserNeeded('', '', { httpStatus: status });
        return {
          ok: false,
          failure: {
            ok: false,
            url: targetUrl,
            data: null,
            elapsed_seconds: Number(((performance.now() - startedMs) / 1000).toFixed(4)),
            http_status: status,
            needs_browser: det.needsBrowser,
            ...(det.reason ? { reason: det.reason } : {}),
            error: `HTTPError: HTTP ${status}`,
          },
        };
      }
      if (contentType.includes('application/pdf')) {
        return {
          ok: false,
          failure: {
            ok: false,
            url: targetUrl,
            data: null,
            elapsed_seconds: Number(((performance.now() - startedMs) / 1000).toFixed(4)),
            http_status: status,
            needs_browser: false,
            error:
              'PDF response cannot be parsed by WebExtract (HTML DOM only); download the PDF locally instead.',
          },
        };
      }
      rawText = await resp.text();
    } catch (err) {
      const det = detectBrowserNeeded('', '', { error: err });
      const errMsg = this.redact(err instanceof Error ? `${err.name}: ${err.message}` : String(err)).slice(
        0,
        220,
      );
      return {
        ok: false,
        failure: {
          ok: false,
          url: targetUrl,
          data: null,
          elapsed_seconds: Number(((performance.now() - startedMs) / 1000).toFixed(4)),
          needs_browser: det.needsBrowser,
          ...(det.reason ? { reason: det.reason } : {}),
          error: errMsg,
        },
      };
    } finally {
      releaseHost();
    }

    if (rawText.trimStart().startsWith('%PDF-')) {
      return {
        ok: false,
        failure: {
          ok: false,
          url: targetUrl,
          data: null,
          elapsed_seconds: Number(((performance.now() - startedMs) / 1000).toFixed(4)),
          needs_browser: false,
          error:
            'PDF response cannot be parsed by WebExtract (HTML DOM only); download the PDF locally instead.',
        },
      };
    }

    if (looksHtml(rawText)) {
      const { title, markdown } = htmlToMarkdown(rawText, {
        baseUrl: fetchUrl,
        pruneBoilerplate: true,
      });
      const det = detectBrowserNeeded(rawText, markdown, { title });
      if (det.needsBrowser) {
        return {
          ok: false,
          failure: {
            ok: false,
            url: fetchUrl,
            data: null,
            elapsed_seconds: Number(((performance.now() - startedMs) / 1000).toFixed(4)),
            needs_browser: true,
            ...(det.reason ? { reason: det.reason } : {}),
            ...(rewrittenFrom ? { rewritten_from: rewrittenFrom } : {}),
            error: `Static HTTP fetch hit ${det.reason ?? 'browser_required'}; open ${fetchUrl} in Chrome first, then call await webextract(schema, instruction) on the active tab.`,
          },
        };
      }
      return { ok: true, html: rawText, effectiveUrl: fetchUrl, rewrittenFrom };
    }

    if (!rawText.trim()) {
      return {
        ok: false,
        failure: {
          ok: false,
          url: fetchUrl,
          data: null,
          elapsed_seconds: Number(((performance.now() - startedMs) / 1000).toFixed(4)),
          needs_browser: true,
          ...(rewrittenFrom ? { rewritten_from: rewrittenFrom } : {}),
          error: 'Empty response body',
        },
      };
    }

    const wrappedHtml = `<!doctype html><html><body><article><pre>${escapeHtmlBasic(rawText)}</pre></article></body></html>`;
    return { ok: true, html: wrappedHtml, effectiveUrl: fetchUrl, rewrittenFrom };
  }

  private async runLocalFallback(
    cleanedHtml: string,
    effectiveUrl: string,
    normSchema: Record<string, unknown>,
    cleanInstruction: string,
    startedMs: number,
    rewrittenFrom: string | undefined,
  ): Promise<WebExtractResult> {
    const data = buildLocalFallbackData(cleanedHtml, effectiveUrl, normSchema, cleanInstruction);
    const elapsed = (performance.now() - startedMs) / 1000;
    this.calls += 1;
    const callNum = this.calls;
    this.ok_calls += 1;
    this.seconds += elapsed;

    await this.emitTelemetryAndArchive({
      callNum,
      url: effectiveUrl,
      mode: 'local-fallback',
      html: cleanedHtml,
      instruction: cleanInstruction,
      normSchema,
      ok: true,
      status: 200,
      elapsed,
      srvSec: null,
      data,
      errorMsg: null,
    });

    return {
      ok: true,
      mode: 'local-fallback',
      url: effectiveUrl,
      data,
      elapsed_seconds: Number(elapsed.toFixed(4)),
      ...(rewrittenFrom ? { rewritten_from: rewrittenFrom } : {}),
    };
  }

  private async runRemoteExtract(
    cleanedHtml: string,
    effectiveUrl: string,
    normSchema: Record<string, unknown>,
    cleanInstruction: string,
    reqTimeoutS: number,
    startedMs: number,
    rewrittenFrom: string | undefined,
  ): Promise<WebExtractResult> {
    const payload = {
      url: effectiveUrl,
      html: cleanedHtml,
      schema: normSchema,
      instruction: cleanInstruction,
    };

    const reqStarted = performance.now();
    let status = 0;
    let body: Record<string, unknown> = {};
    let transportErr: string | null = null;

    const release = await this.sem.acquire();
    try {
      const response = await this.fetchFn(this.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(reqTimeoutS * 1000),
      });
      status = response.status;
      const rawText = await response.text();
      try {
        const parsed: unknown = JSON.parse(rawText);
        body = isPlainObject(parsed) ? parsed : { data: parsed };
      } catch {
        body = { error: this.redact(rawText).slice(0, 260) };
      }
    } catch (err) {
      const rawMsg =
        err instanceof Error && err.name === 'TimeoutError'
          ? `TimeoutError: WebExtract timed out after ${Math.round(reqTimeoutS)}s`
          : err instanceof Error
            ? `${err.name}: ${err.message}`
            : String(err);
      transportErr = this.redact(rawMsg).slice(0, 260);
    } finally {
      release();
    }

    const reqElapsed = (performance.now() - reqStarted) / 1000;
    const totalElapsed = (performance.now() - startedMs) / 1000;
    const ok = transportErr === null && status === 200 && Boolean(body.success) && 'data' in body;
    const rawSrv = body.elapsed_seconds;
    const srvSec = typeof rawSrv === 'number' && Number.isFinite(rawSrv) ? rawSrv : null;

    let errorMsg: string | null = null;
    if (!ok) {
      if (transportErr !== null) {
        errorMsg = transportErr;
      } else {
        const detail = String(body.error ?? body.detail ?? body.message ?? 'extraction failed');
        const prefix = status && status !== 200 ? `HTTP ${status}: ` : '';
        errorMsg = this.redact(prefix + detail.trim()).slice(0, 260);
      }
    }

    this.calls += 1;
    const callNum = this.calls;
    if (ok) {
      this.ok_calls += 1;
    } else {
      this.failed_calls += 1;
    }
    this.seconds += reqElapsed;
    if (srvSec !== null && srvSec > 0) {
      this.server_seconds += srvSec;
    }

    await this.emitTelemetryAndArchive({
      callNum,
      url: effectiveUrl,
      mode: 'remote',
      html: cleanedHtml,
      instruction: cleanInstruction,
      normSchema,
      ok,
      status,
      elapsed: reqElapsed,
      srvSec,
      data: ok ? body.data : null,
      errorMsg,
    });

    if (ok) {
      return {
        ok: true,
        mode: 'remote',
        url: effectiveUrl,
        data: body.data,
        elapsed_seconds: Number((srvSec ?? totalElapsed).toFixed(4)),
        ...(rewrittenFrom ? { rewritten_from: rewrittenFrom } : {}),
      };
    }

    return {
      ok: false,
      mode: 'remote',
      url: effectiveUrl,
      data: null,
      elapsed_seconds: Number(totalElapsed.toFixed(4)),
      http_status: status,
      error: errorMsg ?? 'extraction failed',
      ...(rewrittenFrom ? { rewritten_from: rewrittenFrom } : {}),
    };
  }

  private async emitTelemetryAndArchive(params: {
    callNum: number;
    url: string;
    mode: WebExtractClientMode;
    html: string;
    instruction: string;
    normSchema: Record<string, unknown>;
    ok: boolean;
    status: number;
    elapsed: number;
    srvSec: number | null;
    data: unknown;
    errorMsg: string | null;
  }): Promise<void> {
    const schemaProps = isPlainObject(params.normSchema.properties)
      ? Object.keys(params.normSchema.properties)
      : [];

    if (this.onExtract) {
      try {
        this.onExtract({
          call: params.callNum,
          url: params.url.slice(0, 240),
          mode: params.mode,
          html_chars: params.html.length,
          has_instruction: Boolean(params.instruction),
          schema_fields: schemaProps.slice(0, 16),
          ok: params.ok,
          http_status: params.status,
          seconds: Number(params.elapsed.toFixed(3)),
          server_elapsed_seconds: params.srvSec !== null ? Number(params.srvSec.toFixed(4)) : null,
          error: params.errorMsg,
        });
      } catch {
        // Telemetry callback failure must never break extraction.
      }
    }

    if (this.onArchive) {
      try {
        const htmlSha = await sha256Hex(params.html);
        this.onArchive(params.callNum, {
          call: params.callNum,
          url: params.url,
          mode: params.mode,
          html_chars: params.html.length,
          html_sha256: htmlSha,
          instruction: params.instruction,
          schema: params.normSchema,
          http_status: params.status,
          ok: params.ok,
          seconds: Number(params.elapsed.toFixed(3)),
          server_elapsed_seconds: params.srvSec,
          data: params.data,
          error: params.errorMsg,
        });
      } catch {
        // Archive callback failure must never break extraction.
      }
    }
  }

  summary(): WebExtractSummary {
    return {
      calls: this.calls,
      ok_calls: this.ok_calls,
      failed_calls: this.failed_calls,
      seconds: Number(this.seconds.toFixed(3)),
      server_seconds: Number(this.server_seconds.toFixed(3)),
    };
  }
}
