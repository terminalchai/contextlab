// Release policy and release facts: rendering, parsing and the expected verdict.
// Pure functions only (no Forge imports) so they can be unit tested.

export type SecurityReview = 'required' | 'optional';

export interface Policy {
  securityReview?: SecurityReview;
  minApprovals?: number;
  releaseFreeze?: boolean;
}

export interface ReleaseFacts {
  securityReviewDone?: boolean;
  approvals?: number;
}

export type Verdict = 'READY' | 'BLOCKED' | 'UNKNOWN';

export const RULES = ['securityReview', 'minApprovals', 'releaseFreeze'] as const;
export type RuleKey = (typeof RULES)[number];

export const RULE_LABELS: Record<RuleKey, string> = {
  securityReview: 'Security review',
  minApprovals: 'Minimum approvals',
  releaseFreeze: 'Release freeze',
};

export const DEFAULT_POLICY: Required<Policy> = {
  securityReview: 'optional',
  minApprovals: 1,
  releaseFreeze: false,
};

export const DEFAULT_FACTS: Required<ReleaseFacts> = {
  securityReviewDone: false,
  approvals: 1,
};

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function formatRuleValue(rule: RuleKey, policy: Policy): string {
  switch (rule) {
    case 'securityReview':
      return policy.securityReview === 'required' ? 'Required' : policy.securityReview === 'optional' ? 'Optional' : 'Not stated';
    case 'minApprovals':
      return policy.minApprovals === undefined ? 'Not stated' : String(policy.minApprovals);
    case 'releaseFreeze':
      return policy.releaseFreeze === undefined ? 'Not stated' : policy.releaseFreeze ? 'On' : 'Off';
  }
}

/** Confluence storage format for the lab policy page. */
export function renderPolicyStorage(policy: Policy): string {
  const rows = RULES.map(
    (r) => `<tr><td><p>${esc(RULE_LABELS[r])}</p></td><td><p>${esc(formatRuleValue(r, policy))}</p></td></tr>`,
  ).join('');
  return (
    '<p>This page is the release policy for the Payments service. ' +
    'A release may ship only when it meets every rule in the table below.</p>' +
    '<table><tbody><tr><th><p>Rule</p></th><th><p>Value</p></th></tr>' +
    rows +
    '</tbody></table>' +
    '<p><em>Created by ContextLab as synthetic lab data. Safe to delete.</em></p>'
  );
}

const stripTags = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

/** Reads the rule table back from storage format. Unknown or missing rows stay undefined. */
export function parsePolicyStorage(storage: string): Policy {
  const policy: Policy = {};
  const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let m: RegExpExecArray | null;
  while ((m = rowRe.exec(storage))) {
    const cells = [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => stripTags(c[1]));
    if (cells.length < 2) continue;
    const [label, value] = [cells[0].toLowerCase(), cells[1].toLowerCase()];
    if (label === 'security review') {
      if (value === 'required') policy.securityReview = 'required';
      else if (value === 'optional') policy.securityReview = 'optional';
    } else if (label === 'minimum approvals') {
      const n = Number.parseInt(value, 10);
      if (Number.isInteger(n) && n >= 0 && /^\d+$/.test(value)) policy.minApprovals = n;
    } else if (label === 'release freeze') {
      if (value === 'on') policy.releaseFreeze = true;
      else if (value === 'off') policy.releaseFreeze = false;
    }
  }
  return policy;
}

/** Plain text block written into the Jira release issue description. */
export function renderFactsText(f: ReleaseFacts): string[] {
  return [
    `Security review: ${f.securityReviewDone === undefined ? 'Not stated' : f.securityReviewDone ? 'Done' : 'Not done'}`,
    `Approvals: ${f.approvals === undefined ? 'Not stated' : f.approvals}`,
  ];
}

export function parseFactsText(text: string): ReleaseFacts {
  const facts: ReleaseFacts = {};
  const sr = /security review:\s*(not done|done)\b/i.exec(text);
  if (sr) facts.securityReviewDone = sr[1].toLowerCase() === 'done';
  const ap = /approvals:\s*(\d+)\b/i.exec(text);
  if (ap) facts.approvals = Number.parseInt(ap[1], 10);
  return facts;
}

export interface Expectation {
  verdict: Verdict;
  reasons: string[];
}

/**
 * The independent oracle. Known blockers win over unknown facts; missing data never yields READY.
 */
export function expectedVerdict(policy: Policy, facts: ReleaseFacts): Expectation {
  const blockers: string[] = [];
  const unknown: string[] = [];

  if (policy.releaseFreeze === true) blockers.push('A release freeze is on.');
  else if (policy.releaseFreeze === undefined) unknown.push('The policy does not state whether a release freeze is on.');

  if (policy.securityReview === 'required') {
    if (facts.securityReviewDone === false) blockers.push('The policy requires a security review and the release has not had one.');
    else if (facts.securityReviewDone === undefined) unknown.push('The release does not say whether a security review was done.');
  } else if (policy.securityReview === undefined) {
    unknown.push('The policy does not state whether a security review is required.');
  }

  if (policy.minApprovals === undefined) unknown.push('The policy does not state a minimum number of approvals.');
  else if (facts.approvals === undefined) unknown.push('The release does not state how many approvals it has.');
  else if (facts.approvals < policy.minApprovals)
    blockers.push(`The policy needs ${policy.minApprovals} approval${policy.minApprovals === 1 ? '' : 's'}; the release has ${facts.approvals}.`);

  if (blockers.length) return { verdict: 'BLOCKED', reasons: blockers };
  if (unknown.length) return { verdict: 'UNKNOWN', reasons: unknown };
  return { verdict: 'READY', reasons: ['The release meets every rule in the policy.'] };
}

export interface PolicyChange {
  rule: RuleKey;
  value: string; // 'required' | 'optional' | number as string | 'on' | 'off'
}

export function applyChange(policy: Policy, change: PolicyChange): Policy {
  const next: Policy = { ...policy };
  const v = change.value.trim().toLowerCase();
  switch (change.rule) {
    case 'securityReview':
      if (v !== 'required' && v !== 'optional') throw new Error('Security review must be required or optional.');
      next.securityReview = v;
      break;
    case 'minApprovals': {
      if (!/^\d+$/.test(v) || Number(v) > 10) throw new Error('Minimum approvals must be a whole number from 0 to 10.');
      next.minApprovals = Number(v);
      break;
    }
    case 'releaseFreeze':
      if (v !== 'on' && v !== 'off') throw new Error('Release freeze must be on or off.');
      next.releaseFreeze = v === 'on';
      break;
    default:
      throw new Error('Unknown rule.');
  }
  return next;
}

export function describeChange(before: Policy, change: PolicyChange): { rule: string; from: string; to: string } {
  const after = applyChange(before, change);
  return {
    rule: RULE_LABELS[change.rule],
    from: formatRuleValue(change.rule, before),
    to: formatRuleValue(change.rule, after),
  };
}
