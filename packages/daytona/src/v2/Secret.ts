import * as secrets from "@distilled.cloud/daytona/v2/secrets";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { isOwnedName, resolveName } from "./internal/Names.ts";
import { ensureSecret, getSecretByName, toSecretAttributes } from "./internal/Secrets.ts";
import type { Providers } from "./Providers.ts";

export interface SecretProps {
  /**
   * Project-unique secret name, matching `[A-Za-z_][A-Za-z0-9_]*` (Daytona
   * names secrets like environment variables). If omitted, a unique name is
   * generated from the stack, stage, and logical ID. Changing it replaces the
   * secret.
   */
  name?: string;
  /** The secret value (write-only, max 64 KiB). Updated in place. */
  value: string | Redacted.Redacted<string>;
  /**
   * Required per-secret egress scope: hostnames, `*.` wildcards, or `["*"]`
   * for any verified host. Daytona substitutes the real value only on
   * outbound requests to these domains. Updated in place.
   */
  allowedDomains: string[];
  /** Optional user-facing description. Updated in place. */
  description?: string;
}

export interface SecretAttributes {
  /** Secret name (unique identifier in Daytona v2). */
  name: string;
  /** Allowed outbound hosts the secret value may be sent to. */
  allowedDomains: string[];
  /** Description, if set. */
  description: string | undefined;
  /** When the secret was created. */
  createdAt: string;
  /** When the secret was last updated. */
  updatedAt: string;
  /**
   * SHA-256 of the value last written. Daytona v2 never returns a secret's
   * value, so this tracks whether `value` needs to be written again.
   */
  valueHash: string;
}

export type Secret = Resource<
  "DaytonaV2.Secret",
  SecretProps,
  SecretAttributes,
  never,
  Providers,
  SecretLookup
>;

/** Props for {@link Secret.lookup}: find a secret by name. */
export interface SecretLookup {
  /** Secret name. */
  name: string;
}

/**
 * A Daytona v2 project secret. Attached to sandboxes by name; Daytona's
 * egress proxy injects the real value only on outbound requests to
 * `allowedDomains`, so code inside the sandbox cannot exfiltrate it.
 *
 * ### Creating a Secret
 * **Example:** An npm token scoped to the npm registry
 * ```typescript
 * export const NpmToken = DaytonaV2.Secret("NpmToken", {
 *   value: Config.Redacted("NPM_TOKEN"),
 *   allowedDomains: ["registry.npmjs.org"],
 *   description: "Read-only npm registry token",
 * });
 * ```
 *
 * ### Attaching to a Sandbox
 * **Example:** Expose the secret under an environment variable
 * ```typescript
 * export const DevBox = DaytonaV2.Sandbox("DevBox", {
 *   image: Base,
 *   secrets: { NPM_TOKEN: NpmToken },
 * });
 * ```
 *
 * ### Looking up an Existing Secret
 * **Example:** Reference a secret managed outside this stack
 * ```typescript
 * const apiKey = DaytonaV2.Secret.lookup({ name: "OPENAI_KEY" });
 * ```
 *
 * @resource
 * @product Secret
 */
export const Secret = Resource<Secret>("DaytonaV2.Secret");

/** A same-name secret replaced ours out of band; refuse to overwrite it. */
export class SecretReplacedOutOfBand extends Data.TaggedError("DaytonaV2.SecretReplacedOutOfBand")<{
  readonly secretName: string;
}> {
  override get message() {
    return `Daytona v2 secret ${this.secretName} was deleted and recreated outside this stack; delete that secret, or remove this resource from the stack's state and redeploy with --adopt`;
  }
}

export const SecretProvider = () =>
  Provider.effect(
    Secret,
    Effect.succeed({
      stables: ["name", "createdAt"],
      list: Effect.fn(function* () {
        const all = yield* secrets.listSecrets.items({}).pipe(Stream.runCollect);
        return Array.from(all).map((s) => toSecretAttributes(s, ""));
      }),
      diff: Effect.fn(function* ({ id, news, output }) {
        if (!isResolved(news) || output === undefined) return undefined;
        const name = yield* resolveName(
          id,
          news.name,
          news.name === undefined ? output.name : undefined,
          undefined,
          "env",
        );
        if (name !== output.name) {
          return { action: "replace" } as const;
        }
      }),
      lookup: Effect.fn(function* ({ name }) {
        const found = yield* getSecretByName(name);
        return found === undefined ? undefined : toSecretAttributes(found, "");
      }),
      read: Effect.fn(function* ({ id, olds, output, previous }) {
        const name = yield* resolveName(id, olds?.name, output?.name, undefined, "env");
        const found = yield* getSecretByName(name);
        if (found === undefined) return undefined;
        // Same name but a different `created_at` means someone deleted ours and
        // made a new one; that secret isn't ours.
        const isSameSecret = output !== undefined && found.created_at === output.createdAt;
        // Carry the saved hash only while the secret is unchanged since we wrote
        // it, so drift repair rewrites a value rotated out of band.
        const attrs = toSecretAttributes(
          found,
          isSameSecret && found.updated_at === output.updatedAt ? output.valueHash : "",
        );
        return (yield* isOwnedName(id, found.name, isSameSecret, undefined, "env"))
          ? attrs
          : unownedUnlessPrevious(attrs, previous, "name");
      }),
      reconcile: Effect.fn(function* ({ id, news, output }) {
        const name = yield* resolveName(id, news.name, output?.name, undefined, "env");
        const existing = yield* getSecretByName(name);
        if (
          existing !== undefined &&
          output !== undefined &&
          existing.created_at !== output.createdAt &&
          !(yield* isOwnedName(id, name, false, undefined, "env"))
        ) {
          return yield* new SecretReplacedOutOfBand({ secretName: name });
        }
        return yield* ensureSecret({
          name,
          value: news.value,
          allowedDomains: news.allowedDomains,
          description: news.description,
          // Secrets carry no ownership tags. Write create-only (`If-None-Match: *`)
          // when none was observed, or when we hold no record of one (a greenfield
          // create racing a foreign secret), so it fails instead of overwriting.
          createOnly: existing === undefined || output === undefined,
          existing,
          // Trust the saved hash only while the secret is unchanged since we wrote it.
          knownHash:
            output !== undefined &&
            existing?.name === output.name &&
            existing.created_at === output.createdAt &&
            existing.updated_at === output.updatedAt
              ? output.valueHash
              : undefined,
        });
      }),
      delete: Effect.fn(function* ({ id, output }) {
        // Leave a same-name secret someone created after ours was removed. A
        // generated name is ours either way, as reconcile treats it.
        const found = yield* getSecretByName(output.name);
        if (found === undefined) return;
        if (
          found.created_at !== output.createdAt &&
          !(yield* isOwnedName(id, output.name, false, undefined, "env"))
        ) {
          return;
        }
        yield* secrets
          .deleteSecret({ name: output.name })
          .pipe(Effect.catchTag("NotFound", () => Effect.void));
      }),
    }),
  );
