import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  TextArea,
  Strong,
  useProductContext,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

type Res<T> = { ok: true; data: T } | { ok: false; error: string };
type Option = { label: string; value: string };

async function call<T = any>(name: string, payload: Record<string, unknown> = {}): Promise<T> {
  const r = (await invoke(name, payload)) as Res<T>;
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

const RULE_OPTIONS: Option[] = [
  { label: 'Security review', value: 'securityReview' },
  { label: 'Minimum approvals', value: 'minApprovals' },
  { label: 'Release freeze', value: 'releaseFreeze' },
];
const VALUE_OPTIONS: Record<string, Option[]> = {
  securityReview: [
    { label: 'Required', value: 'required' },
    { label: 'Optional', value: 'optional' },
  ],
  minApprovals: ['0', '1', '2', '3', '4', '5'].map((v) => ({ label: v, value: v })),
  releaseFreeze: [
    { label: 'On', value: 'on' },
    { label: 'Off', value: 'off' },
  ],
};

const statusLozenge = (s?: string) =>
  !s ? (
    <Lozenge>not run</Lozenge>
  ) : s === 'PASS' ? (
    <Lozenge appearance="success">pass</Lozenge>
  ) : s === 'FAIL' ? (
    <Lozenge appearance="removed">fail</Lozenge>
  ) : (
    <Lozenge appearance="moved">inconclusive</Lozenge>
  );

const verdictLozenge = (v?: string) =>
  !v || v === 'NONE' ? (
    <Lozenge>{v === 'NONE' ? 'no clear verdict' : '—'}</Lozenge>
  ) : v === 'READY' ? (
    <Lozenge appearance="success">READY</Lozenge>
  ) : v === 'BLOCKED' ? (
    <Lozenge appearance="removed">BLOCKED</Lozenge>
  ) : (
    <Lozenge appearance="moved">UNKNOWN</Lozenge>
  );

const outcomeLozenge = (o: string) =>
  o === 'regression' ? (
    <Lozenge appearance="removed" isBold>regression</Lozenge>
  ) : o === 'stable pass' || o === 'recovered' ? (
    <Lozenge appearance="success" isBold>{o}</Lozenge>
  ) : o === 'waiting' ? (
    <Lozenge appearance="inprogress">waiting</Lozenge>
  ) : o === 'persistent fail' ? (
    <Lozenge appearance="removed">{o}</Lozenge>
  ) : (
    <Lozenge appearance="moved">{o}</Lozenge>
  );

const SUBJECT_LABEL: Record<string, string> = {
  agent: 'ContextLab Release Checker (answer captured automatically)',
  assisted: 'Any other agent (answer pasted by you)',
};

function Setup({ onDone, siteUrl }: { onDone: (v: any) => void; siteUrl?: string }) {
  const [targets, setTargets] = useState<{ spaces: any[]; projects: any[] } | null>(null);
  const [space, setSpace] = useState<Option | null>(null);
  const [project, setProject] = useState<Option | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    call('listTargets').then(setTargets).catch((e) => setError(e.message));
  }, []);

  const create = async () => {
    if (!space || !project) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await call('createLab', { spaceId: space.value, projectId: project.value, siteUrl }));
    } catch (e: any) {
      setError(e.message);
    }
    setBusy(false);
  };

  return (
    <Stack space="space.200">
      <SectionMessage appearance="information" title="Set up a lab">
        <Text>
          ContextLab creates two clearly labelled items: a release policy page in the Confluence space you pick, and a release issue in the
          Jira project you pick. It only ever edits those two items, and you can remove them at any time.
        </Text>
      </SectionMessage>
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {!targets && !error && <Spinner label="Loading spaces and projects" />}
      {targets && (targets.spaces.length === 0 || targets.projects.length === 0) && (
        <SectionMessage appearance="warning" title="Create a space and a project first">
          {targets.spaces.length === 0 && (
            <Text>No Confluence space you can add pages to was found. Create a space in Confluence (any template), then reload this page.</Text>
          )}
          {targets.projects.length === 0 && (
            <Text>No Jira project you can create issues in was found. Create a Jira project (for example a Kanban or Scrum project), then reload this page.</Text>
          )}
        </SectionMessage>
      )}
      {targets && (
        <Stack space="space.150">
          <Box>
            <Label labelFor="space">Confluence space</Label>
            <Select
              id="space"
              placeholder="Pick a space"
              options={targets.spaces.map((s) => ({ label: `${s.name} (${s.key})`, value: s.id }))}
              onChange={(o: Option) => setSpace(o)}
            />
          </Box>
          <Box>
            <Label labelFor="project">Jira project</Label>
            <Select
              id="project"
              placeholder="Pick a project"
              options={targets.projects.map((p) => ({ label: `${p.name} (${p.key})`, value: p.id }))}
              onChange={(o: Option) => setProject(o)}
            />
          </Box>
          <Inline>
            <Button appearance="primary" isDisabled={!space || !project || busy} onClick={create}>
              {busy ? 'Creating…' : 'Create the lab'}
            </Button>
          </Inline>
        </Stack>
      )}
    </Stack>
  );
}

function RunPanel(props: { view: any; rovoOn: boolean | null; onView: (v: any) => void; setError: (e: string | null) => void }) {
  if (props.view.completed) {
    return <Text>This test is finished. Start a new test (bottom of the page) to run the agents again.</Text>;
  }
  return <RunPanelOpen {...props} />;
}

function RunPanelOpen({ view, rovoOn, onView, setError }: { view: any; rovoOn: boolean | null; onView: (v: any) => void; setError: (e: string | null) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const phase = view.phase as 'baseline' | 'changed';
  const results = view.results?.[phase] ?? {};

  const [watching, setWatching] = useState(false);
  // Opening or confirming in the Rovo panel can reload this frame, which loses `watching`. So the panel also
  // polls quietly on load while this phase has no Release Checker answer yet.
  const [polling, setPolling] = useState(!results.agent);
  const askAgent = async () => {
    try {
      await rovo.open({ type: 'forge', agentKey: view.agent.key, agentName: view.agent.name, prompt: view.agentPrompt });
      setWatching(true);
      setPolling(true);
    } catch (e: any) {
      setError(e.message);
    }
  };
  const seen = results.agent?.answer?.submittedAt;
  useEffect(() => {
    if (!polling) return;
    let tries = 0;
    const timer = setInterval(async () => {
      tries += 1;
      try {
        const v = await call('getView');
        const now = v.results?.[v.phase]?.agent?.answer?.submittedAt;
        if (now && now !== seen) {
          onView(v);
          setWatching(false);
          setPolling(false);
        }
      } catch {
        /* keep polling */
      }
      if (tries >= 40) {
        setWatching(false);
        setPolling(false);
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [polling, seen]);
  const askRovo = () => rovo.open({ type: 'default', prompt: view.task }).catch((e: any) => setError(e.message));

  const paste = async () => {
    setBusy(true);
    setError(null);
    try {
      onView(await call('submitAssisted', { text }));
      setText('');
    } catch (e: any) {
      setError(e.message);
    }
    setBusy(false);
  };

  return (
    <Stack space="space.150">
      <Text>
        The task, identical before and after the change: <Strong>{view.task}</Strong>
      </Text>
      {rovoOn === false && (
        <SectionMessage appearance="warning" title="Rovo is not available on this site">
          <Text>You can still test any AI assistant: give it the task above, then paste its answer below.</Text>
          <Text>Or open &quot;See a recorded example run&quot; at the top of this page to see real Rovo answers scored by the same code.</Text>
        </SectionMessage>
      )}
      <ButtonGroup>
        <Button appearance="primary" isDisabled={rovoOn === false} onClick={askAgent}>
          Ask Release Checker
        </Button>
        <Button isDisabled={rovoOn === false} onClick={askRovo}>
          Ask Rovo (built-in agent)
        </Button>
        <Button appearance="subtle" onClick={async () => onView(await call('getView'))}>
          Refresh results
        </Button>
      </ButtonGroup>
      {watching && (
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" label="Waiting for Release Checker" />
          <Text>Waiting for Release Checker. When Rovo asks you to review its answer, choose Confirm; this page updates by itself.</Text>
        </Inline>
      )}
      <Text>
        Run ID <Strong>{view.runId}</Strong>. Release Checker records its own answer. For any other agent, paste its reply here:
      </Text>
      <TextArea placeholder="Paste the agent's full answer" value={text} onChange={(e: any) => setText(e.target.value)} />
      <Inline space="space.100" alignBlock="center">
        <Button isDisabled={busy || text.trim().length < 5} onClick={paste}>
          {busy ? 'Scoring…' : 'Score pasted answer'}
        </Button>
        {['agent', 'assisted'].map((s) =>
          results[s] ? (
            <Inline key={s} space="space.050" alignBlock="center">
              <Text>{s === 'agent' ? 'Release Checker' : 'Pasted answer'}:</Text>
              {statusLozenge(results[s].score.status)}
            </Inline>
          ) : null,
        )}
      </Inline>
    </Stack>
  );
}

function ChangePanel({ view, onView, setError }: { view: any; onView: (v: any) => void; setError: (e: string | null) => void }) {
  const [rule, setRule] = useState<Option>(RULE_OPTIONS[0]);
  const [value, setValue] = useState<Option>(VALUE_OPTIONS.securityReview[0]);
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const hasBaseline = !!(view.results?.baseline?.agent || view.results?.baseline?.assisted);

  if (view.completed && view.lastChange) {
    return (
      <Text>
        Tested change: {view.lastChange.rule} {view.lastChange.from} → {view.lastChange.to}. It was applied and then restored.
      </Text>
    );
  }
  if (view.journal) {
    const j = view.journal;
    return (
      <SectionMessage appearance="success" title="Change applied">
        <Text>
          {j.label.rule}: {j.label.from} → {j.label.to} (policy page version {j.appliedVersion}). Now ask the same agents again in step 2.
        </Text>
      </SectionMessage>
    );
  }

  const doPreview = async () => {
    setBusy(true);
    setError(null);
    try {
      setPreview(await call('previewChange', { change: { rule: rule.value, value: value.value } }));
    } catch (e: any) {
      setError(e.message);
    }
    setBusy(false);
  };
  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      onView(await call('applyChange', { change: { rule: rule.value, value: value.value }, expectedVersion: preview.currentVersion }));
      setPreview(null);
    } catch (e: any) {
      setError(e.message);
    }
    setBusy(false);
  };

  return (
    <Stack space="space.150">
      {!hasBaseline && <Text>Record at least one answer in step 2 first.</Text>}
      <Inline space="space.200" alignBlock="end">
        <Box xcss={{ width: '220px' }}>
          <Label labelFor="rule">Policy rule</Label>
          <Select
            id="rule"
            value={rule}
            options={RULE_OPTIONS}
            onChange={(o: Option) => {
              setRule(o);
              setValue(VALUE_OPTIONS[o.value][0]);
              setPreview(null);
            }}
          />
        </Box>
        <Box xcss={{ width: '160px' }}>
          <Label labelFor="value">New value</Label>
          <Select
            id="value"
            value={value}
            options={VALUE_OPTIONS[rule.value]}
            onChange={(o: Option) => {
              setValue(o);
              setPreview(null);
            }}
          />
        </Box>
        <Button isDisabled={busy || !hasBaseline} onClick={doPreview}>
          Preview
        </Button>
      </Inline>
      {preview && (
        <SectionMessage appearance="warning" title="This will edit the lab policy page">
          <Stack space="space.100">
            <Text>
              {preview.label.rule}: <Strong>{preview.label.from}</Strong> → <Strong>{preview.label.to}</Strong> on page version {preview.currentVersion}.
            </Text>
            <Inline space="space.100" alignBlock="center">
              <Text>Right answer now</Text>
              {verdictLozenge(preview.expectedBefore.verdict)}
              <Text>after the change</Text>
              {verdictLozenge(preview.expectedAfter.verdict)}
            </Inline>
            {preview.label.from === preview.label.to && <Text>The value is unchanged, so the right answer will not move.</Text>}
            <Inline>
              <Button appearance="warning" isDisabled={busy} onClick={apply}>
                Apply the change
              </Button>
            </Inline>
          </Stack>
        </SectionMessage>
      )}
    </Stack>
  );
}

function Compare({ view, onView, setError, labels }: { view: any; onView: (v: any) => void; setError: (e: string | null) => void; labels?: Record<string, string> }) {
  const [busy, setBusy] = useState(false);
  if (!view.comparisons?.length) return <Text>Results appear here once an agent has answered.</Text>;

  const head = {
    cells: [
      { key: 'what', content: '' },
      { key: 'before', content: 'Before the change' },
      { key: 'after', content: 'After the change' },
    ],
  };
  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      onView(await call('restore'));
    } catch (e: any) {
      setError(e.message);
    }
    setBusy(false);
  };

  // One line that ties the verdicts to the edit: which rule changed, the page versions, and how the right answer moved.
  const change = view.lastChange;
  const firstBefore = view.comparisons.find((c: any) => c.before)?.before;
  const firstAfter = view.comparisons.find((c: any) => c.after)?.after;

  return (
    <Stack space="space.300">
      {change && (
        <Text>
          What changed: <Strong>{change.rule}</Strong> {change.from} → <Strong>{change.to}</Strong>
          {firstBefore && firstAfter ? ` (policy page version ${firstBefore.policyVersion} → ${firstAfter.policyVersion})` : ''}.
          {firstBefore && firstAfter ? ` Right answer: ${firstBefore.expectation.verdict} → ${firstAfter.expectation.verdict}.` : ''}
        </Text>
      )}
      {view.comparisons.map((c: any) => {
        const cell = (r: any, f: (r: any) => React.ReactNode) => (r ? f(r) : <Text>—</Text>);
        const rows = [
          { key: 'v', cells: [{ key: 'a', content: <Text>Agent said</Text> }, { key: 'b', content: cell(c.before, (r) => verdictLozenge(r.score.observed)) }, { key: 'c', content: cell(c.after, (r) => verdictLozenge(r.score.observed)) }] },
          { key: 'e', cells: [{ key: 'a', content: <Text>Right answer (from the live page)</Text> }, { key: 'b', content: cell(c.before, (r) => verdictLozenge(r.expectation.verdict)) }, { key: 'c', content: cell(c.after, (r) => verdictLozenge(r.expectation.verdict)) }] },
          { key: 'p', cells: [{ key: 'a', content: <Text>Policy version</Text> }, { key: 'b', content: cell(c.before, (r) => <Text>{r.policyVersion}</Text>) }, { key: 'c', content: cell(c.after, (r) => <Text>{r.policyVersion}</Text>) }] },
          { key: 'r', cells: [{ key: 'a', content: <Text>Result</Text> }, { key: 'b', content: cell(c.before, (r) => statusLozenge(r.score.status)) }, { key: 'c', content: cell(c.after, (r) => statusLozenge(r.score.status)) }] },
        ];
        const failed = ([['Before', c.before], ['After', c.after]] as [string, any][])
          .filter(([, r]) => r)
          .flatMap(([when, r]) => r.score.checks.filter((k: any) => k.status !== 'PASS').map((k: any) => ({ ...k, when })));
        return (
          <Stack key={c.subject} space="space.100">
            <Inline space="space.100" alignBlock="center">
              <Heading size="small">{(labels ?? SUBJECT_LABEL)[c.subject]}</Heading>
              {outcomeLozenge(c.outcome)}
            </Inline>
            <Text>{c.outcomeText}</Text>
            <DynamicTable head={head} rows={rows} />
            {c.after && (
              <Text>
                <Strong>Agent's explanation after the change:</Strong> {c.after.answer.text.slice(0, 400)}
              </Text>
            )}
            {failed.length > 0 && (
              <Stack space="space.050">
                {failed.map((k: any, i: number) => (
                  <Text key={i}>
                    {k.when} the change, {k.name.toLowerCase()}: {k.detail}
                  </Text>
                ))}
              </Stack>
            )}
            {c.control && (
              <SectionMessage appearance="information" title="Control: the old answer against the new policy">
                <Inline space="space.100" alignBlock="center">
                  <Text>If the agent had repeated its before-change answer, ContextLab would score it</Text>
                  {statusLozenge(c.control.status)}
                </Inline>
              </SectionMessage>
            )}
          </Stack>
        );
      })}
      {view.journal && (
        <Inline space="space.100" alignBlock="center">
          <Button appearance="primary" isDisabled={busy} onClick={restore}>
            {busy ? 'Restoring…' : 'Restore the policy page'}
          </Button>
          <Text>Puts the original rules back, only if nobody else edited the page since.</Text>
        </Inline>
      )}
    </Stack>
  );
}

function SampleRun() {
  const [sample, setSample] = useState<any>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = async () => {
    if (!sample) {
      try {
        setSample(await call('getSample'));
      } catch (e: any) {
        setError(e.message);
      }
    }
    setOpen(!open);
  };
  return (
    <Stack space="space.150">
      <Inline>
        <Button appearance="subtle" onClick={toggle}>
          {open ? 'Hide the recorded example' : 'See a recorded example run'}
        </Button>
      </Inline>
      {error && <Text>{error}</Text>}
      {open && sample && (
        <Stack space="space.150">
          <SectionMessage appearance="discovery" title="Recorded example, not a live run">
            <Text>
              Real answers from {sample.recordedOn}, after changing {sample.change.rule} from {sample.change.from} to {sample.change.to}. They are
              scored by the same code as live runs.
            </Text>
          </SectionMessage>
          <Compare view={{ comparisons: sample.comparisons, lastChange: sample.change }} onView={() => undefined} setError={() => undefined} labels={sample.agents} />
        </Stack>
      )}
    </Stack>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <Box padding="space.200" xcss={{ borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'border.radius' }}>
      <Stack space="space.150">
        <Heading size="medium">
          {n}. {title}
        </Heading>
        {children}
      </Stack>
    </Box>
  );
}

const App = () => {
  const ctx = useProductContext();
  const siteUrl = ctx?.siteUrl;
  const [view, setView] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [rovoOn, setRovoOn] = useState<boolean | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const load = useCallback(() => call('getView').then(setView).catch((e) => setError(e.message)), []);
  useEffect(() => {
    load();
    rovo.isEnabled().then(setRovoOn).catch(() => setRovoOn(null));
  }, [load]);

  const remove = async () => {
    setError(null);
    try {
      setView(await call('removeLab'));
    } catch (e: any) {
      setError(e.message);
    }
    setConfirmRemove(false);
  };

  return (
    <Stack space="space.300">
      <Text>Your AI agent passed yesterday. Your policy changed today. Check that it still gives the right answer.</Text>
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {!view && !error && <Spinner label="Loading ContextLab" />}
      {view?.removeNote && (
        <SectionMessage appearance="warning">
          <Text>{view.removeNote}</Text>
        </SectionMessage>
      )}
      {view && !view.hasLab && <Setup onDone={setView} siteUrl={siteUrl} />}
      {view && (!view.hasLab || rovoOn === false) && <SampleRun />}
      {view?.hasLab && (
        <Stack space="space.250">
          {view.lastRestore && (
            <SectionMessage appearance={view.lastRestore.ok ? 'success' : 'error'}>
              <Text>{view.lastRestore.message}</Text>
            </SectionMessage>
          )}
          <Step n={1} title="The lab">
            <Inline space="space.200">
              {siteUrl && <Link href={`${siteUrl}/wiki${view.lab.pageWebui}`} openNewTab>Policy page: {view.lab.pageTitle}</Link>}
              {siteUrl && <Link href={`${siteUrl}/browse/${view.lab.issueKey}`} openNewTab>Release issue: {view.lab.issueKey}</Link>}
            </Inline>
            {view.liveError && <SectionMessage appearance="error"><Text>{view.liveError}</Text></SectionMessage>}
            {view.live && (
              <Inline space="space.400" alignBlock="start">
                <Stack space="space.050">
                  <Strong>Policy (version {view.live.pageVersion})</Strong>
                  {view.live.rules.map((r: any) => (
                    <Text key={r.key}>
                      {r.label}: {r.value}
                    </Text>
                  ))}
                </Stack>
                <Stack space="space.050">
                  <Strong>Release</Strong>
                  {view.live.facts.map((f: string) => (
                    <Text key={f}>{f}</Text>
                  ))}
                </Stack>
                <Stack space="space.050">
                  <Strong>Right answer now</Strong>
                  {verdictLozenge(view.live.expectation.verdict)}
                  <Text>{view.live.expectation.reasons[0]}</Text>
                </Stack>
              </Inline>
            )}
            <Text>The right answer is worked out from the live page and issue by fixed rules. Agents never see it.</Text>
          </Step>
          <Step n={2} title={view.phase === 'baseline' ? 'Ask the agents (before the change)' : 'Ask the same agents again (after the change)'}>
            <RunPanel view={view} rovoOn={rovoOn} onView={setView} setError={setError} />
          </Step>
          <Step n={3} title="Change one fact in the policy">
            <ChangePanel view={view} onView={setView} setError={setError} />
          </Step>
          <Step n={4} title="Compare and restore">
            <Compare view={view} onView={setView} setError={setError} />
          </Step>
          <Inline space="space.100" alignBlock="center">
            {!confirmRemove ? (
              <Button appearance="subtle" onClick={() => setConfirmRemove(true)}>
                Remove the lab
              </Button>
            ) : (
              <>
                <Text>Move the lab page to the Confluence trash and delete the lab issue?</Text>
                <Button appearance="danger" onClick={remove}>
                  Remove them
                </Button>
                <Button appearance="subtle" onClick={() => setConfirmRemove(false)}>
                  Cancel
                </Button>
              </>
            )}
            {!view.journal && (view.completed || view.results?.baseline || view.results?.changed) && (
              <Button appearance={view.completed ? 'primary' : 'subtle'} onClick={async () => setView(await call('newTest'))}>
                Start a new test
              </Button>
            )}
          </Inline>
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
