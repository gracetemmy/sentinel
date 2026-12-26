import { NextResponse, type NextRequest } from "next/server";
import {
  actionSpends,
  anchorAgent,
  completeExecution,
  createAgent,
  FirewallError,
  failExecution,
  fundAgent,
  markChainStatus,
  markVaultRevoked,
  returnToApprovalQueue,
  rotateKey,
  setAgentStatus,
  updatePolicy,
  verifyAuditChain,
  type ActionType,
  type AgentSource,
  type Policy,
} from "@/lib/engine";
import {
  checkPasscode,
  DEMO_APPROVAL_PASSCODE,
  getSessionUser,
  issueApiKey,
  mutate,
  newApiKey,
  readState,
  resetWorkspace,
  setPasscode,
  sha256,
  storeApiKey,
} from "@/server/auth";
import { ctxFor, decideAsOwner, handleError, jsonError, submitThroughFirewall, sweepExpired } from "@/server/service";
import { agentExecute, chainConfig, provisionAgentSigner, verifyApprovalGrant, verifyStatusChange, verifyVaultCreation } from "@/server/sui";

/** Dashboard API: session-authenticated. External agents use /api/v1 with an API key instead. */

/** A transaction that fails on-chain verification is the caller's error (400), not the server's. */
async function onChainCheck<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    throw new FirewallError(e instanceof Error ? e.message : "On-chain verification failed.", [], 400);
  }
}

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return jsonError("Not signed in.", 401);
  const read = await readState(user.workspaceId);
  const state = await sweepExpired(user.workspaceId, read.state);
  return NextResponse.json({
    state,
    rev: read.rev,
    auditChain: verifyAuditChain(state.audit, sha256),
    me: {
      id: user.id,
      name: user.name,
      email: user.provider === "demo" ? null : user.email,
      picture: user.picture,
      provider: user.provider,
      hasPasscode: user.hasPasscode,
      demoPasscode: user.provider === "demo" ? DEMO_APPROVAL_PASSCODE : null,
    },
    chain: chainConfig(),
  });
}

type Body = Record<string, unknown> & { op?: string };

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return jsonError("Not signed in.", 401);
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return jsonError("Invalid JSON body.");
  }
  const ws = user.workspaceId;
  const actor = user.name;

  try {
    switch (body.op) {
      case "createAgent": {
        const source: AgentSource = body.source === "external" ? "external" : "dashboard";
        const key = source === "external" ? newApiKey() : null;
        const { state, result } = await mutate(ws, (s) => {
          const r = createAgent(
            s,
            { name: str(body.name, 80), description: str(body.description, 240), source, policy: body.policy as Policy },
            ctxFor(actor),
            key ?? undefined,
          );
          return { state: r.state, result: r.agent };
        });
        if (key) await storeApiKey(ws, result.id, key.key);
        return NextResponse.json({ state, agentId: result.id, apiKey: key?.key ?? null });
      }

      case "updatePolicy": {
        const { state } = await mutate(ws, (s) => ({ state: updatePolicy(s, str(body.agentId), body.policy as Policy, ctxFor(actor)), result: null }));
        return NextResponse.json({ state });
      }

      case "setStatus": {
        const status = body.status === "suspended" ? "suspended" : body.status === "revoked" ? "revoked" : "active";
        const { state } = await mutate(ws, (s) => ({ state: setAgentStatus(s, str(body.agentId), status, ctxFor(actor)), result: null }));
        return NextResponse.json({ state });
      }

      case "rotateKey": {
        const agentId = str(body.agentId);
        const current = (await readState(ws)).state.agents.find((a) => a.id === agentId);
        if (current?.source !== "external") throw new FirewallError("Only external agents use API keys.");
        const key = await issueApiKey(ws, agentId, true);
        const { state } = await mutate(ws, (s) => ({ state: rotateKey(s, agentId, key, ctxFor(actor)), result: null }));
        return NextResponse.json({ state, apiKey: key.key });
      }

      case "submit": {
        const { state, record } = await submitThroughFirewall(
          ws,
          {
            agentId: str(body.agentId),
            type: str(body.type) as ActionType,
            supplierId: body.supplierId ? str(body.supplierId) : undefined,
            amount: typeof body.amount === "number" ? body.amount : undefined,
            description: str(body.description),
            idempotencyKey: body.idempotencyKey ? str(body.idempotencyKey, 128) : undefined,
          },
          "console",
          actor,
        );
        return NextResponse.json({ state, actionId: record.request.id });
      }

      case "decide": {
        const out = await decideAsOwner(user, str(body.actionId), body.decision === "rejected" ? "rejected" : "approved", {
          passcode: str(body.passcode, 64),
          note: str(body.note, 300),
          payloadHash: body.payloadHash ? str(body.payloadHash, 64) : undefined,
        });
        if ("error" in out) return out.error;
        return NextResponse.json({ state: out.state, status: out.record.status, signature: out.signature });
      }

      case "confirmOnChainApproval": {
        // The approver's wallet created an ActionApproval for this request. SENTINEL verifies it
        // on-chain, then the agent's managed signer executes the payment and consumes the approval.
        const actionId = str(body.actionId);
        const digest = str(body.digest, 100);
        const { state: current } = await readState(ws);
        const record = current.actions.find((a) => a.request.id === actionId);
        const agent = current.agents.find((a) => a.id === record?.request.agentId);
        const supplier = current.suppliers.find((s) => s.id === record?.request.supplierId);
        if (!record || record.status !== "executing" || !agent?.chain || !supplier || !actionSpends(record.request.type))
          throw new FirewallError("This action is not waiting for an on-chain approval.", [], 409);
        const payment = { requestRef: actionId, supplier: supplier.suiAddress, amountSui: record.request.amount ?? 0 };
        const grant = await onChainCheck(verifyApprovalGrant(agent.chain, digest, { ...payment, payloadHash: record.request.payloadHash }));
        try {
          const paid = await agentExecute(ws, agent.id, agent.chain, { ...payment, approvalId: grant.approvalId });
          const { state } = await mutate(ws, (s) => {
            const r = completeExecution(
              s,
              actionId,
              { network: agent.chain!.network, digest: paid, signer: "agent", approvalDigest: digest, approvedBy: grant.approver },
              ctxFor("managed signer"),
            );
            return { state: r.state, result: null };
          });
          return NextResponse.json({ state, status: "executed" });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          const { state } = await mutate(ws, (s) => ({ state: failExecution(s, actionId, msg, ctxFor("managed signer")), result: null }));
          return NextResponse.json({ state, status: "failed", error: msg });
        }
      }

      case "provisionSigner": {
        const agentId = str(body.agentId);
        const agent = (await readState(ws)).state.agents.find((a) => a.id === agentId);
        if (!agent) throw new FirewallError("Agent not found.", [], 404);
        if (agent.status === "revoked") throw new FirewallError("This agent is revoked.", [], 409, "AGENT_REVOKED");
        if (!chainConfig().enabled) throw new FirewallError("Sui is not configured on this server.", [], 409);
        return NextResponse.json({ address: await provisionAgentSigner(ws, agentId) });
      }

      case "fund": {
        const pass = await checkPasscode(user.id, str(body.passcode, 64));
        if (!pass.ok) return jsonError(pass.error, pass.status, { code: "passcode" });
        const amount = typeof body.amount === "number" ? body.amount : NaN;
        const { state } = await mutate(ws, (s) => ({ state: fundAgent(s, str(body.agentId), amount, ctxFor(actor)), result: null }));
        return NextResponse.json({ state });
      }

      case "confirmChainStatus": {
        const agentId = str(body.agentId);
        const digest = str(body.digest, 100);
        const status = body.status === "revoked" ? "revoked" : body.status === "paused" ? "paused" : "active";
        const agent = (await readState(ws)).state.agents.find((a) => a.id === agentId);
        if (!agent?.chain) throw new FirewallError("This agent has no Sui vault.", [], 409);
        await onChainCheck(verifyStatusChange(agent.chain, digest, status));
        const { state } = await mutate(ws, (s) => ({
          state: status === "revoked" ? markVaultRevoked(s, agentId, digest, ctxFor(actor)) : markChainStatus(s, agentId, status, digest, ctxFor(actor)),
          result: null,
        }));
        return NextResponse.json({ state });
      }

      case "cancelSignature": {
        const { state } = await mutate(ws, (s) => ({ state: returnToApprovalQueue(s, str(body.actionId), ctxFor(actor)), result: null }));
        return NextResponse.json({ state });
      }

      case "anchor": {
        const agentId = str(body.agentId);
        const { state: current } = await readState(ws);
        const agent = current.agents.find((a) => a.id === agentId);
        if (!agent) throw new FirewallError("Agent not found.", [], 404);
        const chain = await onChainCheck(verifyVaultCreation(str(body.digest, 100), agent, ws));
        const { state } = await mutate(ws, (s) => ({ state: anchorAgent(s, agentId, chain, ctxFor(actor)), result: null }));
        return NextResponse.json({ state });
      }

      case "setPasscode": {
        const err = await setPasscode(user.id, body.current ? str(body.current, 64) : undefined, str(body.next, 64));
        if (err) return jsonError(err, 400, { code: "passcode" });
        return NextResponse.json({ ok: true });
      }

      case "reset": {
        await resetWorkspace(user);
        return NextResponse.json({ state: (await readState(ws)).state });
      }

      default:
        return jsonError("Unknown operation.");
    }
  } catch (e) {
    return handleError(e);
  }
}
