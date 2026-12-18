/**
 * Platform-independent inline high-risk action approval policy detector.
 * Evaluates semantic UI actions, CDP events, and HTTP mutations against default and configurable
 * high-risk patterns (payments, purchases, fund transfers, account deletion, production-destructive
 * actions, and non-GET requests to protected domains) when `config.enabled === true`.
 * Zero `node:*` imports.
 */

import type { ApprovalActionContext, ApprovalRiskLevel } from './transport.js';

export type InlineApprovalCategory =
  | 'none'
  | 'disabled'
  | 'allowlisted'
  | 'payment_or_purchase'
  | 'fund_transfer'
  | 'destructive_account_or_data'
  | 'protected_domain_mutation'
  | 'custom_keyword_or_pattern'
  | 'explicit_high_risk';

export interface InlineApprovalActionInput {
  layer?: ApprovalActionContext['layer'] | (string & {}) | undefined;
  kind?: ApprovalActionContext['kind'] | (string & {}) | undefined;
  url?: string | undefined;
  domain?: string | undefined;
  method?: string | undefined;
  targetRole?: string | undefined;
  targetLabel?: string | undefined;
  detail?: string | undefined;
  text?: string | undefined;
  selector?: string | undefined;
  risk?: ApprovalRiskLevel | undefined;
}

export interface InlineApprovalPolicyConfig {
  enabled?: boolean | undefined;
  includeDefaultRules?: boolean | undefined;
  highRiskKeywords?: readonly string[] | undefined;
  highRiskPatterns?: readonly (string | RegExp)[] | undefined;
  protectedDomains?: readonly string[] | undefined;
  allowlistedDomains?: readonly string[] | undefined;
  requireApprovalOnUpload?: boolean | undefined;
  minimumAutoTriggerRisk?: 'high' | 'critical' | undefined;
}

export interface InlineApprovalEvaluation {
  requiresApproval: boolean;
  risk: ApprovalRiskLevel;
  category: InlineApprovalCategory;
  matchedRule?: string;
  summary: string;
  instructions: string;
}

interface BuiltinRiskRule {
  readonly id: string;
  readonly category:
    | 'payment_or_purchase'
    | 'fund_transfer'
    | 'destructive_account_or_data';
  readonly risk: 'high' | 'critical';
  readonly label: string;
  readonly pattern: RegExp;
}

export const DEFAULT_HIGH_RISK_ACTION_RULES: readonly BuiltinRiskRule[] = [
  {
    id: 'payment_commitment',
    category: 'payment_or_purchase',
    risk: 'critical',
    label: 'payment or purchase commitment',
    pattern:
      /\b(?:place\s+(?:your\s+)?order|complete\s+(?:your\s+)?(?:purchase|order|payment)|confirm\s+(?:&|and)?\s*pay|confirm\s+(?:purchase|payment|order)|submit\s+(?:payment|order)|authorize\s+payment|pay\s+now|buy\s+(?:it\s+)?now|checkout\s+now|subscribe\s+now|pay\s+[$£€¥₹]\s*\d)/i,
  },
  {
    id: 'fund_transfer',
    category: 'fund_transfer',
    risk: 'critical',
    label: 'financial transfer or withdrawal',
    pattern:
      /\b(?:wire\s+transfer|transfer\s+(?:funds|money)|send\s+(?:money|funds|payment|crypto)|confirm\s+(?:transfer|withdrawal)|withdraw\s+funds|approve\s+transaction|sign\s+transaction)\b/i,
  },
  {
    id: 'account_deletion',
    category: 'destructive_account_or_data',
    risk: 'critical',
    label: 'account deletion or termination',
    pattern:
      /\b(?:delete\s+(?:my\s+|your\s+|this\s+)?account|close\s+(?:my\s+|your\s+)?account|terminate\s+account|deactivate\s+account|permanently\s+delete\s+account)\b/i,
  },
  {
    id: 'production_destructive',
    category: 'destructive_account_or_data',
    risk: 'high',
    label: 'irreversible or production-destructive operation',
    pattern:
      /\b(?:permanently\s+delete|delete\s+(?:repository|repo|project|workspace|organization|cluster|database|production|instance|bucket|deployment)|drop\s+(?:database|table|schema)|purge\s+(?:all|data|cache|database)|factory\s+reset|revoke\s+(?:all\s+)?(?:api\s+keys?|tokens?|credentials?)|destroy\s+(?:instance|environment|cluster|stack)|terminate\s+instance)\b/i,
  },
];

const _SAFE_HTTP_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);
const _READ_ONLY_KINDS: ReadonlySet<string> = new Set(['navigate']);
const _INTERACTIVE_OR_MUTATING_KINDS: ReadonlySet<string> = new Set([
  'click',
  'submit',
  'http_mutation',
  'upload',
  'fill',
]);

function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.+$/, '');
}

function resolveDomain(url: string | undefined, explicitDomain: string | undefined): string {
  const cleanedExplicit = normalizeHostname(explicitDomain ?? '');
  if (cleanedExplicit) return cleanedExplicit;
  if (!url || !url.trim()) return '';
  try {
    return normalizeHostname(new URL(url.trim()).hostname);
  } catch {
    return '';
  }
}

function domainMatchesPattern(domain: string, rawPattern: string): boolean {
  const normalizedDomain = normalizeHostname(domain);
  if (!normalizedDomain) return false;
  let pat = normalizeHostname(rawPattern);
  if (!pat) return false;
  if (pat.includes('://')) {
    try {
      pat = normalizeHostname(new URL(pat).hostname);
    } catch {
      // Keep raw pattern if not a valid URL.
    }
  }
  if (pat.startsWith('*.')) {
    const suffix = pat.slice(2);
    return Boolean(suffix) && (normalizedDomain === suffix || normalizedDomain.endsWith(`.${suffix}`));
  }
  if (pat.startsWith('.')) {
    const suffix = pat.slice(1);
    return Boolean(suffix) && (normalizedDomain === suffix || normalizedDomain.endsWith(`.${suffix}`));
  }
  return normalizedDomain === pat || normalizedDomain.endsWith(`.${pat}`);
}

function matchesAnyDomain(domain: string, patterns: readonly string[] | undefined): string | null {
  if (!domain || !patterns || patterns.length === 0) return null;
  for (const pat of patterns) {
    if (typeof pat === 'string' && domainMatchesPattern(domain, pat)) {
      return pat.trim();
    }
  }
  return null;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatTargetSummary(action: InlineApprovalActionInput, domain: string): string {
  const kind = (action.kind ?? 'action').trim();
  const label = (action.targetLabel ?? action.text ?? action.detail ?? action.selector ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 90);
  const hostDesc = domain || (action.url ?? '').trim().slice(0, 90) || 'current page';
  return label ? `${kind} "${label}" on ${hostDesc}` : `${kind} on ${hostDesc}`;
}

function buildApprovalInstructions(targetDesc: string, reasonLabel: string): string {
  return (
    `Manual confirmation is required before executing ${targetDesc} (${reasonLabel}). ` +
    'Inspect the active page, recipient/amount/target resource, and irreversible side effects. ' +
    'Approve only if you explicitly intend to perform this operation; deny to cancel safely without executing it.'
  );
}

/**
 * Evaluate whether an impending browser or network action requires inline human approval.
 * When `config?.enabled !== true`, returns `{ requiresApproval: false, ... }`.
 */
export function evaluateInlineApprovalPolicy(
  action: InlineApprovalActionInput,
  config?: InlineApprovalPolicyConfig,
): InlineApprovalEvaluation {
  if (!config || config.enabled !== true) {
    return {
      requiresApproval: false,
      risk: 'low',
      category: 'disabled',
      summary: 'Inline approval policy is disabled.',
      instructions: '',
    };
  }

  const domain = resolveDomain(action.url, action.domain);
  const allowlistedMatch = matchesAnyDomain(domain, config.allowlistedDomains);
  if (allowlistedMatch !== null) {
    return {
      requiresApproval: false,
      risk: 'low',
      category: 'allowlisted',
      matchedRule: `allowlist:${allowlistedMatch}`,
      summary: `Domain ${domain} is allowlisted (${allowlistedMatch}).`,
      instructions: '',
    };
  }

  const kind = (action.kind ?? 'click').trim().toLowerCase();
  const method = (action.method ?? '').trim().toUpperCase();
  const isNonGetHttpMethod = Boolean(method) && !_SAFE_HTTP_METHODS.has(method);
  const isSafeHttpMethod = Boolean(method) && _SAFE_HTTP_METHODS.has(method);

  // 1. Non-GET requests / mutations targeting protected domains
  const matchedProtectedDomain = matchesAnyDomain(domain, config.protectedDomains);
  if (matchedProtectedDomain !== null) {
    const isProtectedMutation =
      isNonGetHttpMethod ||
      (!isSafeHttpMethod &&
        (kind === 'http_mutation' || kind === 'submit' || kind === 'upload'));
    if (isProtectedMutation) {
      const verb = method || kind.toUpperCase();
      const targetDesc = `${verb} request to protected domain ${domain || matchedProtectedDomain}`;
      return {
        requiresApproval: true,
        risk: 'high',
        category: 'protected_domain_mutation',
        matchedRule: `protected_domain:${matchedProtectedDomain}:${verb}`,
        summary: `High-risk mutation blocked pending approval: ${targetDesc}.`,
        instructions: buildApprovalInstructions(
          targetDesc,
          `non-GET mutation on protected domain ${matchedProtectedDomain}`,
        ),
      };
    }
  }

  // Optional strict upload gate
  if (config.requireApprovalOnUpload && kind === 'upload') {
    const targetDesc = formatTargetSummary(action, domain);
    return {
      requiresApproval: true,
      risk: 'high',
      category: 'explicit_high_risk',
      matchedRule: 'upload_gate',
      summary: `File upload requires approval: ${targetDesc}.`,
      instructions: buildApprovalInstructions(targetDesc, 'file upload to external site'),
    };
  }

  // Pure passive navigation / safe GET without interactive mutation does not match button keywords.
  const inspectText = !_READ_ONLY_KINDS.has(kind) && !isSafeHttpMethod;
  const candidateSurface = [
    action.targetLabel,
    action.text,
    action.detail,
    action.selector,
  ]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .join(' | ');

  // 2. Configurable custom regex patterns (match URL even when no text surface exists; reset lastIndex for /g|/y)
  if (inspectText && config.highRiskPatterns && config.highRiskPatterns.length > 0) {
    for (const pat of config.highRiskPatterns) {
      const re = typeof pat === 'string' ? new RegExp(pat, 'i') : new RegExp(pat.source, pat.flags.replace(/[gy]/g, ''));
      const matchedText = candidateSurface ? re.test(candidateSurface) : false;
      const matchedUrl = !matchedText && action.url ? re.test(action.url) : false;
      if (matchedText || matchedUrl) {
        const patLabel = typeof pat === 'string' ? pat : pat.source;
        const targetDesc = formatTargetSummary(action, domain);
        return {
          requiresApproval: true,
          risk: 'high',
          category: 'custom_keyword_or_pattern',
          matchedRule: `pattern:${patLabel}`,
          summary: `High-risk action matched pattern /${patLabel}/: ${targetDesc}.`,
          instructions: buildApprovalInstructions(targetDesc, `matched configured pattern /${patLabel}/`),
        };
      }
    }
  }

  // 2b. Configurable custom keywords & default commit-gesture rules (text surface)
  if (inspectText && candidateSurface) {
    if (config.highRiskKeywords && config.highRiskKeywords.length > 0) {
      for (const rawKw of config.highRiskKeywords) {
        const kw = rawKw.trim();
        if (!kw) continue;
        const kwRe = new RegExp(`(?:^|\\b|\\s)${escapeRegExp(kw)}(?:$|\\b|\\s)`, 'i');
        if (kwRe.test(candidateSurface) || candidateSurface.toLowerCase().includes(kw.toLowerCase())) {
          const targetDesc = formatTargetSummary(action, domain);
          return {
            requiresApproval: true,
            risk: 'high',
            category: 'custom_keyword_or_pattern',
            matchedRule: `keyword:${kw}`,
            summary: `High-risk action matched keyword "${kw}": ${targetDesc}.`,
            instructions: buildApprovalInstructions(targetDesc, `matched configured keyword "${kw}"`),
          };
        }
      }
    }

    // 3. Built-in payment / purchase / transfer / account-deletion / production-destructive rules
    if (config.includeDefaultRules !== false) {
      // Do not trigger button-commit rules on mere text input (`fill`) unless submitting/clicking.
      const isCommitGesture = kind !== 'fill';
      if (isCommitGesture) {
        for (const rule of DEFAULT_HIGH_RISK_ACTION_RULES) {
          if (rule.pattern.test(candidateSurface)) {
            const targetDesc = formatTargetSummary(action, domain);
            return {
              requiresApproval: true,
              risk: rule.risk,
              category: rule.category,
              matchedRule: rule.id,
              summary: `High-risk ${rule.label} detected: ${targetDesc}.`,
              instructions: buildApprovalInstructions(targetDesc, rule.label),
            };
          }
        }
      }
    }
  }

  // 4. Explicit risk escalation on mutating actions
  const minRisk = config.minimumAutoTriggerRisk ?? 'critical';
  const explicitRisk = action.risk;
  if (
    _INTERACTIVE_OR_MUTATING_KINDS.has(kind) &&
    (explicitRisk === 'critical' || (minRisk === 'high' && explicitRisk === 'high'))
  ) {
    const targetDesc = formatTargetSummary(action, domain);
    return {
      requiresApproval: true,
      risk: explicitRisk,
      category: 'explicit_high_risk',
      matchedRule: `risk:${explicitRisk}`,
      summary: `Action flagged with ${explicitRisk} risk requires approval: ${targetDesc}.`,
      instructions: buildApprovalInstructions(targetDesc, `explicit ${explicitRisk} risk level`),
    };
  }

  return {
    requiresApproval: false,
    risk: action.risk ?? 'low',
    category: 'none',
    summary: 'Action permitted without manual approval.',
    instructions: '',
  };
}

/**
 * Normalize a partial `InlineApprovalActionInput` + evaluation into a strict `ApprovalActionContext`
 * ready to pass to an `ApprovalHandler`.
 */
export function toApprovalActionContext(
  action: InlineApprovalActionInput,
  evaluation?: InlineApprovalEvaluation,
): ApprovalActionContext {
  const validLayers = new Set(['semantic', 'cdp', 'network']);
  const validKinds = new Set(['click', 'fill', 'submit', 'navigate', 'upload', 'http_mutation']);
  const layer = (
    action.layer && validLayers.has(action.layer) ? action.layer : action.method ? 'network' : 'semantic'
  ) as ApprovalActionContext['layer'];
  const kind = (
    action.kind && validKinds.has(action.kind)
      ? action.kind
      : action.method
        ? 'http_mutation'
        : 'click'
  ) as ApprovalActionContext['kind'];
  const url = action.url ?? '';
  const domain = resolveDomain(url, action.domain);
  const label = action.targetLabel ?? action.text;
  const detail = action.detail ?? evaluation?.summary;

  return {
    layer,
    kind,
    url,
    domain,
    ...(action.targetRole !== undefined ? { targetRole: action.targetRole } : {}),
    ...(label !== undefined ? { targetLabel: label } : {}),
    ...(detail !== undefined ? { detail } : {}),
    risk: evaluation?.risk ?? action.risk ?? 'low',
  };
}
