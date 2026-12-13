// Production wiring: real Atlassian APIs and Forge key-value storage.
import { kvs } from '@forge/kvs';
import * as atl from './atlassian';
import type { Deps, LabState } from './service';

const KEY = 'contextlab-state';

const randomId = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = 'CL-';
  for (let i = 0; i < 6; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
};

export const deps: Deps = {
  listSpaces: atl.listSpaces,
  listProjects: atl.listProjects,
  createPage: atl.createPage,
  getPage: atl.getPage,
  updatePage: atl.updatePage,
  deletePage: atl.deletePage,
  createIssue: atl.createIssue,
  getIssue: atl.getIssue,
  deleteIssue: atl.deleteIssue,
  factsToAdf: atl.factsToAdf,
  load: async () => (await kvs.get<LabState>(KEY)) ?? undefined,
  save: async (s) => {
    if (s) await kvs.set(KEY, s);
    else await kvs.delete(KEY);
  },
  newId: randomId,
  now: () => new Date().toISOString(),
};
