import { env, WorkerEntrypoint } from "cloudflare:workers";
import { Contracts } from "nanocode-ts";
import { type App, Forward, Gateway } from "nanocode-ts/cloudflare";
import type { Service } from "nanocode-ts/cloudflare/sandbox";
import { active, post } from "../internal/authority.ts";
import { blobs, type BlobEnv } from "../internal/blobs.ts";
import { denyNetwork } from "../internal/denyNetwork.ts";
import { declaredBackend, httpsOnly, outbound } from "../internal/endpoints.ts";
import { over } from "../internal/feed.ts";
import { generationHeader, heldTo, noGeneration } from "../internal/generation.ts";
import { guardEvents } from "../internal/guardEvents.ts";
import * as Split from "../internal/runner.ts";
import { authenticate, hostTool, mcpServers, onTurnComplete } from "../internal/runnerServices.ts";
import {
  hasActor,
  implicitModel,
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
    /** The generation of the session a request that writes is meant for. */
    generation?: string;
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

function sessionName(request: Request) {
  const match = /^\/sessions\/([^/]+)(?:\/|$)/.exec(new URL(request.url).pathname);
  if (!match) return;
  try {
    const name = decodeURIComponent(match[1]!);
    if (!name.includes("\0")) return name;
  } catch {
    return;
  }
}

function processSession(request: Request) {
  const name = sessionName(request);
  return name?.startsWith(settings.process!.name + "/") ? name : undefined;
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
    if (!settings.models.includes(model) || !hasActor(actor, keys))
      return new Response(null, { status: 400 });
    const stub = sessionObject(this.env.SESSIONS, principal.account, name);
    const selected = Object.fromEntries(keys.map((k) => [k, actor[k]]));
    if (check) {
      const generation = await stub.alchemyActing(selected);
      return generation === undefined
        ? new Response(null, { status: 403 })
        : Response.json({ generation });
    }
    const started = await stub.alchemyStart(selected, model);
    if (started === "Outdated") return outdated();
    return new Response(null, { status: started === "Started" ? 204 : 403 });
  }
}

const gone = () => Response.json({ error: "session deleted" }, { status: 410 });

/** Whether a call failed because `alchemyResetDeleted` discarded the object. */
const wasReset = (error: unknown) =>
  error instanceof Error && error.message.includes("Nanocode session deleted");

/** A session from before its process acted as all it does now. */
const outdated = () =>
  new Response(
    "This session was started without all it acts as now. Delete it and start it again.",
    {
      status: 409,
    },
  );

/** Refuses a session its process can't use: one never started, or one that is outdated. */
async function refuseUnstarted(bindings: Env, principal: App.Principal, name: string) {
  if (!settings.process) return;
  if (!name.startsWith(settings.process.name + "/")) return new Response(null, { status: 412 });
  if (!settings.process.actorKeys.length) return;
  const stub = sessionObject(bindings.SESSIONS, principal.account, name);
  if (hasActor(await stub.alchemyActor(), settings.process.actorKeys)) return;
  return (await stub.alchemyExists()) ? outdated() : new Response(null, { status: 412 });
}

type Runner = ReturnType<typeof Split.create<Env>>;
interface Catalog extends Pick<AgentSettings, "instructions" | "tools"> {
  limits?: Record<string, { maxTokens: number; contextWindow: number }>;
  /** What a session with these instructions acts as. */
  actorKeys?: readonly string[];
}
// The id of the session last opened here, by account and name, oldest first.
const opened = new Map<string, string>();
const maxOpened = 1000;
const openedKey = (account: string, name: string) => account + "\0" + name;

/**
 * The SDK answers turns, side questions and subagent reads from the session this isolate holds in memory, and a
 * delete clears only the isolate that served it. Drop a held session that is not
 * the object's any more, so a read never answers from a deleted one.
 */
async function dropDeleted(runner: Runner, bindings: Env, account: string, name: string) {
  const key = openedKey(account, name);
  const id = opened.get(key);
  if (id === undefined) return;
  if ((await sessionObject(bindings.SESSIONS, account, name).alchemySessionId()) === id) return;
  if (opened.get(key) !== id) return;
  await forget(runner, account, name);
}

/** Stop tracking a session, and drop it if it is held. */
async function forget(runner: Runner, account: string, name: string) {
  opened.delete(openedKey(account, name));
  await runner.evictSession({ account, name });
}

async function track(runner: Runner, account: string, name: string, id: string) {
  const key = openedKey(account, name);
  opened.delete(key);
  opened.set(key, id);
  // The SDK holds a few sessions, so the oldest entry's is normally gone already.
  if (opened.size > maxOpened) {
    const [oldest] = opened.keys();
    const [oldAccount, oldName] = oldest!.split("\0") as [string, string];
    await forget(runner, oldAccount, oldName);
  }
}

function createRunner({ instructions, tools, limits, actorKeys = [] }: Catalog): Runner {
  // A deploy updates the tool Worker first, so for a moment a runner can have the
  // next revision's instructions. A session then needs what both revisions act as.
  const required = [...(settings.process?.actorKeys ?? []), ...actorKeys];
  const runner = Split.create<Env>({
    hands: "attached",
    async authenticate(request, bindings) {
      const principal = await authenticate(request, bindings);
      const name = sessionName(request);
      // A session this isolate holds takes a turn without asking its object first. A deleted
      // one has no actor either, so this comes before the refusal of one never started.
      if (
        principal &&
        name !== undefined &&
        bindings.generation !== undefined &&
        (await sessionObject(bindings.SESSIONS, principal.account, name).alchemyReplaced(
          bindings.generation,
        ))
      )
        throw Object.assign(new Error("session deleted"), { name: "Lease.DeletedError" });
      if (
        principal &&
        settings.process &&
        (await refuseUnstarted(bindings, principal, processSession(request) ?? ""))
      )
        return null;
      if (principal && bindings.stream) bindings.stream.principal = principal;
      if (principal && name !== undefined)
        await dropDeleted(runner, bindings, principal.account, name);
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
    // Called for each session the runner opens, before it holds it.
    async limits({ authority, provider, model }, bindings) {
      const { account_id, session_name, session_id } = authority;
      // An alarm resumes a turn without `authenticate`, perhaps one from before a deploy.
      if (required.length) {
        const actor =
          session_name === undefined
            ? undefined
            : await sessionObject(bindings.SESSIONS, account_id, session_name).alchemyActor(
                session_id,
              );
        if (!hasActor(actor, required))
          throw new Error("This session was started without all it acts as now");
      }
      if (settings.deleteSessions && session_name !== undefined)
        await track(runner, account_id, session_name, session_id);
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
  return runner;
}

// Cache only a completed runner. Cloudflare promises tied to an in-flight
// service binding request cannot be shared with another request.
let cached: { runner: Runner; limits: Catalog["limits"] } | undefined;
const load = (config: Catalog) => ({ runner: createRunner(config), limits: config.limits });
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
  async cancel(...args: Parameters<Entry["cancel"]>) {
    return (await this.#entry()).cancel(...args);
  }
  /** The entry for a read, see {@link dropDeleted}. */
  async #reader({ account, name }: Parameters<Entry["events"]>[0]) {
    const { runner } = await runnerFor(this.env);
    await dropDeleted(runner, this.env, account, name);
    return this.#entry();
  }
  async events(...args: Parameters<Entry["events"]>) {
    return (await this.#entry()).events(...args);
  }
  async evict(...args: Parameters<Entry["evict"]>) {
    return (await this.#entry()).evict(...args);
  }
  async files(...args: Parameters<Entry["files"]>) {
    return (await this.#entry()).files(...args);
  }
  async readTurn(...args: Parameters<Entry["readTurn"]>) {
    return (await this.#entry()).readTurn(...args);
  }
  async resume(...args: Parameters<Entry["resume"]>) {
    return (await this.#entry()).resume(...args);
  }
  async sideQuestion(...args: Parameters<Entry["sideQuestion"]>) {
    return (await this.#reader(args[0])).sideQuestion(...args);
  }
  async subagents(...args: Parameters<Entry["subagents"]>) {
    return (await this.#reader(args[0])).subagents(...args);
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

async function route(request: Request, bindings: Env, ctx: Parameters<Runner["fetch"]>[2]) {
  const { runner, limits } = await runnerFor(bindings);
  const path = new URL(request.url).pathname;
  const state =
    (request.method === "POST" || request.method === "GET") &&
    /^\/sessions\/[^/]+\/alchemy$/.test(path);
  const readModel = state && request.method === "GET";
  const generation = request.headers.get(generationHeader) ?? undefined;
  if (!state && (request.method !== "DELETE" || !settings.deleteSessions)) {
    const session = sessionName(request);
    const held = session !== undefined && generation !== undefined;
    if (!bindings.AUTH && !held) return await runner.fetch(request, bindings, ctx);
    // The SDK validates hand tokens in the session without calling authenticate.
    const stream: NonNullable<Env["stream"]> = {};
    const response = await runner.fetch(
      request,
      {
        ...bindings,
        stream,
        ...(held ? { generation, SESSIONS: heldTo(bindings.SESSIONS, session, generation) } : {}),
      },
      ctx,
    );
    const { principal } = stream;
    if (!principal) return response;
    // Generations never come back: one that is still there now is the one that was read.
    if (held && request.method === "GET") {
      const stub = sessionObject(bindings.SESSIONS, principal.account, session);
      if (await stub.alchemyReplaced(generation)) {
        await response.body?.cancel();
        return gone();
      }
    }
    return bindings.AUTH ? guardEvents(response, principal, bindings.AUTH) : response;
  }
  const principal = await authenticate(request, bindings);
  if (!principal || (principal.read_only && !readModel)) return new Response(null, { status: 401 });
  const match = /^\/sessions\/([^/]+)$/.exec(state ? path.slice(0, -"/alchemy".length) : path);
  if (!match) return new Response(null, { status: 404 });
  let name: string;
  try {
    name = decodeURIComponent(match[1]!);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!name || name.includes("\0")) return new Response(null, { status: 400 });
  if (state) {
    const url = new URL(request.url);
    const stub = sessionObject(bindings.SESSIONS, principal.account, name);
    if (generation !== undefined && (await stub.alchemyReplaced(generation))) return gone();
    const refusal = await refuseUnstarted(bindings, principal, name);
    if (refusal) return refusal;
    const implicit = implicitModel(settings.provider, settings.model);
    if (readModel && url.searchParams.has("exists"))
      return Response.json({ exists: await stub.alchemyExists() });
    if (readModel && url.searchParams.has("history")) {
      const take = Number(url.searchParams.get("take") ?? 50);
      const from = url.searchParams.has("after")
        ? Number(url.searchParams.get("after"))
        : undefined;
      if (
        !Number.isSafeInteger(take) ||
        take < 0 ||
        (from !== undefined && (!Number.isSafeInteger(from) || from < 0))
      )
        return new Response(null, { status: 400 });
      const completed = url.searchParams.has("completed");
      const order = url.searchParams.get("order") === "desc" ? "desc" : "asc";
      const head = (await stub.alchemyIndex())?.head;
      if (!head || (generation !== undefined && head.generation !== generation)) return gone();
      url.pathname = path.slice(0, -"alchemy".length) + "events";
      const rows: Contracts.LoggedEvent[] = [];
      for (let after = head.cursor, more = true; more;) {
        url.search = "?after=" + after;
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
        // One that was deleted since has no actor either, so the runner answers 401.
        if (!response.ok) return (await stub.alchemyReplaced(head.generation)) ? gone() : response;
        if (stream.principal?.account !== principal.account)
          return new Response(null, { status: 403 });
        const page: Contracts.LogPage = await response.json();
        more = page.has_more && page.next_cursor < childSequence;
        if (more && page.next_cursor <= after) return new Response(null, { status: 502 });
        after = page.next_cursor;
        rows.push(...page.events.filter(({ seq }) => seq < childSequence));
        const events = rows.splice(0, over(rows));
        if (more && events.length === 0) continue;
        const result = await stub.alchemyIndex({
          head,
          events,
          ...(more
            ? {}
            : {
                running: rows,
                history: { order, take: Math.min(take, 500), after: from },
                completed,
              }),
        });
        if (!result) return gone();
        // Workers' RPC types drop a value that holds `unknown`, as a tool's input does.
        const snapshot = result.snapshot as Snapshot | undefined;
        if (snapshot) {
          const chosen = await stub.alchemyAnswer({ op: "model" }, implicit, head.generation);
          if (!chosen) return gone();
          snapshot.model = typeof chosen.result === "string" ? chosen.result : settings.models[0]!;
          snapshot.generation = head.generation;
          snapshot.contextWindow = limits?.[snapshot.model]?.contextWindow;
          return Response.json(snapshot);
        }
      }
    }
    const action = readModel ? { op: "model" } : await request.json().catch(() => undefined);
    if (!validOperation(action)) return new Response(null, { status: 400 });
    if (action.op === "select" && !settings.models.includes(action.model))
      return new Response(null, { status: 422 });
    const answer = await stub.alchemyAnswer(action, implicit, generation);
    if (!answer) return gone();
    return Response.json(answer);
  }
  if (settings.process && !name.startsWith(settings.process.name + "/"))
    return new Response(null, { status: 403 });
  const deleting = await sessionObject(bindings.SESSIONS, principal.account, name)
    .alchemyDeleting(generation, settings.process?.externalSandbox === true)
    .catch((error: unknown) => {
      // Another delete just finished, and the object it reset took this call with it.
      if (!wasReset(error)) throw error;
      return generation === undefined
        ? { generation: noGeneration, session_id: undefined }
        : undefined;
    });
  if (!deleting) return gone();
  if (deleting.session_id) {
    const removed = await post(bindings.TOOLS!, "remove", {
      account_id: principal.account,
      session_name: name,
      session_id: deleting.session_id,
    });
    if (!removed.ok) return new Response(null, { status: 503 });
  }
  // Another delete may have finished meanwhile, and a new session taken the key. It is kept.
  const deleted = await runner.deleteSession(
    { ...bindings, SESSIONS: heldTo(bindings.SESSIONS, name, deleting.generation) },
    { account: principal.account, name },
  );
  if (deleted && (settings.process || new URL(request.url).searchParams.has("reuse"))) {
    try {
      await sessionObject(bindings.SESSIONS, principal.account, name).alchemyResetDeleted();
    } catch (error) {
      if (!wasReset(error)) throw error;
    }
  }
  return new Response(null, { status: deleted ? 204 : 503 });
}

export default {
  async fetch(...args: Parameters<typeof route>) {
    try {
      return await route(...args);
    } catch (error) {
      // RPC reads throw on deletion while the object fetch routes return 410.
      if (error instanceof Error && error.name === "Lease.DeletedError") return gone();
      throw error;
    }
  },
};
