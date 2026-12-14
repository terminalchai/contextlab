// Thin adapters over the Jira and Confluence REST APIs. All calls run as the current user,
// so ContextLab can only read or change what that person can.
import api, { route } from '@forge/api';

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function check<T>(res: { ok: boolean; status: number; json: () => Promise<any>; text: () => Promise<string> }, what: string): Promise<T> {
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      /* ignore */
    }
    throw new ApiError(`${what} failed (HTTP ${res.status}). ${detail}`, res.status);
  }
  return (await res.json()) as T;
}

const json = { Accept: 'application/json', 'Content-Type': 'application/json' };

// ---------- Confluence ----------

export interface SpaceInfo { id: string; key: string; name: string }
export interface PageInfo { id: string; title: string; version: number; storage: string; webui: string }

export async function listSpaces(): Promise<SpaceInfo[]> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?limit=100&status=current`, { headers: json });
  const data = await check<{ results: any[] }>(res, 'Listing Confluence spaces');
  return data.results
    .filter((s) => s.type !== 'personal')
    .map((s) => ({ id: String(s.id), key: s.key, name: s.name }));
}

export async function createPage(spaceId: string, title: string, storage: string): Promise<PageInfo> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ spaceId, status: 'current', title, body: { representation: 'storage', value: storage } }),
  });
  const p = await check<any>(res, 'Creating the policy page');
  return { id: String(p.id), title: p.title, version: p.version?.number ?? 1, storage, webui: p._links?.webui ?? '' };
}

export async function getPage(pageId: string): Promise<PageInfo> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, { headers: json });
  const p = await check<any>(res, 'Reading the policy page');
  return {
    id: String(p.id),
    title: p.title,
    version: p.version?.number ?? 0,
    storage: p.body?.storage?.value ?? '',
    webui: p._links?.webui ?? '',
  };
}

export async function updatePage(page: { id: string; title: string }, nextVersion: number, storage: string, message: string): Promise<PageInfo> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${page.id}`, {
    method: 'PUT',
    headers: json,
    body: JSON.stringify({
      id: page.id,
      status: 'current',
      title: page.title,
      body: { representation: 'storage', value: storage },
      version: { number: nextVersion, message },
    }),
  });
  const p = await check<any>(res, 'Updating the policy page');
  return { id: String(p.id), title: p.title, version: p.version?.number ?? nextVersion, storage, webui: p._links?.webui ?? '' };
}

export async function deletePage(pageId: string): Promise<void> {
  const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}`, { method: 'DELETE' });
  if (res.status === 404) return;
  await check<void>(res, 'Deleting the policy page');
}

// ---------- Jira ----------

export interface ProjectInfo { id: string; key: string; name: string }
export interface IssueInfo { id: string; key: string; summary: string; text: string }

export async function listProjects(): Promise<ProjectInfo[]> {
  const res = await api.asUser().requestJira(route`/rest/api/3/project/search?maxResults=100&action=create`, { headers: json });
  const data = await check<{ values: any[] }>(res, 'Listing Jira projects');
  // Jira Product Discovery projects hold ideas, not release issues, so they are left out.
  return data.values
    .filter((p) => p.projectTypeKey !== 'product_discovery')
    .map((p) => ({ id: String(p.id), key: p.key, name: p.name }));
}

async function pickIssueType(projectId: string): Promise<string> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectId}/issuetypes`, { headers: json });
  const data = await check<any>(res, 'Reading issue types');
  const types: any[] = data.issueTypes ?? data.values ?? [];
  const usable = types.filter((t) => !t.subtask);
  const preferred = usable.find((t) => /^task$/i.test(t.name)) ?? usable.find((t) => /story|bug/i.test(t.name)) ?? usable[0];
  if (!preferred) throw new ApiError('This project has no issue type ContextLab can use.', 400);
  return String(preferred.id);
}

const para = (text: string, link?: { href: string; label: string }) => ({
  type: 'paragraph',
  content: link
    ? [{ type: 'text', text }, { type: 'text', text: link.label, marks: [{ type: 'link', attrs: { href: link.href } }] }]
    : [{ type: 'text', text }],
});

export function factsToAdf(intro: string, lines: string[], policyLink?: { href: string; label: string }) {
  return {
    type: 'doc',
    version: 1,
    content: [
      para(intro),
      ...lines.map((l) => para(l)),
      ...(policyLink ? [para('Release policy: ', policyLink)] : []),
      para('Created by ContextLab as synthetic lab data. Safe to delete.'),
    ],
  };
}

export async function createIssue(projectId: string, summary: string, adf: unknown): Promise<{ id: string; key: string }> {
  const issuetype = await pickIssueType(projectId);
  const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ fields: { project: { id: projectId }, summary, issuetype: { id: issuetype }, description: adf, labels: ['contextlab-lab'] } }),
  });
  const i = await check<any>(res, 'Creating the release issue');
  return { id: String(i.id), key: i.key };
}

export function adfToText(node: any): string {
  if (!node) return '';
  if (node.type === 'text') return node.text ?? '';
  const inner = (node.content ?? []).map(adfToText).join('');
  return ['paragraph', 'heading', 'listItem'].includes(node.type) ? inner + '\n' : inner;
}

export async function getIssue(key: string): Promise<IssueInfo> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary,description`, { headers: json });
  const i = await check<any>(res, 'Reading the release issue');
  return { id: String(i.id), key: i.key, summary: i.fields?.summary ?? '', text: adfToText(i.fields?.description).trim() };
}

export async function deleteIssue(key: string): Promise<void> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}`, { method: 'DELETE' });
  if (res.status === 404) return;
  await check<void>(res, 'Deleting the release issue');
}
