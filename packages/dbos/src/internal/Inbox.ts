import { DBOS } from "@dbos-inc/dbos-sdk";
import { decodeExit } from "alchemy/WorkflowEncoding";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type { WorkflowEngine } from "effect/workflow";
import type { StepOrder } from "./StepOrder.ts";

// A single recv orders signals, wake-ups and interrupts. Racing a separate
// DBOS.sleep against recv would leave the losing operation in the history.
export const topic = "alchemy/workflow";

export type Message =
  | { readonly type: "signal"; readonly name: string; readonly exit: string }
  | { readonly type: "interrupt" }
  | { readonly type: "resume" }
  | { readonly type: "wake" };

export interface Wait {
  readonly name: string;
  readonly millis?: number;
}

type Instance = WorkflowEngine.WorkflowInstance["Service"];

export const makeInbox = (inOrder: StepOrder) => {
  const exits = new Map<string, Exit.Exit<unknown, unknown>>();
  const clocks = new Map<string, number>();
  const deadlines = new Map<string, number>();
  let resumed = false;
  let reading: Promise<Message | null> | undefined;

  // All concurrent waits share the earliest deadline. A timeout completes
  // the clock that set it, even if a different fiber called recv first.
  const receive = () => {
    let timer: string | undefined;
    let deadline = Infinity;
    for (const [name, at] of deadlines) {
      if (at < deadline) {
        timer = name;
        deadline = at;
      }
    }
    return inOrder(() =>
      DBOS.recv<Message>(
        topic,
        timer === undefined ? { timeoutSeconds: 86_400 } : { deadlineEpochMS: deadline },
      ),
    )
      .then((message) => {
        if (message === null && timer !== undefined) {
          exits.set(timer, Exit.void);
          deadlines.delete(timer);
        }
        return message;
      })
      .finally(() => {
        reading = undefined;
      });
  };

  const accept = Effect.fnUntraced(function* (instance: Instance, message: Message | null) {
    switch (message?.type) {
      case "signal":
        if (!exits.has(message.name)) exits.set(message.name, yield* decodeExit(message.exit));
        break;
      case "interrupt":
        instance.interrupted = true;
        instance.suspended = false;
        return yield* Effect.interrupt;
      case "resume":
        resumed = true;
        break;
    }
  });

  const wait = Effect.fnUntraced(function* (instance: Instance, request?: Wait) {
    if (request?.millis !== undefined && !deadlines.has(request.name)) {
      const deadline = (yield* Effect.promise(() => inOrder(() => DBOS.now()))) + request.millis;
      const earlier = deadline < Math.min(...deadlines.values());
      deadlines.set(request.name, deadline);
      if (reading && earlier) {
        // The old receive may be waiting indefinitely for a different signal.
        yield* Effect.promise(() =>
          inOrder(() => DBOS.send<Message>(instance.executionId, { type: "wake" }, topic)),
        );
      }
    }
    while (true) {
      if (instance.interrupted) return yield* Effect.interrupt;
      if (!request && resumed) {
        resumed = false;
        return Exit.void;
      }
      if (request) {
        const cached = exits.get(request.name);
        if (cached) return cached;
      }
      yield* accept(instance, yield* Effect.promise(() => (reading ??= receive())));
    }
  });

  return {
    exits,
    wait,
    check: (instance: Instance) =>
      Effect.gen(function* () {
        // A sibling already waiting for signals also receives interrupts.
        if (reading) return;
        const message = yield* Effect.promise(() =>
          inOrder(() => DBOS.recv<Message>(topic, { timeoutSeconds: 0 })),
        );
        yield* accept(instance, message);
      }),
    schedule: (name: string, duration: Duration.Duration) =>
      clocks.set(name, Duration.toMillis(duration)),
    request: (name: string): Wait => ({ name, millis: clocks.get(name) }),
  };
};
