/**
 * Pure TypeScript constants, OnlyOffice readiness probes, A1 range validators,
 * spreadsheet readback comparators, and JS REPL hints for CryptPad (`/sheet/` & `/doc/`).
 * Zero `node:*` imports.
 */

export const CRYPTPAD_HOSTS: ReadonlySet<string> = new Set([
  'cryptpad.fr',
  'cryptpad.org',
  'cryptpad.disroot.org',
  'cryptpad.info',
  'sandbox.cryptpad.info',
]);

export const CRYPTPAD_SHEET_HINT_JS =
  '[CryptPad sheet: already on a sheet? Call await cryptpad_title(name), await cryptpad_write(start, rows), ' +
  'or await cryptpad_export(start, height, width, path) directly (also available on cryptpad.title / cryptpad.write / ' +
  'cryptpad.export, with optional { tab: targetId }); use await cryptpad_create(url, rows) (or cryptpad.create) ' +
  'only to open a new blank sheet. Check the returned values. If creation asks for a choice, inspect the page and continue there.]';

export const CRYPTPAD_DOC_HINT_JS =
  '[CryptPad document: already on a /doc/ tab? Call await cryptpad_title(name), ' +
  'await cryptpad_doc_write(text, { replace: true }), or await cryptpad_doc_read() directly ' +
  '(also available on cryptpad.title / cryptpad.docWrite / cryptpad.docRead, with optional { tab: targetId }) ' +
  "INSTEAD of manually probing page.cdp('Page.getFrameTree') or typing into the OnlyOffice iframe; " +
  'use await cryptpad_create(url, text) (or cryptpad.create) to open a new blank /doc/ and write immediately. ' +
  'If a tab reports a broken server connection, do NOT retry on that tab — call await cryptpad_create(url, text) once.]';

export const BROKEN_MODAL_CHECK =
  `const _errTxt=[...document.querySelectorAll('.cp-modal, .alertify, .cp-alert, #cp-app-oo-error, .asc-window-modal, [role="dialog"], [role="alert"]')].filter(e=>e.getClientRects().length).map(e=>e.innerText||'').join('\\n');\n` +
  `if (/broken your connection|error has occurred|disconnected from the server|unable to load|connection is too slow|could not be loaded/i.test(_errTxt)) return 'broken';`;

export const OUTER_BROKEN_JS =
  '(()=>{' +
  'const t=[...document.querySelectorAll(\'.cp-modal, .alertify, .cp-alert, #cp-app-oo-error, .asc-window-modal, [role="dialog"], [role="alert"]\')]' +
  ".filter(e=>e.getClientRects().length).map(e=>e.innerText||'').join('\\n');" +
  'return /broken your connection|error has occurred|disconnected from the server|unable to load|connection is too slow|could not be loaded/i.test(t);' +
  '})()';

export const OO_FRAME_EXPR =
  '(document.querySelector(\'#cp-app-oo-editor > iframe, iframe[name="frameEditor"]\')' +
  ' || document.querySelector(\'iframe:not(#sbox-secure-iframe):not([src*="secureiframe"])\'))';

export const SHEET_EDITOR_PREAMBLE =
  `const w=${OO_FRAME_EXPR}?.contentWindow;\n` +
  `const editor=w?.Asc?.editor || w?.editorCell || w?.editor;\n` +
  `const sheet=editor?.wb?.model?.getActiveWs();\n` +
  `if (!sheet || typeof sheet.getRange2 !== 'function') throw Error('Sheet editor not ready');`;

export const SHEET_READY_PROBE =
  `${BROKEN_MODAL_CHECK}\n` +
  `if (document.querySelector('.cp-creation-screen')?.getClientRects().length) return 'choice';\n` +
  `if (document.querySelector('#cp-loading, .cp-loading')?.getClientRects().length) return 'loading';\n` +
  `const ooFrame=${OO_FRAME_EXPR};\n` +
  `const w=ooFrame?.contentWindow;\n` +
  `try { const ooErr=[...(w?.document?.querySelectorAll('.asc-window-modal, .modal-dlg, [role="dialog"], [role="alert"]')||[])].filter(e=>e.getClientRects().length).map(e=>e.innerText||'').join('\\n'); if (/connection is too slow|could not be loaded|error has occurred|unable to load/i.test(ooErr)) return 'broken'; } catch {}\n` +
  `const editor=w?.Asc?.editor || w?.editorCell || w?.editor;\n` +
  `const sheet=editor?.wb?.model?.getActiveWs();\n` +
  `if (sheet && typeof sheet.getRange2 === 'function') return 'ready';\n` +
  `return ooFrame ? 'loading' : 'no_frame';`;

export const DOC_EDITOR_PREAMBLE =
  `const w=${OO_FRAME_EXPR}?.contentWindow;\n` +
  `const editor=w?.Asc?.editor || w?.editor;\n` +
  `const doc=editor?.WordControl?.m_oLogicDocument;\n` +
  `if (!doc || typeof doc.EnterText !== 'function' || typeof doc.GetText !== 'function') throw Error('Document editor not ready');`;

export const DOC_READY_PROBE =
  `${BROKEN_MODAL_CHECK}\n` +
  `if (document.querySelector('.cp-creation-screen')?.getClientRects().length) return 'choice';\n` +
  `if (document.querySelector('#cp-loading, .cp-loading')?.getClientRects().length) return 'loading';\n` +
  `const ooFrame=${OO_FRAME_EXPR};\n` +
  `const w=ooFrame?.contentWindow;\n` +
  `try { const ooErr=[...(w?.document?.querySelectorAll('.asc-window-modal, .modal-dlg, [role="dialog"], [role="alert"]')||[])].filter(e=>e.getClientRects().length).map(e=>e.innerText||'').join('\\n'); if (/connection is too slow|could not be loaded|error has occurred|unable to load/i.test(ooErr)) return 'broken'; } catch {}\n` +
  `const editor=w?.Asc?.editor || w?.editor;\n` +
  `const doc=editor?.WordControl?.m_oLogicDocument;\n` +
  `if (editor?.isDocumentLoadComplete !== false && doc && typeof doc.EnterText === 'function' && typeof doc.GetText === 'function') return 'ready';\n` +
  `return ooFrame ? 'loading' : 'no_frame';`;

export const DISMISS_STORE_BANNER_JS =
  `try {\n` +
  `  const btn = [...document.querySelectorAll('button')].find(b => /DON'T STORE/i.test(b.innerText || ''));\n` +
  `  if (btn) btn.click();\n` +
  `} catch {}\n` +
  `return true;`;

const MAX_SHEET_ROWS = 1_048_576;
const MAX_SHEET_COLS = 16_384;
const MAX_RECTANGLE_CELLS = 10_000;

function tryParseUrl(rawUrl: string): URL | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

export function isCryptpadSheet(url: string): boolean {
  const u = tryParseUrl(url);
  if (!u) return false;
  return (
    u.protocol === 'https:' &&
    CRYPTPAD_HOSTS.has(u.hostname.toLowerCase()) &&
    u.pathname.replace(/\/+$/, '') === '/sheet'
  );
}

export function isCryptpadDoc(url: string): boolean {
  const u = tryParseUrl(url);
  if (!u) return false;
  return (
    u.protocol === 'https:' &&
    CRYPTPAD_HOSTS.has(u.hostname.toLowerCase()) &&
    u.pathname.replace(/\/+$/, '') === '/doc'
  );
}

export function isCryptpadEditor(url: string): boolean {
  return isCryptpadSheet(url) || isCryptpadDoc(url);
}

export function isCryptpadReadonly(url: string): boolean {
  if (typeof url !== 'string') return false;
  const u = tryParseUrl(url);
  if (u) {
    return u.hash.includes('/view/');
  }
  const hashIdx = url.indexOf('#');
  return hashIdx >= 0 && url.slice(hashIdx + 1).includes('/view/');
}

export interface ParsedA1Cell {
  col: number;
  row: number;
  colLetters: string;
}

const _A1_RE = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/;

/**
 * Parse a strict uppercase A1 cell coordinate (e.g. `'A1'`, `'AA10'`, `'XFD1048576'`)
 * into 1-based `{ col, row, colLetters }`.
 */
export function parseA1(cell: string): ParsedA1Cell {
  if (typeof cell !== 'string' || !cell.trim()) {
    throw new Error(`Expected A1 cell string like 'A1', got ${typeof cell}: ${JSON.stringify(cell)}`);
  }
  const match = _A1_RE.exec(cell);
  if (!match?.[1] || !match[2]) {
    throw new Error('Expected A1 cell and a rectangular range of 1–10000 cells');
  }
  const colLetters = match[1];
  const row = Number.parseInt(match[2], 10);
  let col = 0;
  for (let i = 0; i < colLetters.length; i++) {
    col = col * 26 + (colLetters.charCodeAt(i) - 64);
  }
  if (row > MAX_SHEET_ROWS || col > MAX_SHEET_COLS) {
    throw new Error('Range exceeds spreadsheet limits');
  }
  return { col, row, colLetters };
}

/**
 * Convert 1-based column number (`1` -> `'A'`, `27` -> `'AA'`, `16384` -> `'XFD'`) to spreadsheet column letters.
 */
export function colToLetters(col: number): string {
  if (!Number.isInteger(col) || col < 1 || col > MAX_SHEET_COLS) {
    throw new Error(`Column index out of spreadsheet bounds: ${col}`);
  }
  let n = col;
  let label = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    n = Math.trunc((n - 1) / 26);
    label = String.fromCharCode(65 + rem) + label;
  }
  return label;
}

/**
 * Build a 2D rectangular grid of A1 cell coordinates (`height` x `width`, 1..10,000 cells) starting at `start`.
 */
export function rectangleA1(start: string, height: number, width: number): string[][] {
  if (typeof start !== 'string' || !start.trim()) {
    throw new Error(`Expected A1 cell string like 'A1', got ${typeof start}: ${JSON.stringify(start)}`);
  }
  const match = _A1_RE.exec(start);
  if (
    !match?.[1] ||
    !match[2] ||
    !Number.isInteger(height) ||
    !Number.isInteger(width) ||
    height < 1 ||
    width < 1 ||
    height * width > MAX_RECTANGLE_CELLS
  ) {
    throw new Error('Expected A1 cell and a rectangular range of 1–10000 cells');
  }
  const { col, row } = parseA1(start);
  if (row + height - 1 > MAX_SHEET_ROWS || col + width - 1 > MAX_SHEET_COLS) {
    throw new Error('Range exceeds spreadsheet limits');
  }
  const columns: string[] = [];
  for (let offset = 0; offset < width; offset++) {
    columns.push(colToLetters(col + offset));
  }
  const grid: string[][] = [];
  for (let r = row; r < row + height; r++) {
    grid.push(columns.map((label) => `${label}${r}`));
  }
  return grid;
}

/**
 * Validate a non-empty rectangular 2D array of `rows` (1..10,000 cells) starting at A1 cell `start`,
 * returning the corresponding 2D A1 address grid.
 */
export function validateGrid(start: string, rows: readonly unknown[]): string[][] {
  if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(rows[0])) {
    throw new Error('Pass a rectangular list of rows');
  }
  const firstRow = rows[0] as readonly unknown[];
  const expected = firstRow.length;
  const bad: string[] = [];
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    if (!Array.isArray(row) || row.length !== expected) {
      const desc = Array.isArray(row) ? `len ${row.length}` : typeof row;
      bad.push(`row ${idx} (${desc})`);
    }
  }
  if (bad.length > 0) {
    const shown = bad.slice(0, 5).join(', ');
    const extra = bad.length > 5 ? ` (+${bad.length - 5} more)` : '';
    throw new Error(
      `Ragged grid: expected ${expected} columns (from row 0), mismatch at ${shown}${extra} (pad shorter rows with '' to match row 0)`,
    );
  }
  return rectangleA1(start, rows.length, expected);
}

const _EXCEL_EPOCH_UTC_MS = Date.UTC(1899, 11, 30, 0, 0, 0);
const _NUMBER_RE = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const _STRICT_FLOAT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const _CURRENCY_STRIP_RE = /^[$£€¥₹₩\s]+|[$£€¥₹₩\s]+$/g;

const _MONTH_NAMES: Readonly<Record<string, number>> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

function parseNumericCandidates(text: string): number[] {
  let s = text.trim();
  if (!s) return [];
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    negative = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith('+') || s.startsWith('-')) {
    if (s[0] === '-') negative = !negative;
    s = s.slice(1).trim();
  }
  s = s.replace(_CURRENCY_STRIP_RE, '');
  if (s.startsWith('+') || s.startsWith('-')) {
    if (s[0] === '-') negative = !negative;
    s = s.slice(1).trim();
  }
  const isPercent = s.endsWith('%');
  if (isPercent) {
    s = s.slice(0, -1).trim();
  }
  if (!_NUMBER_RE.test(s)) return [];
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  let val = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(val)) return [];
  if (negative) val = -val;
  return isPercent ? [val / 100.0, val] : [val];
}

function utcExcelSerial(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): number | null {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 100 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  const ms = Date.UTC(year, month - 1, day, 0, 0, 0);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  const days = Math.round((ms - _EXCEL_EPOCH_UTC_MS) / 86_400_000);
  const frac = (hour * 3600 + minute * 60 + second) / 86_400;
  return days + frac;
}

function parseDatetimeSerials(text: string): number[] {
  const s = text.trim().split(/\s+/).join(' ');
  if (!s) return [];
  const serials: number[] = [];

  const pushIfValid = (val: number | null): void => {
    if (val !== null && Number.isFinite(val)) serials.push(val);
  };

  // %Y-%m-%d [ %H:%M[:%S] ] or %Y/%m/%d
  const isoMatch = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (isoMatch && (isoMatch[2] === '-' || (isoMatch[2] === '/' && !isoMatch[5]))) {
    const yr = Number.parseInt(isoMatch[1]!, 10);
    const mo = Number.parseInt(isoMatch[3]!, 10);
    const dy = Number.parseInt(isoMatch[4]!, 10);
    const hr = isoMatch[5] ? Number.parseInt(isoMatch[5], 10) : 0;
    const mn = isoMatch[6] ? Number.parseInt(isoMatch[6], 10) : 0;
    const sc = isoMatch[7] ? Number.parseInt(isoMatch[7], 10) : 0;
    pushIfValid(utcExcelSerial(yr, mo, dy, hr, mn, sc));
  }

  // %m/%d/%Y, %d/%m/%Y, %m-%d-%Y
  const slashOrDash = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4})$/.exec(s);
  if (slashOrDash) {
    const a = Number.parseInt(slashOrDash[1]!, 10);
    const sep = slashOrDash[2]!;
    const b = Number.parseInt(slashOrDash[3]!, 10);
    const yr = Number.parseInt(slashOrDash[4]!, 10);
    // %m/%d/%Y or %m-%d-%Y
    pushIfValid(utcExcelSerial(yr, a, b));
    // %d/%m/%Y
    if (sep === '/') {
      pushIfValid(utcExcelSerial(yr, b, a));
    }
  }

  // %B %d, %Y | %b %d, %Y | %B %d %Y | %b %d %Y
  const monthFirst = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (monthFirst) {
    const mo = _MONTH_NAMES[monthFirst[1]!.toLowerCase()];
    if (mo !== undefined) {
      pushIfValid(utcExcelSerial(Number.parseInt(monthFirst[3]!, 10), mo, Number.parseInt(monthFirst[2]!, 10)));
    }
  }

  // %d %B %Y | %d %b %Y
  const dayFirst = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(s);
  if (dayFirst) {
    const mo = _MONTH_NAMES[dayFirst[2]!.toLowerCase()];
    if (mo !== undefined) {
      pushIfValid(utcExcelSerial(Number.parseInt(dayFirst[3]!, 10), mo, Number.parseInt(dayFirst[1]!, 10)));
    }
  }

  // _TIME_FORMATS: %H:%M, %H:%M:%S, %I:%M %p, %I:%M:%S %p
  const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([AaPp][Mm]))?$/.exec(s);
  if (timeMatch) {
    const rawHr = Number.parseInt(timeMatch[1]!, 10);
    const mn = Number.parseInt(timeMatch[2]!, 10);
    const sc = timeMatch[3] ? Number.parseInt(timeMatch[3], 10) : 0;
    const ampm = timeMatch[4]?.toUpperCase();
    if (mn >= 0 && mn <= 59 && sc >= 0 && sc <= 59) {
      if (ampm) {
        if (rawHr >= 1 && rawHr <= 12) {
          const hr24 = ampm === 'PM' ? (rawHr === 12 ? 12 : rawHr + 12) : rawHr === 12 ? 0 : rawHr;
          serials.push((hr24 * 3600 + mn * 60 + sc) / 86_400);
        }
      } else if (rawHr >= 0 && rawHr <= 23) {
        serials.push((rawHr * 3600 + mn * 60 + sc) / 86_400);
      }
    }
  }

  // _MONTH_DAY_FORMATS fallback: %B %d, %b %d, %d %B, %d %b, %m/%d
  if (serials.length === 0) {
    const yearNow = new Date().getFullYear();
    let mdMonth: number | undefined;
    let mdDay: number | undefined;

    const md1 = /^([A-Za-z]+)\s+(\d{1,2})$/.exec(s);
    const md2 = /^(\d{1,2})\s+([A-Za-z]+)$/.exec(s);
    const md3 = /^(\d{1,2})\/(\d{1,2})$/.exec(s);
    if (md1) {
      mdMonth = _MONTH_NAMES[md1[1]!.toLowerCase()];
      mdDay = Number.parseInt(md1[2]!, 10);
    } else if (md2) {
      mdMonth = _MONTH_NAMES[md2[2]!.toLowerCase()];
      mdDay = Number.parseInt(md2[1]!, 10);
    } else if (md3) {
      mdMonth = Number.parseInt(md3[1]!, 10);
      mdDay = Number.parseInt(md3[2]!, 10);
    }

    if (mdMonth !== undefined && mdDay !== undefined) {
      for (let yr = yearNow - 1; yr <= yearNow + 2; yr++) {
        pushIfValid(utcExcelSerial(yr, mdMonth, mdDay));
      }
    }
  }

  return serials;
}

function isClose(a: number, b: number, relTol = 1e-9, absTol = 1e-9): boolean {
  return Math.abs(a - b) <= Math.max(relTol * Math.max(Math.abs(a), Math.abs(b)), absTol);
}

/**
 * Compare written cell string vs OnlyOffice `getValue()` readback, tolerating canonical spreadsheet formatting
 * (leading `'`, booleans, non-`#` formulas, currency/thousands/parenthesized negatives/percentages `relTol=1e-9`,
 * and Excel 1899-12-30 serial dates/times `abs <= 1e-4`).
 */
export function cellMatches(expected: string, actual: string): boolean {
  if (actual === expected || actual.trim() === expected.trim()) {
    return true;
  }
  const exp = expected.trim();
  const act = actual.trim();
  if (!exp || !act) {
    return exp === act;
  }
  if (exp.startsWith("'") && act === exp.slice(1).trim()) {
    return true;
  }
  const expLower = exp.toLowerCase();
  if ((expLower === 'true' || expLower === 'false') && act.toLowerCase() === expLower) {
    return true;
  }
  if (exp.startsWith('=')) {
    return !act.startsWith('#');
  }

  const actNoCommas = act.replace(/,/g, '');
  if (_STRICT_FLOAT_RE.test(actNoCommas)) {
    const actNum = Number(actNoCommas);
    if (Number.isFinite(actNum)) {
      for (const cand of parseNumericCandidates(exp)) {
        if (isClose(actNum, cand, 1e-9, 1e-9)) {
          return true;
        }
      }
      for (const serial of parseDatetimeSerials(exp)) {
        if (Math.abs(actNum - serial) <= 1e-4) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Split document lines into bounded chunks (default 2,600 chars) so OnlyOffice `EnterText` stays fast and responsive.
 */
export function chunkDocLines(lines: readonly string[], maxChunkChars = 2600): string[][] {
  const chunks: string[][] = [];
  let cur: string[] = [];
  let curLen = 0;
  for (const ln of lines) {
    const addLen = ln.length + 2;
    if (cur.length > 0 && curLen + addLen > maxChunkChars) {
      chunks.push(cur);
      cur = [];
      curLen = 0;
    }
    cur.push(ln);
    curLen += addLen;
  }
  if (cur.length > 0) {
    chunks.push(cur);
  }
  return chunks;
}
