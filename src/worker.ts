import { Writable } from 'node:stream';
import { Session, type Runtime } from 'node:inspector';
import { createRequire } from 'node:module';
import { createContext, constants } from 'node:vm';
import { inspect } from 'node:util';
import { readFile, readdir, stat } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { CDP } from './cdp.js';
import { Page, Tabs } from './page.js';
import type { Image, WorkerConfig, WorkerRequest, WorkerResponse } from './protocol.js';
import { CELL_INSPECT_OPTIONS } from './protocol.js';
import { installDomainPolicy, fillSecret } from './policy.js';
import { redact } from './history.js';
import { actionHighlighter } from './highlight.js';
import { imageDimensions, imageMimeType, prepareModelImages } from './images.js';
import { AxHelpers } from './ax.js';
import { uploadFile } from './upload.js';
import {
  LexmountWorkerController,
  buildReplDataReceipt,
  headTailClip,
  snapshotReplBindings,
  type BindingSnapshotEntry,
} from './lexmount-helpers.js';
import { transformReplCellCode } from './repl-transform.js';

// IPC initialization keeps connection details out of argv and environment.
process.on('disconnect', () => process.exit(0));
const config = await new Promise<WorkerConfig>((resolveConfig) =>
  process.once('message', resolveConfig),
);
const clean = <T>(value: T): T => redact(value, config.redact ?? []);
const send = (message: WorkerResponse) => process.send!(clean(message));
process.chdir(config.workspace);

let workerCellActive = false;
function installWorkerCellGate(cdpConn: CDP) {
  const originalSend = cdpConn.send.bind(cdpConn);
  cdpConn.send = ((method, params, sessionId) => {
    if (!workerCellActive) {
      return Promise.reject(
        new Error(`CDP command '${String(method)}' blocked outside active cell (paused/idle).`),
      );
    }
    return originalSend(method, params, sessionId);
  }) as typeof cdpConn.send;
}

let browser = CDP.lazy(
  config.endpoint,
  config.operationTimeoutMs,
  config.approveConnection,
  config.cdpHeaders,
);
installDomainPolicy(browser, config, (id) => send({ type: 'owned', targetId: id }));
installWorkerCellGate(browser);
browser.nameDialogs = config.mode !== 'ultrafast';

/** Downloads the browser announced, by guid; downloads() lists the finished ones. */
const downloadsSeen = new Map<string, { name: string; size?: number | undefined; done: boolean }>();
function watchDownloads() {
  const previous = browser.observeEvent;
  browser.observeEvent = (method, raw, session) => {
    previous?.(method, raw, session);
    const event = raw as {
      guid?: string;
      suggestedFilename?: string;
      state?: string;
      receivedBytes?: number;
      totalBytes?: number;
    };
    if (!event?.guid) return;
    // Cloud browsers send both the Browser and the Page event for one download.
    if (method === 'Browser.downloadWillBegin' || method === 'Page.downloadWillBegin') {
      if (!downloadsSeen.has(event.guid))
        downloadsSeen.set(event.guid, { name: event.suggestedFilename || event.guid, done: false });
    } else if (
      (method === 'Browser.downloadProgress' || method === 'Page.downloadProgress') &&
      event.state === 'completed'
    ) {
      const entry = downloadsSeen.get(event.guid) ?? { name: event.guid, done: false };
      downloadsSeen.set(event.guid, {
        ...entry,
        done: true,
        size: event.receivedBytes || event.totalBytes,
      });
    }
  };
  const downloadPath = config.downloadPath;
  if (downloadPath)
    browser.onConnect = async (connection) => {
      await connection
        .send('Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath,
          eventsEnabled: true,
        })
        .catch(() => {});
    };
}
watchDownloads();

/** The files the browser finished downloading so far: [{name, size}]. */
async function downloads() {
  const listed = new Map<string, number | undefined>();
  for (const entry of downloadsSeen.values()) if (entry.done) listed.set(entry.name, entry.size);
  if (config.downloadPath)
    for (const name of await readdir(config.downloadPath).catch(() => [] as string[])) {
      if (name.endsWith('.crdownload')) continue;
      const info = await stat(join(config.downloadPath, name)).catch(() => undefined);
      if (info?.isFile()) listed.set(name, info.size);
    }
  return [...listed].map(([name, size]) => ({ name, ...(size !== undefined ? { size } : {}) }));
}

let highlight = config.highlightActions ? actionHighlighter(browser) : undefined;
browser.aroundScreenshot = highlight?.hidden; // the model never sees the box

const pendingRpc = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();

function askHost(method: string, params: unknown, pauseTimer = false): Promise<unknown> {
  const id = randomUUID();
  return new Promise((resolveRpc, rejectRpc) => {
    pendingRpc.set(id, { resolve: resolveRpc, reject: rejectRpc });
    send({ type: 'rpc_request', id, method, params, ...(pauseTimer ? { pauseTimer: true } : {}) });
  });
}

let outputFile: string | undefined;
let runId: string | undefined;
let output = '';
let diskBytesWritten = 0;
let images: Image[] = [];
let captureResponse: CDP['observeResponse'];
let attachImage: ((image: Image) => boolean) | undefined;
let overflow = false;
// Bound in-memory stdout buffer at 1 MB while writing up to 8 MB to outputFile on disk so headTailClip reads true tail!
const memoryHardLimit = 1_000_000;
const diskHardLimit = 8_000_000;
let pendingText = '';
const tailLength = Math.max(0, ...(config.redact ?? []).map((value) => value.length));

function captureText(text: string) {
  if (!text) return;
  if (output.length + text.length > memoryHardLimit) overflow = true;
  const memCaptured = text.slice(0, Math.max(0, memoryHardLimit - output.length));
  output += memCaptured;
  if (outputFile && diskBytesWritten < diskHardLimit) {
    const diskSlice = text.slice(0, Math.max(0, diskHardLimit - diskBytesWritten));
    if (diskSlice) {
      appendFileSync(outputFile, diskSlice);
      diskBytesWritten += Buffer.byteLength(diskSlice);
    }
  }
}

const sink = new Writable({
  write(chunk: Buffer, _encoding, callback) {
    pendingText += chunk.toString();
    // Redact before splitting, and retain the raw suffix across chunk boundaries.
    const cut = Math.max(0, pendingText.length - tailLength);
    let safeCut = cut;
    for (const secret of config.redact ?? []) {
      if (!secret) continue;
      let at = pendingText.indexOf(secret);
      while (at >= 0 && at < cut) {
        if (at + secret.length > cut) safeCut = Math.min(safeCut, at);
        at = pendingText.indexOf(secret, at + 1);
      }
    }
    captureText(clean(pendingText.slice(0, safeCut)));
    pendingText = pendingText.slice(safeCut);
    callback();
  },
});

const evaluator = new Session();
evaluator.connect();
let executionContextId: number | undefined;
evaluator.on('Runtime.executionContextCreated', ({ params }) => {
  if (params.context.name === 'browser-use') executionContextId = params.context.id;
});
evaluator.post('Runtime.enable');
const realm = createContext(
  {},
  {
    name: 'browser-use',
    importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
  },
) as Record<string, unknown>;
if (executionContextId === undefined)
  throw new Error('Could not initialize the JavaScript context.');

async function showImage(path: string) {
  if (typeof path !== 'string' || !path) throw new Error('showImage(path) needs a file path.');
  const missing = (error: NodeJS.ErrnoException) => {
    throw new Error(
      error.code === 'ENOENT'
        ? `No file at ${path} (relative to ${process.cwd()}).`
        : error.message,
    );
  };
  // Check size before reading so a huge file never lands in memory.
  if ((await stat(resolve(path)).catch(missing)).size > 8_000_000)
    throw new Error(`${path} not shown: images are limited to 8 MB.`);
  const bytes = await readFile(resolve(path)).catch(missing);
  const byExtension: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  };
  const mimeType = imageMimeType(bytes) ?? byExtension[extname(path).toLowerCase()];
  if (!mimeType) throw new Error(`${path} is not a png, jpeg, webp or gif image.`);
  const size = imageDimensions(bytes);
  if (!size || size.width * size.height > 50_000_000)
    throw new Error(`${path}: unreadable image or over 50 megapixels.`);
  if (!attachImage?.({ type: 'image', data: bytes.toString('base64'), mimeType }))
    throw new Error(`${path} not shown: at most four images per cell, 8 MB each.`);
  return `Image shown: ${path} (${size.width}x${size.height})`;
}

let tabs: Tabs;
const lexmount = new LexmountWorkerController({
  config,
  getBrowser: () => browser,
  getTabs: () => tabs,
  getPage: () => Reflect.get(realm, 'page') as Page,
  setPage: (nextPage: Page) => {
    Reflect.set(realm, 'page', nextPage);
  },
  ownTarget: (id: string) => send({ type: 'owned', targetId: id }),
  askHost,
  clean,
  sendPartial: (checkpointRun, path, valueJson) =>
    new Promise<void>((resolveSend, rejectSend) =>
      process.send!(
        {
          type: 'partial',
          ...(checkpointRun ? { runId: checkpointRun } : {}),
          path,
          valueJson,
        } satisfies WorkerResponse,
        (error) => (error ? rejectSend(error) : resolveSend()),
      ),
    ),
  getRunId: () => runId,
  showImage,
  uploadFile: (target, path, targetPage) =>
    uploadFile(
      targetPage ?? (Reflect.get(realm, 'page') as Page),
      target,
      path,
      !config.downloadPath,
    ),
});
lexmount.attachBrowserHooks(browser);

function makeTabs(cdpConn: CDP) {
  return new Tabs(cdpConn, (id) => send({ type: 'owned', targetId: id }), {
    onActivate: (activatedPage) => {
      Reflect.set(realm, 'page', activatedPage);
    },
    reuseBlank: () => lexmount.reuseInitialBlankTab(),
    getCurrentTargetId: () => (Reflect.get(realm, 'page') as Page | undefined)?.targetId,
  });
}
tabs = makeTabs(browser);

const chromiumEmptyPageUrls = new Set([
  'about:blank',
  'chrome://newtab',
  'chrome://newtab/',
  'chrome://new-tab-page',
  'chrome://new-tab-page/',
]);
function deferredPage(targetId?: string) {
  return Page.deferred(
    browser,
    async () => {
      const existing = await tabs.list();
      // Only create a replacement when the target is actually absent, not on an attach timeout.
      if (targetId && existing.some((t) => t.targetId === targetId)) return tabs.get(targetId);
      // The agent's own browser: take its empty tab rather than open a second one beside it.
      const blank =
        config.dedicatedBrowser && existing.find((t) => chromiumEmptyPageUrls.has(t.url));
      return blank ? tabs.get(blank.targetId) : tabs.open();
    },
    targetId,
  );
}
const page = deferredPage(config.targetId);

const bu =
  config.mode === 'ultrafast'
    ? new AxHelpers(
        () => Reflect.get(realm, 'page') as Page,
        () => browser,
        (text) => (Reflect.get(realm, 'console') as Console).log(text),
      )
    : undefined;

const hasSearch = Boolean(config.hostSearch);

/** Single or bounded-concurrent batch POST(s) to the host's search endpoint; hostSearch keeps credentials strictly in the host process. */
async function searchOne(
  query: string,
  optionsOrCount: number | { num_results?: number; numResults?: number } = {},
) {
  if (typeof query !== 'string' || !query.trim()) throw new Error('search(query) needs text.');
  return lexmount.actionObserver.runRead('search', { query }, async () => {
    if (config.hostSearch) {
      const numResults =
        typeof optionsOrCount === 'number'
          ? optionsOrCount
          : (optionsOrCount?.numResults ?? optionsOrCount?.num_results);
      return askHost('search', { query, ...(numResults !== undefined ? { numResults } : {}) });
    }
    throw new Error('Web search is not enabled.');
  });
}

async function search(
  queryOrQueries: string | readonly string[],
  optionsOrCount: number | { num_results?: number; numResults?: number } = {},
) {
  if (Array.isArray(queryOrQueries)) {
    if (queryOrQueries.length < 1 || queryOrQueries.length > 12) {
      throw new Error('search(queries) batch array accepts 1 to 12 queries.');
    }
    const queries = queryOrQueries.map((q) => {
      if (typeof q !== 'string' || !q.trim()) {
        throw new Error('Every item in search(queries) must be a non-empty string.');
      }
      return q.trim();
    });
    const out: Array<Record<string, unknown>> = new Array(queries.length);
    const concurrency = Math.min(4, queries.length);
    let nextIdx = 0;
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (nextIdx < queries.length) {
          const i = nextIdx++;
          const q = queries[i]!;
          try {
            const res = (await searchOne(q, optionsOrCount)) as Record<string, unknown>;
            const results = Array.isArray(res?.results) ? res.results : [];
            out[i] = { ok: true, query: q, count: results.length, ...res, results };
          } catch (err) {
            out[i] = {
              ok: false,
              query: q,
              count: 0,
              results: [],
              error: err instanceof Error ? err.message : String(err),
            };
          }
        }
      }),
    );
    return out;
  }
  return searchOne(queryOrQueries as string, optionsOrCount);
}

const lexmountGlobals = lexmount.createReplGlobals(setTimeout, fetch);

Object.assign(realm, {
  global: realm, // Node's global alias refers to this REPL realm, not the worker host.
  // Reject values JSON would silently drop or change. Dates/toJSON use normal JSON semantics.
  __serializeResult(value: unknown) {
    const json = JSON.stringify(value, (_key, item: unknown) => {
      if (
        ['undefined', 'function', 'symbol', 'bigint'].includes(typeof item) ||
        (typeof item === 'number' && !Number.isFinite(item))
      )
        throw new Error(
          'Result must contain JSON values: no undefined, functions, symbols, bigint, or non-finite numbers.',
        );
      return item;
    });
    if (json === undefined) throw new Error('Result must be JSON serializable.');
    if (Buffer.byteLength(json) > 16_000_000)
      throw new Error('Result exceeds 16 MB; save an artifact and return its path.');
    return json;
  },
  process,
  Buffer,
  URL,
  URLSearchParams,
  AbortController,
  AbortSignal,
  clearTimeout,
  setInterval,
  clearInterval,
  queueMicrotask,
  structuredClone,
  TextEncoder,
  TextDecoder,
  browser,
  tabs,
  page,
  ...(bu ? { bu } : {}),
  ...(hasSearch ? { search } : {}),
  downloads,
  workspace: config.workspace,
  async reconnect(endpoint?: string) {
    let targetId: string | undefined = (Reflect.get(realm, 'page') as Page)?.targetId;
    if (endpoint !== undefined) {
      if (!config.browserSwitching) throw new Error('Switching browsers is not enabled.');
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(new URL(endpoint).protocol))
        throw new Error('reconnect(endpoint) needs an HTTP(S) or WebSocket CDP endpoint.');
      config.endpoint = endpoint;
      targetId = undefined;
      send({ type: 'endpoint', endpoint });
    }
    browser.close();
    browser = CDP.lazy(
      config.endpoint,
      config.operationTimeoutMs,
      config.approveConnection,
      config.cdpHeaders,
    );
    installDomainPolicy(browser, config, (id) => send({ type: 'owned', targetId: id }));
    installWorkerCellGate(browser);
    browser.nameDialogs = config.mode !== 'ultrafast';
    watchDownloads();
    lexmount.attachBrowserHooks(browser);
    highlight = config.highlightActions ? actionHighlighter(browser) : undefined;
    browser.aroundScreenshot = highlight?.hidden;
    browser.observeResponse = captureResponse;
    tabs = makeTabs(browser);
    Object.assign(realm, { browser, tabs, page: deferredPage(targetId) });
    await lexmount.syncAgentTabOnce();
    observe();
    return 'Connection reset. Inspect the page; no browser action was replayed. Reacquire other page/frame handles.';
  },
  async fillSecret(
    name: string,
    backendNodeId: number,
    target: Page = Reflect.get(realm, 'page') as Page,
  ) {
    await target.info();
    const result = await fillSecret(
      browser,
      target.sessionId,
      name,
      backendNodeId,
      config.sensitiveData ?? {},
    );
    void highlight?.('DOM.focus', { backendNodeId }, target.sessionId);
    return result;
  },
  require: createRequire(join(config.workspace, 'package.json')),
  async screenshot() {
    const current = Reflect.get(realm, 'page') as Page;
    if (images.length >= 4) throw new Error('At most four screenshots per cell.');
    const count = images.length;
    await current.screenshot({ quality: 70 });
    return images.length > count ? 'Screenshot captured.' : 'Screenshot omitted; see warning.';
  },
  showImage,
  async snapshot() {
    const current = Reflect.get(realm, 'page') as Page;
    return current.snapshot();
  },
  finish_from_js() {
    throw new Error(
      'finish_from_js is a separate tool call, NOT a JavaScript function inside the REPL. Keep your variable in global scope and invoke the finish_from_js tool directly with {"expression": "<variableName>", "success": true}.',
    );
  },
  ...lexmountGlobals,
});

function observe() {
  if (config.recording)
    browser.observeCommand = (method, raw, sessionId) => {
      const params = raw as { type?: string; x?: number; y?: number };
      const protocolTarget = sessionId ? browser.targetForSession(sessionId) : undefined;
      const targetId = protocolTarget ? browser.observationTargetId : undefined;
      if (!targetId) return;
      if (
        method === 'Input.dispatchMouseEvent' &&
        ['mouseReleased', 'mouseWheel'].includes(params.type ?? '')
      )
        send({
          type: 'action',
          action: {
            kind: params.type === 'mouseReleased' ? 'Click' : 'Scroll',
            targetId,
            ...(protocolTarget === targetId && params.x !== undefined ? { x: params.x } : {}),
            ...(protocolTarget === targetId && params.y !== undefined ? { y: params.y } : {}),
          },
        });
      else if (method === 'Input.insertText' || method === 'Page.navigate')
        send({
          type: 'action',
          action: { kind: method === 'Page.navigate' ? 'Navigate' : 'Type', targetId },
        });
    };
}
observe();
realm.console = new (await import('node:console')).Console({
  stdout: sink,
  stderr: sink,
  inspectOptions: CELL_INSPECT_OPTIONS,
});
const builtinRealmKeys = new Set(Object.keys(realm));
const protectedReplGlobals = new Set(
  [...builtinRealmKeys].filter((k) => k !== 'page' && !k.startsWith('_')),
);

async function evaluate(code: string, captureJson = false): Promise<string | undefined> {
  try {
    const preparedCode = captureJson
      ? code
      : transformReplCellCode(code, {
          mutablePageGlobal: 'page',
          protectedGlobals: protectedReplGlobals,
        });
    // V8 supports replMode; Node 22's generated protocol types omit this field.
    const parameters = {
      expression: captureJson ? `__serializeResult(await (${preparedCode}\n))` : preparedCode,
      contextId: executionContextId,
      awaitPromise: true,
      replMode: true,
      objectGroup: 'cell',
    };
    const { result, exceptionDetails } = await new Promise<Runtime.EvaluateReturnType>(
      (resolveEval, rejectEval) => {
        evaluator.post(
          'Runtime.evaluate',
          parameters,
          (error: Error | null, response: Runtime.EvaluateReturnType) => {
            if (error) rejectEval(error);
            else resolveEval(response);
          },
        );
      },
    );
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    if (captureJson) {
      if (typeof result.value !== 'string')
        throw new Error('Result serialization returned no JSON.');
      return JSON.stringify(clean(JSON.parse(result.value)));
    }
    if (result.objectId) {
      await new Promise<void>((resolvePrint, rejectPrint) =>
        evaluator.post(
          'Runtime.callFunctionOn',
          {
            objectId: result.objectId,
            functionDeclaration: 'function() { console.log(this); }',
            returnByValue: true,
          },
          (error) => {
            if (error) rejectPrint(error);
            else resolvePrint();
          },
        ),
      );
    } else if (result.type !== 'undefined') {
      sink.write(
        result.unserializableValue ??
          inspect(result.value, { ...CELL_INSPECT_OPTIONS, maxStringLength: 20_000 }),
      );
    }
  } finally {
    evaluator.post('Runtime.releaseObjectGroup', { objectGroup: 'cell' });
  }
}

process.on('message', async (message: WorkerRequest) => {
  if (message.type === 'rpc_response') {
    const waiter = pendingRpc.get(message.id);
    if (waiter) {
      pendingRpc.delete(message.id);
      if (message.error !== undefined) waiter.reject(new Error(message.error));
      else waiter.resolve(message.result);
    }
    return;
  }
  if (message.type === 'close') {
    browser.close();
    evaluator.disconnect();
    send({ type: 'closed' });
    return;
  }
  runId = message.runId;
  output = '';
  diskBytesWritten = 0;
  pendingText = '';
  images = [];
  const cellImages = images;
  let active = true;
  let warned = false;
  attachImage = (image) => {
    if (cellImages.length >= 4 || Buffer.byteLength(image.data, 'base64') > 8_000_000) return false;
    cellImages.push(image);
    return true;
  };
  captureResponse = (method, params, result, sessionId) => {
    if (active) void highlight?.(method, params, sessionId);
    if (!active || method !== 'Page.captureScreenshot') return;
    const data = (result as { data?: unknown })?.data;
    if (typeof data !== 'string') return;
    const format = (params as { format?: string })?.format ?? 'png';
    const mimeType =
      format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
    if (attachImage!({ type: 'image', data, mimeType })) return;
    if (!warned) sink.write('[Screenshot omitted from model vision: four-image/8 MB limit.]\n');
    warned = true;
  };
  browser.observeResponse = captureResponse;
  overflow = false;
  outputFile = message.outputFile;
  workerCellActive = true;

  try {
    await lexmount.beginCell(message.outputFile, message.captureJson, message.budget);
    const beforeBindings: Map<string, BindingSnapshotEntry> = !message.captureJson
      ? await snapshotReplBindings(realm, builtinRealmKeys, evaluator, executionContextId!).catch(
          () => new Map(),
        )
      : new Map();

    let valueJson: string | undefined;
    let failure: string | undefined;
    let activeTargetId: string | undefined;
    try {
      valueJson = await evaluate(message.code, message.captureJson);
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      activeTargetId = browser.observationTargetId;
      if (bu?.acted)
        await bu
          .state()
          .catch((error: unknown) => sink.write(`[state unavailable: ${String(error)}]\n`));
      active = false;
      browser.observeResponse = undefined;
      captureResponse = undefined;
      attachImage = undefined;
    }
    captureText(clean(pendingText));
    pendingText = '';
    const rawTrimmedLen = output.trim().length;
    const dataReceipt =
      !message.captureJson && !failure
        ? await buildReplDataReceipt(
            realm,
            builtinRealmKeys,
            evaluator,
            executionContextId!,
            beforeBindings,
            rawTrimmedLen,
          ).catch(() => null)
        : null;

    if (overflow && diskBytesWritten >= diskHardLimit) {
      output += '\n[Output exceeded the 8 MB capture limit.]';
    }
    if (output.length > config.maxOutputChars || diskBytesWritten > config.maxOutputChars) {
      output = await headTailClip(output, outputFile, { maxChars: config.maxOutputChars });
    }
    const trailingNotes = await lexmount.finishCell({
      captureJson: message.captureJson,
      hadError: Boolean(failure),
      dataReceipt,
    });
    const previews = await prepareModelImages(images);
    const targetId = (Reflect.get(realm, 'page') as Page)?.targetId;
    const focused = targetId ?? activeTargetId;
    if (config.focusTab && focused) {
      await browser.send('Target.activateTarget', { targetId: focused }).catch(() => {});
    }
    const result = {
      text:
        [output, ...trailingNotes, ...previews.notes].filter(Boolean).join('\n') ||
        '(no output)',
      images: previews.images,
      targetId,
      ...(browser.observationTargetId ? { observationTargetId: browser.observationTargetId } : {}),
      ...(activeTargetId ? { activeTargetId } : {}),
      ...(valueJson !== undefined ? { valueJson } : {}),
      ...(outputFile ? { outputFile } : {}),
    };
    workerCellActive = false;
    if (failure) send({ type: 'error', message: failure, result });
    else send({ type: 'result', result });
  } finally {
    workerCellActive = false;
  }
});
send({ type: 'ready', targetId: page.targetId });
