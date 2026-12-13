import Resolver from '@forge/resolver';
import { deps } from '../backend/deps';
import * as svc from '../backend/service';
import { sampleRun } from '../backend/sample';

const resolver = new Resolver();

type Handler = (payload: any, context: any) => Promise<unknown>;

// Every resolver returns { ok, data } or { ok: false, error } so the page can show a plain message.
const define = (name: string, fn: Handler) =>
  resolver.define(name, async (req) => {
    try {
      return { ok: true, data: await fn(req.payload ?? {}, req.context ?? {}) };
    } catch (e: any) {
      console.error(`${name} failed`, e?.message);
      return { ok: false, error: e instanceof svc.UserError ? e.message : `Something went wrong: ${e?.message ?? e}` };
    }
  });

define('getView', () => svc.getView(deps));
define('getSample', async () => sampleRun());
define('listTargets', () => svc.listTargets(deps));
define('createLab', (p, c) => svc.createLab(deps, { spaceId: p.spaceId, projectId: p.projectId, siteUrl: c.siteUrl ?? p.siteUrl, accountId: c.accountId }));
define('submitAssisted', (p) => svc.submitAssisted(deps, p.text));
define('previewChange', (p) => svc.previewChange(deps, p.change));
define('applyChange', (p) => svc.applyChange(deps, p.change, Number(p.expectedVersion)));
define('restore', () => svc.restore(deps));
define('newTest', () => svc.newTest(deps));
define('removeLab', () => svc.removeLab(deps));

export const handler = resolver.getDefinitions();
