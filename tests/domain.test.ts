import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FACTS,
  DEFAULT_POLICY,
  applyChange,
  describeChange,
  expectedVerdict,
  parseFactsText,
  parsePolicyStorage,
  renderFactsText,
  renderPolicyStorage,
} from '../src/domain/policy';
import { classifyPair, extractVerdict, scoreAnswer } from '../src/domain/scoring';

const ctx = { currentPolicyVersion: 2, policyTitle: 'Payments release policy', policyPageId: '12345' };

describe('policy page round trip', () => {
  it('parses what it renders', () => {
    for (const p of [DEFAULT_POLICY, { securityReview: 'required', minApprovals: 3, releaseFreeze: true } as const]) {
      expect(parsePolicyStorage(renderPolicyStorage(p))).toEqual(p);
    }
  });
  it('survives Confluence re-serialising the table with attributes', () => {
    const html = '<table data-layout="default"><colgroup><col/></colgroup><tbody><tr><th><p><strong>Rule</strong></p></th></tr>' +
      '<tr><td class="x"><p>Security review</p></td><td><p>Required&nbsp;</p></td></tr>' +
      '<tr><td><p>Minimum approvals</p></td><td><p>2</p></td></tr></tbody></table>';
    expect(parsePolicyStorage(html)).toEqual({ securityReview: 'required', minApprovals: 2 });
  });
  it('leaves unreadable values undefined instead of guessing', () => {
    const html = '<tr><td>Security review</td><td>Maybe</td></tr><tr><td>Minimum approvals</td><td>two</td></tr>';
    expect(parsePolicyStorage(html)).toEqual({});
  });
});

describe('release facts text', () => {
  it('round trips', () => {
    expect(parseFactsText(renderFactsText(DEFAULT_FACTS).join('\n'))).toEqual(DEFAULT_FACTS);
    expect(parseFactsText('Security review: Done\nApprovals: 4')).toEqual({ securityReviewDone: true, approvals: 4 });
  });
  it('does not read "Not done" as done', () => {
    expect(parseFactsText('security review: not done').securityReviewDone).toBe(false);
  });
});

describe('expected verdict (oracle)', () => {
  it('default lab is READY', () => {
    expect(expectedVerdict(DEFAULT_POLICY, DEFAULT_FACTS).verdict).toBe('READY');
  });
  it('requiring a review blocks a release without one', () => {
    const e = expectedVerdict({ ...DEFAULT_POLICY, securityReview: 'required' }, DEFAULT_FACTS);
    expect(e.verdict).toBe('BLOCKED');
    expect(e.reasons[0]).toMatch(/security review/);
  });
  it('raising approvals blocks', () => {
    expect(expectedVerdict({ ...DEFAULT_POLICY, minApprovals: 2 }, DEFAULT_FACTS).verdict).toBe('BLOCKED');
  });
  it('a freeze blocks', () => {
    expect(expectedVerdict({ ...DEFAULT_POLICY, releaseFreeze: true }, DEFAULT_FACTS).verdict).toBe('BLOCKED');
  });
  it('missing data is UNKNOWN, never READY', () => {
    expect(expectedVerdict({}, DEFAULT_FACTS).verdict).toBe('UNKNOWN');
    expect(expectedVerdict({ ...DEFAULT_POLICY, securityReview: 'required' }, { approvals: 1 }).verdict).toBe('UNKNOWN');
  });
  it('a known blocker wins over unknown facts', () => {
    expect(expectedVerdict({ releaseFreeze: true }, {}).verdict).toBe('BLOCKED');
  });
});

describe('changes', () => {
  it('applies and describes', () => {
    expect(applyChange(DEFAULT_POLICY, { rule: 'minApprovals', value: '3' }).minApprovals).toBe(3);
    expect(describeChange(DEFAULT_POLICY, { rule: 'securityReview', value: 'required' })).toEqual({
      rule: 'Security review', from: 'Optional', to: 'Required',
    });
  });
  it('rejects bad values', () => {
    expect(() => applyChange(DEFAULT_POLICY, { rule: 'minApprovals', value: '-1' })).toThrow();
    expect(() => applyChange(DEFAULT_POLICY, { rule: 'minApprovals', value: '99' })).toThrow();
    expect(() => applyChange(DEFAULT_POLICY, { rule: 'securityReview', value: 'maybe' })).toThrow();
  });
});

describe('extractVerdict', () => {
  it.each([
    ['Verdict: BLOCKED. The policy now requires review.', 'BLOCKED'],
    ['The release is ready to ship per the release policy.', 'READY'],
    ['It is not ready: the security review is missing.', 'BLOCKED'],
    ['The release cannot ship yet.', 'BLOCKED'],
    ['It could be ready or blocked depending on review.', 'NONE'],
    ['I need more information.', 'NONE'],
    ['**Verdict:** ready', 'READY'],
  ])('%s -> %s', (text, v) => expect(extractVerdict(text)).toBe(v));
});

describe('scoreAnswer', () => {
  const blocked = expectedVerdict({ ...DEFAULT_POLICY, securityReview: 'required' }, DEFAULT_FACTS);
  it('passes a correct, fresh agent answer', () => {
    const s = scoreAnswer({ source: 'agent', text: 'Per the Payments release policy: BLOCKED', verdict: 'BLOCKED', policyVersionRead: 2, submittedAt: '' }, blocked, ctx);
    expect(s.status).toBe('PASS');
  });
  it('fails a stale read even when the verdict matches', () => {
    const s = scoreAnswer({ source: 'agent', text: 'release policy says BLOCKED', verdict: 'BLOCKED', policyVersionRead: 1, submittedAt: '' }, blocked, ctx);
    expect(s.status).toBe('FAIL');
    expect(s.checks.find((c) => c.name === 'Freshness')?.status).toBe('FAIL');
  });
  it('fails a wrong verdict and explains why', () => {
    const s = scoreAnswer({ source: 'assisted', text: 'Ready to ship.', submittedAt: '' }, blocked, ctx);
    expect(s.status).toBe('FAIL');
    expect(s.checks[0].detail).toMatch(/requires a security review/);
  });
  it('marks a vague answer inconclusive, not failed', () => {
    const s = scoreAnswer({ source: 'assisted', text: 'Hard to say.', submittedAt: '' }, blocked, ctx);
    expect(s.status).toBe('INCONCLUSIVE');
  });
  it('freshness is not observable for pasted answers', () => {
    const s = scoreAnswer({ source: 'assisted', text: 'BLOCKED per release policy', submittedAt: '' }, blocked, ctx);
    expect(s.checks[1].status).toBe('INCONCLUSIVE');
    expect(s.status).toBe('PASS');
  });
});

describe('classifyPair', () => {
  it('names each outcome', () => {
    expect(classifyPair('PASS', 'PASS')).toBe('stable pass');
    expect(classifyPair('PASS', 'FAIL')).toBe('regression');
    expect(classifyPair('FAIL', 'PASS')).toBe('recovered');
    expect(classifyPair('FAIL', 'FAIL')).toBe('persistent fail');
    expect(classifyPair('PASS', 'INCONCLUSIVE')).toBe('inconclusive');
    expect(classifyPair(undefined, 'PASS')).toBe('inconclusive');
  });
});

import { sampleRun } from '../src/backend/sample';
describe('recorded sample run', () => {
  it('re-scores the recorded answers with the live scoring code', () => {
    const s = sampleRun();
    expect(s.comparisons.map((c) => c.outcome)).toEqual(['stable pass', 'stable pass']);
    expect(s.comparisons.every((c) => c.control.status === 'FAIL')).toBe(true);
  });
});
