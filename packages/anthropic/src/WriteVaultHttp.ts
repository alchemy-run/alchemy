import type * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropic } from "./AnthropicBindings.ts";
import { makeVaultCredentialsClient } from "./internal/VaultClient.ts";
import type { Vault } from "./Vault.ts";
import { WriteVault } from "./WriteVault.ts";

/**
 * HTTP implementation of {@link WriteVault}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const credentials = yield* Anthropic.WriteVault(Team);
 *   // ...
 * }).pipe(Effect.provide(Anthropic.WriteVaultHttp))
 * ```
 *
 * @layer
 * @product Vault
 * @provides Anthropic.WriteVault
 */
export const WriteVaultHttp = Layer.succeed(
  WriteVault,
  Effect.fn("Anthropic.WriteVault")(function* (vault: Vault) {
    const auth = yield* bindAnthropic;
    const vaultId = yield* (vault.vaultId as Output.Output<string, never>).asEffect();
    return makeVaultCredentialsClient(auth, vaultId);
  }),
);
