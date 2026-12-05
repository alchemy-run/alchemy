// The three services that the dashboard needs: `AlchemyState` reads the stacks, `Gate` says who may
// read them, and `UiState` keeps the UI state.
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { BoxChanges, Personal, StackBoxChanges } from "./internal/UiStateSchema.ts";

/**
 * A failed read of the state. It holds the operation and the HTTP status only: never a token, and
 * never a body, which can hold state.
 */
export class StateStoreError extends Data.TaggedError("StateStoreError")<{
  readonly operation: string;
  /** The HTTP status of the store's answer, or null when there was no usable answer. */
  readonly status: number | null;
}> {}

/**
 * Read access to Alchemy state, in the shape of the read half of Alchemy's `State` service. A value of
 * `get` and `getOutput` holds no secret value, and is `undefined` when the store has none. `getVersion`
 * fails for a version that the implementation cannot read: the dashboard calls it first in each
 * request, before any other read.
 */
export class AlchemyState extends Context.Service<
  AlchemyState,
  {
    readonly getVersion: () => Effect.Effect<number, StateStoreError>;
    readonly listStacks: () => Effect.Effect<ReadonlyArray<string>, StateStoreError>;
    readonly listStages: (stack: string) => Effect.Effect<ReadonlyArray<string>, StateStoreError>;
    readonly list: (request: {
      readonly stack: string;
      readonly stage: string;
    }) => Effect.Effect<ReadonlyArray<string>, StateStoreError>;
    readonly get: (request: {
      readonly stack: string;
      readonly stage: string;
      readonly fqn: string;
    }) => Effect.Effect<unknown, StateStoreError>;
    readonly getOutput: (request: {
      readonly stack: string;
      readonly stage: string;
    }) => Effect.Effect<unknown, StateStoreError>;
  }
>()("@alchemy.run/dashboard/AlchemyState") {}

/** A caller that the gate admits. `person` is a stable id of the signed-in person. */
export type Caller = { readonly person: string };

/**
 * Who may read: `admits` gives the caller that the gate has identified and admits, and `undefined`
 * for any other. Every `/api/*` request goes through it first, and a failure or defect of `admits`
 * refuses the request. `signOut` is the address that ends the caller's session, for a gate that has
 * one.
 */
export class Gate extends Context.Service<
  Gate,
  {
    readonly admits: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<Caller | undefined>;
    readonly signOut?: string | undefined;
  }
>()("@alchemy.run/dashboard/Gate") {}

/** The largest body of a write to the UI state, in KiB. */
export const MAX_WRITE_KIB = 64;

/** A failed read or write of the UI state. It holds no text of its cause. */
export class UiStateError extends Data.TaggedError("UiStateError") {}

/**
 * The UI state that the dashboard keeps on the server. The box changes of the diagrams are one state
 * for every caller, and the parts of `Personal` (stack list, panes, theme) one state for each person.
 */
export class UiState extends Context.Service<
  UiState,
  {
    /** `personal` holds the parts that the person saved. */
    readonly read: (person: string) => Effect.Effect<
      {
        readonly boxes: BoxChanges;
        readonly personal: Personal;
      },
      UiStateError
    >;
    /** Replaces the box changes of `stack`; an empty record removes them. */
    readonly setBoxes: (
      stack: string,
      changes: StackBoxChanges,
    ) => Effect.Effect<void, UiStateError>;
    /** Replaces each part that `parts` holds, and leaves the others as they are. */
    readonly setPersonal: (person: string, parts: Personal) => Effect.Effect<void, UiStateError>;
  }
>()("@alchemy.run/dashboard/UiState") {}
