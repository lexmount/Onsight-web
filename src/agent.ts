import {
  Agent,
  type AgentMessage,
  type AgentTool,
  type StreamFn,
} from '@earendil-works/pi-agent-core';
import {
  validateToolArguments,
  type Model,
  type Api,
  type ToolChoice,
  type ToolCall,
  type Usage,
} from '@earendil-works/pi-ai';
import { Type, type TSchema } from 'typebox';
import { Check, Errors } from 'typebox/value';
import { CellError, type BrowserRuntime } from './runtime.js';
import { CDP } from './cdp.js';
import { Observer } from './observer.js';
import { RunContext, contextSettings, conversation, contextWindowError } from './context.js';
import { deadlineStream } from './model-stream.js';
import { researchTools } from './research-tools.js';
import type {
  OnsightOptions,
  RunOptions,
  RunResult,
  StopReason,
  ContextMetrics,
} from './types.js';
import { redact } from './history.js';
import {
  SYSTEM_PROMPT,
  downloadsPrompt,
} from './prompt.js';
import {
  ACTION_RECEIPTS_PROMPT_JS,
  BATCH_READ_PROMPT_JS,
  FAST_WAIT_PROMPT_JS,
  LLMAPI_SEARCH_PROMPT_JS,
  WEBEXTRACT_PROMPT_JS,
  buildSelfCheckPromptJs,
  isPopulatedResearchSection,
  isResearchSection,
  isStandinDelivery,
  shouldTriggerSelfCheck,
  unquoteStringResult,
  type SelfCheckLiveEvidence,
  type SelfCheckLiveTab,
  type SelfCheckWorkspaceFile,
} from './core/index.js';
import { launchesBrowser } from './browser.js';
import { AX_PROMPT } from './ax.js';
import {
  positiveInteger,
  DEFAULT_CELL_TIMEOUT_MS,
  DEFAULT_MAX_STEPS,
  DEFAULT_RUN_TIMEOUT_MS,
} from './protocol.js';
import { bounded, type RunControl } from './control.js';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const DEFAULT_MAX_CONTEXT_CHARS = 340_000;
const MAX_PROVIDER_RETRIES = 6;

export const zeroUsage = (): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});
// Failures worth one more inference call. Anchored where a trailing access denial must not retry.
const TRANSIENT_MODEL_ERRORS = [
  /^OpenAI API error \(5\d{2}\): /,
  /^(?:408|429|5\d{2})\s+(?:status code \(no body\)|<!doctype html|<html|bad gateway|service unavailable|gateway time-?out|internal server error|a timeout occurred|web server is down|origin is unreachable|connection timed out)/i,
  /^Connection error\.$/,
  /stream ended before a terminal|Model stream exceeded|terminated|ECONNRESET|socket hang up|Unable to verify model access right now\. Please retry\./i,
  /^(?:(?:server_error|unknown): )?Sorry, something went wrong\.$/,
  /^An error occurred while processing your request\. You can retry your request,/,
  /^The server had an error while processing your request\./,
  /^The service is temporarily unavailable\.$/,
  /^Rate limit reached for .* Please try again in [\d.]+m?s\./,
  /^peer closed connection without sending complete message body/,
  /^Server disconnected without sending a response\.$/,
  /^(?:\[Errno \d+\] )?Connection reset by peer$/,
  /^Request timed out\.$/,
  /^stream inactive >\d+s$/,
  /Model stream stalled for \d+ ms without events\./i,
];
const DELIVER_NOW =
  'Budget nearly exhausted. Deliver the verified result now with finish/finish_from_js. Reference saved files; explicitly list missing evidence. Do not perform more browser actions. If the task is not fully finished as requested, set success=false; else success=true.';
/** markdown link targets and `file.ext` names an answer points to. */
const LINK = /\]\(<?([^)\s>]+)>?\)/g;
const FILE = /`([\w./-]+\.(?:md|csv|json|jsonl|txt|tsv|xlsx|html|zip|pdf|png|jpe?g))`/g;
const ALNUM = /[\p{L}\p{N}]/u;
/** JSON with no value: empty arrays, objects and strings, null. A number or a boolean is a value. */
function holdsNothing(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(holdsNothing);
  if (value !== null && typeof value === 'object') return Object.values(value).every(holdsNothing);
  return value === null || value === undefined || (typeof value === 'string' && !ALNUM.test(value));
}
const VERDICT = Type.Optional(
  Type.Boolean({
    description:
      'true only when the result delivers what the task asked for, every value observed in this session; false when blocked, refused, partial, or a requested value was not found (never fill it from memory)',
  }),
);
const MODEL_TIMEOUT = /^Model stream exceeded (\d+) ms/;
/** a Responses failure inside an HTTP 200 with one of these codes is transient. */
const TRANSIENT_FAILED_CODES =
  /^(?:server_error|overloaded|request_timeout|upstream_stream_failed|model_request_failed)(?::|$)/;
/** rate limit, request timeout, 5xx; pi-ai reports them as "<Provider> API error (<status>): ...". */
const TRANSIENT_STATUS = /API error \((?:408|429|5\d\d)\)/;
/** Retry-After or retry-after-ms, in milliseconds. */
export function retryAfter(headers: Headers): number | undefined {
  const ms = Number.parseFloat(headers.get('retry-after-ms') ?? '');
  if (Number.isFinite(ms)) return Math.max(0, ms);
  const value = headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number.parseFloat(value);
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : undefined;
}
/** A rate-limit message's own hint ("Please try again in 1.5s"), when no header was seen. */
function retryHint(message: string): number | undefined {
  const hint = /try again in ([\d.]+)(ms|s)\b/i.exec(message);
  if (!hint) return undefined;
  const value = Number.parseFloat(hint[1]!);
  return Number.isFinite(value) ? value * (hint[2] === 'ms' ? 1 : 1000) : undefined;
}
const NO_TIME =
  'Not run: the time budget is spent. The next turn is delivery-only: finish or finish_from_js with what you have.';
/** a tool call written as text ran nothing and is no answer. */
const TOOL_CALL_MARKUP = /<\/?tool_call>/;
// httpx and openai transport failures, relayed bare ("ReadError") or with their message.
const TRANSIENT_TRANSPORT_ERRORS =
  /^(?:ReadError|ReadTimeout|RemoteProtocolError|APITimeoutError)(?::|$)/;
/** A proxy that relays a mid-stream upstream failure prefixes it with the exception class
 * ("APIError: ..."); the message after that prefix decides. */
export function transientModelError(message: string | undefined): boolean {
  const text = message ?? '';
  const detail = text.replace(/^[A-Za-z]+(?:Error|Exception|Timeout): /, '');
  return (
    TRANSIENT_TRANSPORT_ERRORS.test(text) ||
    TRANSIENT_STATUS.test(text) ||
    TRANSIENT_FAILED_CODES.test(detail) ||
    TRANSIENT_MODEL_ERRORS.some((pattern) => pattern.test(detail))
  );
}

function addUsage(total: Usage, extra: Usage): Usage {
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'] as const)
    total[key] += extra[key];
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'total'] as const)
    total.cost[key] += extra.cost[key];
  return total;
}
function sumUsage(messages: AgentMessage[]): Usage {
  const result = zeroUsage();
  for (const message of messages) if (message.role === 'assistant') addUsage(result, message.usage);
  return result;
}

function readRequirementsCount(workspace: string): number {
  const reqPath = join(workspace, '.browser-use', 'lexmount', 'requirements.json');
  try {
    if (!existsSync(reqPath)) return 0;
    const parsed = JSON.parse(readFileSync(reqPath, 'utf8'));
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function readFiredBudgetNotes(workspace: string): string[] {
  const firedPath = join(workspace, '.browser-use', 'lexmount', 'budget-notes.json');
  try {
    if (!existsSync(firedPath)) return [];
    const parsed = JSON.parse(readFileSync(firedPath, 'utf8'));
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function scanResearchSections(
  workspace: string,
  reqCount: number,
): { presentCount: number; missingIds: number[] } {
  if (reqCount < 1) return { presentCount: 0, missingIds: [] };
  const folder = join(workspace, 'research-answers');
  try {
    if (!existsSync(folder) || lstatSync(folder).isSymbolicLink() || !statSync(folder).isDirectory()) {
      return { presentCount: 0, missingIds: [] };
    }
    const present = new Set<number>();
    for (const name of readdirSync(folder)) {
      if (!/^\d{3}\.json$/.test(name)) continue;
      const full = join(folder, name);
      const lst = lstatSync(full);
      if (!lst.isFile() || lst.isSymbolicLink()) continue;
      const idx = Number.parseInt(name.slice(0, 3), 10);
      if (idx >= 1 && idx <= reqCount) {
        try {
          const data = JSON.parse(readFileSync(full, 'utf8'));
          if (isPopulatedResearchSection(data)) present.add(idx);
        } catch {}
      }
    }
    if (present.size === 0 || reqCount < 2) {
      return { presentCount: present.size, missingIds: [] };
    }
    const missingIds: number[] = [];
    for (let k = 1; k <= reqCount; k++) {
      if (!present.has(k)) missingIds.push(k);
    }
    return { presentCount: present.size, missingIds };
  } catch {
    return { presentCount: 0, missingIds: [] };
  }
}

const _OPEN_TABS_OR_LIVE_APP_TASK_RE =
  /\b(?:keep|leave|stay|remain)\b[\s\S]{0,60}\b(?:tabs?|pages?|windows?|open)\b|\bopen\s+(?:in\s+)?(?:separate\s+|new\s+|browser\s+)?tabs?\b|\bcryptpad\b|\b(?:shopping\s+(?:bag|cart)|online\s+spreadsheet)\b/i;

const _ERROR_TAB_TITLE_RE =
  /^(?:403\s+forbidden|404\s+not\s+found|access\s+denied|just\s+a\s+moment\.{0,3}|attention\s+required!?|this\s+site\s+can.?t\s+be\s+reached|privacy\s+error|server\s+error)/i;

const _URL_IN_TEXT_RE = /https?:\/\/[^\s)\]>,"'`]+/gi;

function normalizeAuditUrl(rawUrl: string): string | null {
  const cleaned = rawUrl.trim().replace(/[.,;:!?)]+$/, '');
  if (!/^https?:\/\//i.test(cleaned)) return null;
  try {
    const u = new URL(cleaned);
    u.hash = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return cleaned.split('#')[0]!.replace(/\/+$/, '');
  }
}

function listWorkspaceDeliverables(workspace: string): SelfCheckWorkspaceFile[] {
  const ignoredNames = new Set([
    '.browser-use',
    'research-answers',
    'node_modules',
    'draft.json',
    'package.json',
  ]);
  const out: SelfCheckWorkspaceFile[] = [];
  try {
    for (const entry of readdirSync(workspace)) {
      if (entry.startsWith('.') || ignoredNames.has(entry)) continue;
      const full = join(workspace, entry);
      const lst = lstatSync(full);
      if (lst.isSymbolicLink()) continue;
      if (lst.isFile()) {
        out.push({ path: entry, sizeBytes: lst.size });
      } else if (lst.isDirectory()) {
        for (const sub of readdirSync(full).slice(0, 16)) {
          if (sub.startsWith('.')) continue;
          const subFull = join(full, sub);
          const subLst = lstatSync(subFull);
          if (subLst.isFile() && !subLst.isSymbolicLink()) {
            out.push({ path: `${entry}/${sub}`, sizeBytes: subLst.size });
          }
        }
      }
      if (out.length >= 20) break;
    }
  } catch {}
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

async function collectSelfCheckLiveEvidence(
  runtime: BrowserRuntime,
  workspace: string,
  task: string,
  candidateText: string,
): Promise<SelfCheckLiveEvidence> {
  const browserVisited = new Set<string>();
  const httpVisited = new Set<string>();
  const ledgerPath = join(workspace, '.browser-use', 'lexmount', 'url-ledger.jsonl');
  try {
    if (existsSync(ledgerPath)) {
      for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        const rec = JSON.parse(line) as { via?: string; url?: string };
        const norm = typeof rec.url === 'string' ? normalizeAuditUrl(rec.url) : null;
        if (!norm) continue;
        if (rec.via === 'browser') browserVisited.add(norm);
        else if (rec.via === 'http') httpVisited.add(norm);
      }
    }
  } catch {}

  let openTabs: SelfCheckLiveTab[] | undefined;
  if (runtime.endpoint && runtime.started) {
    let probeCdp: CDP | undefined;
    try {
      probeCdp = await CDP.connect(runtime.endpoint, 1500);
      const { targetInfos } = await probeCdp.send('Target.getTargets');
      openTabs = targetInfos
        .filter((t) => t.type === 'page')
        .map((t) => {
          const url = String(t.url ?? '');
          const title = String(t.title ?? '');
          const norm = normalizeAuditUrl(url);
          if (norm) browserVisited.add(norm);
          const isErrorOrBlank =
            !url ||
            url === 'about:blank' ||
            url.startsWith('chrome://') ||
            url.startsWith('chrome-error://') ||
            _ERROR_TAB_TITLE_RE.test(title.trim());
          return {
            id: t.targetId,
            title,
            url,
            isErrorOrBlank,
          };
        });
    } catch {
      openTabs = undefined;
    } finally {
      probeCdp?.close();
    }
  }

  const httpOnlyCitedUrls: string[] = [];
  const seenCited = new Set<string>();
  for (const m of candidateText.matchAll(_URL_IN_TEXT_RE)) {
    const norm = normalizeAuditUrl(m[0]);
    if (!norm || seenCited.has(norm)) continue;
    seenCited.add(norm);
    if (/^https?:\/\/(?:www\.)?(?:schema\.org|w3\.org)\b/i.test(norm)) continue;
    // Flag URLs cited in the draft that were fetched via HTTP (or never visited in Chrome when browser activity occurred)
    if (!browserVisited.has(norm) && (httpVisited.has(norm) || browserVisited.size > 0)) {
      httpOnlyCitedUrls.push(norm);
    }
  }

  return {
    ...(openTabs !== undefined ? { openTabs } : {}),
    ...(httpOnlyCitedUrls.length > 0 ? { httpOnlyCitedUrls } : {}),
    workspaceFiles: listWorkspaceDeliverables(workspace),
    expectsOpenTabsOrLiveApp: _OPEN_TABS_OR_LIVE_APP_TASK_RE.test(task),
  };
}

function assembleResearchAnswers(workspace: string): string {
  const folder = join(workspace, 'research-answers');
  try {
    if (!existsSync(folder) || lstatSync(folder).isSymbolicLink() || !statSync(folder).isDirectory()) {
      return '';
    }
    const sections: string[] = [];
    for (const name of readdirSync(folder).filter((f) => /^\d{3}\.json$/.test(f)).sort()) {
      const full = join(folder, name);
      const lst = lstatSync(full);
      if (!lst.isFile() || lst.isSymbolicLink()) continue;
      try {
        const finding = JSON.parse(readFileSync(full, 'utf8'));
        if (isPopulatedResearchSection(finding)) {
          sections.push(finding.answer.trim());
        }
      } catch {}
    }
    return sections.join('\n\n');
  } catch {
    return '';
  }
}

function readDiskPartialFallback(workspace: string): { path: string; value: unknown } | undefined {
  const partialPath = join(workspace, '.browser-use', 'partial.json');
  try {
    if (!existsSync(partialPath) || lstatSync(partialPath).isSymbolicLink()) return undefined;
    const payload = JSON.parse(readFileSync(partialPath, 'utf8')) as { value?: unknown };
    if (payload && typeof payload === 'object' && 'value' in payload && payload.value !== undefined) {
      return { path: partialPath, value: payload.value };
    }
  } catch {}
  return undefined;
}

export async function runAgent(
  runtime: BrowserRuntime,
  model: Model<Api>,
  config: OnsightOptions & { model: string; streamFn: StreamFn },
  workspace: string,
  task: string,
  schema: TSchema,
  options: RunOptions,
  session?: {
    messages: AgentMessage[];
    control: RunControl;
    save: (messages: AgentMessage[], runMessages?: AgentMessage[]) => void;
    checkpoint?: (messages: AgentMessage[], usage: Usage) => Promise<void>;
    eventsPath?: string;
  },
): Promise<RunResult<unknown>> {
  const maxSteps = positiveInteger('maxSteps', options.maxSteps ?? DEFAULT_MAX_STEPS);
  const timeoutMs = positiveInteger('timeoutMs', options.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS);
  const maxContextChars = positiveInteger(
    'maxContextChars',
    options.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS,
  );
  if (
    options.maxCostUsd !== undefined &&
    (!Number.isFinite(options.maxCostUsd) || options.maxCostUsd <= 0)
  ) {
    throw new Error('maxCostUsd must be a finite positive number.');
  }
  if (options.compaction !== undefined && typeof options.compaction !== 'boolean')
    throw new Error('compaction must be boolean.');
  const settings = contextSettings(options.context, model);
  runtime.beginRun();
  const start = Date.now();
  /** the delivery-only turn starts at 90% of the budget, or earlier on a short budget so
   * the delivery request has up to 30 s. */
  const deliveryAt = timeoutMs - Math.max(0.1 * timeoutMs, Math.min(30_000, 0.5 * timeoutMs));
  /** Milliseconds until the delivery-only turn starts, or on a delivery turn until the run's end. */
  const timeLeft = () => (delivering() ? timeoutMs : deliveryAt) - (Date.now() - start);
  let previousMessages = session?.messages.length ?? 0;
  const rawHookTimeout =
    config.hookTimeoutMs ?? (config.onlineHooks ? 0 : config.afterToolCall ? 180_000 : 30_000);
  const hookTimeout = rawHookTimeout <= 0 ? Infinity : rawHookTimeout;
  let steps = 0;
  let finishRepairs = 0;
  let providerRetries = 0;
  let transientAttempts = 0;
  let retryAfterMs: number | undefined;
  let retriedUsage = zeroUsage();
  let finalizing = false;
  let deliveryGuardFired = false;
  let deliveryGuardRejected: string | undefined;
  let deliverySelfCheckFired = false;
  let compactionFailures = 0;
  let lastCompactionFailure: ContextMetrics['lastCompactionFailure'];
  let beforeCompaction: ContextMetrics['beforeCompaction'];
  const warnings: string[] = [];
  const context = new RunContext(
    model,
    deadlineStream(
      (selected, request, settings) =>
        config.streamFn(selected, redact(request, config.redact ?? []), settings),
      config.compactionTimeoutMs ?? 120_000,
    ),
    workspace,
    maxContextChars,
    options.compaction !== false,
    config.redact ?? [],
    settings,
  );
  let completion: { output: unknown; text: string } | undefined;
  let stopped: StopReason | undefined;
  const codeParameters = Type.Object({ code: Type.String({ minLength: 1 }) });
  const cellFailures = new Map<string, CellError>();
  const javascript: AgentTool<typeof codeParameters> = {
    name: 'javascript',
    label: 'Browser JavaScript',
    description: `Execute JavaScript in a persistent Node REPL with raw CDP. Cell deadline: ${config.cellTimeoutMs ?? DEFAULT_CELL_TIMEOUT_MS} ms. Checkpoint small batches before the deadline. Use screenshot() for native images.`,
    parameters: codeParameters,
    executionMode: 'sequential',
    replay: 'never',
    execute: async (_id, params: { code: string }, signal) => {
      // A cell never runs into the delivery turn's time.
      const left = deliveryAt - (Date.now() - start);
      if (left <= 0)
        return {
          content: [{ type: 'text', text: NO_TIME }],
          details: {},
        };
      let result;
      try {
        result = await runtime.execute(
          params.code,
          config.cellTimeoutMs ?? DEFAULT_CELL_TIMEOUT_MS,
          signal,
          Math.max(left, 1000),
          {
            step: Math.max(1, steps),
            maxSteps,
            elapsedMs: Date.now() - start,
            timeoutMs,
          },
        );
      } catch (error) {
        if (!(error instanceof CellError)) throw error;
        // Pi converts thrown tools to text-only errors. Restore their native evidence
        // in afterToolCall while retaining Pi's error flag and application hook control.
        cellFailures.set(_id, error);
        throw new Error(
          `${error.message}\nState reset: ${error.stateReset}. Actions may already have happened.\nPartial output: ${error.result.text}\nCaptured output file: ${error.result.outputFile ?? '(none)'}`,
        );
      }
      return {
        content: [{ type: 'text', text: result.text }, ...result.images],
        details: {
          outputFile: result.outputFile,
          targetId: result.targetId,
          observationTargetId: result.observationTargetId,
        },
      };
    },
  };
  const rejectedDelivery = (reason: string, rejected: unknown) => {
    let value: string | undefined;
    try {
      value = JSON.stringify(rejected)?.slice(0, 2000);
    } catch {
      value = '[Non-JSON value; provide a JSON-serializable result.]';
    }
    return new Error(
      `Final delivery rejected: ${reason}\nOriginal result schema: ${JSON.stringify(schema)}\nRejected value or arguments: ${value}\nFor finish, put every result field inside the single result property: {"result": <value matching the schema>}. For finish_from_js, return that value directly. Repair this delivery in the current session; do not repeat completed browser actions.`,
    );
  };
  const stringSchema = (schema as { type?: unknown }).type === 'string';
  let checkedDelivery = false;
  let verdict: boolean | undefined;
  /** one repair for a placeholder or links to files that do not exist. Not on the run's
   * last request, where nothing can follow it: there the result is delivered and the problem noted. */
  const deliveryProblem = (output: unknown, text: string, last = false): string | undefined => {
    if (checkedDelivery) return undefined;
    let problem: string | undefined;
    if (!ALNUM.test(text) || (typeof output !== 'string' && holdsNothing(output))) {
      deliveryGuardFired = true;
      deliveryGuardRejected = text.slice(0, 40);
      problem = `The result ${JSON.stringify(text.slice(0, 20))} is a placeholder, not the answer.`;
    } else if (isStandinDelivery(text)) {
      deliveryGuardFired = true;
      deliveryGuardRejected = text.slice(0, 40);
      problem = `The result ${JSON.stringify(text.slice(0, 40))} is a stand-in, not the answer.`;
    } else {
      const targets = [...text.matchAll(LINK), ...text.matchAll(FILE)].map((m) => m[1]!);
      const uniqueTargets = [...new Set(targets)].filter(
        (target) => !/^([a-z][\w+.-]*:|#|\/\/)/i.test(target),
      );
      const missing: string[] = [];
      const emptyFiles: string[] = [];
      for (const target of uniqueTargets) {
        const rel = target.split('#')[0]!;
        if (!rel) continue;
        let foundPath: string | undefined;
        for (const directory of [workspace, resolve(workspace, 'downloads')]) {
          const cand = resolve(directory, rel);
          if (existsSync(cand)) {
            foundPath = cand;
            break;
          }
        }
        if (!foundPath) {
          missing.push(target);
        } else {
          try {
            const st = statSync(foundPath);
            if (st.isFile() && st.size === 0) emptyFiles.push(target);
          } catch {}
        }
      }
      missing.sort();
      emptyFiles.sort();
      if (missing.length) {
        problem = `These linked files do not exist in the workspace: ${missing.slice(0, 10).join(', ')}.`;
      } else if (emptyFiles.length) {
        deliveryGuardFired = true;
        deliveryGuardRejected = `empty_files:${emptyFiles.slice(0, 5).join(',')}`;
        problem = `These linked files are empty (0 bytes): ${emptyFiles.slice(0, 10).join(', ')}. Write their real contents before delivering.`;
      }
    }
    if (!problem) return undefined;
    if (last || steps >= maxSteps || finishRepairs >= 2) {
      if (warnings.length < 32) warnings.push(`Delivered as it is on the last request: ${problem}`);
      return undefined;
    }
    checkedDelivery = true;
    return `${problem} Deliver the actual result: finish_from_js with the existing records, or finish with the full answer inline. Do not repeat browser actions.`;
  };
  let splitResponse: string | undefined;
  /** a delivery that shares its response with another delivery call, or with any call
   * after it, is not the final answer (Sonnet sent a stub finish and then the real one). Refused in one response per
   * run, never on a delivery turn. */
  const splitDelivery = (message: AgentMessage, id: string, name: string): string | undefined => {
    if (delivering() || message.role !== 'assistant') return undefined;
    const calls = message.content.filter((c) => c.type === 'toolCall');
    const key = calls.map((c) => c.id).join(' ');
    if (splitResponse !== undefined && splitResponse !== key) return undefined;
    const at = calls.findIndex((c) => c.id === id);
    if (at < 0) return undefined;
    const others = calls
      .filter((c, i) => i > at || (i < at && deliveryTools.includes(c.name)))
      .map((c) => c.name);
    if (!others.length) return undefined;
    splitResponse = key;
    return `Not delivered: ${others.join(', ')} came in the same response as this ${name}, so it was not the final answer. Deliver once, in a response with no tool call after the delivery: finish_from_js with the existing records, or finish with the full answer.`;
  };
  /** last: nothing can follow this delivery (a text reply on a spent budget, or after the repair turn), so a delivery
   * problem is noted instead of refused: refusing it there lost the answer. */
  const acceptResult = async (
    output: unknown,
    signal?: AbortSignal,
    success?: boolean,
    last = false,
    allowSelfCheck = true,
  ) => {
    if (!Check(schema, output))
      throw rejectedDelivery(
        `Final result does not match schema: ${JSON.stringify(Errors(schema, output).slice(0, 5)).slice(0, 2000)}`,
        output,
      );
    const serialized = typeof output === 'string' ? output : JSON.stringify(output);
    const problem =
      serialized === undefined ? undefined : deliveryProblem(output, serialized, last);
    if (problem) throw new Error(problem);
    if (allowSelfCheck && !last) {
      const totalRequirements = readRequirementsCount(workspace);
      const selfCheckEnabled = (options.deliverySelfCheck ?? config.deliverySelfCheck) !== false;
      if (selfCheckEnabled && !deliverySelfCheckFired && !checkedDelivery && !delivering()) {
        const { presentCount, missingIds } = scanResearchSections(workspace, totalRequirements);
        const hasAllSectionsSaved = totalRequirements >= 1 && presentCount >= totalRequirements;
        const needsProbe =
          totalRequirements >= 4 || _OPEN_TABS_OR_LIVE_APP_TASK_RE.test(task);
        const liveEvidence = needsProbe
          ? await collectSelfCheckLiveEvidence(runtime, workspace, task, serialized ?? '')
          : undefined;
        if (
          shouldTriggerSelfCheck({
            enabled: selfCheckEnabled,
            alreadyFired: deliverySelfCheckFired,
            checkedDelivery,
            finalizing: delivering(),
            steps,
            maxSteps,
            totalRequirements,
            elapsedSeconds: (Date.now() - start) / 1000,
            timeoutSeconds: timeoutMs / 1000,
            firedBudgetNotes: readFiredBudgetNotes(workspace),
            missingIds,
            hasAllSectionsSaved,
            liveEvidence,
          })
        ) {
          deliverySelfCheckFired = true;
          throw new Error(
            buildSelfCheckPromptJs({ totalRequirements, missingIds, liveEvidence }),
          );
        }
      }
    }
    if (config.validateResult) {
      const feedback = await bounded(
        () => config.validateResult!(output, signal),
        hookTimeout,
        signal,
      );
      if (feedback) throw rejectedDelivery(`Result rejected: ${feedback}`, output);
    }
    signal?.throwIfAborted();
    const text = serialized;
    if (text === undefined) throw new Error('The final result must be JSON serializable.');
    completion = { output, text };
    verdict = success;
    return {
      content: [{ type: 'text' as const, text: 'Result accepted.' }],
      details: {},
      terminate: true,
    };
  };
  const resultParameters = Type.Object({ result: schema, success: VERDICT });
  const finish: AgentTool<typeof resultParameters> = {
    name: 'finish',
    label: 'Deliver result',
    description:
      'Submit the verified final result, matching this schema. For data already in JavaScript, prefer finish_from_js to avoid rewriting it. This ends the task.',
    parameters: resultParameters,
    // Argument validation failures bypass afterToolCall in Pi's loop.
    prepareArguments: (args) => {
      try {
        return validateToolArguments(finish, {
          type: 'toolCall',
          id: 'finish-validation',
          name: 'finish',
          arguments: args as ToolCall['arguments'],
        });
      } catch (error) {
        // Pi appends the full arguments; rejectedDelivery already echoes them, capped.
        const reason = (error instanceof Error ? error.message : String(error)).replace(
          /\n\nReceived arguments:[\s\S]*$/,
          '',
        );
        throw rejectedDelivery(reason, args);
      }
    },
    executionMode: 'sequential',
    execute: async (_id, params: { result: unknown; success?: boolean }, signal) =>
      acceptResult(params.result, signal, params.success),
  };
  const expressionParameters = Type.Object({
    expression: Type.String({ minLength: 1 }),
    success: VERDICT,
  });
  const finishFromJs: AgentTool<typeof expressionParameters> = {
    name: 'finish_from_js',
    label: 'Deliver JavaScript value',
    description:
      'Deliver an existing value from the persistent REPL without printing or rewriting it. Expression must match the result schema of finish. For a string result use JSON.stringify(records) or an existing text variable. Evaluated once; ends the task after validation.',
    parameters: expressionParameters,
    executionMode: 'sequential',
    replay: 'never',
    execute: async (_id, params: { expression: string; success?: boolean }, signal) => {
      let output;
      try {
        output = await runtime.readResult(
          params.expression,
          config.cellTimeoutMs ?? DEFAULT_CELL_TIMEOUT_MS,
          signal,
        );
      } catch (error) {
        signal?.throwIfAborted();
        throw rejectedDelivery(error instanceof Error ? error.message : String(error), params);
      }
      if (stringSchema && typeof output === 'string') {
        output = unquoteStringResult(output, params.expression);
      }
      return acceptResult(output, signal, params.success);
    },
  };
  // OpenAI restricts delivery turns with allowed_tools, so the tool list (part of the cached prompt prefix) stays.
  // Other providers on this api (xAI, gateways) reject allowed_tools; a baseUrl proxy for openai must pass it through.
  const keepTools = model.provider === 'openai' && model.api === 'openai-responses';
  const delivering = () => finalizing || finishRepairs > 0;
  const deliveryTools = ['finish', 'finish_from_js'];
  // pi-ai forwards toolChoice verbatim. 'required': under 'auto' a model can answer with text again and end incomplete.
  const deliveryChoice = {
    type: 'allowed_tools',
    mode: 'required',
    tools: deliveryTools.map((name) => ({ type: 'function', name })),
  } as unknown as ToolChoice;
  const refreshToolBudget = () => {
    context.toolChars = JSON.stringify(
      agent.state.tools.map(({ name, description, parameters }) => ({
        name,
        description,
        parameters,
      })),
    ).length;
  };
  const checkBudgets = (messages: AgentMessage[], systemPrompt: string, checkContext = true) => {
    refreshToolBudget();
    if (steps >= maxSteps) stopped = 'max_steps';
    if (
      options.maxCostUsd !== undefined &&
      sumUsage(messages.slice(previousMessages)).cost.total +
        retriedUsage.cost.total +
        context.usage.reduce((sum, usage) => sum + usage.cost.total, 0) >=
        options.maxCostUsd
    )
      stopped = 'cost_limit';
    if (checkContext && options.compaction === false && !context.fits(messages, systemPrompt))
      stopped = 'context_limit';
    return stopped !== undefined;
  };
  const deliveryDue = (messages: AgentMessage[]) =>
    (maxSteps >= 2 && steps >= maxSteps - 1) ||
    Date.now() - start >= deliveryAt ||
    (options.maxCostUsd !== undefined &&
      sumUsage(messages.slice(previousMessages)).cost.total +
        retriedUsage.cost.total +
        context.usage.reduce((sum, usage) => sum + usage.cost.total, 0) >=
        options.maxCostUsd * 0.9);
  const observer = options.observe
    ? new Observer(
        options.observe,
        positiveInteger('observerTimeoutMs', options.observerTimeoutMs ?? 3000),
      )
    : undefined;
  const journalGuidance =
    config.researchTools === true && session?.eventsPath
      ? `Run journal (JSON path): ${JSON.stringify(session.eventsPath)}\nRead relevant JSONL events to recover original tool execution times and observations. Event timestamps are not simultaneous page snapshots; never replace missing capture times with report time.\n`
      : '';
  const lexmountPromptBlocks = [
    FAST_WAIT_PROMPT_JS,
    config.lexmount?.batchRead !== false ? BATCH_READ_PROMPT_JS : '',
    config.llmapiWebextract || config.lexmount?.hostWebextract ? WEBEXTRACT_PROMPT_JS : '',
    config.lexmount?.actionReceipts !== false ? ACTION_RECEIPTS_PROMPT_JS : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const agent = new Agent({
    // Let the model provider manage its own prompt cache keys.
    streamFn: deadlineStream(
      (selected, request, settings) => {
        retryAfterMs = undefined;
        const base = settings?.fetch ?? globalThis.fetch;
        return config.streamFn(selected, redact(request, config.redact ?? []), {
          ...settings,
          // The provider's Retry-After for provider retries; pi-ai keeps response headers of failures to itself.
          fetch: async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
            const response = await base(input, init);
            if (!response.ok) retryAfterMs = retryAfter(response.headers);
            return response;
          },
          maxTokens: Math.min(selected.maxTokens, 32768, Math.floor(selected.contextWindow * 0.15)),
          ...(delivering() && keepTools ? { toolChoice: deliveryChoice } : {}),
        });
      },
      // the first event within modelTimeoutMs, idle gaps within modelIdleTimeoutMs (120 s),
      // and the whole stream within modelStreamTimeoutMs, none past the delivery turn's start (or run end).
      () => {
        const left = Math.max(1000, timeLeft());
        return {
          firstEventMs: Math.min(config.modelTimeoutMs ?? 300_000, left),
          idleEventMs: Math.min(config.modelIdleTimeoutMs ?? 120_000, left),
          totalMs: Math.min(config.modelStreamTimeoutMs ?? 930_000, left),
        };
      },
    ),
    initialState: {
      model,
      messages: session?.messages ?? [],
      systemPrompt: `${SYSTEM_PROMPT}${downloadsPrompt(launchesBrowser(config.browser) ? 'local' : config.browser?.kind === 'chrome' ? undefined : 'remote')}${config.mode === 'ultrafast' ? AX_PROMPT : ''}${config.llmapiSearch ? `\n${LLMAPI_SEARCH_PROMPT_JS}\n` : ''}${lexmountPromptBlocks ? `\n${lexmountPromptBlocks}\n` : ''}\nWorkspace directory (JSON string): ${JSON.stringify(workspace)}. Relative file-tool paths and the JavaScript working directory start here. Save deliverables inside this directory; files outside it are not included by Onsight.files(). Use relative paths or the exact workspace value, not a guessed parent directory.\n${journalGuidance}${config.sensitiveData ? `Named secrets (values withheld): ${JSON.stringify(Object.fromEntries(Object.entries(config.sensitiveData).map(([name, entry]) => [name, entry.domains])))}. Use await fillSecret(name, backendNodeId, page) on an input found in the AX tree. Never read back, print or save credentials.\n` : ''}${config.instructions ?? ''}`,
      thinkingLevel: config.reasoning ?? 'medium',
      tools: [
        javascript,
        finish,
        finishFromJs,
        ...(config.researchTools
          ? researchTools(
              workspace,
              config.shellTimeoutMs ?? config.cellTimeoutMs ?? DEFAULT_CELL_TIMEOUT_MS,
              config.shellEnv,
              // Like common coding agents: two minutes unless the command asks for longer.
              config.shellTimeoutMs ? Math.min(config.shellTimeoutMs, 120_000) : undefined,
            )
          : []),
        ...(config.tools ?? []),
      ],
    },
    toolExecution: 'sequential',
    transformContext: async (messages, signal) => {
      refreshToolBudget();
      let failures = 0;
      let recovering = false;
      const usage = () =>
        [retriedUsage, ...context.usage].reduce(
          addUsage,
          sumUsage(messages.slice(previousMessages)),
        );
      const recovery = async (state: 'waiting' | 'resumed') => {
        let attempts = 0;
        while (true) {
          signal?.throwIfAborted();
          context.beforeSummary?.();
          try {
            await bounded(
              () => session?.checkpoint?.(conversation(context.project(messages)), usage()),
              hookTimeout,
              signal,
            );
            await bounded(
              () =>
                options.onContextRecovery?.(
                  {
                    state,
                    context: {
                      ...context.measure(messages, agent.state.systemPrompt),
                      compactionFailures,
                      ...(lastCompactionFailure ? { lastCompactionFailure } : {}),
                    },
                  },
                  signal,
                ),
              hookTimeout,
              signal,
            );
            return;
          } catch {
            signal?.throwIfAborted();
            if (warnings.length < 32)
              warnings.push('Context recovery checkpoint unavailable; retrying.');
            await delay(
              Math.min(
                30000,
                (config.compactionRetryDelayMs ?? 1000) * 2 ** Math.min(attempts++, 5),
              ),
              undefined,
              { signal },
            );
          }
        }
      };
      context.beforeSummary = () => {
        signal?.throwIfAborted();
        if (options.maxCostUsd !== undefined && usage().cost.total >= options.maxCostUsd) {
          stopped = 'cost_limit';
          throw new Error('Cost limit reached during context preparation.');
        }
      };
      context.prune(messages);
      context.trim(messages, agent.state.systemPrompt);
      while (options.compaction !== false && context.baseFits(agent.state.systemPrompt)) {
        signal?.throwIfAborted();
        if (options.maxCostUsd !== undefined && usage().cost.total >= options.maxCostUsd) {
          stopped = 'cost_limit';
          throw new Error('Cost limit reached during context preparation.');
        }
        try {
          if (context.needsCompaction(messages, agent.state.systemPrompt)) {
            const { chars, tokens } = context.measure(messages, agent.state.systemPrompt);
            beforeCompaction = { chars, tokens };
          }
          await context.prepare(messages, agent.state.systemPrompt, signal);
          if (options.maxCostUsd !== undefined && usage().cost.total >= options.maxCostUsd) {
            stopped = 'cost_limit';
            throw new Error('Cost limit reached during context preparation.');
          }
          break;
        } catch (error) {
          signal?.throwIfAborted();
          if (stopped) throw error;
          const message = error instanceof Error ? error.message : String(error);
          compactionFailures++;
          failures++;
          lastCompactionFailure = /Model stream exceeded/.test(message)
            ? 'timeout'
            : /reduce|fit the context budget/.test(message)
              ? 'not_reduced'
              : 'error';
          if (warnings.length < 32)
            warnings.push('Compaction unavailable; original evidence retained.');
          if (!context.force && context.fits(messages, agent.state.systemPrompt)) break;
          if (options.maxCostUsd !== undefined && usage().cost.total >= options.maxCostUsd) {
            stopped = 'cost_limit';
            throw new Error('Cost limit reached during context preparation.');
          }
          if (!recovering) {
            recovering = true;
            await recovery('waiting');
          }
          await delay(
            Math.min(
              30000,
              (config.compactionRetryDelayMs ?? 1000) * 2 ** Math.min(failures - 1, 5),
            ),
            undefined,
            { signal },
          );
        }
      }
      if (recovering) await recovery('resumed');
      signal?.throwIfAborted();
      if (!context.fits(messages, agent.state.systemPrompt)) {
        stopped = 'context_limit';
        throw new Error('Context limit reached; checkpoint files and transcript retained.');
      }
      return context.project(messages);
    },
    prepareRequest: async ({ context: current }, signal) => {
      if (!config.beforeModelTurn) return undefined;
      const turnGate = await bounded(
        () => config.beforeModelTurn!({ step: Math.max(1, steps) }, signal),
        hookTimeout,
        signal,
      );
      let mutated = false;
      const nextMessages = [...current.messages];
      let nextTools = current.tools;
      if (turnGate?.notes && turnGate.notes.length > 0) {
        nextMessages.push({
          role: 'user',
          content: turnGate.notes.join('\n'),
          timestamp: Date.now(),
        });
        mutated = true;
      }
      if (!finalizing && (turnGate?.browserGone || deliveryDue(nextMessages))) {
        finalizing = true;
        const promptText = turnGate?.browserGone
          ? 'The browser session became unavailable. Deliver the verified result you have so far now with finish/finish_from_js. Do not perform more browser actions. If the task is not fully finished as requested, set success=false.'
          : DELIVER_NOW;
        nextMessages.push({ role: 'user', content: promptText, timestamp: Date.now() });
        if (!keepTools) {
          agent.state.tools = [finish, finishFromJs];
          nextTools = [finish, finishFromJs];
        }
        mutated = true;
      }
      if (!mutated) return undefined;
      agent.state.messages = nextMessages;
      return {
        context: {
          ...current,
          messages: nextMessages,
          ...(nextTools !== undefined ? { tools: nextTools } : {}),
        },
      };
    },
    prepareNextTurnWithContext: ({ context: current }) => {
      if (!finalizing && deliveryDue(current.messages)) {
        finalizing = true;
        current.messages.push({ role: 'user', content: DELIVER_NOW, timestamp: Date.now() });
        if (!keepTools) {
          agent.state.tools = [finish, finishFromJs];
          return { context: { ...current, tools: [finish, finishFromJs] } };
        }
      }
      return undefined;
    },
    beforeToolCall: async (call, signal) => {
      await session?.control.checkpoint(signal);
      if (completion || stopped || signal?.aborted)
        return { block: true, reason: 'The run has ended.', terminate: true };
      if (!delivering() && deliveryDue(agent.state.messages) && !deliveryTools.includes(call.toolCall.name)) {
        finalizing = true;
        if (!keepTools) agent.state.tools = [finish, finishFromJs];
        return { block: true, reason: NO_TIME };
      }
      if (delivering() && !deliveryTools.includes(call.toolCall.name))
        return { block: true, reason: 'Only finish or finish_from_js can run now.' };
      const split = deliveryTools.includes(call.toolCall.name)
        ? splitDelivery(call.assistantMessage, call.toolCall.id, call.toolCall.name)
        : undefined;
      if (split) return { block: true, reason: split };
      if (!config.beforeToolCall) return undefined;
      const hookRes = await bounded(() => config.beforeToolCall!(call, signal), hookTimeout, signal);
      if (completion || stopped || signal?.aborted)
        return { block: true, reason: 'The run has ended.', terminate: true };
      if (hookRes?.block) return hookRes;
      // A long online pause or HITL handoff inside beforeToolCall may have crossed deliveryAt.
      if (!delivering() && deliveryDue(agent.state.messages) && !deliveryTools.includes(call.toolCall.name)) {
        finalizing = true;
        if (!keepTools) agent.state.tools = [finish, finishFromJs];
        return { block: true, reason: NO_TIME };
      }
      return hookRes;
    },
    afterToolCall: async (call, signal) => {
      const failure = cellFailures.get(call.toolCall.id);
      cellFailures.delete(call.toolCall.id);
      const evidence = failure
        ? {
            content: [...call.result.content, ...failure.result.images],
            details: {
              outputFile: failure.result.outputFile,
              targetId: failure.result.targetId,
              observationTargetId: failure.result.observationTargetId,
              stateReset: failure.stateReset,
            },
          }
        : undefined;
      // Completion validation belongs in validateResult, not a post-effect override.
      if (
        !config.afterToolCall ||
        call.toolCall.name === 'finish' ||
        call.toolCall.name === 'finish_from_js'
      )
        return evidence;
      const observed = evidence ? { ...call, result: { ...call.result, ...evidence } } : call;
      const override = await bounded(
        () => config.afterToolCall!(observed, signal),
        hookTimeout,
        signal,
      );
      return { ...evidence, ...override };
    },
    finishTurn: ({ message, context, toolResults }): { action: 'end' } | undefined => {
      // Error and aborted responses are hard exits; the old shouldStopAfterTurn never saw them.
      if (message.stopReason === 'error' || message.stopReason === 'aborted') return undefined;
      if (completion || stopped) return { action: 'end' };
      if (checkBudgets(context.messages, agent.state.systemPrompt, message.stopReason !== 'stop'))
        return { action: 'end' };
      if (
        finishRepairs === 1 &&
        toolResults.some((result) => result.isError && deliveryTools.includes(result.toolName))
      ) {
        finishRepairs++;
        return undefined;
      }
      return finishRepairs > 0 ? { action: 'end' } : undefined;
    },
  });
  refreshToolBudget();
  // Pi prepends the prompt as a system message; this run's messages start after it and the history.
  previousMessages = agent.state.messages.length;
  if (session) {
    session.control.steer = (text) =>
      agent.steer({ role: 'user', content: text, timestamp: Date.now() });
    session.control.compact = () => {
      if (options.compaction === false) throw new Error('Compaction is disabled for this run.');
      context.force = true;
    };
  }
  agent.subscribe((event) => {
    if (event.type === 'turn_start') steps++;
  });
  if (options.onEvent)
    agent.subscribe((event, signal) =>
      bounded(() => options.onEvent!(event, signal), hookTimeout, signal),
    );
  agent.subscribe((event) => {
    if (event.type === 'tool_execution_end') observer?.push(event);
  });
  const runAbort = new AbortController();
  const cancel = () => {
    stopped = 'cancelled';
    runAbort.abort();
    agent.abort();
  };
  options.signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    stopped = 'timeout';
    runAbort.abort();
    agent.abort();
  }, timeoutMs);
  /** One failed model response: retry the inference (never its tool calls). Returns whether the run went on. */
  const recover = async (): Promise<boolean> => {
    const failed = agent.state.messages.at(-1);
    if (completion || stopped || options.signal?.aborted) return false;
    if (failed?.role !== 'assistant' || failed.stopReason !== 'error') return false;
    const message = failed.errorMessage ?? '';
    const drop = () => {
      addUsage(retriedUsage, failed.usage);
      agent.state.messages = agent.state.messages.slice(0, -1);
    };
    if (
      options.compaction !== false &&
      contextWindowError(message) &&
      !checkBudgets(agent.state.messages, agent.state.systemPrompt)
    ) {
      drop();
      context.force = true;
      providerRetries++;
      await agent.continue();
      return true;
    }
    // a model timeout starts a new step (the delivery turn when its time has come)
    // instead of ending the run. The deadline never runs past the delivery turn, so this is bounded by the budgets.
    const timedOut = MODEL_TIMEOUT.exec(message);
    if (timedOut && !checkBudgets(agent.state.messages, agent.state.systemPrompt)) {
      drop();
      providerRetries++;
      let note = `The model request got no answer within ${(Number(timedOut[1]) / 1000).toFixed(1)} s.`;
      if (!delivering() && deliveryDue(agent.state.messages)) {
        finalizing = true;
        note += `\n\n${DELIVER_NOW}`;
        if (!keepTools) agent.state.tools = [finish, finishFromJs];
      }
      await agent.prompt({ role: 'user', content: note, timestamp: Date.now() });
      return true;
    }
    // Up to MAX_PROVIDER_RETRIES (6) retries per run on transient provider/stream errors, honoring Retry-After.
    if (
      transientAttempts < MAX_PROVIDER_RETRIES &&
      transientModelError(message) &&
      !checkBudgets(agent.state.messages, agent.state.systemPrompt)
    ) {
      const backoffDefault = Math.min(1000 * 2 ** transientAttempts, 15_000);
      transientAttempts++;
      providerRetries++;
      drop();
      const wait = Math.min(
        retryAfterMs ?? retryHint(message) ?? backoffDefault,
        60_000,
        Math.max(0, timeLeft()),
      );
      if (wait > 0) await delay(wait, undefined, { signal: options.signal });
      if (stopped || options.signal?.aborted) return false;
      await agent.continue();
      return true;
    }
    return false;
  };
  let error: string | undefined;
  try {
    if (options.signal?.aborted) stopped = 'cancelled';
    else if (!context.baseFits(agent.state.systemPrompt)) stopped = 'context_limit';
    else if (
      !checkBudgets(
        [...agent.state.messages, { role: 'user', content: task, timestamp: Date.now() }],
        agent.state.systemPrompt,
      )
    ) {
      await agent.prompt(task);
      while (await recover());
      // A budget that ran out on this very reply does not discard it: the reply is the delivery.
      const spent = () =>
        stopped === undefined || stopped === 'max_steps' || stopped === 'cost_limit';
      const replyText = () => {
        const ending = agent.state.messages.at(-1);
        return !completion &&
          spent() &&
          ending?.role === 'assistant' &&
          ending.stopReason === 'stop'
          ? ending.content
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join('\n')
          : undefined;
      };
      /** A text reply as a result value: the text for a string schema, else its JSON; undefined when not JSON. Text
       * with no letter or digit is no answer where nothing can follow it (an empty reply never completes a run). */
      const textValue = (text: string, last: boolean): unknown => {
        if (last && !ALNUM.test(text)) return undefined;
        if (stringSchema) return text;
        try {
          return JSON.parse(text);
        } catch {
          return undefined;
        }
      };
      // for a string schema a plain-text reply is the answer (the repair cost one extra request on
      // ~95% of gpt-6-luna runs), and on the delivery-only turn JSON text is for a structured one. Otherwise a
      // structured schema, or a tool call written as text, gets the delivery repair.
      const reply = replyText();
      const replyValue =
        reply !== undefined && !TOOL_CALL_MARKUP.test(reply) && (stringSchema || finalizing)
          ? textValue(reply, stopped !== undefined)
          : undefined;
      let problem = '';
      if (replyValue !== undefined) {
        try {
          await acceptResult(replyValue, runAbort.signal, undefined, stopped !== undefined, false);
          if (!runAbort.signal.aborted) stopped = undefined;
        } catch (cause) {
          if (options.signal?.aborted || runAbort.signal.aborted) throw cause;
          problem = `\n${cause instanceof Error ? cause.message : String(cause)}`;
        }
      }
      // One delivery-only repair. The original timer, transcript and budgets remain in force.
      if (reply !== undefined && !completion && !stopped) {
        const note = TOOL_CALL_MARKUP.test(reply)
          ? 'That reply wrote a tool call as text; it was not run. '
          : '';
        const repair: AgentMessage = {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `${note}The run ended without a validated delivery. Use finish_from_js for an existing result or finish for a concise answer. Preserve all verified records; report missing evidence honestly. Do not repeat browser actions. This is the single delivery repair; one correction may follow a rejected delivery.${problem}`,
            },
          ],
          timestamp: Date.now(),
        };
        if (!keepTools) agent.state.tools = [finish, finishFromJs];
        if (!checkBudgets([...agent.state.messages, repair], agent.state.systemPrompt)) {
          finishRepairs = 1;
          await agent.prompt(repair);
          while (await recover());
          // After the repair turn, text is accepted when it is a valid result (JSON for a structured schema).
          const late = replyText();
          const value =
            late !== undefined && !TOOL_CALL_MARKUP.test(late) ? textValue(late, true) : undefined;
          // Nothing follows the repair turn: a delivery problem is noted, not refused.
          if (value !== undefined)
            await acceptResult(value, runAbort.signal, undefined, true, false).then(
              () => {
                if (!runAbort.signal.aborted) stopped = undefined;
              },
              () => {},
            );
        }
      }
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
    stopped ??= 'error';
  } finally {
    clearTimeout(timer);
    await observer?.close(stopped === 'cancelled' || stopped === 'timeout');
    warnings.push(...(observer?.warnings ?? []));
    options.signal?.removeEventListener('abort', cancel);
    // Saved history excludes the system message so a restored run gets the current prompt;
    // the second argument preserves the full uncompacted run transcript for evidence binding.
    session?.save(
      conversation(context.project(agent.state.messages)),
      conversation(agent.state.messages.slice(previousMessages)),
    );
    session?.control.finish();
  }
  const last = agent.state.messages.slice(previousMessages).findLast((m) => m.role === 'assistant');
  // A failed delivery repair must not erase useful text from the original ending.
  const text =
    agent.state.messages
      .slice(previousMessages)
      .filter((m) => m.role === 'assistant')
      .map((m) =>
        m.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n'),
      )
      .findLast((value) => value.trim().length > 0) ?? '';
  const usage = sumUsage(agent.state.messages.slice(previousMessages));
  for (const extra of [retriedUsage, ...context.usage]) {
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'totalTokens'] as const)
      usage[key] += extra[key];
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'total'] as const)
      usage.cost[key] += extra.cost[key];
  }
  const metrics = {
    steps,
    finishRepairs,
    durationMs: Date.now() - start,
    usage,
    compactions: context.compactions,
    context: {
      ...context.measure(agent.state.messages, agent.state.systemPrompt),
      compactionFailures,
      ...(lastCompactionFailure ? { lastCompactionFailure } : {}),
      ...(beforeCompaction ? { beforeCompaction } : {}),
    },
    providerRetries,
    ...(deliveryGuardFired ? { deliveryGuardFired: true } : {}),
    ...(deliveryGuardRejected !== undefined ? { deliveryGuardRejected } : {}),
    ...(deliverySelfCheckFired ? { deliverySelfCheckFired: true } : {}),
    ...(completion && verdict !== undefined ? { success: verdict } : {}),
    ...(warnings.length ? { warnings } : {}),
    workspace,
    model: config.model,
  };
  if (completion && !stopped) return { ...metrics, status: 'completed', ...completion };
  if (
    last?.role === 'assistant' &&
    (last.stopReason === 'error' || last.stopReason === 'aborted')
  ) {
    stopped ??= 'error';
    error ??= last.errorMessage ?? 'Model request failed.';
  }
  const finalStatus: StopReason = stopped ?? 'incomplete';
  const effectivePartial = runtime.partial
    ? structuredClone(runtime.partial)
    : readDiskPartialFallback(workspace);
  let rescuedText = '';
  if (
    finalStatus === 'max_steps' ||
    finalStatus === 'timeout' ||
    finalStatus === 'error' ||
    finalStatus === 'incomplete'
  ) {
    const assembled = assembleResearchAnswers(workspace);
    if (assembled && (effectivePartial === undefined || isResearchSection(effectivePartial.value))) {
      rescuedText = assembled;
    } else if (
      effectivePartial?.value !== undefined &&
      effectivePartial.value !== null &&
      !holdsNothing(effectivePartial.value)
    ) {
      rescuedText =
        typeof effectivePartial.value === 'string'
          ? effectivePartial.value.trim()
          : (JSON.stringify(effectivePartial.value) ?? '');
    }
  }
  const observation = agent.state.messages
    .slice(previousMessages)
    .findLast((m) => m.role === 'toolResult');
  const fallback =
    observation?.role === 'toolResult'
      ? observation.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n')
      : '';
  return {
    ...metrics,
    status: finalStatus,
    text: rescuedText || text || (fallback ? `Last tool observation (unfinished):\n${fallback}` : ''),
    ...(completion
      ? { partial: { value: completion.output } }
      : effectivePartial
        ? { partial: effectivePartial }
        : {}),
    ...(error ? { error } : {}),
  };
}
