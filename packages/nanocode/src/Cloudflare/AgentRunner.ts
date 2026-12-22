import { sameValue } from "alchemy/Util/equal";
import { env, WorkerEntrypoint } from "cloudflare:workers";
import { Contracts } from "nanocode-ts";
import { type App, Forward, Gateway, Split } from "nanocode-ts/cloudflare";
import type { Service } from "nanocode-ts/cloudflare/sandbox";
import { active, post } from "../internal/authority.ts";
import { blobs, type BlobEnv } from "../internal/blobs.ts";
import { denyNetwork } from "../internal/denyNetwork.ts";
import { declaredBackend, httpsOnly, outbound } from "../internal/endpoints.ts";
import { guardEvents } from "../internal/guardEvents.ts";
import { authenticate, hostTool, mcpServers, onTurnComplete } from "../internal/runnerServices.ts";
import {
  sessionObject,
  type SessionStart as StartRequest,
  validOperation,
} from "../internal/sessionState.ts";
import type { Snapshot } from "../internal/splitIndex.ts";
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
    AZURE_OPENAI_SUBDOMAIN?: string;
    AZURE_OPENAI_DEPLOYMENT?: string;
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
      if (request.headers.get("upgrade") === "websocket") return httpsOnly();
      if (request.method !== "POST" || !bindings.API_KEY || !request.body)
        return new Response(null, { status: 403 });
      // Resolved per request: a declared backend with a missing name refuses, and never falls back.
      const backend = declaredBackend(
        {
          type: settings.backend ?? (settings.region ? "bedrock" : "direct"),
          region: settings.region,
        },
        bindings,
      );
      const out = await outbound(wire, backend, bindings.API_KEY, {
        url: new URL(request.url),
        headers: request.headers,
        body: request.body,
      });
      if (!out) return new Response(null, { status: 403 });
      return fetch(out.url, {
        method: "POST",
        headers: out.headers,
        redirect: "manual",
        body: out.body,
        signal: request.signal,
        duplex: "half",
      } as RequestInit);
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
    const { actor, model, check } = (await request.json()) as StartRequest;
    if (!settings.models.includes(model) || !actor || keys.some((k) => !Object.hasOwn(actor, k)))
      return new Response(null, { status: 400 });
    const stub = sessionObject(this.env.SESSIONS, principal.account, name);
    const selected = Object.fromEntries(keys.map((k) => [k, actor[k]]));
    const ok = check
      ? sameValue(await stub.alchemyActor(), selected)
      : await stub.alchemyStart(selected, model);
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
interface Catalog extends Pick<AgentSettings, "instructions" | "tools"> {
  limits?: Record<string, { maxTokens: number; contextWindow: number }>;
}
function createRunner({ instructions, tools, limits }: Catalog): Runner {
  return Split.create<Env>({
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
    instructions,
    subagents: !!settings.subagents,
    durableSubagents: children?.durable,
    maxConcurrentSubagents: children?.concurrency,
    subagentBudgets: children?.budgets,
    active,
    activeCacheMs: 0,
    mcp: settings.mcp?.length ? mcpServers(settings.mcp) : undefined,
    ...settings.runtime,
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
    tools: tools
      ? {
          definitions: tools,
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
        auto_compact_window_tokens:
          settings.autoCompactWindowTokens ?? limits?.[model]?.contextWindow,
        // The SDK needs an explicit limit for a Bedrock model ID, also behind a `bedrockEgress` Worker.
        max_tokens:
          settings.maxTokens ??
          limits?.[model]?.maxTokens ??
          (settings.region || model.includes("anthropic.claude") ? 8192 : undefined),
      };
    },
  });
}

// Cache only a completed runner. Cloudflare promises tied to an in-flight
// service binding request cannot be shared with another request.
let cached: { runner: Runner; reader: Runner; limits: Catalog["limits"] } | undefined;
// The SDK answers a read from the session a runner holds in memory, and a delete
// clears only the isolate that served it. `reader` runs no turns, so it holds no
// session and always reads the session's object.
const load = (config: Catalog) => ({
  runner: createRunner(config),
  reader: createRunner(config),
  limits: config.limits,
});
const reads = (request: Request) =>
  request.method === "GET" || new URL(request.url).pathname.endsWith("/side_question");
// A read of an orphaned turn resumes it. When `SELF` is set, which the SDK only
// tests for here, the session's object resumes it, not this isolate.
const readEnv = (bindings: Env): Env => ({ ...bindings, SELF: {} as Env["SELF"] });
async function runnerFor(bindings: Env) {
  if (cached) return cached;
  if (!settings.process) return (cached = load(settings));
  const response = await bindings.TOOLS!.fetch(new Request("https://tools/declaration"));
  if (!response.ok) throw new Error("Cannot load Nanocode process declaration");
  const config: Catalog = await response.json();
  return (cached ??= load(config));
}

type Entry = InstanceType<Runner["SessionRunner"]>;
export class SessionRunner extends WorkerEntrypoint<Env> {
  async #entry() {
    const { runner } = await runnerFor(this.env);
    return new runner.SessionRunner(this.ctx, this.env);
  }
  async #reader() {
    const { reader } = await runnerFor(this.env);
    return new reader.SessionRunner(this.ctx, readEnv(this.env));
  }
  async cancel(...args: Parameters<Entry["cancel"]>) {
    return (await this.#entry()).cancel(...args);
  }
  async events(...args: Parameters<Entry["events"]>) {
    return (await this.#reader()).events(...args);
  }
  async evict(...args: Parameters<Entry["evict"]>) {
    return (await this.#entry()).evict(...args);
  }
  async files(...args: Parameters<Entry["files"]>) {
    return (await this.#entry()).files(...args);
  }
  async readTurn(...args: Parameters<Entry["readTurn"]>) {
    return (await this.#reader()).readTurn(...args);
  }
  async resume(...args: Parameters<Entry["resume"]>) {
    return (await this.#entry()).resume(...args);
  }
  async sideQuestion(...args: Parameters<Entry["sideQuestion"]>) {
    return (await this.#reader()).sideQuestion(...args);
  }
  async subagents(...args: Parameters<Entry["subagents"]>) {
    return (await (reads(args[1]) ? this.#reader() : this.#entry())).subagents(...args);
  }
  async turn(...args: Parameters<Entry["turn"]>) {
    return (await this.#entry()).turn(...args);
  }
  async warm(...args: Parameters<Entry["warm"]>) {
    return (await this.#entry()).warm(...args);
  }
  async warmCount(...args: Parameters<Entry["warmCount"]>) {
    return (await this.#entry()).warmCount(...args);
  }
}
export default {
  async fetch(request: Request, bindings: Env, ctx: Parameters<Runner["fetch"]>[2]) {
    const { runner, reader, limits } = await runnerFor(bindings);
    const path = new URL(request.url).pathname;
    const state =
      (request.method === "POST" || request.method === "GET") &&
      /^\/sessions\/[^/]+\/alchemy$/.test(path);
    const readModel = state && request.method === "GET";
    if (!state && (request.method !== "DELETE" || !settings.deleteSessions)) {
      const read = reads(request);
      const serving = read ? reader : runner;
      const bound = read ? readEnv(bindings) : bindings;
      try {
        if (!bindings.AUTH) return await serving.fetch(request, bound, ctx);
        // The SDK validates hand tokens in the session without calling authenticate.
        const stream: NonNullable<Env["stream"]> = {};
        const response = await serving.fetch(request, { ...bound, stream }, ctx);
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
      const stub = sessionObject(bindings.SESSIONS, principal.account, name);
      if (readModel && url.searchParams.has("exists"))
        return Response.json({ exists: await stub.alchemyExists() });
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
        const completed = url.searchParams.has("completed");
        const order = url.searchParams.get("order") === "desc" ? "desc" : "asc";
        let { head } = await stub.alchemyIndex();
        url.pathname = path.slice(0, -"alchemy".length) + "events";
        for (;;) {
          url.search = "?after=" + head.cursor;
          const stream: NonNullable<Env["stream"]> = {};
          const response = await reader.fetch(
            new Request(url, {
              headers: {
                authorization: request.headers.get("authorization")!,
                accept: "application/json",
              },
              signal: request.signal,
            }),
            { ...readEnv(bindings), stream },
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
            completed,
          });
          // Workers' RPC types drop a value that holds `unknown`, as a tool's input does.
          const snapshot = result.snapshot as Snapshot | undefined;
          if (snapshot) {
            const chosen = await stub.alchemyState({ op: "model" });
            snapshot.model = typeof chosen === "string" ? chosen : settings.models[0]!;
            snapshot.contextWindow = limits?.[snapshot.model]?.contextWindow;
            return Response.json(snapshot);
          }
          if (result.head.cursor <= head.cursor) return new Response(null, { status: 502 });
          head = result.head;
        }
      }
      const action = readModel ? { op: "model" } : await request.json().catch(() => undefined);
      if (!validOperation(action)) return new Response(null, { status: 400 });
      if (action.op === "select" && !settings.models.includes(action.model))
        return new Response(null, { status: 422 });
      const result = await stub.alchemyState(action);
      return Response.json({ result });
    }
    if (settings.process && !name.startsWith(settings.process.name + "/"))
      return new Response(null, { status: 403 });
    if (settings.process?.externalSandbox) {
      const session_id = await sessionObject(
        bindings.SESSIONS,
        principal.account,
        name,
      ).alchemyDeleting();
      if (session_id) {
        const removed = await post(bindings.TOOLS!, "remove", {
          account_id: principal.account,
          session_name: name,
          session_id,
        });
        if (!removed.ok) return new Response(null, { status: 503 });
      }
    }
    const deleted = await runner.deleteSession(bindings, { account: principal.account, name });
    if (deleted && (settings.process || new URL(request.url).searchParams.has("reuse"))) {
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
