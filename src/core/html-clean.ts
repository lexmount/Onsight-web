/**
 * Zero-dependency HTML cleaning (for WebExtract DOM input) and high-recall HTML-to-Markdown conversion.
 * Zero `node:*` imports.
 */

export const BROWSER_HEADERS: Readonly<Record<string, string>> = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
};

export const MAX_EXTRACT_HTML_CHARS = 360_000;
export const MAX_JSON_LD_SCRIPT_CHARS = 40_000;

export const HTTP_BROWSER_CODES: ReadonlySet<number> = new Set([401, 403, 406, 429, 451, 503]);

export const _ANTIBOT_RE =
  /(?:just a moment|attention required|cf-browser-verification|verify you are human|checking your browser|enable javascript and cookies|access denied|pardon our interruption|bot protection|datadome|perimeterx|incapsula|akamai|captcha)/i;

export const _JS_SHELL_RE =
  /(?:enable javascript|javascript is required|you need to enable javascript|id=["'](?:__next|root|app|__nuxt)["']|__NEXT_DATA__|__INITIAL_STATE__|__NUXT__)/i;

export const _SPA_PLACEHOLDER_RE =
  /(?:loading\.\.\.|please wait|javascript (?:is )?(?:required|disabled)|enable javascript|turn on javascript|something went wrong|sign in to view|browser is not supported|temporarily unavailable)/i;

const _HTML_SNIFF = /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<article\b|<main\b|<div\b)/i;

const _VOID_TAGS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const _HARD_NOISE_TAGS: ReadonlySet<string> = new Set([
  'script',
  'style',
  'noscript',
  'svg',
  'template',
  'iframe',
  'object',
  'embed',
  'canvas',
  'link',
  'meta',
  'head',
]);

// Keep <aside> and role="complementary": e-commerce Buy Boxes, prices, and spec cards often live inside them.
const _BOILERPLATE_TAGS: ReadonlySet<string> = new Set(['nav', 'header', 'footer']);
const _BOILERPLATE_ROLES: ReadonlySet<string> = new Set(['navigation', 'banner', 'contentinfo']);
const _PRUNE_CANDIDATE_TAGS: ReadonlySet<string> = new Set(['div', 'section', 'ul', 'aside']);
const _PRUNE_PROTECTED_TAGS: ReadonlySet<string> = new Set(['table', 'dl', 'pre', 'form']);

const _BLOCK_TAGS: ReadonlySet<string> = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'details',
  'div',
  'dl',
  'dt',
  'dd',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'ul',
]);

const _PRICE_RE = /(?:[$£€¥₹]\s*\d|\b(?:USD|GBP|EUR|CAD|AUD|CNY|JPY)\s*\d)/i;
const _HEADING_RE = /^(#{1,6})\s+\S/;
const _EXCESS_BLANKS = /\n{3,}/g;
const _TRAILING_SPACES = /[ \t]+\n/g;
const _SCRIPT_TAG_RE = /<script\b/gi;
const _HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const _EXTRACT_DROP_BLOCK_RE = /<(script|style|noscript|svg|canvas|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const _DATA_URI_ATTR_RE = /\s+(?:src|srcset|href|poster)\s*=\s*(?:"data:[^"]*"|'data:[^']*')/gi;
const _HREF_ATTR_RE = /(<a\b[^>]*?\bhref\s*=\s*)(["'])([^"']+)(\2)/gi;
const _JSON_LD_SCRIPT_RE =
  /(<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>)/gi;

const _NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00A0',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  hellip: '\u2026',
  bull: '\u2022',
  middot: '\u00B7',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
  deg: '\u00B0',
  plusmn: '\u00B1',
  times: '\u00D7',
  divide: '\u00F7',
  euro: '\u20AC',
  pound: '\u00A3',
  yen: '\u00A5',
  cent: '\u00A2',
  sect: '\u00A7',
  para: '\u00B6',
  rarr: '\u2192',
  larr: '\u2190',
  uarr: '\u2191',
  darr: '\u2193',
  harr: '\u2194',
  le: '\u2264',
  ge: '\u2265',
  ne: '\u2260',
  approx: '\u2248',
  infin: '\u221E',
  micro: '\u00B5',
  frac12: '\u00BD',
  frac14: '\u00BC',
  frac34: '\u00BE',
  sup2: '\u00B2',
  sup3: '\u00B3',
};

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z][a-zA-Z0-9]*));?/g, (full, hex, dec, named) => {
    if (typeof hex === 'string') {
      const cp = Number.parseInt(hex, 16);
      if (Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    if (typeof dec === 'string') {
      const cp = Number.parseInt(dec, 10);
      if (Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    if (typeof named === 'string') {
      const exact = _NAMED_ENTITIES[named] ?? _NAMED_ENTITIES[named.toLowerCase()];
      if (exact !== undefined) {
        return full.endsWith(';') || ['amp', 'lt', 'gt', 'quot', 'nbsp'].includes(named.toLowerCase())
          ? exact
          : full;
      }
    }
    return full;
  });
}

function escapeHtmlQuote(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

function resolveRelativeUrl(baseUrl: string, href: string): string {
  if (!baseUrl) return href;
  try {
    return new URL(href, baseUrl).href;
  } catch {
    return href;
  }
}

function collapseWs(text: string): string {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).join(' ') : '';
}

function splitLinesKeepEnds(text: string): string[] {
  if (!text) return [];
  return text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+/g) ?? [];
}

export function looksHtml(text: string): boolean {
  const head = text.slice(0, 512);
  const tail = text.slice(-512);
  return _HTML_SNIFF.test(head) || (head.toLowerCase().includes('<body') && tail.includes('</'));
}

export function normalizeMarkdown(md: string): string {
  let cleaned = md.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  cleaned = cleaned.replace(_TRAILING_SPACES, '\n');
  cleaned = cleaned.replace(_EXCESS_BLANKS, '\n\n');
  return cleaned.trim();
}

export interface CleanHtmlOptions {
  baseUrl?: string | undefined;
  maxChars?: number | undefined;
}

/**
 * Strip non-semantic script/style/SVG/base64 bloat and resolve relative `<a href>` links for WebExtract.
 */
export function cleanHtmlForExtract(
  rawHtml: string,
  options?: CleanHtmlOptions | string,
): string {
  if (!rawHtml) return '';
  const opts: CleanHtmlOptions = typeof options === 'string' ? { baseUrl: options } : (options ?? {});
  const baseUrl = opts.baseUrl ?? '';
  const maxChars = opts.maxChars ?? MAX_EXTRACT_HTML_CHARS;

  let cleaned = rawHtml.replace(_HTML_COMMENT_RE, '');
  cleaned = cleaned.replace(_EXTRACT_DROP_BLOCK_RE, '');
  cleaned = cleaned.replace(_DATA_URI_ATTR_RE, '');

  if (baseUrl) {
    cleaned = cleaned.replace(
      _HREF_ATTR_RE,
      (full: string, prefix: string, quote: string, href: string, suffix: string) => {
        const stripped = href.trim();
        const lower = stripped.toLowerCase();
        if (
          !stripped ||
          lower.startsWith('javascript:') ||
          lower.startsWith('mailto:') ||
          lower.startsWith('tel:') ||
          lower.startsWith('data:') ||
          lower.startsWith('#')
        ) {
          return full;
        }
        const resolved = resolveRelativeUrl(baseUrl, decodeHtmlEntities(stripped));
        return `${prefix}${quote}${escapeHtmlQuote(resolved)}${suffix}`;
      },
    );
  }

  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  if (cleaned.length > maxChars) {
    cleaned = cleaned
      .slice(0, maxChars)
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
  }
  return cleaned;
}

/**
 * Clean raw HTML for WebExtract while preserving compact `<script type="application/ld+json">` blocks (<= 40,000 chars).
 */
export function preserveJsonLdCleanHtml(
  rawHtml: string,
  options?: CleanHtmlOptions | string,
): string {
  if (!rawHtml) return '';
  const opts: CleanHtmlOptions = typeof options === 'string' ? { baseUrl: options } : (options ?? {});
  const maxChars = opts.maxChars ?? MAX_EXTRACT_HTML_CHARS;

  // Strip HTML comments before stashing JSON-LD so commented-out JSON-LD blocks are never resurrected.
  const uncommented = rawHtml.replace(_HTML_COMMENT_RE, '');
  const preserved: string[] = [];
  const staged = uncommented.replace(_JSON_LD_SCRIPT_RE, (full: string, block: string, inner: string) => {
    if (inner.length >= 1 && inner.length <= MAX_JSON_LD_SCRIPT_CHARS) {
      const idx = preserved.length;
      preserved.push(block);
      return `__LEXMOUNT_JSONLD_${idx}__`;
    }
    return full;
  });

  let cleaned = cleanHtmlForExtract(staged, { ...opts, maxChars: Number.MAX_SAFE_INTEGER });
  for (let idx = 0; idx < preserved.length; idx++) {
    const token = `__LEXMOUNT_JSONLD_${idx}__`;
    const block = preserved[idx]!;
    cleaned = cleaned.split(token).join(block);
  }
  if (cleaned.length > maxChars) {
    cleaned = cleaned
      .slice(0, maxChars)
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd');
  }
  return cleaned;
}

class DomNode {
  readonly tag: string;
  readonly attrs: Record<string, string>;
  readonly children: Array<DomNode | string> = [];
  dropped = false;

  constructor(tag: string, attrs: Record<string, string> = {}) {
    this.tag = tag;
    this.attrs = attrs;
  }

  *iterElements(): Generator<DomNode> {
    for (const child of this.children) {
      if (child instanceof DomNode && !child.dropped) {
        yield child;
        yield* child.iterElements();
      }
    }
  }

  hasDescendant(tags: ReadonlySet<string>): boolean {
    for (const el of this.iterElements()) {
      if (tags.has(el.tag)) return true;
    }
    return false;
  }

  findAll(tag: string): DomNode[] {
    const found: DomNode[] = [];
    for (const el of this.iterElements()) {
      if (el.tag === tag) found.push(el);
    }
    return found;
  }

  textContent(): string {
    const parts: string[] = [];
    this.collectText(parts);
    return collapseWs(parts.join(' '));
  }

  private collectText(out: string[]): void {
    if (this.dropped) return;
    for (const child of this.children) {
      if (typeof child === 'string') {
        if (child.trim()) out.push(child);
      } else if (!child.dropped) {
        child.collectText(out);
      }
    }
  }
}

const _AUTO_CLOSE: Readonly<Record<string, ReadonlySet<string>>> = {
  p: new Set([
    'p',
    'div',
    'section',
    'article',
    'aside',
    'header',
    'footer',
    'nav',
    'ul',
    'ol',
    'table',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
  ]),
  li: new Set(['li']),
  dt: new Set(['dt', 'dd']),
  dd: new Set(['dt', 'dd']),
  tr: new Set(['tr']),
  td: new Set(['td', 'th']),
  th: new Set(['td', 'th']),
  thead: new Set(['tbody', 'tfoot']),
  tbody: new Set(['tbody', 'tfoot']),
};

const _SCOPE_BARRIERS: Readonly<Record<string, ReadonlySet<string>>> = {
  li: new Set(['ul', 'ol']),
  tr: new Set(['table', 'thead', 'tbody', 'tfoot']),
  td: new Set(['tr', 'table']),
  th: new Set(['tr', 'table']),
};

const _EMPTY_SET: ReadonlySet<string> = new Set();

class DomBuilder {
  readonly root = new DomNode('root');
  private readonly stack: DomNode[] = [this.root];
  readonly titleParts: string[] = [];
  private inTitle = false;

  handleStartTag(tag: string, attrs: Record<string, string>): void {
    const lower = tag.toLowerCase();
    if (lower === 'title') {
      this.inTitle = true;
    }
    const closers = _AUTO_CLOSE[lower];
    if (closers) {
      const barriers = _SCOPE_BARRIERS[lower] ?? _EMPTY_SET;
      for (let idx = this.stack.length - 1; idx > 0; idx--) {
        const openTag = this.stack[idx]!.tag;
        if (barriers.has(openTag)) break;
        if (closers.has(openTag) && (openTag === lower || lower !== 'p' || openTag === 'p')) {
          this.stack.splice(idx);
          break;
        }
      }
    }
    const node = new DomNode(lower, attrs);
    this.stack[this.stack.length - 1]!.children.push(node);
    if (!_VOID_TAGS.has(lower)) {
      this.stack.push(node);
    }
  }

  handleStartEndTag(tag: string, attrs: Record<string, string>): void {
    const lower = tag.toLowerCase();
    this.stack[this.stack.length - 1]!.children.push(new DomNode(lower, attrs));
  }

  handleEndTag(tag: string): void {
    const lower = tag.toLowerCase();
    if (lower === 'title') {
      this.inTitle = false;
    }
    if (_VOID_TAGS.has(lower)) return;
    for (let idx = this.stack.length - 1; idx > 0; idx--) {
      if (this.stack[idx]!.tag === lower) {
        this.stack.splice(idx);
        return;
      }
    }
  }

  handleData(data: string): void {
    if (!data) return;
    if (this.inTitle) {
      this.titleParts.push(data);
    }
    this.stack[this.stack.length - 1]!.children.push(data);
  }
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return (
    isAsciiLetter(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // -
    code === 58 || // :
    code === 95 // _
  );
}

function isWs(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function parseHtmlTree(html: string): DomBuilder {
  const builder = new DomBuilder();
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      builder.handleData(decodeHtmlEntities(html.slice(i)));
      break;
    }
    if (lt > i) {
      builder.handleData(decodeHtmlEntities(html.slice(i, lt)));
    }

    if (lt + 1 >= len) {
      builder.handleData('<');
      break;
    }

    const nextCode = html.charCodeAt(lt + 1);

    // Declarations / CDATA / comments: <!...>
    if (nextCode === 33) {
      if (html.slice(lt, lt + 9).toUpperCase() === '<![CDATA[') {
        const endCdata = html.indexOf(']]>', lt + 9);
        if (endCdata < 0) {
          builder.handleData(html.slice(lt + 9));
          break;
        }
        builder.handleData(html.slice(lt + 9, endCdata));
        i = endCdata + 3;
        continue;
      }
      const gt = html.indexOf('>', lt + 2);
      i = gt < 0 ? len : gt + 1;
      continue;
    }

    // Processing instruction: <?...>
    if (nextCode === 63) {
      const gt = html.indexOf('>', lt + 2);
      i = gt < 0 ? len : gt + 1;
      continue;
    }

    // Closing tag: </tag...>
    if (nextCode === 47) {
      if (lt + 2 < len && isAsciiLetter(html.charCodeAt(lt + 2))) {
        let pos = lt + 2;
        while (pos < len && isTagNameChar(html.charCodeAt(pos))) pos++;
        const tagName = html.slice(lt + 2, pos).toLowerCase();
        const gt = html.indexOf('>', pos);
        builder.handleEndTag(tagName);
        i = gt < 0 ? len : gt + 1;
        continue;
      }
      const gt = html.indexOf('>', lt + 2);
      i = gt < 0 ? len : gt + 1;
      continue;
    }

    // Opening tag: <tag ...>
    if (isAsciiLetter(nextCode)) {
      let pos = lt + 1;
      while (pos < len && isTagNameChar(html.charCodeAt(pos))) pos++;
      const tagName = html.slice(lt + 1, pos).toLowerCase();
      const attrs: Record<string, string> = {};
      let selfClosing = false;
      let closed = false;

      while (pos < len) {
        while (pos < len && isWs(html.charCodeAt(pos))) pos++;
        if (pos >= len) break;
        const ch = html.charCodeAt(pos);
        if (ch === 62) {
          // '>'
          pos++;
          closed = true;
          break;
        }
        if (ch === 47 && pos + 1 < len && html.charCodeAt(pos + 1) === 62) {
          // '/>'
          selfClosing = true;
          pos += 2;
          closed = true;
          break;
        }
        if (ch === 47) {
          pos++;
          continue;
        }

        // Attribute name
        const nameStart = pos;
        while (pos < len) {
          const c = html.charCodeAt(pos);
          if (isWs(c) || c === 61 || c === 62 || c === 47) break;
          pos++;
        }
        const attrName = html.slice(nameStart, pos).toLowerCase();
        while (pos < len && isWs(html.charCodeAt(pos))) pos++;
        let attrVal = '';
        if (pos < len && html.charCodeAt(pos) === 61) {
          // '='
          pos++;
          while (pos < len && isWs(html.charCodeAt(pos))) pos++;
          if (pos < len) {
            const q = html.charCodeAt(pos);
            if (q === 34 || q === 39) {
              const quoteChar = q === 34 ? '"' : "'";
              const endQ = html.indexOf(quoteChar, pos + 1);
              if (endQ < 0) {
                attrVal = decodeHtmlEntities(html.slice(pos + 1));
                pos = len;
              } else {
                attrVal = decodeHtmlEntities(html.slice(pos + 1, endQ));
                pos = endQ + 1;
              }
            } else {
              const valStart = pos;
              while (pos < len) {
                const c = html.charCodeAt(pos);
                if (isWs(c) || c === 62) break;
                if (c === 47 && pos + 1 < len && html.charCodeAt(pos + 1) === 62) break;
                pos++;
              }
              attrVal = decodeHtmlEntities(html.slice(valStart, pos));
            }
          }
        }
        if (attrName && !(attrName in attrs)) {
          attrs[attrName] = attrVal;
        }
      }

      if (!closed) {
        builder.handleData(decodeHtmlEntities(html.slice(lt)));
        break;
      }

      if (selfClosing) {
        builder.handleStartEndTag(tagName, attrs);
        i = pos;
        continue;
      }

      builder.handleStartTag(tagName, attrs);
      i = pos;

      // Raw text elements (script / style): scan straight to matching closing tag so '<' in JS/CSS does not corrupt DOM.
      if (tagName === 'script' || tagName === 'style') {
        const closeRe = new RegExp(`<\\/${tagName}(?=[\\s>/])[^>]*>`, 'gi');
        closeRe.lastIndex = i;
        const m = closeRe.exec(html);
        if (!m) {
          builder.handleData(html.slice(i));
          builder.handleEndTag(tagName);
          break;
        }
        if (m.index > i) {
          builder.handleData(html.slice(i, m.index));
        }
        builder.handleEndTag(tagName);
        i = m.index + m[0].length;
      }
      continue;
    }

    // Bare '<' in text (e.g., "price < $50")
    builder.handleData('<');
    i = lt + 1;
  }

  return builder;
}

function pruneDom(root: DomNode, dropBoilerplate: boolean): void {
  const markNoise = (node: DomNode): void => {
    for (const child of node.children) {
      if (!(child instanceof DomNode) || child.dropped) continue;
      if (_HARD_NOISE_TAGS.has(child.tag)) {
        child.dropped = true;
        continue;
      }
      if (dropBoilerplate) {
        const role = (child.attrs.role ?? '').trim().toLowerCase();
        if (_BOILERPLATE_TAGS.has(child.tag) || _BOILERPLATE_ROLES.has(role)) {
          child.dropped = true;
          continue;
        }
      }
      markNoise(child);
    }
  };

  markNoise(root);
  if (!dropBoilerplate) return;

  // Conservative link-density pruning: keep tables, forms, definition lists, and any block with prices.
  const candidates = [...root.iterElements()];
  for (const el of candidates) {
    if (el.dropped || !_PRUNE_CANDIDATE_TAGS.has(el.tag)) continue;
    if (el.hasDescendant(_PRUNE_PROTECTED_TAGS)) continue;
    const txt = el.textContent();
    if (!txt || txt.length > 1500) continue;
    if (_PRICE_RE.test(txt)) continue;
    const links = el.findAll('a');
    if (links.length < 4) continue;
    let linkTxt = 0;
    for (const a of links) {
      linkTxt += a.textContent().length;
    }
    if (linkTxt / txt.length >= 0.75) {
      el.dropped = true;
    }
  }
}

function renderTable(tableNode: DomNode, baseUrl: string): string {
  const rows: string[][] = [];

  const collectRows = (node: DomNode): void => {
    for (const child of node.children) {
      if (!(child instanceof DomNode) || child.dropped) continue;
      if (child.tag === 'tr') {
        const rowCells: string[] = [];
        for (const cell of child.children) {
          if (cell instanceof DomNode && !cell.dropped && (cell.tag === 'td' || cell.tag === 'th')) {
            const cellMd = collapseWs(renderInlineChildren(cell, baseUrl)).replace(/\|/g, '\\|');
            rowCells.push(cellMd);
            const rawSpan = Number.parseInt(cell.attrs.colspan ?? '1', 10);
            const span = Number.isFinite(rawSpan) ? rawSpan : 1;
            if (span > 1 && span <= 12) {
              for (let s = 1; s < span; s++) rowCells.push('');
            }
          }
        }
        if (rowCells.some((c) => c.length > 0)) {
          rows.push(rowCells);
        }
      } else if (child.tag !== 'table') {
        collectRows(child);
      }
    }
  };

  collectRows(tableNode);
  if (rows.length === 0) return '';
  let width = 0;
  for (const r of rows) {
    if (r.length > width) width = r.length;
  }
  const padded = rows.map((r) =>
    r.length < width ? [...r, ...Array<string>(width - r.length).fill('')] : r,
  );
  if (width === 1 && padded.length === 1) {
    return padded[0]![0] ?? '';
  }
  const header = `| ${padded[0]!.join(' | ')} |`;
  const sep = `| ${Array<string>(width).fill('---').join(' | ')} |`;
  const body = padded.slice(1).map((r) => `| ${r.join(' | ')} |`);
  return [header, sep, ...body].join('\n');
}

function renderInlineChildren(node: DomNode, baseUrl: string): string {
  const parts: string[] = [];
  for (const child of node.children) {
    if (typeof child === 'string') {
      parts.push(child.replace(/\s+/g, ' '));
    } else if (!child.dropped) {
      parts.push(renderNode(child, baseUrl, true));
    }
  }
  return parts.join('');
}

function renderChildrenBlocks(node: DomNode, baseUrl: string): string {
  const parts: string[] = [];
  let inlineBuf: string[] = [];

  const flushInline = (): void => {
    if (inlineBuf.length > 0) {
      const joined = collapseWs(inlineBuf.join(''));
      if (joined) parts.push(joined);
      inlineBuf = [];
    }
  };

  for (const child of node.children) {
    if (typeof child === 'string') {
      inlineBuf.push(child.replace(/\s+/g, ' '));
    } else if (!child.dropped) {
      if (_BLOCK_TAGS.has(child.tag) || child.tag === 'br') {
        flushInline();
        const rendered = renderNode(child, baseUrl, false);
        if (rendered) parts.push(rendered);
      } else {
        inlineBuf.push(renderNode(child, baseUrl, true));
      }
    }
  }
  flushInline();
  return parts.join('');
}

function renderNode(node: DomNode, baseUrl: string, inline: boolean): string {
  if (node.dropped) return '';
  const tag = node.tag;
  if (tag === 'img') return '';
  if (tag === 'br') return inline ? ' ' : '\n';
  if (tag === 'hr') return inline ? ' --- ' : '\n\n---\n\n';
  if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
    const level = Number.parseInt(tag.slice(1), 10);
    const txt = collapseWs(renderInlineChildren(node, baseUrl));
    if (!txt) return '';
    return inline ? txt : `\n\n${'#'.repeat(level)} ${txt}\n\n`;
  }
  if (tag === 'a') {
    const txt = collapseWs(renderInlineChildren(node, baseUrl));
    const href = (node.attrs.href ?? '').trim();
    if (!txt) return '';
    const lowerHref = href.toLowerCase();
    if (!href || lowerHref.startsWith('javascript:') || lowerHref.startsWith('data:') || lowerHref.startsWith('#')) {
      return txt;
    }
    const resolved = baseUrl ? resolveRelativeUrl(baseUrl, href) : href;
    return `[${txt}](${resolved})`;
  }
  if (tag === 'strong' || tag === 'b') {
    const txt = renderInlineChildren(node, baseUrl).trim();
    return txt ? `**${txt}**` : '';
  }
  if (tag === 'em' || tag === 'i') {
    const txt = renderInlineChildren(node, baseUrl).trim();
    return txt ? `*${txt}*` : '';
  }
  if (tag === 'del' || tag === 's') {
    const txt = renderInlineChildren(node, baseUrl).trim();
    return txt ? `~~${txt}~~` : '';
  }
  if (tag === 'code' && !inline) {
    const txt = node.textContent();
    return txt ? `\`${txt}\`` : '';
  }
  if (tag === 'pre') {
    const rawParts: string[] = [];
    const rawText = (n: DomNode): void => {
      for (const ch of n.children) {
        if (typeof ch === 'string') {
          rawParts.push(ch);
        } else if (!ch.dropped) {
          rawText(ch);
        }
      }
    };
    rawText(node);
    const codeTxt = rawParts.join('').replace(/^[\r\n]+|[\r\n]+$/g, '');
    return codeTxt ? `\n\n\`\`\`\n${codeTxt}\n\`\`\`\n\n` : '';
  }
  if (tag === 'table' && !inline) {
    const tbl = renderTable(node, baseUrl);
    return tbl ? `\n\n${tbl}\n\n` : '';
  }
  if ((tag === 'ul' || tag === 'ol') && !inline) {
    const items: string[] = [];
    let idx = 1;
    for (const child of node.children) {
      if (child instanceof DomNode && !child.dropped && child.tag === 'li') {
        const itemTxt = normalizeMarkdown(renderChildrenBlocks(child, baseUrl));
        if (itemTxt) {
          const lines = itemTxt.split('\n');
          const prefix = tag === 'ol' ? `${idx}. ` : '- ';
          const indented = [prefix + (lines[0] ?? ''), ...lines.slice(1).map((ln) => `  ${ln}`)];
          items.push(indented.join('\n'));
          idx += 1;
        }
      }
    }
    return items.length > 0 ? `\n\n${items.join('\n')}\n\n` : '';
  }
  if (tag === 'blockquote' && !inline) {
    const inner = normalizeMarkdown(renderChildrenBlocks(node, baseUrl));
    if (!inner) return '';
    const quoted = inner
      .split('\n')
      .map((ln) => (ln.trim() ? `> ${ln}` : '>'))
      .join('\n');
    return `\n\n${quoted}\n\n`;
  }
  if (tag === 'dt' && !inline) {
    const txt = collapseWs(renderInlineChildren(node, baseUrl));
    return txt ? `\n\n**${txt}**\n` : '';
  }
  if (tag === 'dd' && !inline) {
    const txt = normalizeMarkdown(renderChildrenBlocks(node, baseUrl));
    return txt ? `: ${txt}\n` : '';
  }
  if (inline) {
    return renderInlineChildren(node, baseUrl);
  }
  const body = renderChildrenBlocks(node, baseUrl);
  if (_BLOCK_TAGS.has(tag)) {
    return body.trim() ? `\n\n${body}\n\n` : '';
  }
  return body;
}

export interface HtmlToMarkdownOptions {
  baseUrl?: string | undefined;
  pruneBoilerplate?: boolean | undefined;
}

export interface HtmlToMarkdownResult {
  title: string;
  markdown: string;
}

/**
 * Convert raw HTML to `{ title, markdown }`, preserving `<aside>` price boxes, Markdown tables, headings, and links.
 */
export function htmlToMarkdown(
  raw: string,
  options?: HtmlToMarkdownOptions,
): HtmlToMarkdownResult {
  try {
    const baseUrl = options?.baseUrl ?? '';
    const pruneBoilerplate = options?.pruneBoilerplate ?? true;
    const cleanedRaw = raw.replace(_HTML_COMMENT_RE, '');

    const convert = (drop: boolean): HtmlToMarkdownResult => {
      const builder = parseHtmlTree(cleanedRaw);
      const title = collapseWs(builder.titleParts.join(''));
      pruneDom(builder.root, drop);
      const bodies = builder.root.findAll('body');
      const target = bodies[0] ?? builder.root;
      const markdown = normalizeMarkdown(renderChildrenBlocks(target, baseUrl));
      return { title, markdown };
    };

    if (!pruneBoilerplate) {
      return convert(false);
    }

    const cleanRes = convert(true);
    if (cleanRes.markdown.length < 80) {
      const fullRes = convert(false);
      if (fullRes.markdown.length >= Math.max(240, cleanRes.markdown.length * 2)) {
        return { title: cleanRes.title, markdown: fullRes.markdown };
      }
    }
    return cleanRes;
  } catch {
    return { title: '', markdown: raw };
  }
}

export interface DetectBrowserNeededOptions {
  title?: string | undefined;
  httpStatus?: number | undefined;
  status?: number | undefined;
  error?: unknown;
}

export interface BrowserNeededDetection {
  needsBrowser: boolean;
  reason: string | null;
}

function extractHttpStatusFromError(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const rec = error as Record<string, unknown>;
  for (const key of ['httpStatus', 'status', 'statusCode', 'code']) {
    const val = rec[key];
    if (typeof val === 'number' && Number.isInteger(val)) return val;
  }
  if (typeof rec.message === 'string') {
    const m = /\bHTTP\s+(\d{3})\b/i.exec(rec.message);
    if (m?.[1]) return Number.parseInt(m[1], 10);
  }
  return null;
}

/**
 * Return `{ needsBrowser, reason }` when static HTTP hit anti-bot, auth, or an empty/partial JS SPA shell.
 */
export function detectBrowserNeeded(
  rawHtml: string,
  markdown = '',
  options?: DetectBrowserNeededOptions,
): BrowserNeededDetection {
  const explicitStatus = options?.httpStatus ?? options?.status;
  if (typeof explicitStatus === 'number' && HTTP_BROWSER_CODES.has(explicitStatus)) {
    return { needsBrowser: true, reason: `http_${explicitStatus}` };
  }

  if (options?.error !== undefined && options.error !== null) {
    const errCode = extractHttpStatusFromError(options.error);
    if (errCode !== null && HTTP_BROWSER_CODES.has(errCode)) {
      return { needsBrowser: true, reason: `http_${errCode}` };
    }
    return { needsBrowser: false, reason: null };
  }

  if (typeof explicitStatus === 'number' && explicitStatus >= 400 && !rawHtml && !markdown) {
    return { needsBrowser: false, reason: null };
  }

  const mdStripped = markdown.trim();
  const title = options?.title ?? '';
  if (_ANTIBOT_RE.test(title) || (mdStripped.length < 3500 && _ANTIBOT_RE.test(mdStripped))) {
    return { needsBrowser: true, reason: 'anti_bot_challenge' };
  }

  const rawLen = rawHtml.length;
  const hasJsMarkers = _JS_SHELL_RE.test(rawHtml);
  const scriptCount = rawLen >= 2000 ? (rawHtml.match(_SCRIPT_TAG_RE)?.length ?? 0) : 0;

  if (rawLen >= 2000 && mdStripped.length < 220 && (hasJsMarkers || scriptCount >= 3)) {
    return { needsBrowser: true, reason: 'js_rendered_shell' };
  }

  if (
    rawLen >= 25_000 &&
    mdStripped.length < 2500 &&
    mdStripped.length / rawLen < 0.015 &&
    (hasJsMarkers || scriptCount >= 8) &&
    (mdStripped.length < 600 || _SPA_PLACEHOLDER_RE.test(mdStripped))
  ) {
    return { needsBrowser: true, reason: 'partial_spa_shell' };
  }

  return { needsBrowser: false, reason: null };
}

export interface MarkdownHeading {
  heading: string;
  offset: number;
}

export interface ExtractHeadingsOptions {
  maxItems?: number | undefined;
}

/**
 * Return compact Markdown ATX heading outline (first 30 headings by default) with exact character jump offsets.
 */
export function extractHeadings(
  text: string,
  options?: ExtractHeadingsOptions | number,
): MarkdownHeading[] {
  const maxItems =
    typeof options === 'number' ? options : (options?.maxItems ?? 30);
  const headings: MarkdownHeading[] = [];
  if (maxItems <= 0) return headings;

  let pos = 0;
  for (const rawLine of splitLinesKeepEnds(text)) {
    const stripped = rawLine.trim();
    if (stripped && _HEADING_RE.test(stripped)) {
      headings.push({ heading: stripped.slice(0, 120), offset: pos });
      if (headings.length >= maxItems) break;
    }
    pos += rawLine.length;
  }
  return headings;
}

export function normalizeTerms(terms: unknown): string[] {
  if (!terms) return [];
  const list = typeof terms === 'string' ? [terms] : Array.isArray(terms) ? terms : [];
  const out: string[] = [];
  for (const word of list) {
    if (typeof word === 'string' && word.trim()) {
      out.push(word.toLowerCase());
    }
  }
  return out;
}

export interface StructuredExcerptOptions {
  windowLines?: number | undefined;
  maxLimit?: number | undefined;
  maxMatches?: number | undefined;
  headTailFallback?: boolean | undefined;
}

export interface StructuredExcerptResult {
  text: string;
  matches: string[];
  matches_total: number;
  truncated: boolean;
  next_offset: number | null;
}

interface MatchSpan {
  startIdx: number;
  endIdx: number;
  hitIdxs: number[];
}

/**
 * Return structured excerpt with wide ±6-line term windows, nearest `[Section: ...]` heading backtrack,
 * max 12 match previews, or 75% head + 25% tail fallback when `offset === 0` and no terms match.
 */
export function extractStructuredExcerpt(
  text: string,
  needles: readonly string[] | string | null | undefined,
  maxChars: number,
  offset = 0,
  options?: StructuredExcerptOptions,
): StructuredExcerptResult {
  const windowLines = options?.windowLines ?? 6;
  const maxLimit = options?.maxLimit ?? 24_000;
  const maxMatches = options?.maxMatches ?? 12;
  const headTailFallback = options?.headTailFallback ?? true;

  const limit = Math.max(0, Math.min(Math.trunc(maxChars), maxLimit));
  const startOff = Math.max(0, Math.trunc(offset));
  const normNeedles = normalizeTerms(needles);

  const rawLines = splitLinesKeepEnds(text);
  const lines: string[] = [];
  const lineOffsets: number[] = [];
  let pos = 0;
  for (const rawLine of rawLines) {
    lineOffsets.push(pos);
    lines.push(rawLine.replace(/[\r\n]+$/, ''));
    pos += rawLine.length;
  }

  const allMatchIndices: number[] = [];
  const matches: string[] = [];
  if (normNeedles.length > 0) {
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx]!;
      const folded = line.toLowerCase();
      if (normNeedles.some((word) => folded.includes(word))) {
        allMatchIndices.push(idx);
        if (matches.length < maxMatches) {
          matches.push(line.trim().slice(0, 220));
        }
      }
    }
  }

  if (limit === 0) {
    return {
      text: '',
      matches,
      matches_total: allMatchIndices.length,
      truncated: Boolean(text),
      next_offset: text ? 0 : null,
    };
  }

  if (startOff === 0 && text.length <= limit) {
    return {
      text,
      matches,
      matches_total: allMatchIndices.length,
      truncated: false,
      next_offset: null,
    };
  }

  if (normNeedles.length > 0 && allMatchIndices.length > 0) {
    const activeIndices = allMatchIndices.filter((idx) => (lineOffsets[idx] ?? 0) >= startOff);
    if (activeIndices.length > 0) {
      const spans: MatchSpan[] = [];
      for (const idx of activeIndices) {
        const sIdx = Math.max(0, idx - windowLines);
        const eIdx = Math.min(lines.length - 1, idx + windowLines);
        const last = spans[spans.length - 1];
        if (last && sIdx <= last.endIdx + 1) {
          last.hitIdxs.push(idx);
          last.endIdx = Math.max(last.endIdx, eIdx);
        } else {
          spans.push({ startIdx: sIdx, endIdx: eIdx, hitIdxs: [idx] });
        }
      }

      const parts: string[] = [];
      let used = 0;
      let nextOff: number | null = null;

      for (let spanI = 0; spanI < spans.length; spanI++) {
        const span = spans[spanI]!;
        let blockLines = lines.slice(span.startIdx, span.endIdx + 1);
        if (blockLines.length > 0 && !_HEADING_RE.test(blockLines[0]!.trim())) {
          for (let backIdx = span.startIdx - 1; backIdx >= 0; backIdx--) {
            const cand = (lines[backIdx] ?? '').trim();
            if (cand && _HEADING_RE.test(cand)) {
              blockLines = [`[Section: ${cand.slice(0, 120)}]`, ...blockLines];
              break;
            }
          }
        }
        let block = blockLines.join('\n').trim();
        if (!block) continue;

        const sep = parts.length > 0 ? '\n...\n' : '';
        const room = limit - used - sep.length;
        const firstHit = span.hitIdxs[0]!;
        if (room <= 40) {
          nextOff = lineOffsets[firstHit] ?? null;
          break;
        }
        if (block.length > room) {
          if (parts.length > 0) {
            nextOff = lineOffsets[firstHit] ?? null;
            break;
          }
          if (firstHit > span.startIdx) {
            const narrowBlock = lines
              .slice(Math.max(span.startIdx, firstHit - 2), span.endIdx + 1)
              .join('\n')
              .trim();
            const hitLineTrimmed = (lines[firstHit] ?? '').trim();
            if (narrowBlock && !block.slice(0, Math.max(1, room - 3)).includes(hitLineTrimmed)) {
              block = narrowBlock;
            }
          }
          parts.push(`${block.slice(0, Math.max(1, room - 3))}...`);
          used = limit;
          const nextSpan = spans[spanI + 1];
          if (nextSpan) {
            nextOff = lineOffsets[nextSpan.hitIdxs[0]!] ?? null;
          } else {
            const afterIdx = Math.min(lines.length - 1, span.endIdx + 1);
            const candOff = lineOffsets[afterIdx] ?? text.length;
            nextOff = startOff < candOff && candOff < text.length ? candOff : null;
          }
          break;
        }
        parts.push(sep + block);
        used += sep.length + block.length;
      }

      if (nextOff !== null && nextOff <= startOff) {
        const later = activeIndices
          .map((i) => lineOffsets[i] ?? 0)
          .filter((off) => off > startOff);
        nextOff = later[0] ?? null;
      }

      if (parts.length > 0) {
        return {
          text: parts.join(''),
          matches,
          matches_total: allMatchIndices.length,
          truncated: true,
          next_offset: nextOff,
        };
      }
    }
  }

  if (startOff >= text.length) {
    return {
      text: '',
      matches,
      matches_total: allMatchIndices.length,
      truncated: false,
      next_offset: null,
    };
  }

  if (headTailFallback && startOff === 0 && text.length > limit) {
    const headLen = Math.max(1, Math.trunc(limit * 0.75));
    const tailLen = Math.max(0, limit - headLen - 5);
    const excerpt =
      tailLen >= 40
        ? `${text.slice(0, headLen).trimEnd()}\n...\n${text.slice(-tailLen).trimStart()}`
        : `${text.slice(0, Math.max(1, limit - 3)).trimEnd()}...`;
    return {
      text: excerpt,
      matches,
      matches_total: allMatchIndices.length,
      truncated: true,
      next_offset: headLen,
    };
  }

  const endOff = Math.min(text.length, startOff + limit);
  const chunk = text.slice(startOff, endOff);
  const more = endOff < text.length;
  return {
    text: chunk,
    matches,
    matches_total: allMatchIndices.length,
    truncated: more || startOff > 0,
    next_offset: more ? endOff : null,
  };
}
