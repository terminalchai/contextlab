// Rovo actions used by the ContextLab Release Checker agent.
import { deps } from '../backend/deps';
import * as svc from '../backend/service';

const fail = (e: any) => (e instanceof svc.UserError ? e.message : `ContextLab could not complete this: ${e?.message ?? e}`);

export async function getTestContext(payload: any) {
  try {
    return await svc.agentGetContext(deps, String(payload?.runId ?? ''));
  } catch (e) {
    return fail(e);
  }
}

export async function submitTestResponse(payload: any) {
  try {
    return await svc.agentSubmit(deps, {
      runId: String(payload?.runId ?? ''),
      verdict: String(payload?.verdict ?? ''),
      explanation: String(payload?.explanation ?? ''),
    });
  } catch (e) {
    return fail(e);
  }
}
