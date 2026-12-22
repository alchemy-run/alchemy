import { Contracts, Remote } from "nanocode-ts";
import type { App } from "nanocode-ts/cloudflare";
import type { AgentSession } from "../Cloudflare/SessionObjects.ts";
import { RecoveryError } from "../Errors.ts";
import { active, post } from "./authority.ts";
import { turnMetric } from "./telemetry.ts";

type Services = {
  TOKEN?: string;
  AUTH?: App.PrivateBinding;
  TOOLS?: App.PrivateBinding;
  TOOL_STATE?: string;
  TURN_EVENTS?: App.PrivateBinding;
};

export async function authenticate(request: Request, env: Services): Promise<App.Principal | null> {
  const token = Remote.bearerToken(request);
  if (!token) return null;
  if (!env.AUTH) return token === env.TOKEN ? { account: "owner" } : null;
  const response = await post(
    env.AUTH,
    "authenticate",
    {
      token,
      method: request.method,
      path: new URL(request.url).pathname,
    },
    request.signal,
  );
  if (response.status !== 200) return null;
  const principal: App.Principal = await response.json();
  if (
    typeof principal?.account !== "string" ||
    !principal.account.trim() ||
    principal.account.includes("\0")
  )
    return null;
  if (principal.read_only !== undefined && typeof principal.read_only !== "boolean") return null;
  const expires = principal.expires_at;
  if (expires != null && (!Number.isSafeInteger(expires) || expires <= Date.now())) return null;
  if (principal.read_only) {
    const path = new URL(request.url).pathname;
    if (
      request.method !== "GET" ||
      request.headers.has("upgrade") ||
      !/^\/sessions\/[^/]+\/(turns\/[^/]+|events|files(?:\/.*)?|metrics|subagents(?:\/\d+(?:\/events)?)?|alchemy|hands|blobs\/[^/]+)$/.test(
        path,
      )
    )
      return null;
  }
  if (!(await active(principal.account, principal.grant, env))) return null;
  return principal;
}

export async function hostTool(
  action: "call" | "recover",
  call: App.HostToolCall | Omit<App.HostToolCall, "input">,
  env: Services,
  signal: AbortSignal,
) {
  if (!env.TOOLS) throw new Error("Missing tools binding");
  const response = await post(
    env.TOOLS,
    action,
    env.TOOL_STATE ? { ...call, stateBinding: env.TOOL_STATE } : call,
    signal,
  );
  if (action === "recover" && response.status === 202) return Contracts.running;
  if (action === "recover" && response.status === 204) return undefined;
  if (action === "recover" && !response.ok)
    throw new RecoveryError({ message: "Receipt lookup failed", cause: response.status });
  if (response.status === 422) throw new Error(await response.text());
  if (!response.ok) throw new Error(`Tool Worker answered ${response.status}`);
  return response.json();
}

export async function onTurnComplete(event: App.TurnComplete, env: Services) {
  if (!env.TURN_EVENTS) return;
  const { account, session_id, request_id, status } = event;
  await post(env.TURN_EVENTS, "turn", {
    account,
    session_id,
    request_id,
    status,
    metric: turnMetric(event.report),
  }).catch(() => undefined);
}

export function mcpServers(names: string[]) {
  const servers = names.map((name, i) => ({ name, url: `https://mcp-${i}.internal/mcp` }));
  return {
    // The SDK keys cached tool listings by server URL and headers. The URL holds
    // a binding's position, which a deploy can give to another server, so these
    // headers keep one listing for each server and account.
    servers: (authority: App.SessionAuthority) =>
      servers.map((server) => ({
        ...server,
        headers: {
          "x-nanocode-account": encodeURIComponent(authority.account_id),
          "x-nanocode-server": encodeURIComponent(server.name),
        },
      })),
    // One Durable Object per listing key. Session objects are named by a JSON
    // array, so these names never address a session.
    store: (env: App.Env): Contracts.McpStore => {
      const object = (key: string) =>
        (env.SESSIONS as DurableObjectNamespace<AgentSession>).getByName(key);
      return {
        get: (key) => object(key).alchemyMcpGet(),
        put: (key, value, ttlMs) => object(key).alchemyMcpPut(value, ttlMs),
      };
    },
    fetch(authority: App.SessionAuthority, env: Record<`MCP_${number}`, App.PrivateBinding>) {
      const send = async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, { ...init, redirect: "manual" });
        const i = servers.findIndex((server) => server.url === request.url);
        const binding = env[`MCP_${i}`];
        if (i < 0 || !binding) return new Response(null, { status: 403 });
        request.headers.set("x-nanocode-authority", encodeURIComponent(JSON.stringify(authority)));
        return binding.fetch(request);
      };
      return Object.assign(send, { preconnect() {} });
    },
  };
}
