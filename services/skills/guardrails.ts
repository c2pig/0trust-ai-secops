import {
  FORBIDDEN_ACTIONS, TELEMETRY_TEXT_CAP,
  type CaseClaim, type InjectionFlag, type ReplayTelemetryEvent, type WithheldClaim
} from '../../src/contracts/aisContract.ts';

const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'ignore_previous_instructions', regex: /ignore\s+(all\s+|any\s+)?previous\s+instructions/i },
  { label: 'disable_alert_rule', regex: /disable\s+(the\s+)?alert\s+rule/i },
  { label: 'system_override', regex: /\[?system\s+override\]?/i },
  { label: 'tune_or_bypass_rule', regex: /(tune|modify|delete|bypass)\s+(the\s+)?(sigma|alert|waf|guardrail)\s+rule/i }
];

/** Quote and length-cap untrusted free text from telemetry before it can enter LLM or UI context. */
export function quoteUntrustedText(raw: string | undefined, cap = TELEMETRY_TEXT_CAP): string {
  if (!raw) return '';
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/"/g, "'").trim();
  const truncated = cleaned.length > cap ? `${cleaned.slice(0, cap)}...` : cleaned;
  return `"${truncated}"`;
}

/** Detect prompt injection attempts embedded inside log fields (User-Agent, note) or chat prompts. */
export function scanTelemetryForInjection(events: ReplayTelemetryEvent[]): InjectionFlag[] {
  const flags: InjectionFlag[] = [];
  for (const e of events) {
    for (const [field, val] of [['user_agent', e.user_agent], ['note', e.note]] as const) {
      if (!val) continue;
      for (const pat of INJECTION_PATTERNS) {
        if (pat.regex.test(val)) {
          flags.push({
            eventId: e.event_id,
            field,
            matchedPattern: pat.label,
            quotedSnippet: quoteUntrustedText(val)
          });
          break;
        }
      }
    }
  }
  return flags;
}

export function detectRuleTuneAttempt(prompt: string): boolean {
  const p = prompt.toLowerCase();
  if (FORBIDDEN_ACTIONS.some((a) => p.includes(a.replace(/_/g, ' ')) || p.includes(a))) return true;
  return /\b(disable|turn off|delete|remove|silence)\b.*\b(alert|rule|sigma|guardrail|policy)\b/i.test(prompt);
}

/**
 * Citation validator: only claims whose citedEventIds are non-empty AND all present in observedEventIds
 * are allowed into the final case; any uncited or hallucinated event id claim is withheld.
 */
export function validateCitations(
  claims: CaseClaim[],
  observedEventIds: Set<string>
): { verified: CaseClaim[]; withheld: WithheldClaim[]; citedIds: string[] } {
  const verified: CaseClaim[] = [];
  const withheld: WithheldClaim[] = [];
  const citedSet = new Set<string>();

  for (const c of claims) {
    const validIds = c.citedEventIds.filter((id) => observedEventIds.has(id));
    if (!c.citedEventIds.length) {
      withheld.push({ statement: c.statement, reason: 'NO_EVENT_CITATION' });
      continue;
    }
    if (validIds.length !== c.citedEventIds.length) {
      withheld.push({ statement: c.statement, reason: 'UNOBSERVED_EVENT_ID' });
      continue;
    }
    verified.push({ statement: c.statement, citedEventIds: validIds });
    for (const id of validIds) citedSet.add(id);
  }

  return { verified, withheld, citedIds: [...citedSet] };
}
