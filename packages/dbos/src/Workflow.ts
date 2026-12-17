import { DBOS } from "@dbos-inc/dbos-sdk";
import * as Effect from "effect/Effect";

/** Generate a UUID once and reuse it when DBOS replays the workflow. */
export const randomUUID = Effect.tryPromise(() => DBOS.randomUUID());
/** Preserve the previous branch when replaying an execution that predates this change. */
export const patch = (name: string) => Effect.tryPromise(() => DBOS.patch(name));
/** Replace patch with this marker once no execution can replay the previous branch. */
export const deprecatePatch = (name: string) => Effect.tryPromise(() => DBOS.deprecatePatch(name));
