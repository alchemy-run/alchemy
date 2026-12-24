import type { App } from "nanocode-ts/cloudflare";

/**
 * Carries the generation of the session a request is meant for. A session that
 * reuses the key of a deleted one has another, see `generationOf`.
 */
export const generationHeader = "alchemy-session-generation";

/** What no session has as its generation: a request held to it reaches none. */
export const noGeneration = "none";

/** `target` with some of its methods replaced. A stub's own methods can't be bound: they are remote. */
const replacing = <T extends object>(target: T, methods: Record<string, unknown>): T =>
  new Proxy(target, {
    get(_, name) {
      if (typeof name === "string" && Object.hasOwn(methods, name)) return methods[name];
      const of = target as Record<PropertyKey, any>;
      const value = of[name];
      return typeof value === "function" ? (...args: unknown[]) => of[name](...args) : value;
    },
  });

/** What the SDK calls on a session's object to admit or cancel a turn. AgentSession checks each. */
const checked = ["begin", "enqueueSteer", "cancelTurn"] as const;

/**
 * The session objects as the SDK's runner reaches them for one request, which
 * `session` answers only while it has this generation. Its subagents have objects
 * of their own, and are left as they are.
 */
export function heldTo(sessions: App.Env["SESSIONS"], session: string, generation: string) {
  return replacing(sessions, {
    get(id: DurableObjectId, options?: DurableObjectNamespaceGetDurableObjectOptions) {
      const stub = sessions.get(id, options);
      if (id.name === undefined || JSON.parse(id.name)[1] !== session) return stub;
      const calls = stub as unknown as Record<string, (request: object) => unknown>;
      return replacing(stub, {
        ...Object.fromEntries(
          checked.map((name) => [
            name,
            (request: object) => calls[name]!({ ...request, generation }),
          ]),
        ),
        fetch(input: RequestInfo | URL, init?: RequestInit) {
          const request = new Request(input, init);
          request.headers.set(generationHeader, generation);
          return stub.fetch(request);
        },
      });
    },
  });
}
