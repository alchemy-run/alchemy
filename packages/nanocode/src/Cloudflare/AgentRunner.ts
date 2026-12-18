import { env, WorkerEntrypoint } from "cloudflare:workers";
import { Contracts } from "nanocode-ts";
import { type App, Forward, Gateway, Split } from "nanocode-ts/cloudflare";
import type { Service } from "nanocode-ts/cloudflare/sandbox";
import { active } from "../internal/authority.ts";
import { blobs, type BlobEnv } from "../internal/blobs.ts";
import { denyNetwork } from "../internal/denyNetwork.ts";
import { authorize, bedrockEndpoint } from "../internal/endpoints.ts";
import { guardEvents } from "../internal/guardEvents.ts";
import { authenticate, hostTool, mcpServers, onTurnComplete } from "../internal/runnerServices.ts";
import { sessionObject, sessionState, validOperation } from "../internal/sessionState.ts";
import { childSequence } from "../internal/splitLog.ts";
import type { AgentSettings } from "./Agent.ts";

type Env = App.Env &
  BlobEnv &
  Record<`MCP_${number}`, App.PrivateBinding> & {
    TOKEN?: string;
    AUTH?: App.PrivateBinding;
    stream?: { principal?: App.Principal };
    TURN_EVENTS?: App.PrivateBinding;
    SETTINGS: string;
    API_KEY?: string;
    AI?: Parameters<typeof Gateway.create>[0];
    GATEWAY_TOKEN?: string;
    GATEWAY_ID?: string;
    EGRESS?: App.PrivateBinding;
    TOOLS?: App.PrivateBinding;
    SANDBOX?: Service;
  };
const settings: AgentSettings = JSON.parse((env as Env).SETTINGS);
const children = typeof settings.subagents === "object" ? settings.subagents : undefined;

function egress(bindings: Env): App.PrivateBinding {
  if (bindings.EGRESS) return bindings.EGRESS;
  if (bindings.GATEWAY_ID && bindings.AI)
    return Gateway.create(bindings.AI, { id: bindings.GATEWAY_ID, token: bindings.GATEWAY_TOKEN });
  const wire = Contracts.wireProvider(settings.provider, settings.model);
  return Forward.create({
    async fetch(request) {
      const url = new URL(request.url);
      const allowed =
        wire === "claude"
          ? url.origin === "https://api.anthropic.com" && url.pathname === "/v1/messages"
          : wire === "codex"
            ? url.origin === "https://api.openai.com" && url.pathname === "/v1/responses"
            : url.origin === "https://generativelanguage.googleapis.com" &&
              /^\/v1(beta)?\/models\/[^/]+:(streamGenerateContent|generateContent)$/.test(
                url.pathname,
              );
      if (!allowed || request.method !== "POST" || !bindings.API_KEY)
        return new Response(null, { status: 403 });
      const headers = new Headers(request.headers);
      authorize(headers, wire, bindings.API_KEY);
      return fetch(settings.region ? bedrockEndpoint(settings.region) : url, {
        method: "POST",
        headers,
        redirect: "manual",
        body: request.body,
        signal: request.signal,
      });
    },
  });
}

// Only service bindings can reach these named entrypoints.
export class ModelEgress extends WorkerEntrypoint<Env> {
  async fetch(request: Request) {
    if (!settings.guardModels) return new Response(null, { status: 404 });
    return egress(this.env).fetch(request);
  }
}

function processSession(request: Request) {
  const match = /^\/sessions\/([^/]+)(?:\/|$)/.exec(new URL(request.url).pathname);
  if (!match) return;
  try {
    const name = decodeURIComponent(match[1]!);
    if (name.startsWith(settings.process!.name + "/") && !name.includes("\0")) return name;
  } catch {
    return;
  }
}

export class SessionStart extends WorkerEntrypoint<Env> {
  async fetch(request: Request) {
    const keys = settings.process?.actorKeys;
    if (
      !keys?.length ||
      request.method !== "POST" ||
      !/^\/sessions\/[^/]+\/alchemy$/.test(new URL(request.url).pathname)
    )
      return new Response(null, { status: 404 });
    const name = processSession(request);
    const principal = await authenticate(request, this.env);
    if (!name || !principal || principal.read_only) return new Response(null, { status: 403 });
    const { actor, model } = (await request.json()) as {
      actor: Record<string, unknown>;
      model: string;
    };
    if (!settings.models.includes(model) || !actor || keys.some((k) => !Object.hasOwn(actor, k)))
      return new Response(null, { status: 400 });
    const stub = sessionObject(this.env.SESSIONS, principal.account, name);
    const ok = await stub.alchemyStart(Object.fromEntries(keys.map((k) => [k, actor[k]])), model);
    return new Response(null, { status: ok ? 204 : 403 });
  }
}

async function started(bindings: Env, principal: App.Principal, name: string) {
  if (!settings.process) return true;
  if (!name.startsWith(settings.process.name + "/")) return false;
  return (
    !settings.process.actorKeys.length ||
    !!(await sessionObject(bindings.SESSIONS, principal.account, name).alchemyActor())
  );
}

type Runner = ReturnType<typeof Split.create<Env>>;
const runner: Runner = Split.create<Env>({
  hands: "attached",
  async authenticate(request, bindings) {
    const principal = await authenticate(request, bindings);
    if (
      principal &&
      settings.process &&
      !(await started(bindings, principal, processSession(request) ?? ""))
    )
      return null;
    if (principal && bindings.stream) bindings.stream.principal = principal;
    return principal;
  },
  egress: (bindings) => (settings.guardModels ? bindings.TOOLS! : egress(bindings)),
  codeMode: { fetch: denyNetwork },
  instructions: settings.instructions,
  subagents: !!settings.subagents,
  durableSubagents: children?.durable,
  maxConcurrentSubagents: children?.concurrency,
  subagentBudgets: children?.budgets,
  active,
  activeCacheMs: 0,
  mcp: settings.mcp?.length ? mcpServers(settings.mcp) : undefined,
  onTurnComplete: (env as Env).TURN_EVENTS ? onTurnComplete : undefined,
  workspace: settings.workspace
    ? {
        cwd: settings.workspace.cwd,
        maxFileBytes: settings.workspace.maxFileBytes,
        sandbox: (bindings) => bindings.SANDBOX,
        blobs: (authority, bindings) => blobs(authority.account_id, bindings),
        externalThresholdBytes: (env as Env).BLOB_THRESHOLD
          ? Number((env as Env).BLOB_THRESHOLD)
          : undefined,
      }
    : false,
  tools: settings.tools
    ? {
        definitions: settings.tools,
        call: (call, bindings, signal) => hostTool("call", call, bindings, signal),
        recover: settings.recover
          ? (call, bindings, signal) => hostTool("recover", call, bindings, signal)
          : undefined,
      }
    : undefined,
  limits({ provider, model }) {
    if (provider !== settings.provider || !model || !settings.models.includes(model))
      throw new Error("Model unavailable on this runner");
    return {
      auto_compact_window_tokens: settings.autoCompactWindowTokens,
      max_tokens: settings.maxTokens ?? (settings.region ? 8192 : undefined),
    };
  },
});

export const SessionRunner: Runner["SessionRunner"] = runner.SessionRunner;
export default {
  async fetch(request: Request, bindings: Env, ctx: Parameters<Runner["fetch"]>[2]) {
    const path = new URL(request.url).pathname;
    const state =
      (request.method === "POST" || request.method === "GET") &&
      /^\/sessions\/[^/]+\/alchemy$/.test(path);
    const readModel = state && request.method === "GET";
    if (!state && (request.method !== "DELETE" || !settings.deleteSessions)) {
      try {
        if (!bindings.AUTH) return await runner.fetch(request, bindings, ctx);
        // The SDK validates hand tokens in the session without calling authenticate.
        const stream: NonNullable<Env["stream"]> = {};
        const response = await runner.fetch(request, { ...bindings, stream }, ctx);
        return stream.principal ? guardEvents(response, stream.principal, bindings.AUTH) : response;
      } catch (error) {
        // RPC reads throw on deletion while the object fetch routes return 410.
        if (error instanceof Error && error.name === "Lease.DeletedError")
          return Response.json({ error: "session deleted" }, { status: 410 });
        throw error;
      }
    }
    const principal = await authenticate(request, bindings);
    if (!principal || (principal.read_only && !readModel))
      return new Response(null, { status: 401 });
    const match = /^\/sessions\/([^/]+)$/.exec(state ? path.slice(0, -"/alchemy".length) : path);
    if (!match) return new Response(null, { status: 404 });
    let name: string;
    try {
      name = decodeURIComponent(match[1]!);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (!name || name.includes("\0")) return new Response(null, { status: 400 });
    if (state && !(await started(bindings, principal, name)))
      return new Response(null, { status: 412 });
    if (state) {
      const url = new URL(request.url);
      if (readModel && url.searchParams.has("history")) {
        const take = Number(url.searchParams.get("take") ?? 50);
        const after = url.searchParams.has("after")
          ? Number(url.searchParams.get("after"))
          : undefined;
        if (
          !Number.isSafeInteger(take) ||
          take < 0 ||
          (after !== undefined && (!Number.isSafeInteger(after) || after < 0))
        )
          return new Response(null, { status: 400 });
        const order = url.searchParams.get("order") === "desc" ? "desc" : "asc";
        const stub = sessionObject(bindings.SESSIONS, principal.account, name);
        let { head } = await stub.alchemyIndex();
        url.pathname = path.slice(0, -"alchemy".length) + "events";
        for (;;) {
          url.search = "?after=" + head.cursor;
          const stream: NonNullable<Env["stream"]> = {};
          const response = await runner.fetch(
            new Request(url, {
              headers: {
                authorization: request.headers.get("authorization")!,
                accept: "application/json",
              },
              signal: request.signal,
            }),
            { ...bindings, stream },
            ctx,
          );
          if (!response.ok) return response;
          if (stream.principal?.account !== principal.account)
            return new Response(null, { status: 403 });
          const page: Contracts.LogPage = await response.json();
          const more = page.has_more && page.next_cursor < childSequence;
          const result = await stub.alchemyIndex({
            head,
            events: page.events,
            history: more ? undefined : { order, take: Math.min(take, 500), after },
          });
          if (result.snapshot) return Response.json(result.snapshot);
          if (result.head.cursor <= head.cursor) return new Response(null, { status: 502 });
          head = result.head;
        }
      }
      const action = readModel ? { op: "model" } : await request.json().catch(() => undefined);
      if (!validOperation(action)) return new Response(null, { status: 400 });
      if (
        (action.op === "select" || action.op === "change") &&
        !settings.models.includes(action.model)
      )
        return new Response(null, { status: 422 });
      const result = await sessionState(bindings.SESSIONS, principal.account, name)(action);
      return Response.json({ result });
    }
    const deleted = await runner.deleteSession(bindings, { account: principal.account, name });
    if (deleted && settings.process) {
      try {
        await sessionObject(bindings.SESSIONS, principal.account, name).alchemyResetDeleted();
      } catch (error) {
        if (!(error instanceof Error && error.message.includes("Nanocode session deleted")))
          throw error;
      }
    }
    return new Response(null, { status: deleted ? 204 : 503 });
  },
};
