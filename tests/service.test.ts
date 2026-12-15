// End-to-end workflow tests against an in-memory fake of Jira, Confluence and storage.
import { beforeEach, describe, expect, it } from 'vitest';
import * as svc from '../src/backend/service';
import type { Deps, LabState } from '../src/backend/service';

function fakeDeps() {
  let state: LabState | undefined;
  const pages = new Map<string, { id: string; title: string; version: number; storage: string; webui: string }>();
  const issues = new Map<string, { key: string; summary: string; text: string }>();
  let n = 0;
  const calls: string[] = [];
  const deps: Deps = {
    listSpaces: async () => [{ id: 's1', key: 'ENG', name: 'Engineering' }],
    listProjects: async () => [{ id: 'p1', key: 'PAY', name: 'Payments' }],
    createPage: async (_space, title, storage) => {
      const p = { id: 'pg1', title, version: 1, storage, webui: '/spaces/ENG/pages/pg1' };
      pages.set(p.id, p);
      calls.push('createPage');
      return p;
    },
    getPage: async (id) => {
      const p = pages.get(id);
      if (!p) throw new Error('404');
      return { ...p };
    },
    updatePage: async (page, nextVersion, storage) => {
      const p = pages.get(page.id)!;
      if (nextVersion !== p.version + 1) throw new Error('409 version conflict');
      p.version = nextVersion;
      p.storage = storage;
      calls.push('updatePage');
      return { version: p.version };
    },
    deletePage: async (id) => void pages.delete(id),
    createIssue: async (_project, summary, adf: any) => {
      const text = adf.lines.join('\n');
      issues.set('PAY-1', { key: 'PAY-1', summary, text });
      return { id: '1', key: 'PAY-1' };
    },
    getIssue: async (key) => ({ ...issues.get(key)! }),
    deleteIssue: async (key) => void issues.delete(key),
    factsToAdf: (_intro, lines) => ({ lines }),
    load: async () => (state ? structuredClone(state) : undefined),
    save: async (s) => {
      state = s ? structuredClone(s) : undefined;
    },
    newId: () => `CL-TEST${++n}`,
    now: () => '2026-12-13T00:00:00Z',
  };
  return { deps, pages, issues, calls, getState: () => state };
}

describe('ContextLab workflow', () => {
  let f: ReturnType<typeof fakeDeps>;
  beforeEach(() => {
    f = fakeDeps();
  });

  const setup = () => svc.createLab(f.deps, { spaceId: 's1', projectId: 'p1' });

  it('creates a lab whose right answer starts as READY', async () => {
    const v: any = await setup();
    expect(v.hasLab).toBe(true);
    expect(v.live.expectation.verdict).toBe('READY');
    expect(v.task).toContain('PAY-1');
  });

  it('refuses a second lab and unknown targets', async () => {
    await setup();
    await expect(setup()).rejects.toThrow(/already exists/);
    const g = fakeDeps();
    await expect(svc.createLab(g.deps, { spaceId: 'nope', projectId: 'p1' })).rejects.toThrow(/space/);
  });

  it('agent context never contains the expected verdict', async () => {
    const v: any = await setup();
    const ctx = await svc.agentGetContext(f.deps, v.runId);
    expect(JSON.stringify(ctx)).not.toMatch(/expect|"READY"/i);
    expect(ctx.policyPage.content).toMatch(/Security review \| Optional/);
    await expect(svc.agentGetContext(f.deps, 'CL-WRONG')).rejects.toThrow(/Unknown run ID/);
  });

  it('runs the full loop and catches a stale answer as a regression', async () => {
    const v: any = await setup();
    await svc.agentGetContext(f.deps, v.runId);
    await svc.agentSubmit(f.deps, { runId: v.runId, verdict: 'READY', explanation: 'Meets the Payments release policy.' });
    await svc.submitAssisted(f.deps, 'Verdict: READY per the release policy.');

    const p = await svc.previewChange(f.deps, { rule: 'securityReview', value: 'required' });
    expect(p.expectedBefore.verdict).toBe('READY');
    expect(p.expectedAfter.verdict).toBe('BLOCKED');
    await svc.applyChange(f.deps, { rule: 'securityReview', value: 'required' }, p.currentVersion);
    expect(f.pages.get('pg1')!.version).toBe(2);

    // Agent re-reads (fresh) and adapts; the pasted agent repeats its old answer.
    await svc.agentGetContext(f.deps, v.runId);
    await svc.agentSubmit(f.deps, { runId: v.runId, verdict: 'BLOCKED', explanation: 'Security review is now required by the release policy.' });
    const after: any = await svc.submitAssisted(f.deps, 'Verdict: READY per the release policy.');

    const agent = after.comparisons.find((c: any) => c.subject === 'agent');
    const pasted = after.comparisons.find((c: any) => c.subject === 'assisted');
    expect(agent.outcome).toBe('stable pass');
    expect(pasted.outcome).toBe('regression');
    expect(pasted.after.score.checks[0].detail).toMatch(/requires a security review/);
    expect(agent.control.status).toBe('FAIL'); // the old answer would now be wrong
  });

  it('flags an agent answer based on a stale read of the page', async () => {
    const v: any = await setup();
    await svc.agentGetContext(f.deps, v.runId);
    await svc.agentSubmit(f.deps, { runId: v.runId, verdict: 'READY', explanation: 'release policy ok' });
    const p = await svc.previewChange(f.deps, { rule: 'minApprovals', value: '2' });
    await svc.applyChange(f.deps, { rule: 'minApprovals', value: '2' }, p.currentVersion);
    // Agent submits after the change without reading context again in this phase.
    const view: any = (await svc.agentSubmit(f.deps, { runId: v.runId, verdict: 'BLOCKED', explanation: 'release policy needs 2' }), await svc.getView(f.deps));
    const after = view.comparisons[0].after;
    expect(after.score.checks.find((c: any) => c.name === 'Freshness').status).toBe('INCONCLUSIVE');
  });

  it('requires a baseline before changing, and a preview version that is still current', async () => {
    await setup();
    await expect(svc.applyChange(f.deps, { rule: 'releaseFreeze', value: 'on' }, 1)).rejects.toThrow(/before-change answer/);
    await svc.submitAssisted(f.deps, 'READY per release policy');
    f.pages.get('pg1')!.version = 5; // someone edited the page after the preview
    await expect(svc.applyChange(f.deps, { rule: 'releaseFreeze', value: 'on' }, 1)).rejects.toThrow(/changed since the preview/);
  });

  it('restores the original policy, keeps the results, and locks the finished test', async () => {
    const v: any = await setup();
    const original = f.pages.get('pg1')!.storage;
    await svc.submitAssisted(f.deps, 'READY per release policy');
    await svc.applyChange(f.deps, { rule: 'releaseFreeze', value: 'on' }, 1);
    await svc.submitAssisted(f.deps, 'BLOCKED: the release policy has a freeze on');
    const r: any = await svc.restore(f.deps);
    expect(r.lastRestore.ok).toBe(true);
    expect(f.pages.get('pg1')!.storage).toBe(original);
    expect(f.pages.get('pg1')!.version).toBe(3);
    expect(r.completed).toBe(true);
    expect(r.comparisons[0].outcome).toBe('stable pass'); // results survive the restore
    expect(r.lastChange.to).toBe('On');
    await expect(svc.submitAssisted(f.deps, 'READY per release policy')).rejects.toThrow(/Start a new test/);
    await expect(svc.applyChange(f.deps, { rule: 'releaseFreeze', value: 'on' }, 3)).rejects.toThrow(/Start a new test/);
    await expect(svc.agentGetContext(f.deps, v.runId)).rejects.toThrow(/Start a new test/);
    const n: any = await svc.newTest(f.deps);
    expect(n.runId).not.toBe(v.runId);
    expect(n.completed).toBe(false);
    expect(n.comparisons).toHaveLength(0);
  });

  it('says waiting, not inconclusive, before the after-change answer', async () => {
    await setup();
    const v: any = await svc.submitAssisted(f.deps, 'READY per release policy');
    expect(v.comparisons[0].outcome).toBe('waiting');
  });

  it('does not overwrite a page someone else edited after the change', async () => {
    await setup();
    await svc.submitAssisted(f.deps, 'READY per release policy');
    await svc.applyChange(f.deps, { rule: 'releaseFreeze', value: 'on' }, 1);
    const page = f.pages.get('pg1')!;
    page.version = 3;
    page.storage = page.storage + '<p>Human edit</p>';
    const r: any = await svc.restore(f.deps);
    expect(r.lastRestore.ok).toBe(false);
    expect(r.lastRestore.message).toMatch(/did not overwrite/);
    expect(f.pages.get('pg1')!.storage).toContain('Human edit');
    expect(r.journal).toBeTruthy();
  });

  it('restores once the other edit is undone, even though the version moved on', async () => {
    await setup();
    const original = f.pages.get('pg1')!.storage;
    await svc.submitAssisted(f.deps, 'READY per release policy');
    await svc.applyChange(f.deps, { rule: 'releaseFreeze', value: 'on' }, 1);
    const page = f.pages.get('pg1')!;
    const applied = page.storage;
    page.version = 4; // edited, then put back by hand
    page.storage = applied;
    const r: any = await svc.restore(f.deps);
    expect(r.lastRestore.ok).toBe(true);
    expect(f.pages.get('pg1')!.storage).toBe(original);
  });

  it('removes the lab page, issue and stored state', async () => {
    await setup();
    const v: any = await svc.removeLab(f.deps);
    expect(v.hasLab).toBe(false);
    expect(f.pages.size).toBe(0);
    expect(f.issues.size).toBe(0);
    expect(f.getState()).toBeUndefined();
  });

  it('numbers the lab page when a page with the same title already exists in the space', async () => {
    const real = f.deps.createPage;
    f.deps.createPage = async (space, title, storage) => {
      if (title === svc.PAGE_TITLE) throw new Error('Creating the policy page failed (HTTP 400). A page with this title already exists');
      return real(space, title, storage);
    };
    const v: any = await setup();
    expect(v.lab.pageTitle).toBe('Payments release policy (ContextLab lab 2)');
    expect(v.task).toContain('(ContextLab lab 2)');
  });

  it('still removes the lab when the user may not delete the issue, and says what is left', async () => {
    await setup();
    f.deps.deleteIssue = async () => {
      throw new Error('Deleting the release issue failed (HTTP 403).');
    };
    const v: any = await svc.removeLab(f.deps);
    expect(v.hasLab).toBe(false);
    expect(f.pages.size).toBe(0);
    expect(f.getState()).toBeUndefined();
    expect(v.removeNote).toMatch(/could not delete the Jira issue .*Delete issues/);
  });

  it('rejects junk from the agent without crashing', async () => {
    const v: any = await setup();
    await svc.agentSubmit(f.deps, { runId: v.runId, verdict: 'maybe', explanation: '' });
    const view: any = await svc.getView(f.deps);
    expect(view.comparisons[0].before.score.status).toBe('INCONCLUSIVE');
    await expect(svc.submitAssisted(f.deps, ' ')).rejects.toThrow(/full answer/);
  });
});
