import type { ThreadStateStore } from "@alchemy.run/ai/ThreadState";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type { App } from "nanocode-ts/cloudflare";

export type Operation =
  | { op: "get"; name: string }
  | { op: "put"; name: string; value: string }
  | { op: "swap"; name: string; expected?: string; value: string }
  | { op: "select" | "change"; model: string }
  | { op: "model" };

type Result = string | boolean | undefined;
export type Execute = (operation: Operation) => Promise<Result>;

export function sessionObject(namespace: App.Env["SESSIONS"], account: string, name: string) {
  // Same object identity as App.sessionObject in nanocode-ts.
  return namespace.get(
    namespace.idFromName(JSON.stringify([account, name])),
  ) as unknown as import("../Cloudflare/SessionObjects.ts").AgentSession;
}

export function sessionState(
  namespace: App.Env["SESSIONS"],
  account: string,
  name: string,
): Execute {
  const stub = sessionObject(namespace, account, name);
  return (operation) => stub.alchemyState(operation);
}

export const stateStore = (
  execute: (operation: Operation) => Effect.Effect<Result, never, RuntimeContext>,
): ThreadStateStore["Service"] => ({
  get: (name) =>
    Effect.map(execute({ op: "get", name }), (value) =>
      typeof value === "string" ? value : undefined,
    ),
  put: (name, value) => Effect.asVoid(execute({ op: "put", name, value })),
  swap: (name, expected, value) =>
    Effect.map(execute({ op: "swap", name, expected, value }), (result) => result === true),
});

export function validOperation(input: unknown): input is Operation {
  if (typeof input !== "object" || input === null || !("op" in input)) return false;
  if (input.op === "model") return true;
  if (input.op === "select" || input.op === "change")
    return "model" in input && typeof input.model === "string";
  if (!("name" in input) || typeof input.name !== "string" || input.name.length > 256) return false;
  if (input.op === "get") return true;
  if (!("value" in input) || typeof input.value !== "string") return false;
  try {
    JSON.parse(input.value);
  } catch {
    return false;
  }
  return (
    input.op === "put" ||
    (input.op === "swap" && (!("expected" in input) || typeof input.expected === "string"))
  );
}
