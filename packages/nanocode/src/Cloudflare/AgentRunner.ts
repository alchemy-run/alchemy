import { env } from "cloudflare:workers";
import { Contracts } from "nanocode-ts";
import { type App, Forward, Gateway, Split } from "nanocode-ts/cloudflare";
import type { Service } from "nanocode-ts/cloudflare/sandbox";
import { active } from "../internal/authority.ts";
import { blobs, type BlobEnv } from "../internal/blobs.ts";
import { denyNetwork } from "../internal/denyNetwork.ts";
import { authorize, bedrockEndpoint } from "../internal/endpoints.ts";
import { guardEvents } from "../internal/guardEvents.ts";
import { authenticate, hostTool, mcpServers, onTurnComplete } from "../internal/runnerServices.ts";
import type { AgentSettings } from "./Agent.ts";

type Env = App.Env &
  BlobEnv &
  Record<`MCP_${number}`, App.PrivateBinding> & {
    TOKEN?: string;
    AUTH?: App.PrivateBinding;
    principal?: App.Principal;
    TURN_EVENTS?: App.PrivateBinding;
    SETTINGS: string;
    API_KEY?: string;
    AI?: Parameters<typeof Gateway.create>[0];
    GATEWAY_TOKEN?: string;
    EGRESS?: App.PrivateBinding;
    TOOLS?: App.PrivateBinding;
    SANDBOX?: Service;
  };
const settings: AgentSettings = JSON.parse((env as Env).SETTINGS);
const children = typeof settings.subagents === "object" ? settings.subagents : undefined;

function egress(bindings: Env): App.PrivateBinding {
  if (bindings.EGRESS) return bindings.EGRESS;
  if (settings.gateway && bindings.AI)
    return Gateway.create(bindings.AI, { id: settings.gateway, token: bindings.GATEWAY_TOKEN });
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

type Runner = ReturnType<typeof Split.create<Env>>;
const runner: Runner = Split.create<Env>({
  hands: "attached",
  authenticate: (request, bindings) => bindings.principal ?? authenticate(request, bindings),
  egress,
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
    if (provider !== settings.provider || model !== settings.model)
      throw new Error("Model unavailable on this runner");
    return { max_tokens: settings.maxTokens ?? (settings.region ? 8192 : undefined) };
  },
});

export const SessionRunner: Runner["SessionRunner"] = runner.SessionRunner;
export default {
  async fetch(request: Request, bindings: Env, ctx: Parameters<Runner["fetch"]>[2]) {
    if (request.method !== "DELETE" || !settings.deleteSessions) {
      try {
        if (
          bindings.AUTH &&
          (request.headers.has("upgrade") ||
            request.headers.get("accept")?.includes("text/event-stream"))
        ) {
          const principal = await authenticate(request, bindings);
          if (!principal) return new Response(null, { status: 401 });
          const response = await runner.fetch(request, { ...bindings, principal }, ctx);
          return guardEvents(response, principal, bindings.AUTH);
        }
        return await runner.fetch(request, bindings, ctx);
      } catch (error) {
        // RPC reads throw on deletion while the object fetch routes return 410.
        if (error instanceof Error && error.name === "Lease.DeletedError")
          return Response.json({ error: "session deleted" }, { status: 410 });
        throw error;
      }
    }
    const principal = await authenticate(request, bindings);
    if (!principal || principal.read_only) return new Response(null, { status: 401 });
    const match = /^\/sessions\/([^/]+)$/.exec(new URL(request.url).pathname);
    if (!match) return new Response(null, { status: 404 });
    let name: string;
    try {
      name = decodeURIComponent(match[1]!);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (!name || name.includes("\0")) return new Response(null, { status: 400 });
    const deleted = await runner.deleteSession(bindings, { account: principal.account, name });
    return new Response(null, { status: deleted ? 204 : 503 });
  },
};
