/**
 * Pure TypeScript ports of budget pacing clocks/notes, stand-in delivery guards,
 * `finish_from_js` JSON.stringify unquoting, complex-task pre-delivery self-check,
 * and system prompt blocks.
 * Zero `node:*` imports.
 */

export const WALL_LATE_RATIO = 0.85;
export const WALL_CUTOFF_RATIO = 0.90;

export const SELF_CHECK_MIN_REQUIREMENTS = 4;
export const SELF_CHECK_MIN_STEPS_REMAINING = 3;
export const SELF_CHECK_MIN_WALL_TO_CUTOFF_S = 120.0;

function pyRoundPositive(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (Math.abs(diff - 0.5) < 1e-12) {
    return floor % 2 === 0 ? floor : floor + 1;
  }
  return Math.round(value);
}

export type BudgetNoteKey =
  | 'half'
  | 'half_pacing'
  | 'late'
  | 'final_warning'
  | 'wall_late'
  | 'wall_focus';

export interface ComputeBudgetNoteParams {
  steps: number;
  maxSteps: number;
  elapsedSeconds: number;
  timeoutSeconds: number;
  fired: Iterable<string>;
  hasPartial?: boolean | undefined;
  savedSections?: Iterable<number> | undefined;
  totalRequirements?: number | undefined;
}

export interface BudgetNoteResult {
  key: BudgetNoteKey;
  note: string;
}

function formatRequirementStatusSuffix(
  savedSet: ReadonlySet<number>,
  totalRequirements: number | undefined,
): string {
  if (totalRequirements === undefined || !Number.isFinite(totalRequirements) || totalRequirements < 1) {
    return '';
  }
  const count = Math.trunc(totalRequirements);
  const saved: string[] = [];
  const missing: string[] = [];
  for (let k = 1; k <= count; k++) {
    if (savedSet.has(k)) {
      saved.push(`R${k}`);
    } else {
      missing.push(`R${k}`);
    }
  }
  return ` Saved: ${saved.join(', ') || 'none'}. Missing: ${missing.join(', ') || 'none'}.`;
}

function attachRequirementStatus(
  note: string,
  savedSet: ReadonlySet<number>,
  totalRequirements: number | undefined,
): string {
  const status = formatRequirementStatusSuffix(savedSet, totalRequirements);
  return status && note.endsWith(']') ? `${note.slice(0, -1)}${status}]` : note;
}

/**
 * Compute at-most-once budget pacing note (`half` / `half_pacing`, `late`, `wall_late` vs `wall_focus`)
 * with optional `Saved: R1... Missing: Rk...` requirement coverage summary.
 */
export function computeBudgetNote(params: ComputeBudgetNoteParams): BudgetNoteResult | null {
  const steps = Math.trunc(params.steps);
  const maxSteps = Math.trunc(params.maxSteps);
  const { elapsedSeconds, timeoutSeconds } = params;

  if (maxSteps < 12 || steps < 4) {
    return null;
  }

  const done = new Set<string>(params.fired);
  const savedSet = new Set<number>();
  if (params.savedSections) {
    for (const sec of params.savedSections) {
      if (typeof sec === 'number' && Number.isInteger(sec) && sec >= 1) {
        savedSet.add(sec);
      }
    }
  }

  const hasPartial = Boolean(params.hasPartial);
  const hasSavedProgress = hasPartial || savedSet.size > 0;
  const used = steps / maxSteps;
  const wallLate =
    Number.isFinite(timeoutSeconds) &&
    Number.isFinite(elapsedSeconds) &&
    timeoutSeconds >= 300.0 &&
    steps >= 10 &&
    elapsedSeconds >= WALL_LATE_RATIO * timeoutSeconds &&
    elapsedSeconds <= Math.max(timeoutSeconds * 4.0, 86_400.0);

  if (used >= 0.9 && !done.has('final_warning')) {
    const raw =
      `[Budget: ${steps} of ${maxSteps} turns used (90%+ budget). Stop exploratory browsing immediately. ` +
      'Assemble verified findings, confirm any required files or open browser evidence tabs are in place, and ' +
      'deliver now by invoking the finish_from_js or finish tool.]';
    return {
      key: 'final_warning',
      note: attachRequirementStatus(raw, savedSet, params.totalRequirements),
    };
  }

  if (used >= 0.75 && !done.has('late') && !done.has('final_warning')) {
    const raw =
      `[Budget: ${steps} of ${maxSteps} turns used. Build the deliverable from what ` +
      'is verified now and deliver it as soon as it covers the request. If part of the request cannot be finished in ' +
      'the remaining budget, save what you have, deliver it, and state what is missing. A saved partial result is ' +
      'worth more than an unfinished search.]';
    return {
      key: 'late',
      note: attachRequirementStatus(raw, savedSet, params.totalRequirements),
    };
  }

  if (
    wallLate &&
    !done.has('final_warning') &&
    !done.has('late') &&
    !done.has('wall_late') &&
    !done.has('wall_focus')
  ) {
    const elapsedMin = Math.max(1, pyRoundPositive(elapsedSeconds / 60.0));
    const timeoutMin = Math.max(1, pyRoundPositive(timeoutSeconds / 60.0));
    const cutoffMin = Math.max(1, pyRoundPositive((timeoutSeconds * WALL_CUTOFF_RATIO) / 60.0));
    if (hasSavedProgress) {
      const raw =
        `[Budget: ${steps} of ${maxSteps} turns used (${elapsedMin} of ${timeoutMin} min elapsed; execution stops around ` +
        `${cutoffMin} min). You have saved progress—start assembling and verifying your final deliverable from what is ` +
        `confirmed so you finish cleanly before ${cutoffMin} min.]`;
      return {
        key: 'wall_late',
        note: attachRequirementStatus(raw, savedSet, params.totalRequirements),
      };
    }
    const raw =
      `[Budget: ${steps} of ${maxSteps} turns used (${elapsedMin} of ${timeoutMin} min elapsed; execution stops around ` +
      `${cutoffMin} min). No verified result is saved yet—focus remaining minutes on the highest-leverage lead to find ` +
      `and verify the answer before ${cutoffMin} min.]`;
    return {
      key: 'wall_focus',
      note: attachRequirementStatus(raw, savedSet, params.totalRequirements),
    };
  }

  const halfAlreadyFired =
    done.has('half') ||
    done.has('half_pacing') ||
    done.has('late') ||
    done.has('final_warning') ||
    done.has('wall_late') ||
    done.has('wall_focus');

  if (used >= 0.5 && !halfAlreadyFired) {
    if (hasPartial) {
      if (maxSteps < 60) {
        return null;
      }
      const raw =
        `[Budget: ${steps} of ${maxSteps} turns used. Partial progress is saved—review remaining requirements, ` +
        'avoid repeating searches on already-confirmed items, and move toward verifying and assembling the final ' +
        'deliverable.]';
      return {
        key: 'half_pacing',
        note: attachRequirementStatus(raw, savedSet, params.totalRequirements),
      };
    }
    const raw =
      `[Budget: ${steps} of ${maxSteps} turns used, and no partial result is saved. ` +
      'If the request is already met, verify it once and deliver it now with finish_from_js or finish. If you have ' +
      'useful evidence, put the first real rows or section in the requested destination now, read it back, and save ' +
      'the cumulative findings with await checkpoint(path, value, {partial: true}). If you have no findings yet, move to ' +
      'another independent requirement.]';
    return {
      key: 'half',
      note: attachRequirementStatus(raw, savedSet, params.totalRequirements),
    };
  }

  return null;
}

export const STANDIN_WORDS: ReadonlySet<string> = new Set([
  'placeholder',
  'draft',
  'todo',
  'tbd',
  'answer',
  'result',
  'final',
  'ok',
  'done',
  'x',
  'test',
  'null',
  'none',
  'n/a',
  'no_report',
]);

const _STANDIN_JSON_KEYS: ReadonlySet<string> = new Set(['error', 'x']);

/**
 * Return `true` when delivered text is an obvious stand-in/placeholder rather than a real answer.
 */
export function isStandinDelivery(text: string): boolean {
  const token = text
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim()
    .toLowerCase();
  if (STANDIN_WORDS.has(token)) {
    return true;
  }
  if (text.toLowerCase().includes('placeholder') && text.length < 200) {
    return true;
  }
  if (text.length <= 160) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const keys = Object.keys(parsed);
        if (keys.length > 0 && keys.every((k) => _STANDIN_JSON_KEYS.has(k))) {
          return true;
        }
      }
    } catch {
      // Not JSON; fall through.
    }
  }
  return false;
}

const _JSON_STRINGIFY_EXPR_RE = /\bJSON\s*\.\s*stringify\s*\(/;

/**
 * Unwrap accidental double-quoting when `finish_from_js({ expression: 'JSON.stringify(draft)' })`
 * is called on a variable `draft` that was already a string (yielding `"\"Hello\\nWorld\""`),
 * while preserving serialized JSON objects/arrays (`'{"a":1}'`, `'[1,2]'`) and intentionally quoted non-stringify strings.
 */
export function unquoteStringResult<T = unknown>(value: T, expression?: string): T | string {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  if (trimmed.length < 2 || !trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return value;
  }
  if (expression !== undefined && !_JSON_STRINGIFY_EXPR_RE.test(expression)) {
    return value;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'string') {
      return parsed;
    }
  } catch {
    // Malformed JSON string literal; leave untouched.
  }
  return value;
}

export interface SelfCheckLiveTab {
  id: string;
  title: string;
  url: string;
  isErrorOrBlank?: boolean | undefined;
}

export interface SelfCheckWorkspaceFile {
  path: string;
  sizeBytes: number;
}

export interface SelfCheckLiveEvidence {
  openTabs?: readonly SelfCheckLiveTab[] | undefined;
  httpOnlyCitedUrls?: readonly string[] | undefined;
  workspaceFiles?: readonly SelfCheckWorkspaceFile[] | undefined;
  expectsOpenTabsOrLiveApp?: boolean | undefined;
}

export interface ShouldTriggerSelfCheckParams {
  enabled?: boolean | undefined;
  alreadyFired?: boolean | undefined;
  checkedDelivery?: boolean | undefined;
  finalizing?: boolean | undefined;
  steps: number;
  maxSteps: number;
  totalRequirements: number;
  elapsedSeconds?: number | undefined;
  timeoutSeconds?: number | undefined;
  wallRemainingToCutoffSeconds?: number | null | undefined;
  firedBudgetNotes?: Iterable<string> | undefined;
  missingIds?: readonly (number | string)[] | undefined;
  hasAllSectionsSaved?: boolean | undefined;
  liveEvidence?: SelfCheckLiveEvidence | undefined;
}

export function hasSelfCheckStateAnomaly(params: {
  missingIds?: readonly (number | string)[] | undefined;
  liveEvidence?: SelfCheckLiveEvidence | undefined;
}): boolean {
  if ((params.missingIds?.length ?? 0) > 0) return true;
  const ev = params.liveEvidence;
  if (!ev) return false;
  const tabs = ev.openTabs ?? [];
  const hasBrokenNonBlankTab = tabs.some(
    (t) => Boolean(t.isErrorOrBlank) && t.url !== 'about:blank' && !t.url.startsWith('chrome://newtab'),
  );
  if (hasBrokenNonBlankTab) return true;
  if (ev.expectsOpenTabsOrLiveApp) {
    const validHttpTabs = tabs.filter(
      (t) => !t.isErrorOrBlank && /^https?:\/\//i.test(t.url),
    );
    if (validHttpTabs.length === 0) return true;
    if ((ev.httpOnlyCitedUrls?.length ?? 0) > 0) return true;
  }
  return false;
}

/**
 * Determine whether the one-time pre-delivery self-check should fire.
 * - Skips redundant round-trips on clean 4-requirement tasks where all 4 research-answers sections are already saved and zero live anomalies exist;
 * - Still fires once if `< 4` requirements explicitly requested open tabs / live web app deliverables and live tab anomalies are detected.
 */
export function shouldTriggerSelfCheck(params: ShouldTriggerSelfCheckParams): boolean {
  if (params.enabled === false) return false;
  if (params.alreadyFired) return false;
  if (params.checkedDelivery) return false;
  if (params.finalizing) return false;
  if (params.steps > params.maxSteps - SELF_CHECK_MIN_STEPS_REMAINING) return false;

  if (
    params.wallRemainingToCutoffSeconds !== undefined &&
    params.wallRemainingToCutoffSeconds !== null
  ) {
    if (params.wallRemainingToCutoffSeconds < SELF_CHECK_MIN_WALL_TO_CUTOFF_S) return false;
  } else if (
    params.timeoutSeconds !== undefined &&
    params.timeoutSeconds >= 300 &&
    params.elapsedSeconds !== undefined &&
    params.elapsedSeconds >= 0 &&
    params.elapsedSeconds <= Math.max(params.timeoutSeconds * 4.0, 86_400.0)
  ) {
    const remaining = params.timeoutSeconds * WALL_CUTOFF_RATIO - params.elapsedSeconds;
    if (remaining < SELF_CHECK_MIN_WALL_TO_CUTOFF_S) return false;
  }

  if (params.firedBudgetNotes) {
    const notes = new Set<string>(params.firedBudgetNotes);
    if (notes.has('final_warning') || notes.has('late') || notes.has('wall_late')) {
      return false;
    }
  }

  const hasAnomaly = hasSelfCheckStateAnomaly(params);

  if (params.totalRequirements < SELF_CHECK_MIN_REQUIREMENTS) {
    return Boolean(params.liveEvidence?.expectsOpenTabsOrLiveApp && hasAnomaly);
  }

  if (
    params.totalRequirements === SELF_CHECK_MIN_REQUIREMENTS &&
    params.hasAllSectionsSaved === true &&
    !hasAnomaly
  ) {
    return false;
  }

  return true;
}

export interface BuildSelfCheckPromptJsParams {
  totalRequirements: number;
  missingIds?: readonly (number | string)[] | undefined;
  liveEvidence?: SelfCheckLiveEvidence | undefined;
}

function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.trunc(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Build the JS-native one-time pre-delivery self-check prompt, enriched with an objective
 * live browser tab, HTTP-only cited URL, and workspace deliverable snapshot when available.
 */
export function buildSelfCheckPromptJs(params: BuildSelfCheckPromptJsParams): string {
  const n = Math.max(1, Math.trunc(params.totalRequirements));
  let missingHint = '';
  const missingIds = params.missingIds ?? [];
  if (missingIds.length > 0) {
    const tags = missingIds
      .slice(0, 8)
      .map((id) => {
        const s = String(id).trim();
        return /^R\d+$/i.test(s) ? s.toUpperCase() : `R${s}`;
      })
      .join(', ');
    const suffix = missingIds.length > 8 ? ` (+${missingIds.length - 8} more)` : '';
    missingHint = ` (note: saved research-answers/ is missing ${tags}${suffix})`;
  }

  const snapshotLines: string[] = [];
  const ev = params.liveEvidence;
  if (ev) {
    if (ev.openTabs) {
      if (ev.openTabs.length === 0) {
        snapshotLines.push(
          '- Live Chrome tabs (0): NO browser tabs are currently open' +
            (ev.expectsOpenTabsOrLiveApp
              ? ' — WARNING: task appears to expect open pages/app state in Chrome; open and verify them before finishing!'
              : '.'),
        );
      } else {
        const rendered = ev.openTabs
          .slice(0, 12)
          .map((t) => {
            const flag = t.isErrorOrBlank ? ' [BLANK/ERROR]' : '';
            const shortTitle = (t.title || '(untitled)').replace(/\s+/g, ' ').trim().slice(0, 48);
            const shortUrl = (t.url || '').slice(0, 96);
            return `[${t.id.slice(0, 8)}]${flag} "${shortTitle}" (${shortUrl})`;
          })
          .join(' ; ');
        const more = ev.openTabs.length > 12 ? ` (+${ev.openTabs.length - 12} more)` : '';
        snapshotLines.push(`- Live Chrome tabs (${ev.openTabs.length}): ${rendered}${more}`);
      }
    }
    if (ev.httpOnlyCitedUrls && ev.httpOnlyCitedUrls.length > 0) {
      const sample = ev.httpOnlyCitedUrls.slice(0, 6).join(', ');
      const more =
        ev.httpOnlyCitedUrls.length > 6 ? ` (+${ev.httpOnlyCitedUrls.length - 6} more)` : '';
      snapshotLines.push(
        `- Cited URLs never opened in Chrome (${ev.httpOnlyCitedUrls.length}, HTTP/search-only): ${sample}${more} — if the task requires live browser verification or keeping finalist pages open in tabs, open and visibly render them in Chrome now.`,
      );
    }
    if (ev.workspaceFiles) {
      const filesSummary =
        ev.workspaceFiles.length > 0
          ? ev.workspaceFiles
              .slice(0, 10)
              .map((f) => `${f.path} (${formatCompactBytes(f.sizeBytes)})`)
              .join(', ') +
            (ev.workspaceFiles.length > 10 ? ` (+${ev.workspaceFiles.length - 10} more)` : '')
          : '(none)';
      snapshotLines.push(`- Workspace deliverable files: ${filesSummary}`);
    }
  }

  const snapshotBlock =
    snapshotLines.length > 0 ? `\nLive environment audit right now:\n${snapshotLines.join('\n')}\n` : '\n';

  return (
    `Pre-delivery self-check (one-time verification${params.totalRequirements >= 2 ? ` for this ${n}-part task` : ''}; do not repeat unnecessary browsing):` +
    snapshotBlock +
    `1. Requirements coverage: verify all ${n} requirements${n >= 2 ? ` (R1..R${n})` : ''} are addressed${missingHint}.\n` +
    '2. Calculations & constraints: verify key totals, averages, rankings, units, dates, regions, categories, and required counts against observed evidence.\n' +
    '3. Deliverables & open tabs: confirm any requested files, online spreadsheets/documents (e.g. CryptPad tab vs local file), and required open browser evidence tabs are non-empty, visibly rendered on the live page (not blank/error/HTTP-only), and formatted as requested.\n' +
    '4. Evidence grounding: confirm every reported fact, number, and URL came from observed pages/files; explicitly report any requirement that could not be verified.\n' +
    'If anything needs fixing, fix it in one compound JavaScript cell now; otherwise deliver immediately by invoking the finish_from_js or finish tool.'
  );
}

export const FAST_WAIT_PROMPT_JS =
  'Waits: page.goto() and wait_for_load() already wait for DOM readiness/stability — do not add fixed sleeps after navigation. ' +
  'After clicks or SPA updates, use await page.waitFor(fn, arg, {timeoutMs: 10000}) or await wait_for_element(selector) instead of multi-second setTimeout/sleep delays.';

export const BATCH_READ_PROMPT_JS =
  'Structured & batch reading (preloaded — do NOT import): ' +
  'On the active tab, await page.read({terms, maxChars: 6000}) (alias read_page) extracts clean visible Markdown preserving links, tables, headings, and keyword windows. ' +
  'For 2-12 static public URLs (no JS/cookies needed), use await http_get_batch(urls, {terms, maxChars: 5000}) -> [{ok, url, text, path, needs_browser?, matches?}]; escalate r.needs_browser to Chrome. ' +
  'For 2-6 JS-rendered pages or open evidence tabs, use await read_pages(urls, {terms, maxChars: 5000}) -> [{ok, tab, url, title, text, path}]. ' +
  'IMPORTANT: http_get / http_get_batch do NOT open Chrome tabs — when the task asks to keep/leave finalist or evidence pages open in tabs, open them via read_pages or tabs.open and verify with await tabs.list() that they visibly rendered before finishing.';

export const ACTION_RECEIPTS_PROMPT_JS =
  'Action receipts: compact status lines ([Current tab], [Data receipt], [Page text], [Navigation failed]) are appended automatically when state changes; rely on them instead of spending an extra peek-only turn.';

export const READINESS_PROBE_JS = String.raw`(() => {
  const w = window;
  const doc = document;
  const now = performance.now();
  const href = String(location.href || '');
  const ready = String(doc.readyState || '');
  const watch = (win, mark) => {
    const d = win.document;
    if (!d || d.__lexWaitWatched) return;
    d.__lexWaitWatched = true;
    if (mark) { w.__lexWaitLast = performance.now(); w.__lexWaitN++; }
    const styled = new WeakMap();
    new MutationObserver((records) => {
      const t = performance.now();
      let real = false;
      for (const r of records) {
        if (r.attributeName && r.oldValue === r.target.getAttributeNS(r.attributeNamespace, r.attributeName)) continue;
        if (r.attributeName !== 'style') real = true;
        else if (t - (styled.get(r.target) ?? -1e9) > 200) real = true;
        if (r.attributeName === 'style') styled.set(r.target, t);
      }
      if (real) { w.__lexWaitLast = t; w.__lexWaitN++; }
    }).observe(d, {subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true});
  };
  const first = !w.__lexWaitObs;
  if (first) {
    w.__lexWaitObs = true;
    w.__lexWaitLast = now;
    w.__lexWaitN = 0;
    watch(w, false);
  }
  try {
    for (let i = 0; i < w.frames.length; i++) {
      let f;
      try { f = w.frames[i]; if (f && f.document) watch(f, !first); } catch {}
    }
  } catch {}
  const body = doc.body;
  const textLen = body ? (body.textContent || '').replace(/\s+/g, ' ').trim().length : 0;
  const hasVisual = body
    ? !!body.querySelector('iframe,canvas,embed,object,svg,table,input,textarea,form,video,main,article')
    : false;
  return {
    href,
    ready,
    idle_ms: Math.max(0, now - (w.__lexWaitLast || now)),
    mutations: w.__lexWaitN || 0,
    text_len: textLen,
    has_visual: hasVisual,
  };
})()`;

export const LIVE_DOM_JS = String.raw`(() => {
  const nav = performance.getEntriesByType('navigation')[0];
  const body = document.body;
  const innerText = body?.innerText || '';
  const base = {
    url: location.href,
    title: document.title || '',
    status: nav?.responseStatus || null,
  };
  if (!body) {
    return Object.assign(base, {html: '', capped: false, fallback_text: ''});
  }

  const SKIP = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEMPLATE', 'IFRAME',
    'OBJECT', 'EMBED', 'CANVAS', 'AUDIO', 'VIDEO', 'LINK', 'META', 'IMG', 'PICTURE', 'SOURCE',
  ]);
  const TABLE_INNER = new Set(['THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION', 'COLGROUP', 'COL']);
  const KEEP_ROLES = new Set(['navigation', 'banner', 'contentinfo']);
  const VOID = new Set(['BR', 'HR']);
  const MAX_HTML = 1200000;

  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escAttr = (s) => esc(s).replace(/"/g, '&quot;');

  const isVisible = (el, tag) => {
    if (el.hidden) return false;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
    try {
      if (TABLE_INNER.has(tag)) {
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden';
      }
      if (typeof el.checkVisibility === 'function') {
        return el.checkVisibility({checkOpacity: true, checkVisibilityCSS: true});
      }
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
    } catch {
      return true;
    }
  };

  const out = [];
  let total = 0;
  let capped = false;
  const push = (s) => {
    if (!s) return;
    out.push(s);
    total += s.length;
    if (total >= MAX_HTML) capped = true;
  };

  const walk = (node) => {
    if (capped || !node) return;
    const nt = node.nodeType;
    if (nt === 3) {
      const t = node.nodeValue;
      if (t && t.trim()) push(esc(t));
      else if (t) push(' ');
      return;
    }
    if (nt !== 1) return;
    const tag = node.tagName;
    if (!tag || SKIP.has(tag)) return;
    if (node !== body && !isVisible(node, tag)) return;
    const lower = tag.toLowerCase();
    if (VOID.has(tag)) {
      push('<' + lower + '>');
      return;
    }
    let attrs = '';
    if (tag === 'A') {
      const href = typeof node.href === 'string' ? node.href.trim() : '';
      if (href && (href.startsWith('http://') || href.startsWith('https://'))) {
        attrs += ' href="' + escAttr(href) + '"';
      }
    }
    const role = ((node.getAttribute && node.getAttribute('role')) || '').trim().toLowerCase();
    if (KEEP_ROLES.has(role)) {
      attrs += ' role="' + role + '"';
    }
    if (tag === 'TD' || tag === 'TH') {
      const cs = node.getAttribute('colspan');
      if (cs && /^\d+$/.test(cs)) attrs += ' colspan="' + cs + '"';
    }
    push('<' + lower + attrs + '>');
    if (node.shadowRoot) {
      for (let sc = node.shadowRoot.firstChild; sc; sc = sc.nextSibling) {
        if (capped) break;
        walk(sc);
      }
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (capped) break;
      walk(child);
    }
    out.push('</' + lower + '>');
    total += lower.length + 3;
  };

  walk(body);
  const html = out.join('');
  return Object.assign(base, {
    html,
    capped,
    fallback_text: html.length < 300 ? innerText : '',
  });
})()`;

export interface ResearchSection {
  answer: string;
  source: string;
  evidence: string;
}

/**
 * Check whether `val` is a structured research section object `{ answer: string, source: string, evidence: string }`.
 */
export function isResearchSection(val: unknown): val is ResearchSection {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const rec = val as Record<string, unknown>;
  return (
    typeof rec.answer === 'string' &&
    typeof rec.source === 'string' &&
    typeof rec.evidence === 'string'
  );
}

/**
 * Check whether `val` is a research section object whose `answer`, `source`, and `evidence` are all non-empty strings.
 */
export function isPopulatedResearchSection(val: unknown): val is ResearchSection {
  return (
    isResearchSection(val) &&
    val.answer.trim().length > 0 &&
    val.source.trim().length > 0 &&
    val.evidence.trim().length > 0
  );
}
