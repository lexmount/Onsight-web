import type {
  AgentEvent,
  AgentState,
  StreamFn,
  ThinkingLevel,
  BeforeToolCallContext,
  BeforeToolCallResult,
  AfterToolCallContext,
  AfterToolCallResult,
} from '@earendil-works/pi-agent-core';
import type { Models, Usage } from '@earendil-works/pi-ai';
import type { RecordingOptions } from './recording.js';
import type { DomainOptions, SensitiveData } from './policy.js';
import type { BrowserOptions } from './browser.js';

export interface OnsightOptions extends DomainOptions {
  /** 'ultrafast' adds the `bu` helpers (page state and actions by accessibility-tree id, short page-settle waits) to the REPL. */
  mode?: 'default' | 'ultrafast';
  /** Search endpoint. The host sends POST requests containing query and count. */
  llmapiSearch?: {
    apiKey: string;
    url: string;
    onSearch?: (event: import('./core/index.js').SearchTelemetryEvent) => void;
    onResult?: (callNumber: number, payload: import('./core/index.js').SearchArchivePayload) => void;
  };
  /**
   * Host-isolated WebExtract structured DOM extraction client.
   * An API key requires an explicit endpoint URL. Without a key, extraction is local.
   * URL inputs still fetch the requested page.
   */
  llmapiWebextract?: {
    apiKey?: string | undefined;
    url?: string | undefined;
    maxConcurrency?: number | undefined;
    onExtract?: ((event: import('./core/index.js').WebExtractTelemetryEvent) => void) | undefined;
    onArchive?:
      | ((callNumber: number, payload: import('./core/index.js').WebExtractArchivePayload) => void)
      | undefined;
  };
  /** Lexmount worker capabilities (recorder, health guard, inline approval policy, budget & skill switches). */
  lexmount?: import('./protocol.js').LexmountWorkerOptions;
  /** Mid-cell inline high-risk action approval handler (`pauseTimer = true` while waiting for human). */
  inlineApprovalHandler?: (
    context: import('./core/index.js').ApprovalActionContext & {
      summary?: string | undefined;
      instructions?: string | undefined;
    },
  ) => Promise<{ approved: boolean; response?: string | undefined; note?: string | undefined }>;
  /** Enable unbounded hook timeouts for online PauseGate / HITL execution. */
  onlineHooks?: boolean;
  /** Before each LLM turn (`prepareRequest`). Used by online PauseGate / BrowserHealthGuard. */
  beforeModelTurn?: (
    context: { step: number },
    signal?: AbortSignal,
  ) => Promise<
    | {
        notes?: string[] | undefined;
        browserGone?: boolean | undefined;
        stopping?: boolean | undefined;
      }
    | undefined
  >;
  /** Enable zero-tax complex-task pre-delivery self-check when >= 4 requirements are present (default true). */
  deliverySelfCheck?: boolean;
  /** Mid-stream idle gap timeout in ms before aborting a stalled model stream (default 120000 ms). */
  modelIdleTimeoutMs?: number;
  /** Extra JSON fields merged into outbound OpenAI-compatible Chat Completions payloads (LiteLLM gateway). */
  extraBody?: Record<string, unknown>;
  sensitiveData?: SensitiveData;
  /** Provider and model ID from the model registry, e.g. openai/gpt-5.4. */
  model: string;
  /**
   * After each run that took steps, one low-effort request to the run's own model judges it:
   * result.judgement, its cost added to usage. Disabled by default. Set judge to true to opt in.
   */
  judge?: boolean;
  /** The user's own success criteria for the judge. */
  judgeContext?: string;
  browser?: BrowserOptions;
  /** Headers, such as a User-Agent, for each CDP request and dial, also after reconnect() and redirects, so put no secret. */
  cdpHeaders?: Record<string, string>;
  /** Persistent output directory. Defaults to a new OS temporary directory. */
  workspace?: string;
  /** Supply a Pi collection for custom providers or freshly released model definitions. */
  models?: Models;
  reasoning?: ThinkingLevel;
  /** Opt-in Pi read/write/edit/bash tools. Not a filesystem sandbox. */
  researchTools?: boolean;
  /** Extra environment for the research bash tool. Pass only values the agent may read. */
  shellEnv?: Record<string, string>;
  /** Longest a research bash command may run; commands default to two minutes within it. */
  shellTimeoutMs?: number;
  /** Let the agent move to another browser with reconnect(cdpUrl), e.g. one the host provisioned. */
  browserSwitching?: boolean;
  /** The browser is the agent's alone (e.g. a host-provisioned cloud browser): its empty tab is taken over instead of opening another. */
  dedicatedBrowser?: boolean;
  /** Activate the tab the agent drives after each cell, for hosts that act on the focused tab. */
  focusTab?: boolean;
  tools?: AgentState['tools'];
  instructions?: string;
  /** One CDP command. Default 20000 ms. */
  operationTimeoutMs?: number;
  /** One JavaScript cell. Default 120000 ms. */
  cellTimeoutMs?: number;
  /** Connection setup until the model's first stream event. Default 300000 ms. A timeout starts a new step. */
  modelTimeoutMs?: number;
  /** Whole model response while events flow. Default 930000 ms. */
  modelStreamTimeoutMs?: number;
  /** Whole compaction response. Default 120000 ms; original context survives failure. */
  compactionTimeoutMs?: number;
  /** Initial context-recovery backoff; doubles up to 30 seconds within the run deadline. */
  compactionRetryDelayMs?: number;
  maxOutputChars?: number;
  /** Before each tool call. Return {block:true, reason} to deny it. */
  beforeToolCall?: (
    context: BeforeToolCallContext,
    signal?: AbortSignal,
  ) => Promise<BeforeToolCallResult | undefined>;
  /** Advanced transport override; useful for deterministic tests or a model gateway. */
  streamFn?: StreamFn;
  /** Named values to redact from saved text/events. Does not redact screenshots. */
  redact?: string[];
  log?: false | 'pretty' | 'json';
  hookTimeoutMs?: number;
  afterToolCall?: (
    context: AfterToolCallContext,
    signal?: AbortSignal,
  ) => Promise<AfterToolCallResult | undefined>;
  /** Return feedback to reject a schema-valid result and let the agent correct it. */
  validateResult?: (output: unknown, signal?: AbortSignal) => Promise<string | void>;
  /** Restore a versioned transcript. Browser profile and JS heap are separate. */
  historyFile?: string;
  recording?: boolean | RecordingOptions;
  /** Show temporary orange corner brackets on the element just clicked or typed into. Default false. */
  highlightActions?: boolean;
}
/** Per-run context controls. Unset fields use the defaults below. */
export interface ContextSettings {
  /** Screenshots kept when old ones are pruned. Default 2. */
  keepScreenshots?: number;
  /**
   * Old screenshots are pruned in one batch once more than this many tool results carry one, so the cached
   * prompt prefix stays unchanged between prunes. Default 20. Set it to keepScreenshots to
   * prune on every new screenshot.
   */
  pruneScreenshotsAt?: number;
  /** Trim old screenshots and long tool output in one batch when the context reaches this many tokens. */
  trimAtTokens?: number;
  /** Compact when the context reaches this many tokens. Default 65% of the model window. */
  compactAtTokens?: number;
}
export interface RunOptions {
  /** Model turns. Default 100. */
  maxSteps?: number;
  context?: ContextSettings;
  /** Whole run. Default 1700000 ms. */
  timeoutMs?: number;
  /** Soft threshold: checked between model turns. May exceed by one response. */
  maxCostUsd?: number;
  /** Automatically summarize older context with Pi; false retains hard-stop behavior. */
  compaction?: boolean;
  /** Explicit character cap; defaults to 340,000 characters (`DEFAULT_MAX_CONTEXT_CHARS`). */
  maxContextChars?: number;
  /** Enable zero-tax complex-task pre-delivery self-check when >= 4 requirements exist (default true). */
  deliverySelfCheck?: boolean;
  /** Durability barrier after the local checkpoint; failures retry within run budgets before inference. */
  onContextRecovery?: (
    event: { state: 'waiting' | 'resumed'; context: ContextMetrics },
    signal?: AbortSignal,
  ) => void | Promise<void>;
  signal?: AbortSignal;
  /** Best-effort nonblocking observations. Coalesces under load; honor the abort signal. */
  observe?: (event: AgentEvent, signal: AbortSignal) => void | Promise<void>;
  observerTimeoutMs?: number;
  /** Pi lifecycle events. Async listeners apply backpressure; keep them bounded. */
  onEvent?: (event: AgentEvent, signal: AbortSignal) => void | Promise<void>;
}
export type StopReason =
  'max_steps' | 'timeout' | 'cancelled' | 'cost_limit' | 'context_limit' | 'incomplete' | 'error';
export interface ContextMetrics {
  chars: number;
  tokens: number;
  maxChars: number;
  maxTokens: number;
  compactionFailures: number;
  lastCompactionFailure?: 'timeout' | 'not_reduced' | 'error';
  beforeCompaction?: { chars: number; tokens: number };
}
export interface RunMetrics {
  context?: ContextMetrics;
  /** Delivery repair turns taken within the original budgets: zero, one, or two. */
  finishRepairs: number;
  compactions?: number;
  providerRetries?: number;
  /** The agent's own verdict from finish/finish_from_js({success}), when it gave one. Not verification. */
  success?: boolean;
  /** The judge's verdict on the run, when judge is on and it answered. */
  judgement?: import('./judge.js').Judgement;
  steps: number;
  durationMs: number;
  usage: Usage;
  /** Estimated USD cost from usage.cost.total, including judging and compaction. */
  costUsd?: number;
  /** Absolute paths of files the browser saved in workspace/downloads during this run. */
  downloads?: string[];
  workspace: string;
  /** Approximate token costs from the configured model catalog, not an invoice. */
  model: string;
  runId?: string;
  historyPath?: string;
  eventsPath?: string;
  recordingPath?: string;
  /** Auxiliary recording/history persistence failures; delivered output remains available. */
  warnings?: string[];
  deliveryGuardFired?: boolean;
  deliveryGuardRejected?: string;
  deliverySelfCheckFired?: boolean;
}
export type RunResult<T = string> = RunMetrics &
  (
    | { status: 'completed'; output: T; text: string }
    | {
        status: StopReason;
        output?: never;
        text: string;
        error?: string;
        partial?: { path?: string; value: unknown };
      }
  );
