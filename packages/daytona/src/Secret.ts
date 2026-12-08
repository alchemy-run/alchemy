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
import { rejectV0State } from "./internal/V0State.ts";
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
  /** Secret name (unique identifier in Daytona). */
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
   * SHA-256 of the value last written. Daytona never returns a secret's
   * value, so this tracks whether `value` needs to be written again.
   */
  valueHash: string;
}

export type Secret = Resource<
  "Daytona.Secret",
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
 * A Daytona project secret, attached to sandboxes by name. The sandbox's
 * environment variable holds a placeholder; Daytona's egress proxy swaps in
 * the real value only in HTTPS request headers (such as `Authorization` or
 * `X-Api-Key`) sent to `allowedDomains`, so code inside the sandbox can't
 * read or exfiltrate it. Bodies, query strings and plain HTTP are never
 * substituted.
 *
 * :::caution
 * The name is the environment variable the secret appears as, and Daytona
 * doesn't yet put a secret under a variable of another name: give the secret
 * an environment-variable `name` and attach it as `{ NAME: secret }`.
 * Changing `name` replaces the secret; `value`, `allowedDomains` and
 * `description` update in place.
 * :::
 *
 * ### Creating a Secret
 * **Example:** An npm token scoped to the npm registry
 * ```typescript
 * export const NpmToken = Daytona.Secret("NpmToken", {
 *   name: "NPM_TOKEN",
 *   value: Config.Redacted("NPM_TOKEN"),
 *   allowedDomains: ["registry.npmjs.org"],
 *   description: "Read-only npm registry token",
 * });
 * ```
 *
 * ### Scoping Egress
 * `allowedDomains` is required. It takes hostnames, `*.` wildcards, or
 * `["*"]` for any verified host, and it belongs to the secret, not to each
 * sandbox that uses it.
 *
 * **Example:** A key usable on every subdomain of one API
 * ```typescript
 * export const Stripe = Daytona.Secret("Stripe", {
 *   name: "STRIPE_API_KEY",
 *   value: Config.Redacted("STRIPE_API_KEY"),
 *   allowedDomains: ["*.stripe.com"],
 * });
 * ```
 *
 * ### Attaching to a Sandbox
 * **Example:** Expose the secret under its environment variable
 * ```typescript
 * import { Base } from "./images.ts";
 * import { NpmToken } from "./secrets.ts";
 *
 * export const DevBox = Daytona.Sandbox("DevBox", {
 *   image: Base,
 *   secrets: { NPM_TOKEN: NpmToken },
 * });
 * ```
 *
 * **Example:** Attach it to sandboxes a Worker creates
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: the binding's key carries `read:secrets` to attach project secrets
 *     const sandboxes = yield* Daytona.CreateSandbox(Base);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const sandbox = yield* sandboxes.create({ secrets: { NPM_TOKEN: "NPM_TOKEN" } });
 *         const out = yield* sandbox.exec("npm whoami");
 *         return yield* HttpServerResponse.json(out);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Daytona.CreateSandboxHttp)),
 * ) {}
 * ```
 *
 * ### Rotating a Value
 * Change `value` (or the config it reads) and deploy. Running Linux
 * sandboxes get the new value without a restart; others get it when they
 * next start.
 *
 * **Example:** Read the value from the environment, rotated by redeploying
 * ```typescript
 * export const OpenAI = Daytona.Secret("OpenAI", {
 *   name: "OPENAI_API_KEY",
 *   value: Config.Redacted("OPENAI_API_KEY"),
 *   allowedDomains: ["api.openai.com"],
 * });
 * ```
 *
 * ### Secrets Created at Runtime
 * Per-user or per-tenant secrets belong to a host, not the stack: create
 * them with the {@link CreateSecret} binding.
 *
 * **Example:** Store a tenant's token from a host
 * ```typescript
 * // init
 * const secrets = yield* Daytona.CreateSecret({ prefix: "TENANT_" });
 * // runtime
 * const id = "acme";
 * const token = Redacted.make("ghp_...");
 * yield* secrets.set({ name: `TENANT_${id}_GH`, value: token, allowedDomains: ["api.github.com"] });
 * ```
 *
 * ### Adoption and Deletion
 * Daytona never returns a secret's value, so a secret someone deleted and
 * recreated under the same name fails the deploy with
 * `SecretReplacedOutOfBand` instead of being overwritten. Deleting the
 * resource leaves a same-name secret created after ours alone.
 *
 * ### Looking up an Existing Secret
 * **Example:** Reference a secret managed outside this stack
 * ```typescript
 * import { Base } from "./images.ts";
 *
 * const apiKey = Daytona.Secret.lookup({ name: "OPENAI_KEY" });
 * export const Agent = Daytona.Sandbox("Agent", { image: Base, secrets: { OPENAI_KEY: apiKey } });
 * ```
 *
 * @resource
 * @product Secret
 */
export const Secret = Resource<Secret>("Daytona.Secret");

/** A same-name secret replaced ours out of band; refuse to overwrite it. */
export class SecretReplacedOutOfBand extends Data.TaggedError("Daytona.SecretReplacedOutOfBand")<{
  readonly secretName: string;
}> {
  override get message() {
    return `Daytona secret ${this.secretName} was deleted and recreated outside this stack; delete that secret, or remove this resource from the stack's state and redeploy with --adopt`;
  }
}

export const SecretProvider = () =>
  Provider.effect(
    Secret,
    Effect.succeed({
      stables: ["name", "createdAt"],
      list: Effect.fn(function* () {
        // `GET /secrets` is retired (410 Gone); search lists the same secrets.
        const all = yield* secrets.searchSecrets.items({}).pipe(Stream.runCollect);
        return Array.from(all).map((s) => toSecretAttributes(s, ""));
      }),
      diff: Effect.fn(function* ({ id, news, output }) {
        yield* rejectV0State("Daytona.Secret", output, "allowedDomains");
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
        yield* rejectV0State("Daytona.Secret", output, "allowedDomains");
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
        yield* rejectV0State("Daytona.Secret", output, "allowedDomains");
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
        yield* rejectV0State("Daytona.Secret", output, "allowedDomains");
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
