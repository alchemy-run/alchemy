import type { ConfigError } from "@distilled.cloud/core/errors";
import {
  applySandboxScope,
  checkSandboxScope,
  Credentials,
} from "@distilled.cloud/daytona/v2/Credentials";
import * as toolbox from "@distilled.cloud/daytona/v2/Toolbox";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Redacted from "effect/Redacted";

/**
 * Scope toolbox operations (processes, sessions, files, git, computer use, …)
 * to one Daytona v2 sandbox through its `toolbox_proxy_url`.
 *
 * The toolbox wants a sandbox access token: an API key happens to work on it
 * directly, but a JWT session's exchanged platform token does not. Without an
 * explicit `sandboxToken`, mint one from the outer credentials with
 * `withSandboxToken` (cached and refreshed per scope, falling back to the outer
 * token where the deployment doesn't serve the mint), as Daytona's own SDK does.
 * Build the scope once per sandbox and reuse it, so calls share the minted token.
 */
export const inSandbox = (
  sandboxId: string,
  toolboxProxyUrl?: string | null,
  sandboxToken?: Redacted.Redacted<string>,
): (<A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E | ConfigError, R | Credentials | HttpClient.HttpClient>) => {
  if (sandboxToken === undefined) {
    const tokenLayer = toolbox.withSandboxToken({
      sandboxId,
      ...(toolboxProxyUrl ? { toolboxProxyUrl } : {}),
    });
    return (effect) => Effect.provide(effect, tokenLayer);
  }
  return (effect) =>
    Effect.gen(function* () {
      const base = yield* Credentials;
      const checked = yield* checkSandboxScope({
        sandboxId,
        ...(toolboxProxyUrl ? { toolboxProxyUrl } : {}),
        sandboxToken,
      });
      return yield* Effect.provideService(
        effect,
        Credentials,
        Effect.map(base, (config) => applySandboxScope(config, checked)),
      );
    });
};
