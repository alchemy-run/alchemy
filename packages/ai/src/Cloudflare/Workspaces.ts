/**
 * `AI.WorkspaceStore` in a Durable Object's SQLite.
 *
 * @module
 */
import { makeWorkspaceStore } from "@alchemy.run/cloudflare/Containers/ContainerWorkspace";
import { DurableObjectState } from "@alchemy.run/cloudflare/Workers/DurableObjectState";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { WorkspaceStore, type WorkspaceStorage } from "../Workspace.ts";

/**
 * Keep `AI.Workspace`'s files in the SQLite of the Durable Object that
 * provides it, in tables named after each sandbox's key. A file is kept in
 * 1 MiB rows, and the object's storage holds 10 GB.
 *
 * Provide it where the harness is built: in a Durable Object of your own,
 * or to `AICloudflare.DurableObjectSessions`, which builds each session in
 * one.
 *
 * **Example:** A workspace for sandboxes on another platform
 * ```typescript
 * export const Sandbox = AI.Workspace("/workspace").pipe(
 *   Layer.provide(AIModal.Sandboxes(Base)),
 *   Layer.provide(AICloudflare.DurableObjectWorkspaces),
 * );
 * ```
 *
 * @layer
 * @provides AI.WorkspaceStore
 * @peer @alchemy.run/cloudflare
 */
export const DurableObjectWorkspaces: Layer.Layer<WorkspaceStore> = Layer.effect(
  WorkspaceStore,
  Effect.gen(function* () {
    // At plan time, and on the Worker, there is no object: nothing opens a store there.
    const built = yield* Effect.serviceOption(DurableObjectState);
    const opened = new Map<string, WorkspaceStorage>();
    return {
      open: Effect.fnUntraced(function* (key: string) {
        const known = opened.get(key);
        if (known !== undefined) return known;
        const state = Option.getOrUndefined(built);
        if (state === undefined) {
          return yield* Effect.die(
            new Error(
              "AICloudflare.DurableObjectWorkspaces keeps files in a Durable Object: provide it where the harness is built in one.",
            ),
          );
        }
        const name = (value: string) => `alchemy:workspace:${key}:${value}`;
        const storage: WorkspaceStorage = {
          files: makeWorkspaceStore(state.storage.sql.raw, `ai_${key}`),
          get: (value) => state.storage.get<string>(name(value)),
          set: (value, to) =>
            to === undefined
              ? Effect.asVoid(state.storage.delete(name(value)))
              : state.storage.put(name(value), to),
        };
        opened.set(key, storage);
        return storage;
      }),
    };
  }),
);
