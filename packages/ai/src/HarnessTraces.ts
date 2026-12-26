import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Harness, type EngineSession, type HarnessError, type Reply } from "./Harness.ts";
import type { SessionEntry } from "./Session.ts";

export interface TraceContent {
  readonly kind: "prompt" | "reply" | "tool_arguments" | "tool_result";
  readonly text: string;
  readonly tool?: string;
}

export interface HarnessTraceOptions {
  /** Text stays local unless this callback returns a string. */
  readonly content?: (field: TraceContent) => string | undefined;
}

const message = (role: string, text: string) =>
  JSON.stringify([{ role, parts: [{ type: "text", content: text }] }]);

/**
 * Trace new turns with the current Effect tracer. Provide a telemetry layer
 * on the host to export the spans. Prompt and tool text are opt-in. Tool
 * spans mark observation of a stored result, not its execution duration.
 * Queued turns are observed until the harness layer closes or the session
 * goes idle. No background work survives a host restart.
 *
 * ### Trace a harness
 * **Example:** Use the same exporter as the rest of the Worker
 * ```typescript
 * const live = Pi.HarnessLive.pipe(AI.withTraces());
 * ```
 */
export const withTraces =
  (options: HarnessTraceOptions = {}) =>
  <E, R>(layer: Layer.Layer<Harness, E, R>) =>
    Layer.effect(
      Harness,
      Effect.gen(function* () {
        const harness = yield* Harness;
        const scope = yield* Effect.scope;

        const keep = (kind: TraceContent["kind"], value: unknown, tool?: string) => {
          if (!options.content) return;
          try {
            const text = typeof value === "string" ? value : JSON.stringify(value);
            if (text === undefined) return;
            const kept = options.content({ kind, text, tool });
            if (typeof kept === "string") return kept.slice(0, 65536);
          } catch {
            // A failed redactor must never expose the original field.
          }
        };
        const wrap = (session: EngineSession): EngineSession => {
          const begin = Effect.gen(function* () {
            const page = yield* session.history({ order: "desc", take: 1 });
            // Some stores hide internal entries but still advance the cursor.
            return page.items[0]?.seq ?? page.next ?? 0;
          }).pipe(
            Effect.timeout("2 seconds"),
            Effect.catchCause(() => Effect.succeed(undefined)),
          );

          const observe = (start: number, queued: boolean, prompt: string) =>
            Effect.gen(function* () {
              if (queued) {
                yield* session.events({ after: start }).pipe(
                  Stream.filter(
                    (event) =>
                      event.type === "status" && event.status === "idle" && !event.queued.length,
                  ),
                  Stream.runHead,
                );
              }
              const entries: SessionEntry[] = [];
              let after = start;
              while (true) {
                const page = yield* session.history({ after, take: 100 });
                entries.push(...page.items);
                if (page.next === undefined || page.next <= after) break;
                after = page.next;
              }
              // Each observer owns one user entry. A queue can finish several
              // turns before idle. Never guess which identical prompt ran.
              const matches = entries.filter(
                ({ seq, item }) => seq > start && item.type === "user" && item.text === prompt,
              );
              if (matches.length !== 1) return;
              const first = entries.indexOf(matches[0]!);
              const next = entries.findIndex(({ item }, i) => i > first && item.type === "user");
              const fresh = entries.slice(first + 1, next < 0 ? undefined : next);
              const calls = new Map<string, string | undefined>();
              for (const { item } of fresh) {
                if (item.type === "assistant") {
                  for (const call of item.toolCalls)
                    calls.set(call.id, keep("tool_arguments", call.input, call.name));
                  if (queued && item.text) {
                    const text = keep("reply", item.text);
                    if (text !== undefined)
                      yield* Effect.annotateCurrentSpan(
                        "gen_ai.output.messages",
                        message("assistant", text),
                      );
                  }
                } else if (item.type === "tool") {
                  const args = calls.get(item.callId);
                  const result = keep("tool_result", item.output, item.name);
                  yield* Effect.void.pipe(
                    Effect.withSpan("execute_tool " + item.name, {
                      attributes: {
                        "gen_ai.operation.name": "execute_tool",
                        "gen_ai.tool.name": item.name,
                        "gen_ai.tool.call.id": item.callId,
                        ...(args === undefined ? {} : { "gen_ai.tool.call.arguments": args }),
                        ...(result === undefined ? {} : { "gen_ai.tool.call.result": result }),
                        ...(item.isError ? { "error.type": "tool_error" } : {}),
                      },
                    }),
                  );
                }
              }
            }).pipe(Effect.timeout(queued ? "30 minutes" : "2 seconds"), Effect.ignoreCause);

          const traced = <A extends Reply | void>(
            text: string,
            task: Effect.Effect<A, HarnessError, RuntimeContext>,
            queued: boolean,
          ) =>
            Effect.gen(function* () {
              const cursor = yield* begin;
              const input = keep("prompt", text);
              if (input !== undefined)
                yield* Effect.annotateCurrentSpan("gen_ai.input.messages", message("user", input));
              const exit = yield* Effect.exit(task);
              if (Exit.isFailure(exit))
                yield* Effect.annotateCurrentSpan("error.type", "turn_error");
              else {
                if (exit.value) {
                  const reply = keep("reply", exit.value.text);
                  if (reply !== undefined)
                    yield* Effect.annotateCurrentSpan(
                      "gen_ai.output.messages",
                      message("assistant", reply),
                    );
                }
                if (cursor !== undefined) {
                  if (queued)
                    yield* Effect.forkIn(
                      observe(cursor, true, text).pipe(Effect.withSpan("agent response")),
                      scope,
                    );
                  else yield* observe(cursor, false, text);
                }
              }
              // Keep the harness error out of the span's exception attributes.
              return exit;
            }).pipe(
              Effect.withSpan("invoke_agent " + harness.engine, {
                attributes: {
                  "gen_ai.operation.name": "invoke_agent",
                  "gen_ai.agent.name": harness.engine,
                },
              }),
              Effect.flatten,
            );
          return {
            ...session,
            prompt: (text, opts) => traced(text, session.prompt(text, opts), false),
            send: (text, opts) => traced(text, session.send(text, opts), true),
            steer: (text, opts) => traced(text, session.steer(text, opts), true),
          };
        };
        return {
          ...harness,
          open: Effect.map(harness.open, (engine) => ({
            ...engine,
            session: (name, settings) => wrap(engine.session(name, settings)),
          })),
        };
      }),
    ).pipe(Layer.provide(layer));
