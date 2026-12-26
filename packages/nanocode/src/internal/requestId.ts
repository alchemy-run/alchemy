import { HarnessError } from "@alchemy.run/ai/Harness";
import * as Effect from "effect/Effect";

export const unusableRequestId = (id: string) =>
  new HarnessError({ message: `Nanocode can't use ${JSON.stringify(id)} as a request ID` });

/** Nanocode runs no turn with a blank ID, so refuse one before the message leaves a session behind. */
export const refuseBlankId = (id: string | undefined) =>
  id === undefined || id.trim() ? Effect.void : Effect.fail(unusableRequestId(id));
