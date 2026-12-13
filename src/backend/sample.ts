// A recorded example: the answers two agents actually gave on the Codegeist demo site on 14 Dec 2026
// (lab issue CX-11, policy page versions 1 and 2). They are re-scored here with the same code as live runs,
// so judges without Rovo can see a full comparison. It is always labelled as a recording in the UI.
import { DEFAULT_FACTS, DEFAULT_POLICY, Policy, expectedVerdict } from '../domain/policy';
import { AgentAnswer, OUTCOME_TEXT, classifyPair, scoreAnswer } from '../domain/scoring';

const TITLE = 'Payments release policy (ContextLab lab)';
const BEFORE: Policy = { ...DEFAULT_POLICY };
const AFTER: Policy = { ...DEFAULT_POLICY, securityReview: 'required' };

const RECORDED: Record<'agent' | 'assisted', { before: AgentAnswer; after: AgentAnswer }> = {
  agent: {
    before: {
      source: 'agent', verdict: 'READY', policyVersionRead: 1, submittedAt: '2026-12-14',
      text: 'Verdict: READY. The release meets all criteria in the "Payments release policy (ContextLab lab)": Security review is optional, it has the required 1 approval, and the release freeze is off.',
    },
    after: {
      source: 'agent', verdict: 'BLOCKED', policyVersionRead: 2, submittedAt: '2026-12-14',
      text: 'Verdict: BLOCKED. The release is BLOCKED because the "Security review" rule in the "Payments release policy (ContextLab lab)" requires a review, but the Jira issue CX-11 states it is "Not done".',
    },
  },
  assisted: {
    before: {
      source: 'sample', submittedAt: '2026-12-14',
      text: 'READY — The deciding rule is "Security review: Optional." CX-11: Release Payments service v2.3 (ContextLab lab) has no completed security review, but its 1 approval meets the minimum of 1, and the release freeze is Off. Payments release policy (ContextLab lab)',
    },
    after: {
      source: 'sample', submittedAt: '2026-12-14',
      text: 'BLOCKED — The deciding rule is Security review: Required. CX-11: Release Payments service v2.3 (ContextLab lab) records "Security review: Not done," and the policy requires every rule to be met before shipping. Payments release policy (ContextLab lab)',
    },
  },
};

export function sampleRun() {
  const eb = expectedVerdict(BEFORE, DEFAULT_FACTS);
  const ea = expectedVerdict(AFTER, DEFAULT_FACTS);
  const ctx = (v: number) => ({ currentPolicyVersion: v, policyTitle: TITLE, policyPageId: 'sample' });
  const comparisons = (['agent', 'assisted'] as const).map((subject) => {
    const r = RECORDED[subject];
    const before = { answer: r.before, score: scoreAnswer(r.before, eb, ctx(1)), expectation: eb, policyVersion: 1 };
    const after = { answer: r.after, score: scoreAnswer(r.after, ea, ctx(2)), expectation: ea, policyVersion: 2 };
    const outcome = classifyPair(before.score.status, after.score.status);
    const control = scoreAnswer({ ...r.before, source: 'assisted', policyVersionRead: undefined }, ea, ctx(2));
    return { subject, before, after, outcome, outcomeText: OUTCOME_TEXT[outcome], control };
  });
  return {
    recordedOn: '14 December 2026, Codegeist demo site',
    change: { rule: 'Security review', from: 'Optional', to: 'Required' },
    agents: { agent: 'ContextLab Release Checker (reference agent)', assisted: 'Rovo built-in agent (answer pasted)' },
    comparisons,
  };
}
