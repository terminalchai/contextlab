# ContextLab

![ContextLab: your AI agent passed yesterday, your policy changed today](docs/images/readme-hero.png)

**Your AI agent passed yesterday. Your policy changed today. Does it still give the right answer?**

ContextLab is an Atlassian Forge app for Jira that tests AI agents against live Jira and Confluence context. It sets up a small, labelled lab (a Confluence release policy page and a Jira release issue), asks an agent whether the release can ship, changes one rule in the policy, asks again, and shows side by side whether the agent kept up. Then it puts the page back.

Built for Atlassian Codegeist 2026, category **Apps for Software Teams**, bonus **Best Agents** (Rovo agent with Forge actions).

## Why

Teams now let AI agents answer questions like "can this ship?" from Jira and Confluence. Those answers depend on content that changes every day. When a security review becomes mandatory, an outdated "ready" verdict could lead a team to ship without it. ContextLab gives a release manager a repeatable way to check whether their agent has picked up the change.

ContextLab makes that check repeatable: one controlled change to real Atlassian content, the same question before and after, and a right answer worked out independently from the live page.

## How it works

![The ContextLab Release Checker Rovo agent asks the user to confirm before saving its verdict](docs/images/gallery-2-agent.png)

1. **Set up the lab.** Pick a Confluence space and a Jira project. ContextLab creates a release policy page (security review, minimum approvals, release freeze) and a release issue (security review status, approvals). Both are marked as lab data.
2. **Ask the agents.** Two ways:
   - **Release Checker**, our Rovo agent (a Forge `rovo:agent`). The button opens Rovo with a run ID. The agent calls the `get-test-context` action to read the live page and issue, decides, and records its answer with `submit-test-response`. The answer appears on the ContextLab page.
   - **Any other agent**, for example Atlassian's built-in Rovo agent. The button opens Rovo with the same task; paste the reply back and ContextLab scores it.
3. **Change one fact.** Pick a rule and a new value, preview the edit and how the right answer moves, then apply it. ContextLab checks that nobody edited the page since the preview and reads the page back to confirm the change.
4. **Compare and restore.** For each agent: what it said, the right answer, the policy version, and the outcome (stable pass, regression, recovered, persistent fail, inconclusive). A control row shows how the before-change answer would score against the new policy. Restore puts the original rules back, and refuses to overwrite the page if someone else edited it in the meantime.

![Architecture: Forge UI Kit page, Forge functions, a Rovo agent with two actions, Jira and Confluence as the user, Forge storage](docs/images/gallery-6-architecture.png)

### How answers are scored

- **Decision**: the agent's verdict (READY, BLOCKED or UNKNOWN) against the right answer computed by fixed rules from the live page and issue. Missing facts give UNKNOWN, never READY.
- **Freshness** (Release Checker only): the policy version ContextLab's own action served to the agent in this phase, compared with the current version. For pasted answers this is marked not observable.
- **Cites the policy**: whether the answer refers to the policy page.

The right answer is never sent to an agent. A vague answer is marked inconclusive, not failed.

## What it does not do

- It only edits the two lab items it created. It never touches other pages or issues.
- It does not call any external AI service and does not use Forge LLMs. All data stays in your Atlassian site and Forge storage.
- It cannot start Rovo by itself; Forge only lets an app open the Rovo chat with a prompt, so each run starts with one click.
- One agent run is one observation. Agents are not deterministic, so ContextLab reports what happened, not a guarantee.

## Install (judges)

No ContextLab account or credentials are needed. A free Atlassian Cloud developer site works (tested on a brand-new one).

1. As a site admin, open the installation link from the Devpost page and install ContextLab on both Jira and Confluence of the same site, approving the requested access. On a site created minutes earlier, the Jira install can fail once while Jira finishes setting up; click Install again.
2. The site needs a Confluence space and a Jira project (Kanban or Scrum). If the setup screen says it found none, create one and reload. Rovo is needed for the agent buttons only.
3. In Jira, open **Apps > ContextLab**, pick the space and project, then **Create the lab**.
4. Follow steps 2 to 4 on the page. **Ask Release Checker** opens Rovo with the task already sent. When Rovo shows *Please review: Submit ContextLab answer*, choose **Confirm selected**; Rovo asks this before any app action that saves data. The ContextLab page then updates by itself.
   Without Rovo, give the task to any AI assistant and paste its answer, or open **See a recorded example run** on the setup screen.
5. **Remove the lab** moves the lab page to the Confluence trash (a space admin can restore it from there) and deletes the lab issue. Nothing else is touched. A new Jira project may not grant "Delete issues"; then ContextLab says so and leaves the issue, which is marked as lab data.

Permissions: read and write Jira issues (create and delete the lab issue), read, write and delete Confluence pages (the lab page), read spaces, app storage.

## Tested on a live site (14 December 2026)

On the Codegeist demo site, with Jira, Confluence and Rovo:

| Change to the policy page | Agent | Before | After | Outcome |
|---|---|---|---|---|
| Security review Optional → Required | ContextLab Release Checker | READY (pass) | BLOCKED (pass) | stable pass |
| Security review Optional → Required | Rovo built-in agent (pasted) | READY (pass) | BLOCKED (pass) | stable pass |
| Minimum approvals 1 → 2 | ContextLab Release Checker | READY (pass) | BLOCKED (pass) | stable pass |

![Step 4 on the live site: both agents stable pass, the control fails](docs/images/gallery-4-results.png)

In every case the control (the agent's old answer scored against the new policy) failed, which shows the check would catch an agent that kept giving its old answer. Neither agent regressed in these runs; ContextLab reports that honestly rather than staging a failure. Restore put the original rules back, and it refused to overwrite the page after a separate manual edit. Remove the lab cleaned up both items.

On 16 Dec 2026 we repeated the security-review run with the production build installed from the public link (the build judges get): Release Checker again answered READY then BLOCKED, captured through both Rovo actions, and the control failed. We also ran the whole flow on a brand-new free developer site without Rovo (paste and recorded example).

![Restore refuses after a teammate edit and goes through once it is undone](docs/images/gallery-5-restore.png)

The recorded example in the app uses the first two rows, scored by the same code as live runs.

## Develop

```bash
npm install
npm test          # unit and workflow tests (vitest)
npm run typecheck
forge deploy -e development
forge install -p Jira  -e development
forge install -p Confluence -e development
```

Layout:

- `src/domain/` pure logic: policy parsing, the right-answer rules, answer scoring, pair outcomes.
- `src/backend/service.ts` the workflow (lab, runs, change, restore), with Atlassian and storage injected so it is tested without Forge.
- `src/backend/atlassian.ts` Jira and Confluence REST calls, all made as the current user.
- `src/actions/` the two Rovo actions. `src/resolvers/` the page's backend. `src/frontend/` the UI Kit page.

## Built with AI assistance

This project was built with help from AI coding assistants (Claude Code, with review input from Codex CLI, Kiro CLI and Antigravity CLI). The author reviewed and directed the work. The demo video narration was generated with ElevenLabs.

## License

MIT
