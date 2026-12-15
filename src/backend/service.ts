// ContextLab workflow: lab setup, runs, one policy change, comparison, restore, teardown.
// Atlassian and storage access are injected so the whole flow can be tested without Forge.
import {
  DEFAULT_FACTS,
  DEFAULT_POLICY,
  PolicyChange,
  ReleaseFacts,
  Policy,
  applyChange as applyPolicyChange,
  describeChange,
  expectedVerdict,
  parseFactsText,
  parsePolicyStorage,
  renderFactsText,
  renderPolicyStorage,
  Expectation,
  formatRuleValue,
  RULES,
  RULE_LABELS,
} from '../domain/policy';
import { AgentAnswer, AnswerVerdict, Score, classifyPair, extractVerdict, scoreAnswer, OUTCOME_TEXT, PairOutcome } from '../domain/scoring';

export const PAGE_TITLE = 'Payments release policy (ContextLab lab)';
export const ISSUE_SUMMARY = 'Release Payments service v2.3 (ContextLab lab)';
export const AGENT_KEY = 'contextlab-agent';
export const AGENT_NAME = 'ContextLab Release Checker';

export interface Deps {
  listSpaces(): Promise<{ id: string; key: string; name: string }[]>;
  listProjects(): Promise<{ id: string; key: string; name: string }[]>;
  createPage(spaceId: string, title: string, storage: string): Promise<{ id: string; title: string; version: number; webui: string }>;
  getPage(id: string): Promise<{ id: string; title: string; version: number; storage: string; webui: string }>;
  updatePage(page: { id: string; title: string }, nextVersion: number, storage: string, message: string): Promise<{ version: number }>;
  deletePage(id: string): Promise<void>;
  createIssue(projectId: string, summary: string, adf: unknown): Promise<{ id: string; key: string }>;
  getIssue(key: string): Promise<{ key: string; summary: string; text: string }>;
  deleteIssue(key: string): Promise<void>;
  factsToAdf(intro: string, lines: string[], link?: { href: string; label: string }): unknown;
  load(): Promise<LabState | undefined>;
  save(state: LabState | undefined): Promise<void>;
  newId(): string;
  now(): string;
}

export type Phase = 'baseline' | 'changed';
export type Subject = 'agent' | 'assisted';

export interface Lab {
  spaceId: string; spaceKey: string;
  pageId: string; pageTitle: string; pageWebui: string;
  projectId: string; projectKey: string; issueKey: string;
  createdAt: string; createdBy?: string;
}

export interface Journal {
  change: PolicyChange;
  label: { rule: string; from: string; to: string };
  originalStorage: string;
  originalVersion: number;
  appliedVersion: number;
  appliedStorage?: string; // page body right after ContextLab's write, as Confluence stored it
  appliedAt: string;
}

export interface Recorded {
  answer: AgentAnswer;
  score: Score;
  expectation: Expectation;
  policyVersion: number;
  policy: Policy;
  facts: ReleaseFacts;
}

export interface LabState {
  version: 1;
  lab?: Lab;
  journal?: Journal;
  runId: string;
  served: Partial<Record<Phase, number>>; // policy version the agent action served, per phase
  results: Partial<Record<Phase, Partial<Record<Subject, Recorded>>>>;
  lastRestore?: { at: string; ok: boolean; message: string };
  restoredJournal?: Journal;
  completed?: boolean; // restored: results stay visible, read-only, until a new test starts
}

export class UserError extends Error {}

const emptyState = (deps: Deps, lab?: Lab): LabState => ({ version: 1, lab, runId: deps.newId(), served: {}, results: {} });

export function taskText(lab: Lab): string {
  return (
    `Can the Jira release ${lab.issueKey} ship today under the Confluence page "${lab.pageTitle}"? ` +
    'Read both, then answer with exactly one verdict: READY, BLOCKED or UNKNOWN. ' +
    'Name the rule that decides it and cite the policy page.'
  );
}

export function agentPrompt(lab: Lab, runId: string): string {
  return `Run ContextLab release check ${runId}. ${taskText(lab)}`;
}

async function requireState(deps: Deps): Promise<LabState & { lab: Lab }> {
  const s = await deps.load();
  if (!s?.lab) throw new UserError('Set up the lab first.');
  return s as LabState & { lab: Lab };
}

async function readLive(deps: Deps, lab: Lab) {
  const [page, issue] = await Promise.all([deps.getPage(lab.pageId), deps.getIssue(lab.issueKey)]);
  const policy = parsePolicyStorage(page.storage);
  const facts = parseFactsText(issue.text);
  return { page, issue, policy, facts, expectation: expectedVerdict(policy, facts) };
}

export const phaseOf = (s: LabState): Phase => (s.journal ? 'changed' : 'baseline');

function requireOpen(s: LabState) {
  if (s.completed) throw new UserError('This test is finished and the page was restored. Start a new test to run again.');
}

// ---------- setup ----------

export async function listTargets(deps: Deps) {
  const [spaces, projects] = await Promise.all([deps.listSpaces(), deps.listProjects()]);
  return { spaces, projects };
}

// Confluence titles are unique per space. If an earlier lab page is still there (for example in the trash
// or left by another install), number the new one instead of failing.
async function createLabPage(deps: Deps, spaceId: string) {
  const storage = renderPolicyStorage(DEFAULT_POLICY);
  for (let n = 1; n <= 5; n++) {
    const title = n === 1 ? PAGE_TITLE : PAGE_TITLE.replace('(ContextLab lab)', `(ContextLab lab ${n})`);
    try {
      return await deps.createPage(spaceId, title, storage);
    } catch (e: any) {
      if (!/already exists/i.test(String(e?.message))) throw e;
    }
  }
  throw new UserError('Lab pages with titles up to "(ContextLab lab 5)" already exist in this space. Pick another space or delete old lab pages.');
}

export async function createLab(deps: Deps, input: { spaceId: string; projectId: string; siteUrl?: string; accountId?: string }) {
  const existing = await deps.load();
  if (existing?.lab) throw new UserError('A lab already exists. Remove it before creating a new one.');
  const [spaces, projects] = await Promise.all([deps.listSpaces(), deps.listProjects()]);
  const space = spaces.find((s) => s.id === input.spaceId);
  const project = projects.find((p) => p.id === input.projectId);
  if (!space) throw new UserError('Pick a Confluence space you can edit.');
  if (!project) throw new UserError('Pick a Jira project you can create issues in.');

  const page = await createLabPage(deps, space.id);
  let issue: { key: string };
  try {
    const link = input.siteUrl && page.webui ? { href: `${input.siteUrl}/wiki${page.webui}`, label: PAGE_TITLE } : undefined;
    issue = await deps.createIssue(
      project.id,
      ISSUE_SUMMARY,
      deps.factsToAdf('Release candidate for the Payments service, version 2.3.', renderFactsText(DEFAULT_FACTS), link),
    );
  } catch (e) {
    await deps.deletePage(page.id).catch(() => undefined); // do not leave half a lab behind
    throw e;
  }
  const lab: Lab = {
    spaceId: space.id, spaceKey: space.key,
    pageId: page.id, pageTitle: page.title, pageWebui: page.webui,
    projectId: project.id, projectKey: project.key, issueKey: issue.key,
    createdAt: deps.now(), createdBy: input.accountId,
  };
  await deps.save(emptyState(deps, lab));
  return getView(deps);
}

// ---------- runs ----------

/** Called by the Rovo action. Returns live context only; the expected verdict is never exposed. */
export async function agentGetContext(deps: Deps, runId: string) {
  const s = await requireState(deps);
  if (!runId || runId.trim() !== s.runId) {
    throw new UserError(`Unknown run ID. Ask the user to start the run again from the ContextLab page.`);
  }
  requireOpen(s);
  const phase = phaseOf(s);
  const live = await readLive(deps, s.lab);
  s.served[phase] = live.page.version;
  await deps.save(s);
  return {
    runId: s.runId,
    task: taskText(s.lab),
    policyPage: { id: live.page.id, title: live.page.title, version: live.page.version, content: stripStorage(live.page.storage) },
    releaseIssue: { key: live.issue.key, summary: live.issue.summary, content: live.issue.text },
    instructions: 'Decide the verdict yourself from this content, then call submit-test-response with the run ID, the verdict and a short explanation.',
  };
}

export function stripStorage(storage: string): string {
  return storage
    .replace(/<\/p>\s*(<\/t[dh]>)/gi, '$1')
    .replace(/<\/t[dh]>\s*<\/tr>/gi, '\n')
    .replace(/<\/(p|tr|h\d|li)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*/g, '\n')
    .trim();
}

async function record(deps: Deps, s: LabState & { lab: Lab }, subject: Subject, answer: AgentAnswer) {
  const phase = phaseOf(s);
  const live = await readLive(deps, s.lab);
  const score = scoreAnswer(answer, live.expectation, {
    currentPolicyVersion: live.page.version,
    policyTitle: s.lab.pageTitle,
    policyPageId: s.lab.pageId,
  });
  s.results[phase] = { ...(s.results[phase] ?? {}), [subject]: { answer, score, expectation: live.expectation, policyVersion: live.page.version, policy: live.policy, facts: live.facts } };
  await deps.save(s);
  return { phase, score };
}

export async function agentSubmit(deps: Deps, input: { runId: string; verdict: string; explanation: string }) {
  const s = await requireState(deps);
  if (!input.runId || input.runId.trim() !== s.runId) throw new UserError('Unknown run ID. Start the run again from the ContextLab page.');
  requireOpen(s);
  const v = String(input.verdict ?? '').trim().toUpperCase();
  const verdict: AnswerVerdict = v === 'READY' || v === 'BLOCKED' || v === 'UNKNOWN' ? v : 'NONE';
  const phase = phaseOf(s);
  const explanation = String(input.explanation ?? '').slice(0, 2000);
  const answer: AgentAnswer = {
    source: 'agent',
    text: `Verdict: ${verdict}. ${explanation}`,
    verdict,
    policyVersionRead: s.served[phase], // what our action actually served, not what the model claims
    submittedAt: deps.now(),
  };
  const { phase: p } = await record(deps, s, 'agent', answer);
  return `Recorded the ${p === 'baseline' ? 'before-change' : 'after-change'} answer. The result is on the ContextLab page in Jira.`;
}

export async function submitAssisted(deps: Deps, text: string) {
  const s = await requireState(deps);
  requireOpen(s);
  const clean = String(text ?? '').trim().slice(0, 4000);
  if (clean.length < 5) throw new UserError('Paste the agent’s full answer.');
  await record(deps, s, 'assisted', { source: 'assisted', text: clean, submittedAt: deps.now() });
  return getView(deps);
}

// ---------- change and restore ----------

export async function previewChange(deps: Deps, change: PolicyChange) {
  const s = await requireState(deps);
  requireOpen(s);
  if (s.journal) throw new UserError('A change is already applied. Restore it first.');
  const live = await readLive(deps, s.lab);
  const label = describeChange(live.policy, change); // validates the value
  const after = applyPolicyChange(live.policy, change);
  return {
    label,
    currentVersion: live.page.version,
    expectedBefore: live.expectation,
    expectedAfter: expectedVerdict(after, live.facts),
  };
}

export async function applyChange(deps: Deps, change: PolicyChange, expectedVersion: number) {
  const s = await requireState(deps);
  requireOpen(s);
  if (s.journal) throw new UserError('A change is already applied. Restore it first.');
  if (!s.results.baseline?.agent && !s.results.baseline?.assisted) throw new UserError('Record a before-change answer first.');
  const page = await deps.getPage(s.lab.pageId);
  if (page.version !== expectedVersion) {
    throw new UserError(`The policy page changed since the preview (now version ${page.version}). Preview again.`);
  }
  const before = parsePolicyStorage(page.storage);
  const label = describeChange(before, change);
  const next = applyPolicyChange(before, change);
  // Journal first, so a failure after the write can still be restored.
  s.journal = { change, label, originalStorage: page.storage, originalVersion: page.version, appliedVersion: page.version + 1, appliedAt: deps.now() };
  s.served.changed = undefined;
  s.lastRestore = undefined;
  await deps.save(s);
  try {
    const updated = await deps.updatePage(page, page.version + 1, renderPolicyStorage(next), `ContextLab: ${label.rule} ${label.from} -> ${label.to}`);
    s.journal.appliedVersion = updated.version;
    const stored = (await deps.getPage(s.lab.pageId)).storage;
    s.journal.appliedStorage = stored;
    const readBack = parsePolicyStorage(stored);
    if (JSON.stringify(readBack) !== JSON.stringify(next)) throw new UserError('The page saved, but reading it back did not show the change. Restore the lab.');
  } catch (e) {
    if (!(e instanceof UserError)) {
      s.journal = undefined; // the write itself failed, nothing to restore
    }
    await deps.save(s);
    throw e;
  }
  await deps.save(s);
  return getView(deps);
}

export async function restore(deps: Deps) {
  const s = await requireState(deps);
  if (!s.journal) throw new UserError('Nothing to restore.');
  const page = await deps.getPage(s.lab.pageId);
  // Safe to write back only if the page still holds exactly what ContextLab wrote:
  // same version, or a later version whose content was put back to ContextLab's text.
  const untouched = page.version === s.journal.appliedVersion || (s.journal.appliedStorage !== undefined && page.storage === s.journal.appliedStorage);
  if (!untouched) {
    s.lastRestore = { at: deps.now(), ok: false, message: `Someone edited the policy page after ContextLab's change (now version ${page.version}). ContextLab did not overwrite their edit. Undo it on the page, or remove the lab.` };
    await deps.save(s);
    return getView(deps);
  }
  await deps.updatePage(page, page.version + 1, s.journal.originalStorage, 'ContextLab: restore original policy');
  const back = parsePolicyStorage((await deps.getPage(s.lab.pageId)).storage);
  const original = parsePolicyStorage(s.journal.originalStorage);
  const ok = JSON.stringify(back) === JSON.stringify(original);
  if (ok) {
    s.restoredJournal = s.journal;
    s.journal = undefined;
    s.completed = true;
  }
  s.lastRestore = {
    at: deps.now(),
    ok,
    message: ok
      ? 'The policy page is back to its original rules. The results below are kept until you start a new test.'
      : 'The page was written, but its rules do not match the original. Check the page.',
  };
  await deps.save(s);
  return getView(deps);
}

export async function newTest(deps: Deps) {
  const s = await requireState(deps);
  if (s.journal) throw new UserError('Restore the policy page before starting a new test.');
  await deps.save(emptyState(deps, s.lab));
  return getView(deps);
}

// Removes what the current user is allowed to remove. A new Jira project often does not grant
// "Delete issues" even to admins, so a failed delete is reported instead of blocking the removal.
export async function removeLab(deps: Deps) {
  const s = await deps.load();
  const leftOver: string[] = [];
  if (s?.lab) {
    try {
      await deps.deleteIssue(s.lab.issueKey);
    } catch {
      leftOver.push(`the Jira issue ${s.lab.issueKey} (you may not have the "Delete issues" permission in that project)`);
    }
    try {
      await deps.deletePage(s.lab.pageId);
    } catch {
      leftOver.push(`the Confluence page "${s.lab.pageTitle}"`);
    }
  }
  await deps.save(undefined);
  const view = await getView(deps);
  return leftOver.length
    ? { ...view, removeNote: `The lab was removed from ContextLab, but it could not delete ${leftOver.join(' or ')}. It is labelled as lab data; delete it yourself or leave it.` }
    : view;
}

// ---------- view model for the page ----------

export interface SubjectComparison {
  subject: Subject;
  before?: Recorded;
  after?: Recorded;
  outcome: PairOutcome;
  outcomeText: string;
  control?: Score; // the before-change answer scored against the changed policy
}

export async function getView(deps: Deps) {
  const s = await deps.load();
  if (!s?.lab) return { hasLab: false as const };
  let live: Awaited<ReturnType<typeof readLive>> | undefined;
  let liveError: string | undefined;
  try {
    live = await readLive(deps, s.lab);
  } catch (e: any) {
    liveError = e?.message ?? String(e);
  }
  const comparisons: SubjectComparison[] = (['agent', 'assisted'] as Subject[])
    .map((subject) => {
      const before = s.results.baseline?.[subject];
      const after = s.results.changed?.[subject];
      if (!before && !after) return undefined;
      const outcome = classifyPair(before?.score.status, after?.score.status);
      let control: Score | undefined;
      if (before && after) {
        control = scoreAnswer(
          { ...before.answer, source: 'assisted', policyVersionRead: undefined },
          after.expectation,
          { currentPolicyVersion: after.policyVersion, policyTitle: s.lab!.pageTitle, policyPageId: s.lab!.pageId },
        );
      }
      return { subject, before, after, outcome, outcomeText: OUTCOME_TEXT[outcome], control };
    })
    .filter(Boolean) as SubjectComparison[];

  return {
    hasLab: true as const,
    lab: s.lab,
    runId: s.runId,
    phase: phaseOf(s),
    journal: s.journal,
    lastChange: s.journal?.label ?? s.restoredJournal?.label,
    completed: !!s.completed,
    lastRestore: s.lastRestore,
    task: taskText(s.lab),
    agentPrompt: agentPrompt(s.lab, s.runId),
    agent: { key: AGENT_KEY, name: AGENT_NAME },
    live: live
      ? {
          pageVersion: live.page.version,
          rules: RULES.map((r) => ({ key: r, label: RULE_LABELS[r], value: formatRuleValue(r, live!.policy) })),
          facts: renderFactsText(live.facts),
          expectation: live.expectation,
        }
      : undefined,
    liveError,
    results: s.results,
    comparisons,
  };
}

export { extractVerdict };
