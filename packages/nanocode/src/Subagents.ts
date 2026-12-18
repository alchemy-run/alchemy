import * as Effect from "effect/Effect";
import type { AgentRuntime, Contracts } from "nanocode-ts";
import type { Client } from "./Client.ts";
import { failure } from "./Runtime.ts";

type Control = NonNullable<Client["subagents"]>;
type RuntimeControl = AgentRuntime.AgentRuntime["subagents"];

function attempt<A>(call: (signal: AbortSignal) => Promise<A>) {
  return Effect.tryPromise({
    try: call,
    catch: failure,
  });
}

/** Control a native session's child agents through its SDK client or open runtime. */
export function subagents(session: Client | AgentRuntime.AgentRuntime) {
  const control: Control | RuntimeControl | undefined = session.subagents;
  const use = <A>(run: (api: Control, signal: AbortSignal) => Promise<A>) =>
    attempt((signal) => {
      if (!control) throw new Error("This transport does not support Nanocode subagents");
      return run(control, signal);
    });
  return {
    agents: use((api, signal) => api.agents({ signal })),
    close: (id: number) => use((api) => api.close(id)),
    interrupt: (id: number) => use((api) => api.interrupt(id)),
    sendUserMessage: (id: number, message: string, priority?: Contracts.MessagePriority) =>
      use((api) => api.sendUserMessage(id, { message, priority })),
    sideQuestion: (id: number, question: string) =>
      use((api, signal) => api.sideQuestion(id, { question, signal })),
    setBudget: (id: number, usd: number | null) =>
      attempt(() => {
        if (!control || !("setBudget" in control))
          throw new Error("Set subagent budgets through an open Nanocode runtime");
        return control.setBudget(id, usd);
      }),
  };
}
