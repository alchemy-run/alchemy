import type { AppSecret } from "@distilled.cloud/fly-io/machines";
import * as machines from "@distilled.cloud/fly-io/machines";
import { OwnedBySomeoneElse, Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { App, listOwnedApps } from "./App.ts";
import { createFlyVolumeName, matchesAlchemyPhysicalName } from "./Metadata.ts";
import type { Providers } from "./Providers.ts";

/**
 * A resource-valued prop: the resource itself, or an Effect that produces
 * it (so `yield* App(...)` and `App(...)` both type-check).
 */
type Ref<T> = T | Effect.Effect<T, never, Providers>;

export interface SecretProps {
  /**
   * Parent Fly App. Changing it replaces the secret.
   */
  app: Ref<App>;
  /**
   * Secret name. Used as the Machine env-var name when set by the user
   * (case-sensitive, stored as-is). If omitted, a unique name is generated
   * from the stack, stage and logical ID (the ownership stamp). Changing
   * it replaces the secret.
   */
  name?: string;
  /**
   * Secret value. Updated in place via `updateSecrets`. Never persisted
   * in attributes.
   */
  value: Redacted.Redacted<string>;
}

export type Secret = Resource<
  "Fly.Secret",
  SecretProps,
  {
    /** Parent Fly App name. */
    appName: string;
    /** Secret name (unique per App). */
    name: string;
    /** Fly digest of the current value. Not the plaintext. */
    digest: string | undefined;
    /** RFC3339 creation timestamp. */
    createdAt: string | undefined;
    /** RFC3339 last-update timestamp. */
    updatedAt: string | undefined;
    /**
     * The App's secrets version after this secret's last write. Pass it as
     * a Machine's `minSecretsVersion` so the Machine is guaranteed to see the
     * value, and restarts with a new one.
     */
    version: number | undefined;
  },
  never,
  Providers,
  SecretLookup
>;

/**
 * Props for {@link Secret.lookup}: find a secret this stack doesn't
 * manage by its App and name.
 */
export interface SecretLookup {
  /** Fly App name the secret belongs to. */
  appName: string;
  /** Secret name (case-sensitive). */
  name: string;
}

const resolveSecretProps = (
  props: SecretProps | Effect.Effect<SecretProps, never, Providers>,
): Effect.Effect<SecretProps, never, Providers> =>
  Effect.gen(function* () {
    const resolved = Effect.isEffect(props) ? yield* props : props;
    if (globalThis.__ALCHEMY_RUNTIME__) return resolved;
    const app = Effect.isEffect(resolved.app)
      ? yield* resolved.app as Effect.Effect<App, never, Providers>
      : resolved.app;
    return { ...resolved, app };
  });

const SecretResource = Resource<Secret>("Fly.Secret");

/**
 * A Fly.Secret is an App vault entry. Fly injects it as an environment
 * variable on every Machine. Use it when the value is shared and
 * managed in one place by Fly.
 *
 * For a secret only this {@link Service} reads from `.env` at deploy
 * time, yield `Config.Redacted` instead. Do not pass `env: { ... }` on
 * a Service.
 *
 * @see https://fly.io/docs/apps/secrets/
 *
 * ### Config.Redacted on a Service
 * Most secrets in a Service come from your `.env`. Yield
 * `Config.Redacted` in init. Alchemy binds the value onto the Machine.
 *
 * **Example:** Bind from .env
 * ```typescript
 * import * as Config from "effect/Config";
 * import * as Redacted from "effect/Redacted";
 *
 * export default class Api extends Fly.Service<Api>()(
 *   "Api",
 *   { app: Site, main: import.meta.url, port: 3000 },
 *   Effect.gen(function* () {
 *     const apiKey = yield* Config.Redacted("API_KEY");
 *
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const token = Redacted.value(apiKey);
 *         return HttpServerResponse.text("ok");
 *       }),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Create a Secret
 * Wrap the value with `Redacted.make` so it is never logged. The
 * plaintext is never stored in attributes. Omit `name` and Alchemy
 * generates an ownership-stamped name.
 *
 * **Example:** Generated name
 * ```typescript
 * const dbUrl = yield* Fly.Secret("DatabaseUrl", {
 *   app: Site,
 *   value: Redacted.make("postgres://…"),
 * });
 * ```
 *
 * :::caution[Changing `app` replaces the Secret]
 * The value is created on the new App. The old name is deleted.
 * :::
 *
 * ### Env-var name
 * `name` is the env-var Machines see. It is stored as-is
 * (case-sensitive).
 *
 * **Example:** Explicit name
 * ```typescript
 * export const ApiToken = Fly.Secret("ApiToken", {
 *   app: Site,
 *   name: "API_TOKEN",
 *   value: Redacted.make("sk_live_…"),
 * });
 * ```
 *
 * :::caution[Changing `name` replaces the Secret]
 * Fly cannot rename a secret. Alchemy creates the new name, then
 * deletes the old one.
 * :::
 *
 * ### Rotate the value
 * Updating `value` is in place via `updateSecrets`.
 *
 * **Example:** New value
 * ```typescript
 * export const ApiToken = Fly.Secret("ApiToken", {
 *   app: Site,
 *   name: "API_TOKEN",
 *   value: Redacted.make("sk_live_rotated"),
 * });
 * ```
 *
 * ### Wait for the value on Machines
 * `version` is the App's secrets version after the secret's last write.
 * A Machine whose `minSecretsVersion` is `version` is guaranteed to see the
 * value, and restarts when a rotation raises it.
 *
 * **Example:** Machines that see the current token
 * ```typescript
 * const token = yield* Fly.Secret("ApiToken", {
 *   app: Site,
 *   name: "API_TOKEN",
 *   value: Redacted.make("sk_live_…"),
 * });
 * const web = yield* Fly.Machine("Web", {
 *   app: Site,
 *   region: "iad",
 *   image: "my-image:tag",
 *   minSecretsVersion: token.version,
 * });
 * ```
 *
 * ### Get a secret at runtime
 * {@link GetSecret} is bound to one Secret. Provide
 * {@link GetSecretHttp}. Fly only returns plaintext from a Machine in
 * the same App. From a deploy-time Action you get metadata (name,
 * digest, timestamps).
 *
 * **Example:** GetSecret
 * ```typescript
 * const get = yield* Fly.GetSecret(ApiToken);
 * const got = yield* get();
 * ```
 *
 * ### List secrets
 * {@link ListSecrets} is bound to an {@link App}. From an Action, the
 * org token can list any App in the org. From a Machine, deploy tokens
 * are per-App. Mixing Apps on one Machine shares one `FLY_API_TOKEN`
 * and is not supported.
 *
 * **Example:** ListSecrets
 * ```typescript
 * const list = yield* Fly.ListSecrets(Site);
 * const { secrets } = yield* list();
 * ```
 *
 * ### Write secrets
 * {@link WriteSecret} creates, updates, and deletes by name. Provide
 * {@link WriteSecretHttp} on the Action or Service Effect.
 *
 * **Example:** Rotate from an Action
 * ```typescript
 * const Seed = Alchemy.Action(
 *   "Seed",
 *   Effect.gen(function* () {
 *     const secrets = yield* Fly.WriteSecret(ApiToken);
 *
 *     return Effect.fn(function* () {
 *       yield* secrets.update("API_TOKEN", Redacted.make("sk_live_rotated"));
 *     });
 *   }).pipe(Effect.provide(Fly.WriteSecretHttp)),
 * );
 * ```
 *
 * ### Looking up an existing secret
 * `Secret.lookup` references a secret Alchemy doesn't manage (set with
 * `fly secrets set` or by another stack). It is read during plan/deploy,
 * never set or unset. Its value is never read; `digest` changes when the
 * value does.
 *
 * **Example:** Reference an existing secret
 * ```typescript
 * const token = Fly.Secret.lookup({ appName: "my-site", name: "API_TOKEN" });
 * ```
 *
 * @resource
 * @product Secret
 */
export const Secret: typeof SecretResource = Object.assign(
  (id: string, props: SecretProps | Effect.Effect<SecretProps, never, Providers>) =>
    SecretResource(id, resolveSecretProps(props)),
  SecretResource,
);

export class SecretNotCreated extends Data.TaggedError("Fly.SecretNotCreated")<{
  appName: string;
  secretName: string;
}> {}

export class SecretAppRequired extends Data.TaggedError("Fly.SecretAppRequired")<{
  message: string;
}> {}

const appNameOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const rec = value as { appName?: unknown };
  return typeof rec.appName === "string" && rec.appName.length > 0 ? rec.appName : undefined;
};

const resolveName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    // User env-var names are stored as-is (case-sensitive). Generated
    // names use the Volume underscore shape — Fly rejects hyphens.
    if (name !== undefined) return name;
    if (existing !== undefined) return existing;
    return yield* createFlyVolumeName(id);
  });

const toAttrs = (
  appName: string,
  secret: AppSecret,
  fallbackName: string,
  version?: number,
): Secret["Attributes"] => ({
  appName,
  name: secret.name ?? fallbackName,
  digest: secret.digest,
  createdAt: secret.created_at,
  updatedAt: secret.updated_at,
  version,
});

/** The secrets version a write reports, under its current or deprecated key. */
const writtenVersion = (response: { version?: number; Version?: number }) =>
  response.version ?? response.Version;

const getByName = (appName: string, secretName: string, minVersion?: number) =>
  machines
    .getSecret({
      app_name: appName,
      secret_name: secretName,
      show_secrets: false,
      ...(minVersion !== undefined ? { min_version: String(minVersion) } : {}),
    })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const waitUntilGone = (appName: string, secretName: string, minVersion?: number) =>
  getByName(appName, secretName, minVersion).pipe(
    Effect.map((secret) => secret === undefined),
    Effect.repeat({
      schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("1 second")]),
      until: (gone) => gone,
      times: 10,
    }),
    Effect.asVoid,
  );

const listSecrets = (appName: string) =>
  machines
    .listSecrets({
      app_name: appName,
      show_secrets: false,
    })
    .pipe(
      Effect.map((res) => res.secrets ?? []),
      Effect.catchTag(["NotFound", "Forbidden"], () => Effect.succeed([])),
    );

const SCOPED_SERVICE_SECRET = /^ALCHEMY_[0-9A-F]{8}_/;

export const SecretProvider = () =>
  Provider.succeed(Secret, {
    stables: ["appName", "name", "createdAt"],
    nuke: { dependsOn: ["Fly.App"] },

    diff: Effect.fn(function* ({ news, output }) {
      if (news === undefined || output === undefined) return undefined;
      const fields = news as { app?: Input<App>; name?: Input<string> };
      const desiredName =
        fields.name !== undefined && isResolved(fields.name) ? fields.name : output.name;
      const nameChanged = desiredName !== output.name;
      const nextApp =
        fields.app !== undefined && isResolved(fields.app) ? appNameOf(fields.app) : undefined;
      const appChanged = nextApp !== undefined && nextApp !== output.appName;
      if (nameChanged || appChanged) {
        return {
          action: "replace" as const,
        };
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ appName, name }) {
      const found = yield* getByName(appName, name);
      return found === undefined ? undefined : toAttrs(appName, found, name);
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const appName = output?.appName ?? (olds !== undefined ? appNameOf(olds.app) : undefined);
      if (appName === undefined) return undefined;
      const name = yield* resolveName(id, olds?.name, output?.name);
      const found = yield* getByName(appName, name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(appName, found, name, output?.version);
      if (output !== undefined) return attrs;
      if (previous?.appName === appName && previous.name === name) return attrs;
      return matchesAlchemyPhysicalName(name) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const apps = yield* listOwnedApps();
      const rows = yield* Effect.forEach(
        apps,
        (app) =>
          listSecrets(app.appName).pipe(
            Effect.map((secrets) =>
              secrets.flatMap((secret) => {
                const name = secret.name;
                if (
                  name === undefined ||
                  SCOPED_SERVICE_SECRET.test(name) ||
                  !matchesAlchemyPhysicalName(name)
                ) {
                  return [];
                }
                return [toAttrs(app.appName, secret, name)];
              }),
            ),
          ),
        { concurrency: 8 },
      );
      return rows.flat();
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const props = news ?? ({} as SecretProps);
      const appName = appNameOf(props.app) ?? output?.appName;
      if (appName === undefined) {
        return yield* new SecretAppRequired({
          message: "Secret requires a resolved Fly.App",
        });
      }
      const name = yield* resolveName(id, props.name, output?.name);

      // Observe by cached identity, then the desired (app, name).
      let current =
        output !== undefined ? yield* getByName(output.appName, output.name) : undefined;
      if (
        current === undefined &&
        (output === undefined || output.appName !== appName || output.name !== name)
      ) {
        current = yield* getByName(appName, name);
      }
      if (output === undefined && current !== undefined && !matchesAlchemyPhysicalName(name)) {
        return yield* new OwnedBySomeoneElse({
          resourceType: "Fly.Secret",
          logicalId: id,
          physicalName: `${appName}/${name}`,
          message: `Fly secret '${name}' on app '${appName}' already exists. Re-run with --adopt to take it over.`,
        });
      }

      // A write reports the version that holds it; with no write, the one
      // the last write reported still does.
      let version =
        output?.appName === appName && output.name === name ? output.version : undefined;
      let createdThisRun = false;
      if (current === undefined) {
        const created = yield* Effect.result(
          machines.createSecret({
            app_name: appName,
            secret_name: name,
            value: props.value,
          }),
        );
        if (Result.isFailure(created)) {
          if (created.failure._tag !== "Conflict") {
            return yield* created.failure;
          }
          // Refuse adopting a foreign explicit-name secret on a create race.
          if (!matchesAlchemyPhysicalName(name)) {
            return yield* new OwnedBySomeoneElse({
              resourceType: "Fly.Secret",
              logicalId: id,
              physicalName: `${appName}/${name}`,
              message: `Fly secret '${name}' on app '${appName}' already exists. Re-run with --adopt to take it over.`,
            });
          }
        } else {
          version = writtenVersion(created.success);
          createdThisRun = true;
        }
        current = yield* getByName(appName, name, version);
      }

      if (current === undefined) {
        return yield* new SecretNotCreated({ appName, secretName: name });
      }

      // Sync — skip only if we just created. Fly's digest is opaque, so any
      // reconcile of an existing Secret (rotation, adoption, or drift repair)
      // writes the desired value. Never log the plaintext.
      if (!createdThisRun) {
        const updated = yield* machines.updateSecrets({
          app_name: appName,
          values: { [name]: props.value },
        });
        version = writtenVersion(updated) ?? version;
        current = (yield* getByName(appName, name, version)) ?? current;
      }

      return toAttrs(appName, current, name, version);
    }),

    delete: Effect.fn(function* ({ output }) {
      if (output.appName.length === 0 || output.name.length === 0) return;
      const deleted = yield* machines
        .deleteSecret({
          app_name: output.appName,
          secret_name: output.name,
        })
        .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
      if (deleted === undefined) return;
      yield* waitUntilGone(output.appName, output.name, writtenVersion(deleted));
    }),
  });
