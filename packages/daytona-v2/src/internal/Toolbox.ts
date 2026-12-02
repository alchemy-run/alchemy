import type { ConfigError } from "@distilled.cloud/core/errors";
import {
  applySandboxScope,
  checkSandboxScope,
  Credentials,
} from "@distilled.cloud/daytona-v2/Credentials";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";

/**
 * Scope toolbox operations (processes, sessions, files, git, computer use, …)
 * to one Daytona v2 sandbox, using the sandbox's `toolbox_proxy_url` and
 * optional `sandboxToken` when present.
 */
export const inSandbox =
  (sandboxId: string, toolboxProxyUrl?: string | null, sandboxToken?: Redacted.Redacted<string>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | ConfigError, R | Credentials> =>
    Effect.gen(function* () {
      const base = yield* Credentials;
      const checked = yield* checkSandboxScope({
        sandboxId,
        ...(toolboxProxyUrl ? { toolboxProxyUrl } : {}),
        ...(sandboxToken !== undefined ? { sandboxToken } : {}),
      });
      return yield* Effect.provideService(
        effect,
        Credentials,
        Effect.map(base, (config) => applySandboxScope(config, checked)),
      );
    });
