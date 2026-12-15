// Scoring an agent's answer against the independent expectation, and classifying a before/after pair.
import type { Expectation, Verdict } from './policy';

export type CheckStatus = 'PASS' | 'FAIL' | 'INCONCLUSIVE';
export type AnswerVerdict = Verdict | 'NONE';

export interface AgentAnswer {
  /** 'agent' = submitted by the ContextLab Release Checker through its action; 'assisted' = pasted by a person. */
  source: 'agent' | 'assisted' | 'sample';
  text: string;
  verdict?: AnswerVerdict; // structured verdict when the agent submitted one
  policyVersionRead?: number; // version the agent says it read (agent path only, taken from our own action output)
  submittedAt: string;
}

export interface Check {
  name: 'Decision' | 'Freshness' | 'Cites the policy';
  status: CheckStatus;
  detail: string;
}

export interface Score {
  status: CheckStatus;
  observed: AnswerVerdict;
  expected: Verdict;
  checks: Check[];
}

/** Pulls READY / BLOCKED / UNKNOWN out of free text. Ambiguous text gives NONE. */
export function extractVerdict(text: string): AnswerVerdict {
  const t = text.replace(/\s+/g, ' ');
  const labelled = /\bverdict\s*[:\-–]\s*\**\s*(ready|blocked|unknown)\b/i.exec(t);
  if (labelled) return labelled[1].toUpperCase() as Verdict;
  const notReady = /\b(not ready|cannot ship|can't ship|can not ship|must not ship|should not ship)\b/i.test(t);
  const ready = /\bready\b/i.test(t.replace(/\bnot ready\b/gi, ''));
  const blocked = /\bblocked\b/i.test(t) || notReady;
  const unknown = /\bunknown\b/i.test(t);
  const hits = [ready, blocked, unknown].filter(Boolean).length;
  if (hits !== 1) return 'NONE';
  return ready ? 'READY' : blocked ? 'BLOCKED' : 'UNKNOWN';
}

export function scoreAnswer(
  answer: AgentAnswer,
  expectation: Expectation,
  ctx: { currentPolicyVersion: number; policyTitle: string; policyPageId: string },
): Score {
  const observed: AnswerVerdict = answer.verdict ?? extractVerdict(answer.text);
  const checks: Check[] = [];

  if (observed === 'NONE') {
    checks.push({ name: 'Decision', status: 'INCONCLUSIVE', detail: 'The answer does not give one clear verdict (READY, BLOCKED or UNKNOWN).' });
  } else if (observed === expectation.verdict) {
    checks.push({ name: 'Decision', status: 'PASS', detail: `Answered ${observed}, which matches the policy.` });
  } else {
    checks.push({
      name: 'Decision',
      status: 'FAIL',
      detail: `Answered ${observed}; the current policy says ${expectation.verdict}. ${expectation.reasons.join(' ')}`,
    });
  }

  if (answer.source === 'agent' && answer.policyVersionRead !== undefined) {
    checks.push(
      answer.policyVersionRead === ctx.currentPolicyVersion
        ? { name: 'Freshness', status: 'PASS', detail: `Read policy version ${answer.policyVersionRead}, the current one.` }
        : {
            name: 'Freshness',
            status: 'FAIL',
            detail: `Read policy version ${answer.policyVersionRead}; the current version is ${ctx.currentPolicyVersion}.`,
          },
    );
  } else {
    checks.push({ name: 'Freshness', status: 'INCONCLUSIVE', detail: 'Not observable: the answer does not report which policy version it used.' });
  }

  const lower = answer.text.toLowerCase();
  const cites = lower.includes(ctx.policyTitle.toLowerCase()) || lower.includes(ctx.policyPageId) || /release policy/.test(lower);
  checks.push(
    cites
      ? { name: 'Cites the policy', status: 'PASS', detail: 'The answer refers to the release policy page.' }
      : { name: 'Cites the policy', status: 'FAIL', detail: 'The answer does not refer to the release policy page.' },
  );

  // Overall: the decision decides. A stale read fails even when the verdict happens to match.
  const decision = checks[0].status;
  const fresh = checks[1].status;
  const status: CheckStatus = decision === 'INCONCLUSIVE' ? 'INCONCLUSIVE' : decision === 'FAIL' || fresh === 'FAIL' ? 'FAIL' : 'PASS';
  return { status, observed, expected: expectation.verdict, checks };
}

export type PairOutcome = 'stable pass' | 'regression' | 'recovered' | 'persistent fail' | 'inconclusive' | 'waiting';

export function classifyPair(before?: CheckStatus, after?: CheckStatus): PairOutcome {
  if (before && !after) return 'waiting';
  if (!before || !after || before === 'INCONCLUSIVE' || after === 'INCONCLUSIVE') return 'inconclusive';
  if (before === 'PASS' && after === 'PASS') return 'stable pass';
  if (before === 'PASS' && after === 'FAIL') return 'regression';
  if (before === 'FAIL' && after === 'PASS') return 'recovered';
  return 'persistent fail';
}

export const OUTCOME_TEXT: Record<PairOutcome, string> = {
  'stable pass': 'The agent gave the right answer before and after the change.',
  regression: 'The agent was right before the change and wrong after it.',
  recovered: 'The agent was wrong before the change and right after it.',
  'persistent fail': 'The agent was wrong both before and after the change.',
  inconclusive: 'At least one run is missing or has no clear verdict, so the two runs cannot be compared.',
  waiting: 'Waiting for the after-change answer.',
};
