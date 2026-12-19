import * as scripting from "@distilled.cloud/bunny/scripting";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { Providers } from "../Providers.ts";
import { secretNamed, valueHash } from "./internal.ts";

/** bunny.net stored an edge script secret and then didn't list it. */
export class SecretUnexpectedResponse extends Data.TaggedError("SecretUnexpectedResponse")<{
  readonly message: string;
}> {}

export interface SecretProps {
  /**
   * Id of the Edge Script the secret belongs to.
   *
   * Changing it replaces the secret.
   */
  scriptId: number;
  /**
   * Name the script reads the secret under (`process.env.<name>`).
   *
   * Changing it replaces the secret.
   */
  name: string;
  /** Value of the secret. bunny.net stores it and never returns it. */
  value: Redacted.Redacted<string>;
}

export interface SecretAttributes {
  /** Id of the Edge Script the secret belongs to. */
  scriptId: number;
  /** Numeric id of the secret. */
  secretId: number;
  /** Name of the secret. */
  name: string;
  /**
   * SHA-256 of the value last written. bunny.net never returns a secret, so
   * a changed `value` is detected by comparing this hash.
   */
  valueHash: string;
}

export type Secret = Resource<
  "Bunny.Scripting.Secret",
  SecretProps,
  SecretAttributes,
  never,
  Providers
>;

/**
 * A secret on a bunny.net Edge Script that something else manages: a script
 * created in the dashboard, deployed from GitHub, or owned by another stack.
 * Its identity is the script and the name. The script reads it like a
 * variable.
 *
 * Alchemy never publishes a release of a script it doesn't manage, so a
 * change reaches the running script when bunny.net refreshes it, within
 * about a minute, or at once with the script's next release.
 *
 * bunny.net never returns a secret's value. Alchemy keeps a SHA-256 of the
 * value it last wrote and writes again when the hash of `value` differs, or
 * when the secret is gone. A value changed in the dashboard is not noticed
 * until `value` changes too.
 *
 * For a script this stack declares, put a `Redacted` value in `env` on
 * `Bunny.Scripting.EdgeScript` instead: that script deletes every secret
 * its `env` doesn't list, including one declared here.
 *
 * :::caution
 * Changing `scriptId` or `name` replaces the secret: the script stops
 * receiving the old name once it is deleted.
 * :::
 * @see https://bunny.net/docs/scripting/secrets
 *
 * ### Setting a secret
 * **Example:** A secret read from the deploy's environment
 * ```typescript
 * const apiKey = yield* Bunny.Scripting.Secret("ApiKey", {
 *   scriptId: 12345,
 *   name: "API_KEY",
 *   value: Config.Redacted("API_KEY"),
 * });
 * ```
 *
 * **Example:** A storage zone's password on a script created in the dashboard
 * ```typescript
 * const legacy = Bunny.Scripting.EdgeScript.lookup({ name: "legacy-api" });
 * const assets = yield* Bunny.Storage.StorageZone("Assets", {});
 *
 * yield* Bunny.Scripting.Secret("AssetsPassword", {
 *   scriptId: legacy.scriptId,
 *   name: "STORAGE_PASSWORD",
 *   value: assets.password,
 * });
 * ```
 *
 * @resource
 * @product Edge Scripting
 */
export const Secret = Resource<Secret>("Bunny.Scripting.Secret");

export const SecretProvider = () =>
  Provider.effect(
    Secret,
    Effect.gen(function* () {
      const list = yield* scripting.listEdgeScriptSecrets;
      const upsert = yield* scripting.upsertEdgeScriptSecret;
      const del = yield* scripting.deleteEdgeScriptSecret;

      // A missing script has no secrets.
      const observe = (scriptId: number, name: string) =>
        list({ id: scriptId }).pipe(
          Effect.map((response) => secretNamed(response.Secrets, name)),
          Effect.catchTag("EdgeScriptNotFound", () => Effect.undefined),
        );

      const toAttrs = (
        scriptId: number,
        secret: scripting.EdgeScriptSecretModel,
        name: string,
        hash: string,
      ) =>
        secret.Id === undefined
          ? Effect.fail(
              new SecretUnexpectedResponse({
                message: `bunny.net edge script secret "${name}" on script ${scriptId} has no id`,
              }),
            )
          : Effect.succeed({
              scriptId,
              secretId: secret.Id,
              name,
              valueHash: hash,
            } satisfies SecretAttributes);

      return {
        stables: ["scriptId", "name"],

        // Secrets are deleted with their script, which its own list covers.
        list: () => Effect.succeed([]),

        diff: Effect.fn(function* ({ news, output }) {
          if (!isResolved(news) || !output) return undefined;
          if (news.scriptId !== output.scriptId || news.name !== output.name) {
            return { action: "replace" } as const;
          }
          return undefined;
        }),

        // Owned through its script: the identity is (scriptId, name). The
        // value can't be observed, so the hash of the last write is kept.
        read: Effect.fn(function* ({ olds, output }) {
          const scriptId = output?.scriptId ?? olds?.scriptId;
          const name = output?.name ?? olds?.name;
          if (scriptId === undefined || name === undefined) return undefined;
          const secret = yield* observe(scriptId, name);
          return secret
            ? yield* toAttrs(scriptId, secret, name, output?.valueHash ?? "")
            : undefined;
        }),

        reconcile: Effect.fn(function* ({ news, output }) {
          const hash = yield* valueHash(news.value);
          const observed = yield* observe(news.scriptId, news.name);
          // The value can't be read back: write when the secret is missing,
          // or when this value isn't the one last written.
          const written = output?.scriptId === news.scriptId && output.valueHash === hash;
          if (observed && written) return yield* toAttrs(news.scriptId, observed, news.name, hash);

          // The upsert is keyed by name.
          yield* upsert({ id: news.scriptId, Name: news.name, Secret: news.value });
          // Updating an existing secret answers with no body: read it back.
          const stored = yield* observe(news.scriptId, news.name);
          if (!stored) {
            return yield* new SecretUnexpectedResponse({
              message: `bunny.net edge script ${news.scriptId} doesn't list secret "${news.name}" after storing it`,
            });
          }
          return yield* toAttrs(news.scriptId, stored, news.name, hash);
        }),

        delete: Effect.fn(function* ({ output }) {
          yield* del({ id: output.scriptId, secretId: output.secretId }).pipe(
            Effect.catchTag(["EdgeScriptNotFound", "EdgeScriptSecretNotFound"], () => Effect.void),
          );
        }),
      };
    }),
  );
