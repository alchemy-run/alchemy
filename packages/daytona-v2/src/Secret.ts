import * as secrets from "@distilled.cloud/daytona-v2/secrets";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { isOwnedName, resolveName } from "./internal/Names.ts";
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
  readonly name: string;
}> {
  override get message() {
    return `Daytona v2 secret ${this.name} was deleted and recreated outside this stack; delete that secret, or remove this resource from the stack's state and redeploy with --adopt`;
  }
}

export const hashSecretValue = (value: string | Redacted.Redacted<string>) =>
  sha256(Redacted.isRedacted(value) ? Redacted.value(value) : value);

export const toSecretAttributes = (s: secrets.Secret, valueHash: string): SecretAttributes => ({
  name: s.name,
  allowedDomains: s.allowed_domains,
  description: s.description ?? undefined,
  createdAt: s.created_at,
  updatedAt: s.updated_at,
  valueHash,
});

export const getSecretByName = (name: string) =>
  secrets.getSecret({ name }).pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const normalizeDomains = (domains: ReadonlyArray<string>) =>
  [...new Set(domains.map((d) => d.trim().toLowerCase().replace(/\.$/, "")))].sort();

export const ensureSecret = Effect.fn(function* (input: {
  readonly name: string;
  readonly value: string | Redacted.Redacted<string>;
  readonly allowedDomains: string[];
  readonly description?: string | undefined;
  readonly existing?: secrets.Secret | undefined;
  readonly knownHash?: string | undefined;
  /**
   * When `true` (no prior state, or the secret was observed missing), issue
   * `PUT` with `If-None-Match: *` directly and let `SecretAlreadyExists` /
   * `PreconditionFailed` propagate so a racing foreign secret is never
   * overwritten without `--adopt`.
   */
  readonly createOnly?: boolean | undefined;
}) {
  const valueHash = yield* hashSecretValue(input.value);
  if (input.createOnly) {
    const created = yield* secrets.setSecret({
      name: input.name,
      ifNoneMatch: "*",
      value: input.value,
      allowed_domains: input.allowedDomains,
      description: input.description,
    });
    return toSecretAttributes(created, valueHash);
  }
  const existing = input.existing ?? (yield* getSecretByName(input.name));
  if (existing === undefined) {
    const created = yield* secrets
      .setSecret({
        name: input.name,
        ifNoneMatch: "*",
        value: input.value,
        allowed_domains: input.allowedDomains,
        description: input.description,
      })
      .pipe(Effect.catchTag(["SecretAlreadyExists", "PreconditionFailed"], () => Effect.undefined));
    if (created !== undefined) return toSecretAttributes(created, valueHash);
  }
  const current = existing ?? (yield* getSecretByName(input.name));
  if (current === undefined) {
    // Re-create if a concurrent delete removed it between observe and sync,
    // still guarding against racing into a foreign secret with `If-None-Match: *`.
    const recreated = yield* secrets.setSecret({
      name: input.name,
      ifNoneMatch: "*",
      value: input.value,
      allowed_domains: input.allowedDomains,
      description: input.description,
    });
    return toSecretAttributes(recreated, valueHash);
  }
  const domainsChanged = !deepEqual(
    normalizeDomains(input.allowedDomains),
    normalizeDomains(current.allowed_domains),
  );
  const desiredDescription = input.description ?? null;
  const currentDescription = current.description ?? null;
  const descriptionChanged = desiredDescription !== currentDescription;
  const valueChanged = input.knownHash !== valueHash;
  if (!domainsChanged && !descriptionChanged && !valueChanged) {
    return toSecretAttributes(current, valueHash);
  }
  // Daytona v2 requires `value` whenever `allowed_domains` widens beyond the
  // stored scope.
  const updated = yield* secrets.updateSecret({
    name: current.name,
    // Always send the value: a metadata-only patch would otherwise record a new
    // `updated_at` against a value someone may have just rotated.
    value: input.value,
    allowed_domains: domainsChanged ? input.allowedDomains : undefined,
    description: descriptionChanged ? desiredDescription : undefined,
  });
  return toSecretAttributes(updated, valueHash);
});

export const SecretProvider = () =>
  Provider.effect(
    Secret,
    Effect.succeed({
      stables: ["name", "createdAt"],
      list: Effect.fn(function* () {
        const all = yield* secrets.listSecrets.items({}).pipe(
          Stream.catchTag("Gone", () => secrets.searchSecrets.items({})),
          Stream.runCollect,
        );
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
        // Secrets are write-only and have no server-side ownership tags; on a
        // greenfield create (`output === undefined`, vs `--adopt` where `output`
        // is populated from `read`), enforce atomic `If-None-Match: *` so a
        // racing foreign secret can never be overwritten.
        if (output === undefined) {
          return yield* ensureSecret({
            name,
            value: news.value,
            allowedDomains: news.allowedDomains,
            description: news.description,
            createOnly: true,
          });
        }
        const existing = yield* getSecretByName(name);
        if (
          existing !== undefined &&
          existing.created_at !== output.createdAt &&
          !(yield* isOwnedName(id, name, false, undefined, "env"))
        ) {
          return yield* new SecretReplacedOutOfBand({ name });
        }
        return yield* ensureSecret({
          name,
          value: news.value,
          allowedDomains: news.allowedDomains,
          description: news.description,
          // Observed missing: create-only, so a secret someone creates in the
          // meantime fails the deploy instead of being overwritten.
          createOnly: existing === undefined,
          existing,
          // Trust the saved hash only while the secret is unchanged since we wrote it.
          knownHash:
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
