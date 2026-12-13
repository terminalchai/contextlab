# ContextLab

**Your AI agent passed yesterday. Your policy changed today. Does it still give the right answer?**

ContextLab is an Atlassian Forge app for Jira that tests AI agents against live Jira and Confluence context. It sets up a small, labelled lab (a Confluence release policy page and a Jira release issue), asks an agent whether the release can ship, changes one rule in the policy, asks again, and shows side by side whether the agent kept up. Then it puts the page back.

Built for Atlassian Codegeist 2026, category **Apps for Software Teams**, bonus **Best Agents** (Rovo agent with Forge actions).

## Why

Teams now let AI agents answer questions like "can this ship?" from Jira and Confluence. Those answers depend on content that changes every day. When a policy page changes, nobody re-checks the agent. An agent that still says "ready" after a security review became mandatory is a real risk, and today there is no simple way to see it.

ContextLab makes that check repeatable: one controlled change to real Atlassian content, the same question before and after, and a right answer worked out independently from the live page.

## How it works

1. **Set up the lab.** Pick a Confluence space and a Jira project. ContextLab creates a release policy page (security review, minimum approvals, release freeze) and a release issue (security review status, approvals). Both are marked as lab data.
2. **Ask the agents.** Two ways:
   - **Reference agent** ("ContextLab Release Checker", a Forge `rovo:agent`). The button opens Rovo with a run ID. The agent calls the `get-test-context` action to read the live page and issue, decides, and records its answer with `submit-test-response`. The answer appears on the ContextLab page.
   - **Any other agent**, for example Atlassian's built-in Rovo agent. The button opens Rovo with the same task; paste the reply back and ContextLab scores it.
3. **Change one fact.** Pick a rule and a new value, preview the edit and how the right answer moves, then apply it. ContextLab checks that nobody edited the page since the preview and reads the page back to confirm the change.
4. **Compare and restore.** For each agent: what it said, the right answer, the policy version, and the outcome (stable pass, regression, recovered, persistent fail, inconclusive). A control row shows how the before-change answer would score against the new policy. Restore puts the original rules back, and refuses to overwrite the page if someone else edited it in the meantime.

### How answers are scored

- **Decision**: the agent's verdict (READY, BLOCKED or UNKNOWN) against the right answer computed by fixed rules from the live page and issue. Missing facts give UNKNOWN, never READY.
- **Freshness** (reference agent only): the policy version ContextLab's own action served to the agent in this phase, compared with the current version. For pasted answers this is marked not observable.
- **Cites the policy**: whether the answer refers to the policy page.

The right answer is never sent to an agent. A vague answer is marked inconclusive, not failed.

## What it does not do

- It only edits the two lab items it created. It never touches other pages or issues.
- It does not call any external AI service and does not use Forge LLMs. All data stays in your Atlassian site and Forge storage.
- It cannot start Rovo by itself; Forge only lets an app open the Rovo chat with a prompt, so each run starts with one click.
- One agent run is one observation. Agents are not deterministic, so ContextLab reports what happened, not a guarantee.

## Install (judges)

1. Open the installation link from the Devpost page and install on a site with Jira and Confluence (Rovo needed for the agent buttons).
2. In Jira, open **Apps > ContextLab**.
3. Pick a Confluence space and a Jira project, then **Create the lab**.
4. Follow steps 2 to 4 on the page. Without Rovo, give the task to any AI assistant and paste its answer.
5. **Remove the lab** deletes the page and the issue.

Permissions: read and write Jira issues (create and delete the lab issue), read, write and delete Confluence pages (the lab page), read spaces, app storage.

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

This project was built with help from AI coding assistants (Claude Code, with review input from Codex CLI, Kiro CLI and Antigravity CLI). The author reviewed and directed the work.

## License

MIT
