/**
 * LiteLLM and DeepSeek payload adaptation.
 * Zero `node:*` imports.
 */

/** Register hostnames that require LiteLLM's allowed_openai_params override. */
export const LITELLM_GATEWAY_HOSTS = new Set<string>();

const RESERVED_EXTRA_BODY_KEYS = new Set([
  'model',
  'messages',
  'tools',
  'stream',
  'reasoning_effort',
  'thinking',
]);

export function isDeepSeekModel(model: string): boolean {
  const leaf = model.split('/').pop() ?? model;
  return leaf.toLowerCase().startsWith('deepseek-');
}

export interface LiteLLMPayloadOptions {
  modelId: string;
  baseUrl: string;
  reasoningEffort?:
    | 'off'
    | 'minimal'
    | 'low'
    | 'medium'
    | 'high'
    | 'max'
    | 'xhigh'
    | 'none'
    | undefined;
  extraBody?: Record<string, unknown> | undefined;
}

/**
 * Mutates/returns an OpenAI Chat Completions JSON payload with exact LiteLLM + DeepSeek rules:
 * 1. Validates and merges `extraBody` without overriding reserved protocol fields.
 * 2. Sets `reasoning_effort` on the wire for DeepSeek models (mapping `xhigh` -> `max` if needed).
 * 3. Adds reasoning_effort to allowed_openai_params for explicitly registered LiteLLM hosts.
 */
export function applyLiteLLMPayload(
  payload: Record<string, unknown>,
  options: LiteLLMPayloadOptions,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...payload };

  if (options.extraBody) {
    for (const key of Object.keys(options.extraBody)) {
      if (RESERVED_EXTRA_BODY_KEYS.has(key)) {
        throw new Error(`extraBody cannot override reserved field: ${key}`);
      }
      out[key] = options.extraBody[key];
    }
  }

  const effort =
    options.reasoningEffort === 'xhigh'
      ? 'max'
      : options.reasoningEffort === 'minimal'
        ? 'low'
        : options.reasoningEffort === 'off'
          ? 'none'
          : options.reasoningEffort;

  if (isDeepSeekModel(options.modelId) && effort && effort !== 'none') {
    out.reasoning_effort = effort;
  } else if (effort && effort !== 'none' && out.reasoning_effort === undefined) {
    out.reasoning_effort = effort;
  }

  let hostname = '';
  try {
    hostname = new URL(options.baseUrl).hostname.toLowerCase();
  } catch {
    hostname = '';
  }

  if (LITELLM_GATEWAY_HOSTS.has(hostname)) {
    // LiteLLM's OpenAI Chat Completions route uses `reasoning_effort` + `allowed_openai_params`
    // together. Strip `thinking` injected by pi-ai's native DeepSeek preset.
    delete out.thinking;
    if (out.reasoning_effort !== undefined) {
      const existing = Array.isArray(out.allowed_openai_params)
        ? out.allowed_openai_params.filter((v): v is string => typeof v === 'string')
        : [];
      out.allowed_openai_params = [...new Set([...existing, 'reasoning_effort'])];
    }
  }

  return out;
}
