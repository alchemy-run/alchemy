import type { SecretKey as FlySecretKey } from "@distilled.cloud/fly-io/machines";
import * as machines from "@distilled.cloud/fly-io/machines";
import { OwnedBySomeoneElse, Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import { App, listOwnedApps } from "./App.ts";
import {
  createFlyVolumeName,
  matchesAlchemyPhysicalName,
  sanitizeFlyVolumeName,
} from "./Metadata.ts";
import type { Providers } from "./Providers.ts";

/**
 * A resource-valued prop: the resource itself, or an Effect that produces
 * it (so `yield* App(...)` and `App(...)` both type-check).
 */
type Ref<T> = T | Effect.Effect<T, never, Providers>;

export interface SecretKeyProps {
  /**
   * Parent Fly App. Changing it replaces the secret key.
   */
  app: Ref<App>;
  /**
   * Secret key name, unique per App. If omitted, a unique name is generated
   * from the stack, stage and logical ID (the ownership stamp). Changing it
   * replaces the key.
   */
  name?: string;
  /**
   * Fly key type (`nacl_sign`, `nacl_box`, `hs256`, `hs384`, `hs512`,
   * `xaes256gcm`, `nacl_auth`, `nacl_secretbox`, `es256`). Changing it
   * replaces the key.
   */
  type?: string;
  /**
   * Raw key material wrapped in `Redacted`. If omitted, Fly generates a key via
   * `generateSecretKey`. If set, the key is created or updated with
   * `setSecretKey`. Never persisted in attributes.
   */
  value?: Redacted.Redacted<ReadonlyArray<number>>;
}

export type SecretKey = Resource<
  "Fly.SecretKey",
  SecretKeyProps,
  {
    /** Parent Fly App name. */
    appName: string;
    /** Secret key name (unique per App). */
    name: string;
    /** Observed Fly key type. */
    type: string | undefined;
    /** Public key (base64), when the type has one. Never private material. */
    publicKey: string | undefined;
    /** RFC3339 creation timestamp. */
    createdAt: string | undefined;
    /** RFC3339 last-update timestamp. */
    updatedAt: string | undefined;
  },
  never,
  Providers,
  SecretKeyLookup
>;

/**
 * Props for {@link SecretKey.lookup}: find a secret key this stack
 * doesn't manage by its App and name.
 */
export interface SecretKeyLookup {
  /** Fly App name the key belongs to. */
  appName: string;
  /** Secret key name. */
  name: string;
}

const resolveSecretKeyProps = (
  props: SecretKeyProps | Effect.Effect<SecretKeyProps, never, Providers>,
): Effect.Effect<SecretKeyProps, never, Providers> =>
  Effect.gen(function* () {
    const resolved = Effect.isEffect(props) ? yield* props : props;
    if (globalThis.__ALCHEMY_RUNTIME__) return resolved;
    const app = Effect.isEffect(resolved.app)
      ? yield* resolved.app as Effect.Effect<App, never, Providers>
      : resolved.app;
    return { ...resolved, app };
  });

const SecretKeyResource = Resource<SecretKey>("Fly.SecretKey");

/**
 * A Fly.SecretKey is an App KMS key, not an env secret. Generate a
 * random key or set raw material. Private bytes never appear in
 * attributes.
 *
 * Use it at runtime with {@link Encrypt}, {@link Decrypt}, {@link Sign},
 * and {@link Verify}. Generate, set, and delete stay on this resource.
 *
 * @see https://docs.machines.dev/secrets/Secretkeys_list
 *
 * ### Generate a key
 * Omit `value` and Fly generates a key via `generateSecretKey`. `type`
 * is Fly's key type (`nacl_sign`, `nacl_box`, `nacl_secretbox`,
 * `hs256`, `hs384`, `hs512`, `xaes256gcm`, `nacl_auth`, `es256`, …).
 *
 * **Example:** Signing key
 * ```typescript
 * export const Signing = Fly.SecretKey("Signing", {
 *   app: Site,
 *   type: "nacl_sign",
 * });
 * ```
 *
 * :::caution[Changing `app`, `name`, or `type` replaces the key]
 * The new key is created. The old one is deleted. Ciphertext from the
 * old key will not decrypt.
 * :::
 *
 * ### Set raw material
 * Wrap raw key bytes with `Redacted.make` so they are never logged. The
 * key is created or updated with `setSecretKey`.
 *
 * **Example:** HS256
 * ```typescript
 * import * as Redacted from "effect/Redacted";
 *
 * const hmacBytes = Redacted.make(Array.from({ length: 32 }, (_, i) => i));
 * const hmac = yield* Fly.SecretKey("Hmac", {
 *   app: Site,
 *   type: "hs256",
 *   value: hmacBytes,
 * });
 * ```
 *
 * ### Encrypt
 * Bind {@link Encrypt} to a box/secretbox/AEAD key. Provide
 * {@link EncryptHttp}. Optional `associatedData` is AEAD associated
 * data.
 *
 * Fly crypto ops need a KMS token. Org API tokens are typed
 * `Forbidden`. Encrypt and sign from a {@link Service}, not a laptop
 * Action.
 *
 * **Example:** Encrypt a payload
 * ```typescript
 * const encrypt = yield* Fly.Encrypt(Box);
 * const { ciphertext } = yield* encrypt({
 *   plaintext: new TextEncoder().encode("attack at dawn"),
 * });
 * ```
 *
 * ### Decrypt
 * Bind {@link Decrypt} to the same key. Plaintext comes back
 * `Redacted`. Unwrap with `Redacted.value`. `associatedData` must
 * match encryption. Provide {@link DecryptHttp}.
 *
 * **Example:** Decrypt a payload
 * ```typescript
 * const decrypt = yield* Fly.Decrypt(Box);
 * const { plaintext } = yield* decrypt({ ciphertext });
 * const bytes = Redacted.value(plaintext);
 * ```
 *
 * ### Sign
 * Bind {@link Sign} to a signing key (`nacl_sign`, `hs256`, `es256`,
 * …). The private key never leaves Fly KMS. Provide {@link SignHttp}.
 *
 * **Example:** Sign a payload
 * ```typescript
 * const sign = yield* Fly.Sign(Signing);
 * const { signature } = yield* sign({
 *   plaintext: new TextEncoder().encode("release-manifest-v1"),
 * });
 * ```
 *
 * ### Verify
 * Bind {@link Verify} to the same key. A bad signature is a typed
 * error from the Machines API. Provide {@link VerifyHttp}.
 *
 * **Example:** Verify a signature
 * ```typescript
 * const verify = yield* Fly.Verify(Signing);
 * const { valid } = yield* verify({ plaintext, signature });
 * ```
 *
 * ### Looking up an existing key
 * `SecretKey.lookup` references a key Alchemy doesn't manage (created with
 * `fly secrets keys` or by another stack). It is read during plan/deploy,
 * never generated or deleted. Bind it like a declared key.
 *
 * **Example:** Verify with an existing key
 * ```typescript
 * const Signing = Fly.SecretKey.lookup({ appName: "my-site", name: "signing" });
 * const verify = yield* Fly.Verify(Signing);
 * ```
 *
 * @resource
 * @product Secret Key
 */
export const SecretKey: typeof SecretKeyResource = Object.assign(
  (id: string, props: SecretKeyProps | Effect.Effect<SecretKeyProps, never, Providers>) =>
    SecretKeyResource(id, resolveSecretKeyProps(props)),
  SecretKeyResource,
);

export class SecretKeyNotCreated extends Data.TaggedError("Fly.SecretKeyNotCreated")<{
  appName: string;
  secretName: string;
}> {}

export class SecretKeyAppRequired extends Data.TaggedError("Fly.SecretKeyAppRequired")<{
  message: string;
}> {}

const appNameOf = (value: unknown): string | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const rec = value as { appName?: unknown };
  return typeof rec.appName === "string" && rec.appName.length > 0 ? rec.appName : undefined;
};

const resolveName = (id: string, name: string | undefined, existing?: string) =>
  Effect.gen(function* () {
    if (name !== undefined) return sanitizeFlyVolumeName(name);
    if (existing !== undefined) return existing;
    return yield* createFlyVolumeName(id);
  });

const toAttrs = (
  appName: string,
  key: FlySecretKey,
  fallbackName: string,
): SecretKey["Attributes"] => ({
  appName,
  name: key.name ?? fallbackName,
  type: key.type,
  publicKey: key.public_key,
  createdAt: key.created_at,
  updatedAt: key.updated_at,
});

const writtenVersion = (response: { version?: number; Version?: number }) =>
  response.version ?? response.Version;

const getByName = (appName: string, secretName: string, minVersion?: number) =>
  machines
    .getSecretKey({
      app_name: appName,
      secret_name: secretName,
      ...(minVersion !== undefined ? { min_version: String(minVersion) } : {}),
    })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const waitUntilGone = (appName: string, secretName: string, minVersion?: number) =>
  getByName(appName, secretName, minVersion).pipe(
    Effect.map((key) => key === undefined),
    Effect.repeat({
      schedule: Schedule.min([Schedule.exponential("250 millis"), Schedule.spaced("1 second")]),
      until: (gone) => gone,
      times: 10,
    }),
    Effect.asVoid,
  );

const listKeys = (appName: string) =>
  machines.listSecretKeys({ app_name: appName }).pipe(
    Effect.map((res) => res.secret_keys ?? []),
    Effect.catchTag(["NotFound", "Forbidden"], () => Effect.succeed([])),
  );

const unwrapBytes = (
  value: Redacted.Redacted<ReadonlyArray<number>> | ReadonlyArray<number> | undefined,
): ReadonlyArray<number> | undefined =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

const putKey = (input: {
  appName: string;
  secretName: string;
  type: string | undefined;
  value: Redacted.Redacted<ReadonlyArray<number>> | ReadonlyArray<number> | undefined;
}) => {
  const bytes = unwrapBytes(input.value);
  if (bytes !== undefined) {
    // Fly takes the key material base64-encoded.
    return Effect.sync(() => Redacted.make(Buffer.from(bytes).toString("base64"))).pipe(
      Effect.flatMap((value) =>
        machines.setSecretKey({
          app_name: input.appName,
          secret_name: input.secretName,
          type: input.type,
          value,
        }),
      ),
    );
  }
  return machines.generateSecretKey({
    app_name: input.appName,
    secret_name: input.secretName,
    type: input.type,
  });
};

// Hydrates directly from write responses when Fly returns all metadata fields
// (asymmetric keys); symmetric keys omit `public_key` and fall back to `getByName`.
const fromWriteResponse = (
  response: machines.SetSecretkeyResponse,
  fallbackType: string | undefined,
): FlySecretKey | undefined => {
  if (
    response.created_at === undefined ||
    response.updated_at === undefined ||
    response.public_key === undefined
  ) {
    return undefined;
  }
  return {
    name: response.name,
    type: response.type ?? fallbackType,
    public_key: response.public_key,
    created_at: response.created_at,
    updated_at: response.updated_at,
  };
};

const valuesEqual = (
  left: ReadonlyArray<number> | undefined,
  right: ReadonlyArray<number> | undefined,
): boolean => {
  if (left === undefined && right === undefined) return true;
  if (left === undefined || right === undefined) return false;
  return deepEqual(left, right);
};

export const SecretKeyProvider = () =>
  Provider.succeed(SecretKey, {
    stables: ["appName", "name", "type", "publicKey", "createdAt"],
    nuke: { dependsOn: ["Fly.App"] },

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (news === undefined || output === undefined) return undefined;
      const fields = news as { app?: Input<App>; name?: Input<string>; type?: Input<string> };
      const desiredName =
        fields.name !== undefined && isResolved(fields.name)
          ? sanitizeFlyVolumeName(fields.name)
          : output.name;
      const nameChanged = desiredName !== output.name;
      const nextApp =
        fields.app !== undefined && isResolved(fields.app) ? appNameOf(fields.app) : undefined;
      const appChanged = nextApp !== undefined && nextApp !== output.appName;
      const typeChanged =
        fields.type !== undefined &&
        isResolved(fields.type) &&
        output.type !== undefined &&
        fields.type !== output.type;
      if (nameChanged || appChanged || typeChanged) {
        return {
          action: "replace" as const,
          // Same (app, name) cannot hold two types — delete first.
          deleteFirst: !nameChanged && !appChanged,
        };
      }
      // State written before `value` became `Redacted` stores raw key bytes
      // as a plain array. Reconcile re-seals state without rotating the key
      // when the bytes are unchanged.
      if (olds?.value !== undefined && !Redacted.isRedacted(olds.value)) {
        return { action: "update" as const };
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
      const attrs = toAttrs(appName, found, name);
      if (output !== undefined) return attrs;
      if (previous?.appName === appName && previous.name === name) return attrs;
      return matchesAlchemyPhysicalName(name) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const apps = yield* listOwnedApps();
      const rows = yield* Effect.forEach(
        apps,
        (app) =>
          listKeys(app.appName).pipe(
            Effect.map((keys) =>
              keys.flatMap((key) => {
                const name = key.name;
                if (!matchesAlchemyPhysicalName(name)) return [];
                return [toAttrs(app.appName, key, name ?? "")];
              }),
            ),
          ),
        { concurrency: 8 },
      );
      return rows.flat();
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const props = news ?? ({} as SecretKeyProps);
      const appName = appNameOf(props.app) ?? output?.appName;
      if (appName === undefined) {
        return yield* new SecretKeyAppRequired({
          message: "SecretKey requires a resolved Fly.App",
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
          resourceType: "Fly.SecretKey",
          logicalId: id,
          physicalName: `${appName}/${name}`,
          message: `Fly secret key '${name}' on app '${appName}' already exists. Re-run with --adopt to take it over.`,
        });
      }

      let createdThisRun = false;
      if (current === undefined) {
        const created = yield* Effect.result(
          putKey({
            appName,
            secretName: name,
            type: props.type,
            value: props.value,
          }),
        );
        if (Result.isFailure(created)) {
          if (created.failure._tag !== "Conflict") {
            return yield* created.failure;
          }
          // Refuse adopting a foreign explicit-name key on a create race.
          if (!matchesAlchemyPhysicalName(name)) {
            return yield* new OwnedBySomeoneElse({
              resourceType: "Fly.SecretKey",
              logicalId: id,
              physicalName: `${appName}/${name}`,
              message: `Fly secret key '${name}' on app '${appName}' already exists. Re-run with --adopt to take it over.`,
            });
          }
          current = yield* getByName(appName, name);
        } else {
          createdThisRun = true;
          current =
            fromWriteResponse(created.success, props.type) ??
            (yield* getByName(appName, name, writtenVersion(created.success)));
        }
      }

      if (current === undefined) {
        return yield* new SecretKeyNotCreated({ appName, secretName: name });
      }

      // Sync — skip if we just created. Re-set when the caller supplied new
      // material. Observed cloud never returns private bytes; `olds.value`
      // is only a hint.
      const desiredValue = unwrapBytes(props.value);
      if (!createdThisRun && desiredValue !== undefined) {
        const previousValue = unwrapBytes(olds?.value);
        const shouldSet = previousValue === undefined || !valuesEqual(previousValue, desiredValue);
        if (shouldSet) {
          const updated = yield* putKey({
            appName,
            secretName: name,
            type: props.type ?? current.type,
            value: props.value,
          });
          current = (yield* getByName(appName, name, writtenVersion(updated))) ?? current;
        }
      }

      return toAttrs(appName, current, name);
    }),

    delete: Effect.fn(function* ({ output }) {
      if (output.appName.length === 0 || output.name.length === 0) return;
      const deleted = yield* machines
        .deleteSecretKey({
          app_name: output.appName,
          secret_name: output.name,
        })
        .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
      if (deleted === undefined) return;
      yield* waitUntilGone(output.appName, output.name, writtenVersion(deleted));
    }),
  });
