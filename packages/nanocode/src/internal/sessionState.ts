import type { ThreadStateStore } from "@alchemy.run/ai/ThreadState";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { sameValue } from "alchemy/Util/equal";
import * as Effect from "effect/Effect";
import type { Contracts } from "nanocode-ts";
import type { App } from "nanocode-ts/cloudflare";
import type { AgentSession } from "../Cloudflare/SessionObjects.ts";

export type Operation =
  | { op: "get"; name: string }
  | { op: "put"; name: string; value: string }
  | { op: "swap"; name: string; expected?: string; value: string }
  | { op: "select"; model: string }
  | { op: "model" };

/** The session's model, and whether a first turn already bound its settings. */
export interface Selected {
  model: string;
  bound: boolean;
  /** The first turn named no model. Nanocode refuses a later turn that names one. */
  implicit?: boolean;
}

export type Result = string | boolean | Selected | undefined;

/** A result, and the {@link generationOf} of the session it is from. */
export interface Answer {
  result: Result;
  generation?: string;
}

/** The model the SDK runs when a session's first turn named none, as the runner is deployed. */
export const implicitModel = (provider: Contracts.ModelProvider, model: string) =>
  // `defaultModel` in the pinned SDK. Agent deploys CLAUDE_MODEL, which the others read.
  provider === "codex" ? "gpt-6.1-sol" : provider === "antigravity" ? "gemini-4-neon" : model;

export interface SessionStart {
  actor: Record<string, unknown>;
  model: string;
  check?: boolean;
}

/** Whether a session started earlier has everything its process acts as now. */
export const hasActor = (
  actor: Record<string, unknown> | undefined,
  keys: readonly string[],
): actor is Record<string, unknown> => !!actor && keys.every((key) => Object.hasOwn(actor, key));

/** What a start finds: the session as this actor, as another, or older than what it must act as now. */
export type Started = "Started" | "Other" | "Outdated";

export const startedAs = (
  current: Record<string, unknown>,
  actor: Record<string, unknown>,
): Started =>
  !hasActor(current, Object.keys(actor))
    ? "Outdated"
    : sameValue(current, actor)
      ? "Started"
      : "Other";

export function sessionObject(namespace: App.Env["SESSIONS"], account: string, name: string) {
  // Same object identity as App.sessionObject in nanocode-ts.
  const sessions = namespace as DurableObjectNamespace<AgentSession>;
  return sessions.getByName(JSON.stringify([account, name]));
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
  if (input.op === "select") return "model" in input && typeof input.model === "string";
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
