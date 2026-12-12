import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { dispatch } from "./scenario.ts";

/** The flow whose executions the bindings read. No form runs it, so it has none. */
export const BindingsFlow = Auth0.Flow("FlowBindingsFlow", {});

/**
 * An execution ID Auth0 refuses before it looks anything up: the
 * `flow-execution-id` format is not documented, and IDs exist only after a
 * form runs the flow.
 */
export const UNKNOWN_EXECUTION = "exec_alchemy";

/**
 * The flow execution bindings on one Action. Executions exist only after a
 * form runs the flow, so `flows` lists the fixture flow's (none), and reads
 * and deletes an execution ID Auth0 refuses.
 */
export default class FlowsAction extends Auth0.Action<FlowsAction>()(
  "FlowBindingsAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const listFlowExecutions = yield* Auth0.ListFlowExecutions(BindingsFlow);
    const getFlowExecution = yield* Auth0.GetFlowExecution(BindingsFlow);
    const deleteFlowExecution = yield* Auth0.DeleteFlowExecution(BindingsFlow);

    return {
      onExecuteCredentialsExchange: dispatch({
        flows: () =>
          Effect.gen(function* () {
            const executions = yield* listFlowExecutions
              .items({ take: 10 })
              .pipe(Stream.runCollect);
            // Each probe reports the tag Auth0 answered with.
            const tagOf = <A, E extends { readonly _tag: string }, R>(
              call: Effect.Effect<A, E, R>,
            ) =>
              call.pipe(
                Effect.as("ok"),
                Effect.catch((error) => Effect.succeed(error._tag)),
              );
            const read = yield* tagOf(getFlowExecution({ execution_id: UNKNOWN_EXECUTION }));
            const deleted = yield* tagOf(deleteFlowExecution({ execution_id: UNKNOWN_EXECUTION }));
            return { listed: Array.from(executions).length, read, deleted };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.ListFlowExecutionsHttp,
        Auth0.GetFlowExecutionHttp,
        Auth0.DeleteFlowExecutionHttp,
      ),
    ),
  ),
) {}
