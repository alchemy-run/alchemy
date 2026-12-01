/**
 * A Cloud Function's secret environment with `secretEnv: "lockbox"` (the
 * default): every `Redacted` env value (a user's `env`, or a binding's) is
 * kept out of the function version's `environment`, which `getVersion`
 * returns in plain text to anyone who can view the function. The values go into one Lockbox
 * secret of the function's own, one payload entry per variable, and the
 * version names it, pinned to its Lockbox version, in `secrets`: Cloud
 * Functions delivers the entries into the environment before the handler
 * runs, so no bootstrap code reads them.
 *
 * Mirrors the Lambda provider's SSM SecureString parameter
 * (`packages/aws/src/Lambda/SecretEnv.ts`). Lockbox is not in Yandex Cloud's
 * free tier, but a function without `Redacted` env values never creates a
 * secret. `secretEnv: "env"` opts out: `Redacted` values go into the
 * version's `environment` like plain ones, free and visible to viewers.
 *
 * @internal
 */
import * as payload from "@distilled.cloud/yandex-cloud/lockbox_payload";
import * as lockbox from "@distilled.cloud/yandex-cloud/lockbox_secret";
import type * as functions from "@distilled.cloud/yandex-cloud/serverless_functions_function";
import { envString } from "alchemy/RuntimeContext";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { waitOperation } from "../Operation.ts";

/** Where a function's `Redacted` env values are kept. */
export type SecretEnvMode = "env" | "lockbox";

/** The function's Lockbox secret did not show up after it was created. */
export class SecretEnvMissing extends Data.TaggedError("YandexCloud.Functions.SecretEnvMissing")<{
  readonly message: string;
}> {}

/** The role that lets a function's service account read its secret. */
const PAYLOAD_VIEWER = "lockbox.payloadViewer";

/** The Lockbox secret holding a function's secret environment. */
export const secretEnvName = (functionName: string) => `alchemy-fn-${functionName}`.slice(0, 100);

/** Split an env record into the plain values and the `Redacted` ones. */
export const splitSecretEnv = (env: Record<string, unknown>) => {
  const plain: Record<string, unknown> = {};
  const secret: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (Redacted.isRedacted(value)) {
      const text = envString(value);
      if (text !== undefined) secret[key] = text;
    } else {
      plain[key] = value;
    }
  }
  return { plain, secret };
};

/** The function's secret in `folderId`, by name, or `undefined`. */
const findSecret = Effect.fn(function* (folderId: string, name: string) {
  let pageToken: string | undefined;
  do {
    const page = yield* lockbox.listSecrets({ folderId, pageToken });
    // An empty page omits `secrets` (proto3 JSON drops empty lists).
    const found = (page.secrets ?? []).find((secret) => secret.name === name);
    if (found !== undefined) return found;
    pageToken = page.nextPageToken || undefined;
  } while (pageToken !== undefined);
  return undefined;
});

const entriesOf = (secret: Record<string, string>) =>
  Object.entries(secret)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, textValue]) => ({ key, textValue }));

/** Whether the version's payload already holds exactly `secret`. */
const holds = Effect.fn(function* (
  secretId: string,
  versionId: string,
  secret: Record<string, string>,
) {
  const observed = yield* payload.getPayload({ secretId, versionId });
  const values = Object.fromEntries(
    (observed.entries ?? []).map((entry) => [entry.key, entry.textValue]),
  );
  return (
    Object.keys(values).length === Object.keys(secret).length &&
    Object.entries(secret).every(([key, value]) => values[key] === value)
  );
});

/** Grant the function's service account read access to the secret, once. */
const grantPayloadViewer = Effect.fn(function* (secretId: string, serviceAccountId: string) {
  const bindings = yield* lockbox.listAccessBindings({ resourceId: secretId });
  const granted = (bindings.accessBindings ?? []).some(
    (binding) =>
      binding.roleId === PAYLOAD_VIEWER &&
      binding.subject?.type === "serviceAccount" &&
      binding.subject.id === serviceAccountId,
  );
  if (granted) return;
  const started = yield* lockbox.updateAccessBindings({
    resourceId: secretId,
    accessBindingDeltas: [
      {
        action: "ADD",
        accessBinding: {
          roleId: PAYLOAD_VIEWER,
          subject: { type: "serviceAccount", id: serviceAccountId },
        },
      },
    ],
  });
  yield* waitOperation(started, { timeout: "1 minute" });
});

/**
 * Converge the function's Lockbox secret on `secret`: add a version only
 * when its value differs, so an unchanged deploy keeps the pinned version
 * (and the function's version) as it is. Without secrets, the Lockbox
 * secret is removed. Returns the `secrets` entries the function version
 * names, empty when there are none.
 */
export const syncSecretEnv = Effect.fn("YandexCloud.Functions.syncSecretEnv")(function* (args: {
  readonly folderId: string;
  readonly name: string;
  readonly secret: Record<string, string>;
  readonly serviceAccountId: string;
  readonly labels: Record<string, string>;
  readonly description: string;
}) {
  const { folderId, name, secret, serviceAccountId, labels, description } = args;
  if (Object.keys(secret).length === 0) {
    yield* deleteSecretEnv(folderId, name);
    return [] as functions.Secret[];
  }
  const observed = yield* findSecret(folderId, name);
  let secretId: string;
  let versionId: string;
  if (observed === undefined) {
    const started = yield* lockbox.createSecret({
      folderId,
      name,
      description,
      labels,
      versionPayloadEntries: entriesOf(secret),
    });
    yield* waitOperation(started, { timeout: "1 minute" });
    const created = yield* findSecret(folderId, name);
    if (created?.currentVersion === undefined) {
      return yield* new SecretEnvMissing({
        message: `Lockbox secret ${name} is missing after create`,
      });
    }
    secretId = created.id;
    versionId = created.currentVersion.id;
  } else {
    secretId = observed.id;
    const current = observed.currentVersion?.id;
    if (current !== undefined && (yield* holds(secretId, current, secret))) {
      versionId = current;
    } else {
      const started = yield* lockbox.addVersion({
        secretId,
        payloadEntries: entriesOf(secret),
        ...(current === undefined ? {} : { baseVersionId: current }),
      });
      yield* waitOperation(started, { timeout: "1 minute" });
      const updated = yield* lockbox.getSecret({ secretId });
      versionId = updated.currentVersion?.id ?? "";
      // The previous version stays readable through Lockbox's pending
      // period, so a function version still pinned to it keeps starting
      // until the new one is deployed.
      if (current !== undefined && current !== versionId) {
        yield* lockbox
          .scheduleVersionDestruction({ secretId, versionId: current })
          .pipe(Effect.flatMap((op) => waitOperation(op, { timeout: "1 minute" })));
      }
    }
  }
  yield* grantPayloadViewer(secretId, serviceAccountId);
  return Object.keys(secret)
    .sort()
    .map((key): functions.Secret => ({
      id: secretId,
      versionId,
      key,
      environmentVariable: key,
    }));
});

/** Remove a function's Lockbox secret, by name; absent is fine. */
export const deleteSecretEnv = Effect.fn("YandexCloud.Functions.deleteSecretEnv")(function* (
  folderId: string,
  name: string,
) {
  const observed = yield* findSecret(folderId, name);
  if (observed === undefined) return;
  yield* lockbox.deleteSecret({ secretId: observed.id }).pipe(
    Effect.flatMap((op) => waitOperation(op, { timeout: "1 minute" })),
    Effect.catchTag("NotFound", () => Effect.void),
  );
});
