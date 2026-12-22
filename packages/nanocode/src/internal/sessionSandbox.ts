import {
  SandboxError,
  sandboxOf,
  granting,
  type SandboxGrantEnv,
  type Sandboxes,
} from "@alchemy.run/ai/Sandbox";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { messageOf } from "alchemy/Util/error";
import * as Effect from "effect/Effect";

export const sessionSandbox = Effect.fn(function* (
  sandboxes: Sandboxes["Service"] | undefined,
  key: string,
  grants: readonly SandboxGrantEnv[],
  beforeOpen?: Effect.Effect<unknown, string>,
) {
  const context = yield* Effect.context<RuntimeContext>();
  const open = yield* Effect.cached(
    Effect.gen(function* () {
      if (!sandboxes) return yield* Effect.fail("Provide AI.Sandboxes to use this tool");
      if (beforeOpen) yield* beforeOpen;
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- AI.Sandboxes leaves provider errors unknown. Map them to SandboxError below.
      return sandboxOf(yield* sandboxes.open(key));
    }).pipe(
      Effect.provideContext(context),
      Effect.mapError(
        (cause) =>
          new SandboxError({
            operation: "open",
            code: "unknown",
            message: messageOf(cause),
          }),
      ),
    ),
  );
  return granting(
    {
      exec: (cmd, options) => Effect.flatMap(open, (s) => s.exec(cmd, options)),
      readFile: (path) => Effect.flatMap(open, (s) => s.readFile(path)),
      readTextFile: (path) => Effect.flatMap(open, (s) => s.readTextFile(path)),
      writeFile: (path, data) => Effect.flatMap(open, (s) => s.writeFile(path, data)),
    },
    grants,
  );
});
