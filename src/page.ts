import type { Protocol } from 'devtools-protocol';
import { setTimeout as delay } from 'node:timers/promises';
import { READINESS_PROBE_JS } from './core/index.js';
import { CDP } from './cdp.js';
import { positiveInteger } from './protocol.js';

export type AXNode = {
  id: number;
  ref: string;
  role: string;
  name: string;
  value?: string;
  /** Present only when Chrome reports this state; absence does not mean false. */
  checked?: boolean | 'mixed';
  pressed?: boolean | 'mixed';
  selected?: boolean;
  expanded?: boolean;
  disabled?: boolean;
};

export interface PageApprovalRequest {
  layer?: 'semantic' | 'cdp' | 'network' | undefined;
  kind: string;
  role?: string | undefined;
  label?: string | undefined;
  detail?: string | undefined;
  url?: string | undefined;
}

export interface PageActionObserver {
  runAction<T>(
    kind: string,
    meta: Record<string, unknown>,
    work: () => Promise<T>,
    page?: Page,
  ): Promise<T>;
  runRead<T>(
    kind: string,
    meta: Record<string, unknown>,
    work: () => Promise<T>,
    page?: Page,
  ): Promise<T>;
  guardOnly<T>(work: () => Promise<T>): Promise<T>;
}

export interface WaitLogEntry {
  reason: string;
  seconds: number;
  timeout: number;
  ready_state: string;
  url: string;
}

export interface PageHooks {
  approvalHook?: ((action: PageApprovalRequest, page: Page) => Promise<void>) | undefined;
  actionObserver?: PageActionObserver | undefined;
  onWaitLog?: ((entry: WaitLogEntry) => void) | undefined;
  networkTracker?: PageNetworkTracker | undefined;
  onFullBodyEvaluate?:
    | ((page: Page, data: { text: string | null; url: string }) => void)
    | undefined;
  onScreenshot?: ((buffer: Buffer, page: Page) => Promise<void> | void) | undefined;
  readPage?: ((page: Page, opts?: unknown) => Promise<unknown>) | undefined;
}

const contextLost =
  /Execution context was destroyed|Cannot find context|Cannot find default execution context|Inspected target navigated|Target closed|No frame/;
const nodeGone =
  /Could not find node with given id|No node with given id found|Backend node id .* not found/i;
const fullBodyExpr =
  /^\s*(?:(?:\(\s*\)\s*=>\s*)|(?:function\s*\(\s*\)\s*\{\s*))?(?:return[ \t]+)?document\s*\.\s*body(?:\?\.)?\s*\.?\s*innerText\s*;?\s*\}?\s*$/;

const CRITICAL_RESOURCE_TYPES = new Set(['Document', 'Script', 'XHR', 'Fetch']);
const IGNORED_RESOURCE_TYPES = new Set([
  'Image',
  'Font',
  'Media',
  'Stylesheet',
  'Ping',
  'Beacon',
  'WebSocket',
  'EventSource',
  'Manifest',
  'Other',
]);
const TRACKER_URL_RE =
  /(?:analytics|doubleclick\.net|googletagmanager|googlesyndication|facebook\.net|connect\.facebook|clarity\.ms|hotjar\.com|segment\.com|mixpanel\.com|newrelic\.com|nr-data\.net|sentry\.io|adobedtm\.com|omtrdc\.net|\/beacon|\/telemetry|\/pixel|\/tracker\/)/i;

const POLL_INTERVAL_MS = 250;
const STABLE_QUIET_MS = 800;
const FRESH_CRITICAL_MAX_AGE_MS = 2500;
const SETTLED_FALLBACK_S = 4.0;
const INTERACTIVE_CAP_S = 6.0;

/** Tracks fresh critical in-flight requests per CDP session for adaptive waitForLoad(). */
export class PageNetworkTracker {
  private readonly inflight = new Map<
    string,
    Map<string, { startedMs: number; type: string; frameId?: string | undefined }>
  >();
  private readonly remoteFrames = new Map<string, Set<string>>();

  observeEvent(method: string, raw: unknown, sessionId?: string): void {
    const params = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (method === 'Target.detachedFromTarget') {
      const gone = typeof params.sessionId === 'string' ? params.sessionId : undefined;
      if (gone) {
        this.inflight.delete(gone);
        this.remoteFrames.delete(gone);
      }
      return;
    }
    if (!sessionId) return;
    if (method === 'Page.frameDetached' && params.reason === 'swap') {
      const fid = typeof params.frameId === 'string' ? params.frameId : undefined;
      if (fid) {
        let frames = this.remoteFrames.get(sessionId);
        if (!frames) {
          frames = new Set();
          this.remoteFrames.set(sessionId, frames);
        }
        frames.add(fid);
        const cur = this.inflight.get(sessionId);
        if (cur) {
          for (const [rid, entry] of [...cur.entries()]) {
            if (entry.frameId === fid) cur.delete(rid);
          }
        }
      }
    } else if (method === 'Page.frameAttached') {
      const fid = typeof params.frameId === 'string' ? params.frameId : undefined;
      if (fid) this.remoteFrames.get(sessionId)?.delete(fid);
    } else if (method === 'Page.frameStoppedLoading') {
      const fid = typeof params.frameId === 'string' ? params.frameId : undefined;
      const cur = this.inflight.get(sessionId);
      if (fid && cur) {
        for (const [rid, entry] of [...cur.entries()]) {
          if (entry.type === 'Document' && entry.frameId === fid) cur.delete(rid);
        }
      }
    } else if (method === 'Network.requestWillBeSent') {
      const reqId = typeof params.requestId === 'string' ? params.requestId : '';
      if (!reqId || params.loaderId === '') return;
      const fid = typeof params.frameId === 'string' ? params.frameId : undefined;
      if (fid && this.remoteFrames.get(sessionId)?.has(fid)) return;
      const rtype = typeof params.type === 'string' ? params.type : '';
      if (IGNORED_RESOURCE_TYPES.has(rtype)) return;
      if (rtype && !CRITICAL_RESOURCE_TYPES.has(rtype)) return;
      const reqObj =
        params.request && typeof params.request === 'object'
          ? (params.request as Record<string, unknown>)
          : {};
      const url = typeof reqObj.url === 'string' ? reqObj.url : '';
      if (url.startsWith('data:') || TRACKER_URL_RE.test(url)) return;
      let cur = this.inflight.get(sessionId);
      if (!cur) {
        cur = new Map();
        this.inflight.set(sessionId, cur);
      }
      cur.set(reqId, { startedMs: performance.now(), type: rtype || 'Unknown', frameId: fid });
    } else if (
      method === 'Network.loadingFinished' ||
      method === 'Network.loadingFailed' ||
      method === 'Network.requestServedFromCache'
    ) {
      const reqId = typeof params.requestId === 'string' ? params.requestId : '';
      if (reqId) this.inflight.get(sessionId)?.delete(reqId);
    }
  }

  freshCriticalCount(sessionId?: string, maxAgeMs = FRESH_CRITICAL_MAX_AGE_MS): number {
    if (!sessionId) return 0;
    const cur = this.inflight.get(sessionId);
    if (!cur || cur.size === 0) return 0;
    const now = performance.now();
    let count = 0;
    for (const [rid, entry] of [...cur.entries()]) {
      const age = now - entry.startedMs;
      if (age > 15_000) {
        cur.delete(rid);
      } else if (age >= 0 && age < maxAgeMs) {
        count += 1;
      }
    }
    return count;
  }
}

function controlState(node: Protocol.Accessibility.AXNode) {
  const state: Pick<AXNode, 'checked' | 'pressed' | 'selected' | 'expanded' | 'disabled'> = {};
  for (const { name, value } of node.properties ?? []) {
    const observed = value.value;
    if (name === 'checked' || name === 'pressed') {
      if (observed === 'mixed') state[name] = 'mixed';
      else if (observed === true || observed === 'true') state[name] = true;
      else if (observed === false || observed === 'false') state[name] = false;
    } else if (
      (name === 'selected' || name === 'expanded' || name === 'disabled') &&
      typeof observed === 'boolean'
    ) {
      state[name] = observed;
    }
  }
  return state;
}

export function parseBackendNodeId(idOrRef: number | string): number {
  if (typeof idOrRef === 'number') {
    if (!Number.isSafeInteger(idOrRef) || idOrRef <= 0) {
      throw new Error(`Invalid element ref: ${String(idOrRef)}. Expected positive backendNodeId.`);
    }
    return idOrRef;
  }
  if (typeof idOrRef === 'string') {
    const trimmed = idOrRef.trim();
    const match = /^e?([1-9]\d*)$/i.exec(trimmed);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  throw new Error(
    `Invalid element ref: ${JSON.stringify(idOrRef)}. Pass backendNodeId (e.g. 42) or ref (e.g. 'e42').`,
  );
}

function extractSafeNodeLabel(node: Protocol.DOM.Node | undefined): { role: string; name: string } {
  if (!node) return { role: '', name: '' };
  const attrs = node.attributes ?? [];
  const attrMap = new Map<string, string>();
  for (let i = 0; i + 1 < attrs.length; i += 2) {
    attrMap.set(String(attrs[i]).toLowerCase(), String(attrs[i + 1]));
  }
  const tag = String(node.localName || node.nodeName || '').toLowerCase();
  const explicitRole = (attrMap.get('role') ?? '').trim().toLowerCase();
  const inputType = (attrMap.get('type') ?? '').trim().toLowerCase();
  const role =
    explicitRole ||
    (tag === 'button' || (tag === 'input' && ['submit', 'button', 'reset'].includes(inputType))
      ? 'button'
      : tag === 'a'
        ? 'link'
        : tag === 'select'
          ? 'combobox'
          : tag === 'input' || tag === 'textarea'
            ? 'textbox'
            : tag);

  const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (attrMap.get('aria-label')) return { role, name: clean(attrMap.get('aria-label')) };

  const isEditable =
    (attrMap.has('contenteditable') &&
      attrMap.get('contenteditable')?.trim().toLowerCase() !== 'false') ||
    ['textbox', 'combobox', 'searchbox'].includes(explicitRole);
  if (isEditable || tag === 'input' || tag === 'textarea' || tag === 'select') {
    if (tag === 'input' && ['submit', 'button', 'reset'].includes(inputType) && attrMap.get('value')) {
      return { role, name: clean(attrMap.get('value')) };
    }
    return {
      role,
      name: clean(attrMap.get('placeholder') || attrMap.get('title') || attrMap.get('name')),
    };
  }

  const texts: string[] = [];
  const walk = (cur: Protocol.DOM.Node, depth: number) => {
    if (depth > 4 || texts.length >= 12) return;
    if (cur.nodeType === 3) {
      const val = (cur.nodeValue ?? '').trim();
      if (val) texts.push(val);
      return;
    }
    const curTag = String(cur.localName || cur.nodeName || '').toLowerCase();
    if (['script', 'style', 'noscript', 'input', 'textarea', 'select'].includes(curTag)) return;
    for (const child of cur.children ?? []) walk(child, depth + 1);
  };
  walk(node, 0);
  if (texts.length) return { role, name: clean(texts.join(' ')) };
  return {
    role,
    name: clean(attrMap.get('title') || attrMap.get('alt') || attrMap.get('name')),
  };
}

/** key -> [windowsVirtualKeyCode, code, text], as browser-harness press_key sends them. */
const NAMED_KEYS: Record<string, [number, string, string]> = {
  Enter: [13, 'Enter', '\r'],
  Tab: [9, 'Tab', '\t'],
  Backspace: [8, 'Backspace', ''],
  Escape: [27, 'Escape', ''],
  Delete: [46, 'Delete', ''],
  ' ': [32, 'Space', ' '],
  ArrowLeft: [37, 'ArrowLeft', ''],
  ArrowUp: [38, 'ArrowUp', ''],
  ArrowRight: [39, 'ArrowRight', ''],
  ArrowDown: [40, 'ArrowDown', ''],
  Home: [36, 'Home', ''],
  End: [35, 'End', ''],
  PageUp: [33, 'PageUp', ''],
  PageDown: [34, 'PageDown', ''],
};
const PUNCTUATION_KEYS: Record<string, [string, number]> = {
  '`': ['Backquote', 192],
  '-': ['Minus', 189],
  '=': ['Equal', 187],
  '[': ['BracketLeft', 219],
  ']': ['BracketRight', 221],
  '\\': ['Backslash', 220],
  ';': ['Semicolon', 186],
  "'": ['Quote', 222],
  ',': ['Comma', 188],
  '.': ['Period', 190],
  '/': ['Slash', 191],
};
const SHIFTED: Record<string, string> = Object.fromEntries(
  [...'~!@#$%^&*()_+{}|:"<>?'].map((c, i) => [c, "`1234567890-=[]\\;',./"[i]!]),
);
/** [code, virtual key, needs Shift] for one printable ASCII character on a US layout; undefined otherwise. */
function printableKey(char: string): [string, number, boolean] | undefined {
  const base = SHIFTED[char] ?? char;
  const shift = char in SHIFTED || (char !== char.toLowerCase() && char === char.toUpperCase());
  if (/^[a-z]$/i.test(base))
    return [`Key${base.toUpperCase()}`, base.toUpperCase().charCodeAt(0), shift];
  if (/^[0-9]$/.test(base)) return [`Digit${base}`, base.charCodeAt(0), shift];
  const punctuation = PUNCTUATION_KEYS[base];
  return punctuation && [punctuation[0], punctuation[1], shift];
}

const ENABLE_WAIT_MS = 4000;
/** Waits for a command up to ms; its result or failure is ignored either way. */
async function bounded(command: Promise<unknown>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    command.catch(() => {}),
    new Promise((resolve) => (timer = setTimeout(resolve, ms))),
  ]);
  clearTimeout(timer);
}

const CLEAR_ELEMENT_JS = `function() {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return false;
  if (typeof el.focus === 'function') el.focus();
  const proto = el.tagName === 'TEXTAREA'
    ? window.HTMLTextAreaElement?.prototype
    : el.tagName === 'INPUT'
      ? window.HTMLInputElement?.prototype
      : null;
  const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, '');
  } else if ('value' in el) {
    el.value = '';
  } else if (el.isContentEditable) {
    el.textContent = '';
  } else {
    return false;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}`;

const SELECT_OPTION_JS = `function(target) {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el || el.tagName !== 'SELECT') throw new Error('Target element is not a <select>');
  const raw = String(target);
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  const opts = Array.from(el.options || []);
  const opt =
    opts.find((o) => o.value === raw) ||
    opts.find((o) => (o.textContent || '').trim() === trimmed) ||
    opts.find((o) => o.value.trim().toLowerCase() === lower) ||
    opts.find((o) => (o.textContent || '').trim().toLowerCase() === lower);
  if (!opt) {
    const shown = opts
      .slice(0, 12)
      .map((o) => JSON.stringify(o.value) + ' (' + JSON.stringify((o.textContent || '').trim()) + ')')
      .join(', ');
    throw new Error('Option ' + JSON.stringify(raw) + ' not found in <select>. Available: ' + shown);
  }
  el.value = opt.value;
  opt.selected = true;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { value: String(opt.value), text: String(opt.textContent || '').trim() };
}`;

export interface PageRefHandle {
  readonly id: number;
  readonly ref: string;
  click(opts?: { timeoutMs?: number }): Promise<{
    clicked: true;
    id: number;
    ref: string;
    role: string;
    name: string;
    x: number;
    y: number;
  }>;
  fill(
    value: string,
    opts?: { clear?: boolean; pressEnter?: boolean; timeoutMs?: number },
  ): Promise<{
    filled: true;
    id: number;
    ref: string;
    role: string;
    name: string;
    length: number;
  }>;
  select(optionValueOrText: string): Promise<{
    selected: true;
    id: number;
    value: string;
    text: string;
  }>;
  hover(opts?: { timeoutMs?: number }): Promise<{
    hovered: true;
    id: number;
    ref: string;
    role: string;
    name: string;
    x: number;
    y: number;
  }>;
}

/** A tab with explicit CDP, page evaluation, Style A ref handles, and adaptive waitForLoad. */
export class Page {
  readonly lastAXNodes = new Map<number, AXNode>();
  lastKnownUrl = '';
  approvalHook?: ((action: PageApprovalRequest, page: Page) => Promise<void>) | undefined;
  actionObserver?: PageActionObserver | undefined;
  onWaitLog?: ((entry: WaitLogEntry) => void) | undefined;
  networkTracker?: PageNetworkTracker | undefined;

  private constructor(
    readonly connection: CDP,
    public targetId: string,
    public sessionId: string,
  ) {}

  private get effectiveApprovalHook() {
    return this.approvalHook ?? this.connection.pageHooks?.approvalHook;
  }
  private get effectiveActionObserver() {
    return this.actionObserver ?? this.connection.pageHooks?.actionObserver;
  }
  private get effectiveWaitLog() {
    return this.onWaitLog ?? this.connection.pageHooks?.onWaitLog;
  }
  private get effectiveNetworkTracker() {
    return this.networkTracker ?? this.connection.pageHooks?.networkTracker;
  }

  private initialize: (() => Promise<Page>) | undefined;
  private initializing: Promise<void> | undefined;
  static deferred(connection: CDP, initialize: () => Promise<Page>, targetId = '') {
    const page = new Page(connection, targetId, '');
    page.initialize = initialize;
    return page;
  }
  private async ready() {
    if (!this.initialize) return;
    this.initializing ??= this.initialize()
      .then((page) => {
        this.targetId = page.targetId;
        this.sessionId = page.sessionId;
        this.initialize = undefined;
      })
      .finally(() => {
        this.initializing = undefined;
      });
    await this.initializing;
  }
  static async attach(connection: CDP, targetId: string) {
    const { sessionId } = await connection.send('Target.attachToTarget', {
      targetId,
      flatten: true,
    });
    const page = new Page(connection, targetId, sessionId);
    // (browser-harness daemon _enable_default_domains): enables run in parallel, bounded at 4 s,
    // never failing attach. Network.enable uses 0-byte buffers so Chrome emits critical request lifecycle events
    // for adaptive waitForLoad() and HTTP>=400 receipts with zero body-buffering overhead.
    await Promise.all([
      bounded(page.cdp('Page.enable'), ENABLE_WAIT_MS),
      bounded(page.cdp('Runtime.enable'), ENABLE_WAIT_MS),
      bounded(
        page.cdp('Network.enable', {
          maxTotalBufferSize: 0,
          maxResourceBufferSize: 0,
          maxPostDataSize: 0,
        }),
        ENABLE_WAIT_MS,
      ),
    ]);
    return page;
  }
  async cdp<
    M extends keyof import('devtools-protocol/types/protocol-mapping.js').ProtocolMapping.Commands,
  >(
    method: M,
    params?: import('devtools-protocol/types/protocol-mapping.js').ProtocolMapping.Commands[M]['paramsType'][0],
  ) {
    await this.ready();
    return this.connection.send(method, params, this.sessionId);
  }

  /** Adaptive DOM + MutationObserver + critical-network readiness wait. */
  async waitForLoad(
    timeoutMs = 15_000,
  ): Promise<{ ready: boolean; reason: string; seconds: number }> {
    const run = async (): Promise<{ ready: boolean; reason: string; seconds: number }> => {
      await this.ready();
      const budgetMs = Math.max(100, Number.isFinite(timeoutMs) ? Math.round(timeoutMs) : 15_000);
      const started = performance.now();
      const deadline = started + budgetMs;
      let interactiveSince: number | undefined;
      let lastReady = '';
      let lastUrl = this.lastKnownUrl;
      const tracker = this.effectiveNetworkTracker;
      const logWait = this.effectiveWaitLog;

      const finish = (ready: boolean, reason: string) => {
        const seconds = Number(((performance.now() - started) / 1000).toFixed(3));
        if (lastUrl) this.lastKnownUrl = lastUrl;
        try {
          logWait?.({
            reason,
            seconds,
            timeout: Number((budgetMs / 1000).toFixed(3)),
            ready_state: lastReady,
            url: lastUrl.slice(0, 200),
          });
        } catch {}
        return { ready, reason, seconds };
      };

      for (;;) {
        const now = performance.now();
        const elapsedMs = now - started;
        let probe:
          | {
              href?: string;
              ready?: string;
              idle_ms?: number;
              text_len?: number;
              has_visual?: boolean;
            }
          | undefined;
        try {
          const resp = await this.cdp('Runtime.evaluate', {
            expression: READINESS_PROBE_JS,
            returnByValue: true,
            timeout: Math.min(3000, this.connection.timeoutMs),
          });
          if (!resp.exceptionDetails && resp.result.value && typeof resp.result.value === 'object') {
            probe = resp.result.value as typeof probe;
          }
        } catch (err) {
          if (!(err instanceof Error) || !contextLost.test(err.message)) throw err;
          interactiveSince = undefined;
        }

        if (probe) {
          const href = String(probe.href ?? '');
          const readyState = String(probe.ready ?? '');
          lastReady = readyState;
          lastUrl = href;
          if (href.startsWith('chrome-error:')) {
            return finish(true, 'error_page');
          }
          if (readyState === 'complete') {
            return finish(true, 'complete');
          }
          const hasContent = Number(probe.text_len ?? 0) > 0 || Boolean(probe.has_visual);
          if (readyState === 'interactive' && hasContent) {
            interactiveSince ??= now;
            const interactiveAgeS = (now - interactiveSince) / 1000;
            const effectiveIdleMs = Math.min(Number(probe.idle_ms ?? 0), elapsedMs);
            const freshCrit = tracker
              ? tracker.freshCriticalCount(this.sessionId, FRESH_CRITICAL_MAX_AGE_MS)
              : 0;
            if (effectiveIdleMs >= STABLE_QUIET_MS && freshCrit === 0) {
              return finish(true, 'stable');
            }
            if (interactiveAgeS >= SETTLED_FALLBACK_S && effectiveIdleMs >= STABLE_QUIET_MS) {
              return finish(true, 'settled_fallback');
            }
            if (interactiveAgeS >= INTERACTIVE_CAP_S) {
              return finish(true, 'interactive_cap');
            }
          } else {
            interactiveSince = undefined;
          }
        }

        const remainingMs = deadline - performance.now();
        if (remainingMs <= 0) {
          return finish(false, 'timeout');
        }
        await delay(Math.min(POLL_INTERVAL_MS, Math.max(1, Math.round(remainingMs))));
      }
    };

    const obs = this.effectiveActionObserver;
    return obs ? obs.guardOnly(run) : run();
  }

  async goto(url: string, opts?: { timeoutMs?: number }) {
    const approval = this.effectiveApprovalHook;
    if (approval) {
      await approval({ layer: 'semantic', kind: 'navigate', url }, this);
    }
    const doGoto = async () => {
      const result = await this.cdp('Page.navigate', { url });
      if (result.errorText) throw new Error(`Navigation failed: ${result.errorText}`);
      this.lastAXNodes.clear();
      const loadWaitMs = Math.min(opts?.timeoutMs ?? 10_000, this.connection.timeoutMs);
      // Never throw on slow load timeout: return page info once navigation committed and waitForLoad settles/caps.
      await this.waitForLoad(loadWaitMs).catch((error: unknown) => {
        if (error instanceof Error && contextLost.test(error.message)) return;
        throw error;
      });
      try {
        return await this.info();
      } catch (error) {
        if (error instanceof Error && contextLost.test(error.message)) {
          await delay(60);
          return await this.info();
        }
        throw error;
      }
    };
    const obs = this.effectiveActionObserver;
    return obs ? obs.runAction('navigate', { url }, doGoto, this) : doGoto();
  }

  async info() {
    const res = await this.evaluate(() => ({ url: location.href, title: document.title }));
    if (res?.url) this.lastKnownUrl = res.url;
    return res;
  }

  async evaluate<T, A = undefined>(
    fn: ((argument: A) => T) | string,
    argument?: A,
  ): Promise<Awaited<T>> {
    const rawSource = typeof fn === 'string' ? fn : fn.toString();
    const isFullBody = argument === undefined && fullBodyExpr.test(rawSource);
    const onFullBody = this.connection.pageHooks?.onFullBodyEvaluate;

    if (isFullBody && onFullBody) {
      const doReadBody = async () => {
        const response = await this.cdp('Runtime.evaluate', {
          expression: '({ text: document.body?.innerText ?? null, url: document.URL })',
          timeout: this.connection.timeoutMs,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        });
        if (response.exceptionDetails)
          throw new Error(
            response.exceptionDetails.exception?.description ?? response.exceptionDetails.text,
          );
        const data = (response.result.value ?? { text: null, url: '' }) as {
          text: string | null;
          url: string;
        };
        if (data.url) this.lastKnownUrl = data.url;
        try {
          onFullBody(this, data);
        } catch {}
        return (data.text ?? '') as Awaited<T>;
      };
      const obs = this.effectiveActionObserver;
      return await (obs ? obs.runRead('read_page', {}, doReadBody, this) : doReadBody());
    }

    const expression =
      typeof fn === 'string'
        ? fn
        : `(${fn.toString()})(${JSON.stringify(argument) ?? 'undefined'})`;
    const runEval = async () => {
      const response = await this.cdp('Runtime.evaluate', {
        expression,
        // Bound synchronous execution in Chrome too; rejecting a CDP promise does not stop it.
        timeout: this.connection.timeoutMs,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (response.exceptionDetails)
        throw new Error(
          response.exceptionDetails.exception?.description ?? response.exceptionDetails.text,
        );
      return response.result.value as Awaited<T>;
    };

    const obs = this.effectiveActionObserver;
    if (!obs) return await runEval();
    if (/\.submit\s*\(/.test(rawSource)) {
      const approval = this.effectiveApprovalHook;
      if (approval) {
        await approval(
          { layer: 'cdp', kind: 'submit', detail: 'JS form.submit()', url: this.lastKnownUrl },
          this,
        );
      }
      return await obs.runAction('submit', {}, runEval, this);
    }
    if (/\.click\s*\(|dispatchEvent\s*\(\s*new\s+(?:Mouse|Pointer)Event\b/.test(rawSource)) {
      return await obs.runAction('click', {}, runEval, this);
    }
    if (/(?:window\.|document\.)?location(?:\.href)?\s*=(?!=)|history\.(?:back|forward|go)\s*\(/.test(rawSource)) {
      return await obs.runAction('navigate', {}, runEval, this);
    }
    if (/\.(?:value|checked|selectedIndex)\s*=(?!=)|dispatchEvent\s*\(/.test(rawSource)) {
      return await obs.runAction('input', {}, runEval, this);
    }
    return await obs.runRead('read_page', {}, runEval, this);
  }

  async waitFor<A = undefined>(
    fn: (arg: A) => unknown,
    argument?: A,
    options: { timeoutMs?: number } = {},
  ) {
    const timeoutMs = positiveInteger('timeoutMs', options.timeoutMs ?? this.connection.timeoutMs);
    const deadline = Date.now() + timeoutMs;
    const obs = this.effectiveActionObserver;
    const pollOnce = () => this.evaluate(fn, argument);
    while (Date.now() < deadline) {
      try {
        if (await (obs ? obs.guardOnly(pollOnce) : pollOnce())) return;
      } catch (error) {
        if (!(error instanceof Error) || !contextLost.test(error.message)) throw error;
      }
      await delay(Math.min(100, Math.max(0, deadline - Date.now())));
    }
    throw new Error(`Page condition exceeded ${timeoutMs} ms.`);
  }

  /** Extract clean visible Markdown (preserving links, tables, headings, and optional keyword windows) from this tab. */
  async read(opts?: unknown): Promise<unknown> {
    const hook = this.connection.pageHooks?.readPage;
    if (hook) {
      return hook(this, opts);
    }
    const [info, text] = await Promise.all([
      this.info(),
      this.evaluate(() => document.body?.innerText ?? ''),
    ]);
    return {
      ok: true,
      url: info.url,
      title: info.title,
      format: 'text',
      length: text.length,
      text,
      truncated: false,
      matches: 0,
    };
  }

  async snapshot(): Promise<{ url: string; title: string; nodes: AXNode[] }> {
    const obs = this.effectiveActionObserver;
    const capture = async () => {
      const [{ nodes }, pageInfo] = await Promise.all([
        this.cdp('Accessibility.getFullAXTree'),
        this.info(),
      ]);
      const mapped: AXNode[] = nodes
        .filter((n) => !n.ignored && n.backendDOMNodeId)
        .map((n) => {
          const id = n.backendDOMNodeId!;
          return {
            id,
            ref: `e${id}`,
            role: String(n.role?.value ?? ''),
            name: String(n.name?.value ?? '')
              .replace(/\s+/g, ' ')
              .trim(),
            ...(n.value ? { value: String(n.value.value) } : {}),
            ...controlState(n),
          };
        });
      this.lastAXNodes.clear();
      for (const item of mapped) {
        this.lastAXNodes.set(item.id, item);
      }
      return { ...pageInfo, nodes: mapped };
    };
    return obs ? obs.runRead('read_page', {}, capture, this) : capture();
  }

  private async resolveNodeMeta(backendNodeId: number): Promise<{ role: string; name: string }> {
    const cached = this.lastAXNodes.get(backendNodeId);
    if (cached) return { role: cached.role, name: cached.name };
    try {
      const { node } = await this.cdp('DOM.describeNode', { backendNodeId, depth: 2 });
      return extractSafeNodeLabel(node);
    } catch {
      return { role: '', name: '' };
    }
  }

  private async resolveCheckboxLabelFallback(
    backendNodeId: number,
  ): Promise<{ cx: number; cy: number } | null> {
    try {
      const { object } = await this.cdp('DOM.resolveNode', { backendNodeId });
      if (!object.objectId) return null;
      const res = await this.cdp('Runtime.callFunctionOn', {
        objectId: object.objectId,
        returnByValue: true,
        functionDeclaration: `function() {
          const el = this.nodeType === 1 ? this : this.parentElement;
          if (!el || !el.isConnected) return null;
          if (el.matches?.(':disabled') || el.closest?.('[inert]')) return null;
          const tag = (el.tagName || '').toUpperCase();
          const type = String(el.type || '').toLowerCase();
          const ariaRole = String(el.getAttribute?.('aria-role') || el.getAttribute?.('role') || '').toLowerCase();
          const isToggle =
            (tag === 'INPUT' && (type === 'checkbox' || type === 'radio')) ||
            ariaRole === 'checkbox' ||
            ariaRole === 'radio';
          if (!isToggle) return null;

          // 1. Check if the input itself is genuinely visible, in-viewport, and unobstructed.
          const selfVisible = typeof el.checkVisibility === 'function'
            ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
            : true;
          if (selfVisible) {
            const r = el.getBoundingClientRect();
            if (r && r.width > 1.5 && r.height > 1.5) {
              const cx = r.left + r.width / 2;
              const cy = r.top + r.height / 2;
              if (cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight) {
                const hit = document.elementFromPoint(cx, cy);
                const hitFor = hit?.closest?.('label')?.htmlFor;
                if (
                  hit &&
                  (el.contains(hit) ||
                    hit.contains(el) ||
                    (el.id && hitFor === el.id))
                ) {
                  return { cx, cy };
                }
              }
            }
          }

          // 2. Associated <label> fallback for 0x0 / opacity:0 / sr-only / offscreen styled checkboxes & radios.
          const candidates = [];
          if (el.labels && el.labels.length) {
            for (const l of el.labels) if (l && !candidates.includes(l)) candidates.push(l);
          }
          const wrapping = el.closest?.('label');
          if (wrapping && !candidates.includes(wrapping)) candidates.push(wrapping);
          if (el.id && typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
            const byFor = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
            if (byFor && !candidates.includes(byFor)) candidates.push(byFor);
          }

          for (const lbl of candidates) {
            if (!lbl || !lbl.isConnected) continue;
            lbl.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'instant' });
            const vis = typeof lbl.checkVisibility === 'function'
              ? lbl.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
              : true;
            if (!vis) continue;
            const lr = lbl.getBoundingClientRect();
            if (!lr || lr.width <= 1 || lr.height <= 1) continue;
            const lx = lr.left + lr.width / 2;
            const ly = lr.top + lr.height / 2;
            if (lx < 0 || ly < 0 || lx >= innerWidth || ly >= innerHeight) continue;
            const hit = document.elementFromPoint(lx, ly);
            if (!hit) continue;
            const hitModal = hit.closest?.('dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"]');
            if (hitModal && !hitModal.contains(lbl)) continue;
            if (lbl.contains(hit) || hit.contains(lbl)) {
              return { cx: lx, cy: ly };
            }
          }
          return null;
        }`,
      });
      const val = res.result.value as { cx?: number; cy?: number } | null;
      if (val && Number.isFinite(val.cx) && Number.isFinite(val.cy)) {
        return { cx: val.cx!, cy: val.cy! };
      }
    } catch (err) {
      if (err instanceof Error && nodeGone.test(err.message)) {
        throw new Error(
          `Element e${backendNodeId} no longer exists in DOM; take a fresh snapshot().`,
        );
      }
    }
    return null;
  }

  private async resolveBoxCenter(
    backendNodeId: number,
    timeoutMs: number,
    options?: { role?: string | undefined; allowLabelFallback?: boolean | undefined },
  ): Promise<{ cx: number; cy: number }> {
    const deadline = Date.now() + timeoutMs;
    const roleLower = (options?.role ?? '').toLowerCase();
    const isToggleRole = roleLower === 'checkbox' || roleLower === 'radio';
    for (;;) {
      await this.cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch((err: unknown) => {
        if (err instanceof Error && nodeGone.test(err.message)) throw err;
      });
      if (options?.allowLabelFallback && isToggleRole) {
        const togglePt = await this.resolveCheckboxLabelFallback(backendNodeId);
        if (togglePt) return togglePt;
      }
      if (!isToggleRole) {
        try {
          const { model } = await this.cdp('DOM.getBoxModel', { backendNodeId });
          const q = model?.content;
          if (Array.isArray(q) && q.length >= 8) {
            const xs = [q[0]!, q[2]!, q[4]!, q[6]!];
            const ys = [q[1]!, q[3]!, q[5]!, q[7]!];
            const width = Math.max(...xs) - Math.min(...xs);
            const height = Math.max(...ys) - Math.min(...ys);
            const cx = (xs[0]! + xs[1]! + xs[2]! + xs[3]!) / 4;
            const cy = (ys[0]! + ys[1]! + ys[2]! + ys[3]!) / 4;
            if (Number.isFinite(cx) && Number.isFinite(cy) && width > 0.5 && height > 0.5) {
              return { cx, cy };
            }
          }
        } catch (err) {
          if (err instanceof Error && nodeGone.test(err.message)) {
            throw new Error(
              `Element e${backendNodeId} no longer exists in DOM; take a fresh snapshot().`,
            );
          }
          // Fallback to getBoundingClientRect for inline/SVG nodes or non-AX-typed hidden toggles.
          try {
            const { object } = await this.cdp('DOM.resolveNode', { backendNodeId });
            if (object.objectId) {
              const rectRes = await this.cdp('Runtime.callFunctionOn', {
                objectId: object.objectId,
                returnByValue: true,
                functionDeclaration: `function() {
                  const el = this.nodeType === 1 ? this : this.parentElement;
                  if (!el || !el.isConnected) return null;
                  const r = el.getBoundingClientRect();
                  if (!r || r.width <= 0.5 || r.height <= 0.5) return null;
                  return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
                }`,
              });
              const val = rectRes.result.value as { cx?: number; cy?: number } | null;
              if (val && Number.isFinite(val.cx) && Number.isFinite(val.cy)) {
                return { cx: val.cx!, cy: val.cy! };
              }
            }
          } catch (innerErr) {
            if (innerErr instanceof Error && nodeGone.test(innerErr.message)) {
              throw new Error(
                `Element e${backendNodeId} no longer exists in DOM; take a fresh snapshot().`,
              );
            }
          }
          if (options?.allowLabelFallback) {
            const togglePt = await this.resolveCheckboxLabelFallback(backendNodeId);
            if (togglePt) return togglePt;
          }
        }
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(
          `Element e${backendNodeId} is not visible or has zero box area after ${timeoutMs} ms.`,
        );
      }
      await delay(Math.min(100, remaining));
    }
  }

  /** Style A Hybrid handle for an AX snapshot element (`42`, `'42'`, or `'e42'`). */
  ref(idOrRef: number | string): PageRefHandle {
    const backendNodeId = parseBackendNodeId(idOrRef);
    const refTag = `e${backendNodeId}`;

    return {
      id: backendNodeId,
      ref: refTag,
      click: async (opts?: { timeoutMs?: number }) => {
        const timeoutMs = positiveInteger('timeoutMs', opts?.timeoutMs ?? 5000);
        const { role, name } = await this.resolveNodeMeta(backendNodeId);
        const approval = this.effectiveApprovalHook;
        if (approval) {
          await approval(
            {
              layer: 'semantic',
              kind: 'click',
              role,
              label: name,
              detail: `ref ${refTag}`,
              url: this.lastKnownUrl,
            },
            this,
          );
        }
        const doClick = async () => {
          const { cx, cy } = await this.resolveBoxCenter(backendNodeId, timeoutMs, {
            role,
            allowLabelFallback: true,
          });
          await this.dispatchRawClick(cx, cy);
          await delay(120);
          return {
            clicked: true as const,
            id: backendNodeId,
            ref: refTag,
            role,
            name,
            x: Math.round(cx),
            y: Math.round(cy),
          };
        };
        const obs = this.effectiveActionObserver;
        return obs ? obs.runAction('click', { label: name }, doClick, this) : doClick();
      },

      fill: async (
        value: string,
        opts?: { clear?: boolean; pressEnter?: boolean; timeoutMs?: number },
      ) => {
        const timeoutMs = positiveInteger('timeoutMs', opts?.timeoutMs ?? 5000);
        const text = String(value);
        const { role, name } = await this.resolveNodeMeta(backendNodeId);
        const approval = this.effectiveApprovalHook;
        if (approval) {
          await approval(
            {
              layer: 'semantic',
              kind: opts?.pressEnter ? 'submit' : 'fill',
              role,
              label: name,
              detail: `ref ${refTag} (len=${text.length})`,
              url: this.lastKnownUrl,
            },
            this,
          );
        }
        const doFill = async () => {
          const deadline = Date.now() + timeoutMs;
          let focused = false;
          while (!focused) {
            await this.cdp('DOM.scrollIntoViewIfNeeded', { backendNodeId }).catch(
              (err: unknown) => {
                if (err instanceof Error && nodeGone.test(err.message)) {
                  throw new Error(
                    `Element ${refTag} no longer exists in DOM; take a fresh snapshot().`,
                  );
                }
              },
            );
            try {
              await this.cdp('DOM.focus', { backendNodeId });
              focused = true;
            } catch (err) {
              if (err instanceof Error && nodeGone.test(err.message)) {
                throw new Error(
                  `Element ${refTag} no longer exists in DOM; take a fresh snapshot().`,
                );
              }
              try {
                const { object } = await this.cdp('DOM.resolveNode', { backendNodeId });
                if (object.objectId) {
                  await this.cdp('Runtime.callFunctionOn', {
                    objectId: object.objectId,
                    returnByValue: true,
                    functionDeclaration:
                      'function() { const e = this.nodeType === 1 ? this : this.parentElement; if (e && e.focus) e.focus(); }',
                  });
                  focused = true;
                }
              } catch (innerErr) {
                if (innerErr instanceof Error && nodeGone.test(innerErr.message)) {
                  throw new Error(
                    `Element ${refTag} no longer exists in DOM; take a fresh snapshot().`,
                  );
                }
              }
              if (!focused) {
                const remaining = deadline - Date.now();
                if (remaining <= 0) {
                  throw new Error(`Could not focus element ${refTag} within ${timeoutMs} ms.`);
                }
                await delay(Math.min(100, remaining));
              }
            }
          }

          if (opts?.clear !== false) {
            let cleared = false;
            try {
              const { object } = await this.cdp('DOM.resolveNode', { backendNodeId });
              if (object.objectId) {
                const res = await this.cdp('Runtime.callFunctionOn', {
                  objectId: object.objectId,
                  functionDeclaration: CLEAR_ELEMENT_JS,
                  returnByValue: true,
                });
                cleared = !res.exceptionDetails && res.result.value === true;
              }
            } catch {}
            if (!cleared) {
              await this.cdp('Input.dispatchKeyEvent', {
                type: 'rawKeyDown',
                key: 'a',
                code: 'KeyA',
                windowsVirtualKeyCode: 65,
                commands: ['selectAll'],
              });
              await this.cdp('Input.dispatchKeyEvent', {
                type: 'keyUp',
                key: 'a',
                code: 'KeyA',
                windowsVirtualKeyCode: 65,
              });
              await this.dispatchRawPressKey('Backspace');
            }
          }

          if (text.length > 0) {
            await this.cdp('Input.insertText', { text });
          }
          if (opts?.pressEnter) {
            await this.dispatchRawPressKey('Enter');
          }
          return {
            filled: true as const,
            id: backendNodeId,
            ref: refTag,
            role,
            name,
            length: text.length,
          };
        };
        const obs = this.effectiveActionObserver;
        return obs ? obs.runAction('input', { label: name }, doFill, this) : doFill();
      },

      select: async (optionValueOrText: string) => {
        const target = String(optionValueOrText);
        const { role, name } = await this.resolveNodeMeta(backendNodeId);
        const approval = this.effectiveApprovalHook;
        if (approval) {
          await approval(
            {
              layer: 'semantic',
              kind: 'fill',
              role: role || 'combobox',
              label: name,
              detail: `select option on ${refTag}`,
              url: this.lastKnownUrl,
            },
            this,
          );
        }
        const doSelect = async () => {
          const { object } = await this.cdp('DOM.resolveNode', { backendNodeId }).catch(
            (err: unknown) => {
              if (err instanceof Error && nodeGone.test(err.message)) {
                throw new Error(
                  `Element ${refTag} no longer exists in DOM; take a fresh snapshot().`,
                );
              }
              throw err;
            },
          );
          if (!object.objectId) {
            throw new Error(`Element ${refTag} could not be resolved to a DOM object.`);
          }
          const response = await this.cdp('Runtime.callFunctionOn', {
            objectId: object.objectId,
            functionDeclaration: SELECT_OPTION_JS,
            arguments: [{ value: target }],
            returnByValue: true,
          });
          if (response.exceptionDetails) {
            throw new Error(
              response.exceptionDetails.exception?.description ?? response.exceptionDetails.text,
            );
          }
          const val = response.result.value as { value: string; text: string };
          return {
            selected: true as const,
            id: backendNodeId,
            value: val.value,
            text: val.text,
          };
        };
        const obs = this.effectiveActionObserver;
        return obs ? obs.runAction('input', { label: name }, doSelect, this) : doSelect();
      },

      hover: async (opts?: { timeoutMs?: number }) => {
        const timeoutMs = positiveInteger('timeoutMs', opts?.timeoutMs ?? 5000);
        const { role, name } = await this.resolveNodeMeta(backendNodeId);
        const { cx, cy } = await this.resolveBoxCenter(backendNodeId, timeoutMs);
        await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
        return {
          hovered: true as const,
          id: backendNodeId,
          ref: refTag,
          role,
          name,
          x: Math.round(cx),
          y: Math.round(cy),
        };
      },
    };
  }

  private async dispatchRawClick(x: number, y: number) {
    if (![x, y].every(Number.isFinite)) throw new Error('Coordinates must be finite.');
    await this.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.cdp('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await this.cdp('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
  }

  async clickAt(x: number, y: number) {
    if (![x, y].every(Number.isFinite)) throw new Error('Coordinates must be finite.');
    const approval = this.effectiveApprovalHook;
    const obs = this.effectiveActionObserver;
    let label = '';
    if (approval || obs) {
      try {
        const probe = await this.cdp('Runtime.evaluate', {
          expression: `(() => {
            const el = document.elementFromPoint(${Math.round(x)}, ${Math.round(y)});
            if (!el) return '';
            const hit = (el.closest && el.closest('button, a, [role="button"], [role="link"], input[type="submit"], input[type="button"]')) || el;
            if (hit.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(hit.tagName)) {
              const t = (hit.getAttribute && (hit.getAttribute('type') || '')).toLowerCase();
              if (hit.tagName === 'INPUT' && ['submit', 'button', 'reset'].includes(t)) {
                return (hit.getAttribute('aria-label') || hit.value || '').trim().slice(0, 80);
              }
              return (hit.getAttribute && (hit.getAttribute('aria-label') || hit.getAttribute('placeholder') || '')) || '';
            }
            return ((hit.getAttribute && hit.getAttribute('aria-label')) || hit.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
          })()`,
          returnByValue: true,
          timeout: 1000,
        });
        if (!probe.exceptionDetails && typeof probe.result.value === 'string') {
          label = probe.result.value;
        }
      } catch {}
    }
    if (approval) {
      await approval(
        {
          layer: 'cdp',
          kind: 'click',
          label,
          detail: `clickAt(${Math.round(x)}, ${Math.round(y)})`,
          url: this.lastKnownUrl,
        },
        this,
      );
    }
    const work = () => this.dispatchRawClick(x, y);
    return obs ? obs.runAction('click', { label: label.slice(0, 40), x, y }, work, this) : work();
  }

  /** Inserts text into the focused element. */
  async typeText(text: string) {
    const str = String(text);
    const obs = this.effectiveActionObserver;
    const work = () => this.cdp('Input.insertText', { text: str });
    return obs ? obs.runAction('input', { typedLength: str.length }, work, this) : work();
  }

  private async dispatchRawPressKey(key: string, modifiers = 0) {
    let [vk, code, text] = NAMED_KEYS[key] ?? [0, key, ''];
    if (!NAMED_KEYS[key] && [...key].length === 1) {
      text = key;
      const resolved = printableKey(key);
      [code, vk] = resolved ? [resolved[0], resolved[1]] : ['', 0];
      if (resolved?.[2] && !(modifiers & 7)) modifiers |= 8;
    }
    const base = { key, code, modifiers, windowsVirtualKeyCode: vk };
    const printable = [...key].length === 1 && !!text && !(modifiers & 7);
    await this.cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      ...base,
      ...(!printable && text ? { text } : {}),
    });
    if (printable) await this.cdp('Input.dispatchKeyEvent', { type: 'char', text, ...base });
    await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  /** One key press with US-layout key, code and key code. Modifiers: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift. */
  async pressKey(key: string, modifiers = 0) {
    const obs = this.effectiveActionObserver;
    const work = () => this.dispatchRawPressKey(key, modifiers);
    if (!obs) return work();
    const isNamed = key in NAMED_KEYS || /^(?:F\d{1,2}|Insert|CapsLock)$/i.test(key);
    const hasNonShiftMod = Boolean(modifiers & 7);
    if (isNamed || ([...key].length === 1 && hasNonShiftMod)) {
      const modParts: string[] = [];
      if (modifiers & 2) modParts.push('Ctrl');
      if (modifiers & 1) modParts.push('Alt');
      if (modifiers & 4) modParts.push('Meta');
      if (modifiers & 8) modParts.push('Shift');
      const keyLabel = (
        key === ' ' && !modifiers ? 'Space' : [...modParts, key].join('+')
      ).slice(0, 40);
      return obs.runAction('press_key', { key: keyLabel, rawKey: key }, work, this);
    }
    return obs.runAction('input', {}, work, this);
  }

  /** Mouse-wheel scroll at viewport x,y; positive dy scrolls down. */
  async scroll(x: number, y: number, dy = 600, dx = 0) {
    if (![x, y, dx, dy].every(Number.isFinite)) throw new Error('Scroll values must be finite.');
    const obs = this.effectiveActionObserver;
    const work = () =>
      this.cdp('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x,
        y,
        deltaX: dx,
        deltaY: dy,
      });
    return obs ? obs.runAction('scroll', {}, work, this) : work();
  }

  async screenshot(options: { quality?: number } = {}) {
    const capture = async () => {
      // The page's own devicePixelRatio (emulation changes it) makes image pixels page.clickAt coordinates.
      // Raw evaluate: page.evaluate's userGesture would grant the page a user activation per capture.
      const clip = await this.cdp('Runtime.evaluate', {
        expression:
          '({ x: visualViewport.pageLeft, y: visualViewport.pageTop, width: visualViewport.width, height: visualViewport.height, scale: 1 / devicePixelRatio })',
        returnByValue: true,
      }).then(
        ({ result }) => result.value,
        (error) => {
          // Mid-navigation there is no context to ask; capture unclipped. Anything else (an open dialog) fails as before.
          if (!(error instanceof Error) || !contextLost.test(error.message)) throw error;
        },
      );
      const { data } = await this.cdp('Page.captureScreenshot', {
        format: 'jpeg',
        quality: options.quality ?? 70,
        ...(clip && { clip }),
      });
      const buf = Buffer.from(data, 'base64');
      await this.connection.pageHooks?.onScreenshot?.(buf, this);
      return buf;
    };
    const obs = this.effectiveActionObserver;
    return obs ? obs.runRead('screenshot', {}, capture, this) : capture();
  }

  async close() {
    await this.ready();
    const obs = this.effectiveActionObserver;
    const work = () =>
      this.connection.send('Target.closeTarget', { targetId: this.targetId }).then(() => {});
    return obs ? obs.runAction('close_tab', {}, work, this) : work();
  }
}

export interface TabsOptions {
  onActivate?: ((page: Page) => void) | undefined;
  reuseBlank?: (() => Promise<string | undefined>) | undefined;
  getCurrentTargetId?: (() => string | undefined) | undefined;
}

/** Tab ownership stays explicit. Attached caller tabs are never included in cleanup. */
export class Tabs {
  constructor(
    readonly cdp: CDP,
    private own: (id: string) => void,
    private readonly options?: TabsOptions,
  ) {}

  async list() {
    return (await this.cdp.send('Target.getTargets')).targetInfos.filter((t) => t.type === 'page');
  }

  async open(url = 'about:blank') {
    const obs = this.cdp.pageHooks?.actionObserver;
    const doOpen = async () => {
      const reused = url !== 'about:blank' ? await this.options?.reuseBlank?.() : undefined;
      let targetId: string;
      if (reused) {
        targetId = reused;
      } else {
        targetId = (await this.cdp.send('Target.createTarget', { url: 'about:blank' })).targetId;
      }
      this.own(targetId);
      const page = await Page.attach(this.cdp, targetId);
      this.options?.onActivate?.(page);
      if (url !== 'about:blank') await page.goto(url);
      return page;
    };
    if (!obs) return doOpen();
    if (url !== 'about:blank') {
      return obs.runAction('navigate', { url }, doOpen);
    }
    return obs.runAction('new_tab', {}, doOpen);
  }

  async get(target: string | { targetId?: string; target_id?: string; id?: string; tab?: string }) {
    let requestedId: string;
    if (typeof target === 'object' && target !== null) {
      const candidate = target.targetId ?? target.target_id ?? target.id ?? target.tab;
      if (typeof candidate !== 'string' || !candidate.trim()) {
        throw new Error('tabs.get(tab) object requires targetId, target_id, id, or tab.');
      }
      requestedId = candidate.trim();
    } else if (typeof target === 'string' && target.trim()) {
      requestedId = target.trim();
    } else {
      throw new Error('tabs.get(targetId) expected a non-empty targetId string.');
    }
    let resolvedId = requestedId;
    if (!/^[0-9A-Fa-f]{32}$/.test(requestedId)) {
      const pages = await this.list().catch(() => []);
      if (!pages.some((p) => p.targetId === requestedId)) {
        const prefixMatches = pages.filter((p) => p.targetId.startsWith(requestedId));
        if (prefixMatches.length === 1) {
          resolvedId = prefixMatches[0]!.targetId;
        }
      }
    }
    const obs = this.cdp.pageHooks?.actionObserver;
    const doGet = async () => {
      const page = await Page.attach(this.cdp, resolvedId);
      this.options?.onActivate?.(page);
      return page;
    };
    return obs ? obs.runAction('switch', {}, doGet) : doGet();
  }

  /** Close a tab by targetId (exact or unique prefix), tab info object, or active tab if omitted. */
  async close(target?: string | { targetId?: string; target_id?: string; id?: string }) {
    const activeId = this.options?.getCurrentTargetId?.();
    let requestedId: string | undefined;
    if (target === undefined || target === null) {
      requestedId = activeId;
    } else if (typeof target === 'object') {
      const candidate = target.targetId ?? target.target_id ?? target.id;
      if (typeof candidate !== 'string' || !candidate.trim()) {
        throw new Error('tabs.close(tab) object requires targetId, target_id, or id.');
      }
      requestedId = candidate.trim();
    } else if (typeof target === 'string' && target.trim()) {
      requestedId = target.trim();
    } else {
      throw new Error('tabs.close(targetId?) expected a non-empty targetId string.');
    }

    const pages = await this.list();
    let targetId: string;
    if (!requestedId) {
      if (pages.length === 0) throw new Error('No open browser tabs to close.');
      targetId = pages[pages.length - 1]!.targetId;
    } else if (pages.some((p) => p.targetId === requestedId)) {
      targetId = requestedId;
    } else {
      const prefixMatches = pages.filter((p) => p.targetId.startsWith(requestedId));
      if (prefixMatches.length === 1) {
        targetId = prefixMatches[0]!.targetId;
      } else {
        targetId = requestedId;
      }
    }

    const obs = this.cdp.pageHooks?.actionObserver;
    const doClose = async () => {
      await this.cdp.send('Target.closeTarget', { targetId });
    };
    if (obs) {
      await obs.runAction('close_tab', {}, doClose);
    } else {
      await doClose();
    }

    if (activeId && targetId === activeId) {
      const remaining = await this.list().catch(() => []);
      if (remaining.length > 0) {
        const preferred =
          remaining.find(
            (t) => t.url && t.url !== 'about:blank' && !t.url.startsWith('chrome://'),
          ) ?? remaining[0]!;
        const fallbackPage = await Page.attach(this.cdp, preferred.targetId).catch(
          () => undefined,
        );
        if (fallbackPage) {
          this.options?.onActivate?.(fallbackPage);
        }
      }
    }
    return { closed: targetId };
  }
}
