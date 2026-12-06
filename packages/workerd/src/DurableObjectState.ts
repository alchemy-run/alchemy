import type * as cf from "@cloudflare/workers-types";
import {
  fromDurableObjectState as fromWorkerdDurableObjectState,
  type NativeDurableObjectState,
  type WorkerdDurableObjectState,
} from "alchemy/Workers/Workerd/DurableObjectState";
import {
  getLoopbackEntrypoint,
  makeEntrypointExports,
  type EntrypointExports,
} from "alchemy/Workers/Workerd/Entrypoints";
import * as Context from "effect/Context";

export {
  type DurableObjectAbortOptions,
  type NativeDurableObjectState,
} from "alchemy/Workers/Workerd/DurableObjectState";
export * from "alchemy/Workers/Workerd/DurableObjectStorage";

/**
 * The state of the Durable Object instance being run: its storage, its
 * alarm, its WebSockets and its id. Resolve it in a class's outer Effect
 * and use its methods in the inner one.
 */
export class DurableObjectState extends Context.Service<
  DurableObjectState,
  WorkerdDurableObjectState & {
    /**
     * The entrypoints of the Worker hosting this Durable Object (workerd's
     * `ctx.exports`): `yield* ctx.exports.default({ props })` is a stub to
     * the host Worker's own handlers that delivers `props` as the target's
     * `ctx.props`.
     */
    readonly exports: EntrypointExports;
  }
>()("Workerd.DurableObjectState") {}

/** Wrap a native `DurableObjectState` in the Effect view. */
export const fromDurableObjectState = (
  native: NativeDurableObjectState,
): DurableObjectState["Service"] => {
  const state = native as unknown as cf.DurableObjectState;
  return {
    ...fromWorkerdDurableObjectState(native),
    exports: makeEntrypointExports((name, options) =>
      getLoopbackEntrypoint(state.exports, name, options),
    ),
  };
};
