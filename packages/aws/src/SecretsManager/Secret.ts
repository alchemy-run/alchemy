import * as secretsmanager from "@distilled.cloud/aws/secrets-manager";
import { OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, diffTags, hasAlchemyTags } from "alchemy/Tags";
import { sha256Object } from "alchemy/Util/sha256";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { PolicyDocument } from "../IAM/Policy.ts";
import { normalizePolicyDocument, stringifyPolicyDocument } from "../IAM/Policy.ts";
import type { Providers } from "../Providers.ts";

export class SecretUnexpectedResponse extends Data.TaggedError("SecretUnexpectedResponse")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export interface GenerateSecretStringProps extends secretsmanager.GetRandomPasswordRequest {
  /**
   * JSON object template merged with the generated password. Changing the
   * template of a managed generated secret generates a new value.
   * @default "{}"
   */
  secretStringTemplate?: string;
  /**
   * Property in the JSON template that receives the generated password.
   * Changing this key generates a new value for a managed generated secret.
   * @default "password"
   */
  generateStringKey?: string;
}

export interface SecretProps {
  /**
   * Secret name. If omitted, Alchemy generates a deterministic physical name.
   */
  name?: string;
  /**
   * Optional description for the secret.
   */
  description?: string;
  /**
   * Optional KMS key used to encrypt the secret.
   */
  kmsKeyId?: string;
  /**
   * Plain string secret value. A deploy writes a new version only when the
   * secret's current value differs from this one.
   */
  secretString?: Redacted.Redacted<string>;
  /**
   * Binary secret value. A deploy writes a new version only when the
   * secret's current value differs from this one.
   */
  secretBinary?: Redacted.Redacted<Uint8Array<ArrayBufferLike>>;
  /**
   * Generate a password and store it inside a JSON secret string when no
   * explicit `secretBinary` or `secretString` is supplied.
   *
   * Initialize a missing value, preserve an existing current value during
   * metadata updates, forced reconciliations, drift repair, adoption and
   * restoration, and generate a new password when the effective generation
   * configuration of a managed secret changes.
   */
  generateSecretString?: GenerateSecretStringProps;
  /**
   * Resource-based permission policy attached to the secret
   * (`PutResourcePolicy`). Accepts a typed {@link PolicyDocument} or a raw
   * JSON string as an escape hatch (e.g. for adoption of an existing
   * policy). Omitting the prop removes any policy previously attached by
   * Alchemy.
   */
  resourcePolicy?: PolicyDocument | string;
  /**
   * Fail the deploy with `PublicPolicyException` when `resourcePolicy` grants
   * broad access to the secret, such as a wildcard principal
   * (`PutResourcePolicy`'s `BlockPublicPolicy`). AWS checks the policy on each
   * deploy while this is on, including a policy attached before it was
   * turned on.
   * @default false
   */
  blockPublicPolicy?: boolean;
  /**
   * Number of days (a whole number from 7 to 30) AWS keeps the secret recoverable after Alchemy
   * deletes it (`DeleteSecret`'s `RecoveryWindowInDays`).
   *
   * When omitted, deletion is immediate: the secret is deleted with
   * `ForceDeleteWithoutRecovery` and its value cannot be restored. When set,
   * the secret stays scheduled for deletion for this many days and can be
   * restored with `RestoreSecret`. While it is scheduled, AWS does not allow
   * another secret with the same name, so re-adding a `Secret` with the same
   * explicit {@link name} restores the pending secret and converges it to the
   * desired props instead of creating a new one. (Without `name`, a re-added
   * `Secret` gets a new generated name and creates a new secret.) Only a
   * pending secret that carries this resource's Alchemy ownership tags is
   * restored; any other one fails with `OwnedBySomeoneElse`.
   *
   * @default undefined (delete immediately, no recovery window)
   */
  recoveryWindowInDays?: number;
  /**
   * User-defined tags for the secret.
   */
  tags?: Record<string, string>;
}

export interface Secret extends Resource<
  "AWS.SecretsManager.Secret",
  SecretProps,
  {
    /**
     * ARN of the secret.
     */
    secretArn: string;
    /**
     * Name of the secret.
     */
    secretName: string;
    /**
     * Version ID of the `AWSCURRENT` secret value, if a value has been set.
     * Metadata-only reconciliations do not create a new generated version.
     */
    versionId: string | undefined;
    /**
     * Description of the secret.
     */
    description: string | undefined;
    /**
     * KMS key ID (or ARN) used to encrypt the secret value, if a
     * customer-managed key was configured.
     */
    kmsKeyId: string | undefined;
    /**
     * Tags on the secret.
     */
    tags: Record<string, string>;
    /**
     * The resource-based policy (canonical JSON), as observed. Lets
     * `alchemy drift` detect out-of-band changes.
     */
    resourcePolicy?: string;
  },
  never,
  Providers,
  SecretLookup
> {}

/**
 * Props for {@link Secret.lookup}: find a secret this stack doesn't manage,
 * in the ambient account and region, by its name or ARN.
 */
export type SecretLookup =
  | {
      /** The name of the existing secret. */
      secretName: string;
    }
  | {
      /** The ARN of the existing secret. */
      secretArn: string;
    };

/**
 * An AWS Secrets Manager secret.
 *
 * `Secret` owns the lifecycle of the secret metadata and current value. It can
 * store a caller-provided value or generate a password-backed JSON payload for
 * downstream resources such as Aurora clusters and RDS proxies.
 * ### Creating Secrets
 * **Example:** Static Secret String
 * ```typescript
 * const secret = yield* Secret("DbSecret", {
 *   secretString: Redacted.make(JSON.stringify({
 *     username: "app",
 *     password: "super-secret",
 *   })),
 * });
 * ```
 *
 * **Example:** Generated Password Secret
 * ```typescript
 * const secret = yield* Secret("DbSecret", {
 *   generateSecretString: {
 *     secretStringTemplate: JSON.stringify({ username: "app" }),
 *     generateStringKey: "password",
 *     PasswordLength: 32,
 *   },
 * });
 * ```
 *
 * ### Generated password lifecycle
 * Alchemy initializes a generated password when the secret has no current
 * value. Subsequent changes to its description, tags, KMS key, resource policy
 * or recovery window preserve the existing password and do not create a new
 * secret version. Forced deploys and drift repair also preserve the current
 * generated value, including a password rotated outside Alchemy.
 *
 * Changing the effective `generateSecretString` configuration of a managed
 * secret (for example, its `PasswordLength`, `secretStringTemplate` or
 * `generateStringKey`) generates a new password. Coordinate such changes with
 * any database or other consumer that needs the new credential.
 *
 * Adopting a populated secret or restoring it from pending deletion preserves
 * its current generated value. Recreating a physically deleted secret
 * initializes a fresh value. Explicit `secretBinary` or `secretString` inputs
 * take precedence over generation. A deploy writes a new version only when
 * the current value differs from the declared one, so an out-of-band change
 * is repaired and an unchanged value is never rewritten.
 *
 * **Example:** Change the description without rotating the password
 * ```typescript
 * const secret = yield* Secret("DbSecret", {
 *   description: "Application database credentials",
 *   generateSecretString: {
 *     secretStringTemplate: JSON.stringify({ username: "app" }),
 *     generateStringKey: "password",
 *     PasswordLength: 32,
 *   },
 *   tags: { Environment: "production" },
 * });
 * ```
 * When deploying this resource again with the same generation configuration,
 * changing only its description or tags leaves the generated password and
 * its `AWSCURRENT` version unchanged.
 *
 * ### Resource Policies
 * **Example:** Typed Resource Policy
 * ```typescript
 * const secret = yield* Secret("SharedSecret", {
 *   secretString: Redacted.make("shared-value"),
 *   resourcePolicy: {
 *     Version: "2012-10-17",
 *     Statement: [
 *       {
 *         Effect: "Allow",
 *         Principal: { AWS: `arn:aws:iam::${accountId}:root` },
 *         Action: ["secretsmanager:GetSecretValue"],
 *         Resource: "*",
 *       },
 *     ],
 *   },
 * });
 * ```
 *
 * **Example:** Block Public Policies
 * ```typescript
 * // the deploy fails with PublicPolicyException if the policy grants broad access
 * const secret = yield* Secret("SharedSecret", {
 *   secretString: Redacted.make("shared-value"),
 *   resourcePolicy,
 *   blockPublicPolicy: true,
 * });
 * ```
 *
 * ### Looking up an existing secret
 * `Secret.lookup` references a secret Alchemy doesn't manage (created in the
 * console or by another stack), found by `secretName` or `secretArn`. It is
 * read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Read an existing secret from a function
 * ```typescript
 * const apiKey = AWS.SecretsManager.Secret.lookup({ secretName: "prod/api-key" });
 *
 * // init
 * const getSecretValue = yield* AWS.SecretsManager.GetSecretValue(apiKey);
 * ```
 *
 * @resource
 */
export const Secret = Resource<Secret>("AWS.SecretsManager.Secret");

const toTagRecord = (
  tags: Array<{ Key?: string; Value?: string }> | undefined,
): Record<string, string> =>
  Object.fromEntries(
    (tags ?? [])
      .filter(
        (tag): tag is { Key: string; Value: string } =>
          typeof tag.Key === "string" && typeof tag.Value === "string",
      )
      .map((tag) => [tag.Key, tag.Value]),
  );

const currentVersionId = (described: secretsmanager.DescribeSecretResponse) =>
  Object.entries(described.VersionIdsToStages ?? {}).find(([, stages]) =>
    stages?.includes("AWSCURRENT"),
  )?.[0];

// Explicit binary and string inputs take precedence over password generation,
// just as in createValue. Compare the effective generator, not ignored props.
const generationConfig = (props: SecretProps | undefined) =>
  props?.secretBinary === undefined && props?.secretString === undefined
    ? props?.generateSecretString
    : undefined;

/**
 * Bounded retry through the async `ForceDeleteWithoutRecovery` window
 * (`InvalidRequestException` "already scheduled for deletion"; force
 * deletions complete within seconds).
 *
 * Expressed as an explicitly-typed helper: inlining `Effect.retry` here
 * leaves `Retry.Return`'s conditional type unresolved in the provider's
 * inferred layer type, which TypeScript's declaration emit widens to an
 * `unknown` R — poisoning the whole `AWS.providers()` union for every
 * downstream consumer.
 */
const retryThroughDeletionWindow = <A, E extends { _tag: string }, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.retry(self, {
    while: (e) =>
      e._tag === "InvalidRequestException" &&
      isDeletionInProgress((e as { message?: string }).message),
    schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]),
  });

const isDeletionInProgress = (message: string | undefined): boolean => {
  const normalized = message?.toLowerCase();
  return (
    normalized?.includes("scheduled for deletion") === true ||
    normalized?.includes("marked for deletion") === true
  );
};

/**
 * Raised when `recoveryWindowInDays` is not a whole number from 7 to 30, the
 * range `DeleteSecret` accepts.
 */
export class SecretRecoveryWindowOutOfRange extends Data.TaggedError(
  "SecretRecoveryWindowOutOfRange",
)<{
  message: string;
  recoveryWindowInDays: number;
}> {}

const validateRecoveryWindow = (recoveryWindowInDays: number | undefined) =>
  recoveryWindowInDays === undefined ||
  (Number.isInteger(recoveryWindowInDays) &&
    recoveryWindowInDays >= 7 &&
    recoveryWindowInDays <= 30)
    ? Effect.void
    : Effect.fail(
        new SecretRecoveryWindowOutOfRange({
          message: `recoveryWindowInDays must be a whole number from 7 to 30, got ${recoveryWindowInDays}.`,
          recoveryWindowInDays,
        }),
      );

class SecretNotVisible extends Data.TaggedError("SecretNotVisible")<{
  readonly secretId: string;
}> {}

class SecretStillExists extends Data.TaggedError("SecretStillExists")<{
  readonly secretId: string;
}> {}

export const SecretProvider = () =>
  Provider.effect(
    Secret,
    Effect.gen(function* () {
      const toSecretName = (id: string, props: SecretProps) =>
        props.name ? Effect.succeed(props.name) : createPhysicalName({ id, maxLength: 512 });

      const createValue = Effect.fn(function* (props: SecretProps) {
        if (props.secretBinary !== undefined) {
          return { SecretBinary: props.secretBinary } as const;
        }

        if (props.secretString !== undefined) {
          return { SecretString: props.secretString } as const;
        }

        if (props.generateSecretString) {
          const {
            secretStringTemplate = "{}",
            generateStringKey = "password",
            ...request
          } = props.generateSecretString;
          const password = yield* secretsmanager.getRandomPassword(request);
          // The password goes into the template's JSON, so it is read plain here.
          const generated = password.RandomPassword ? Redacted.value(password.RandomPassword) : "";
          const template = JSON.parse(secretStringTemplate) as Record<string, unknown>;
          return {
            SecretString: Redacted.make(
              JSON.stringify({
                ...template,
                [generateStringKey]: generated,
              }),
            ),
          } as const;
        }

        return {} as const;
      });

      /**
       * Whether the secret's `AWSCURRENT` version already holds the declared
       * `secretBinary` or `secretString`, so reconcile writes no new version.
       */
      const holdsDeclaredValue = Effect.fn(function* (
        secretArn: string,
        described: secretsmanager.DescribeSecretResponse,
        props: SecretProps,
      ) {
        if (currentVersionId(described) === undefined) return false;
        const current = yield* secretsmanager
          .getSecretValue({ SecretId: secretArn })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
        if (current === undefined) return false;
        return props.secretBinary !== undefined
          ? deepEqual(current.SecretBinary, props.secretBinary)
          : deepEqual(current.SecretString, props.secretString);
      });

      /**
       * The attributes `read` and `reconcile` both report, observed on the
       * secret, so a converged secret reads unchanged. The version is the
       * live `AWSCURRENT` one, so a value written out of band shows up.
       */
      const observeSecretAttributes = Effect.fn(function* (
        described: secretsmanager.DescribeSecretResponse & { ARN: string; Name: string },
      ) {
        const policy = yield* secretsmanager.getResourcePolicy({ SecretId: described.ARN }).pipe(
          Effect.map((response) => response.ResourcePolicy),
          Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
        );
        return {
          secretArn: described.ARN,
          secretName: described.Name,
          versionId: currentVersionId(described),
          description: described.Description,
          kmsKeyId: described.KmsKeyId,
          tags: toTagRecord(described.Tags),
          resourcePolicy: policy === undefined ? undefined : normalizePolicyDocument(policy),
        };
      });

      const readSecret = Effect.fn(function* (secretId: string) {
        const described = yield* secretsmanager
          .describeSecret({
            SecretId: secretId,
          })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
        // A secret with `DeletedDate` set is scheduled for deletion (our
        // delete uses `ForceDeleteWithoutRecovery`, which still completes
        // asynchronously). It cannot be updated, so treat it as missing —
        // reconcile recreates it once the pending deletion finishes.
        return described?.DeletedDate ? undefined : described;
      });

      // `CreateSecret` may return before `DescribeSecret` can observe the new
      // secret. Keep this wait provider-local so every caller (including nuke
      // recovery and adoption) gets the same bounded consistency handling.
      const readSecretAfterCreate = (secretId: string, expectValue = false) =>
        Effect.retry(
          readSecret(secretId).pipe(
            Effect.flatMap((secret) =>
              secret?.ARN && secret.Name && (!expectValue || currentVersionId(secret) !== undefined)
                ? Effect.succeed(secret)
                : Effect.fail(new SecretNotVisible({ secretId })),
            ),
          ),
          {
            while: (error) => error._tag === "SecretNotVisible",
            schedule: Schedule.max([Schedule.fixed("2 seconds"), Schedule.recurs(10)]),
          },
        );

      // A secret deleted with a recovery window keeps its name until the
      // window ends, so re-adding the same `Secret` must bring it back rather
      // than create a second one (`CreateSecret` would be refused). Only
      // applies when the caller opted into a recovery window; the default
      // force-deletion path keeps its create-through-the-window retry. A
      // pending secret without this resource's ownership tags belongs to
      // someone else and is never restored.
      const restoreIfPendingDeletion = Effect.fn(function* (id: string, secretId: string) {
        const described = yield* secretsmanager
          .describeSecret({ SecretId: secretId })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
        if (!described?.DeletedDate) {
          return;
        }
        if (!(yield* hasAlchemyTags(id, toTagRecord(described.Tags)))) {
          return yield* new OwnedBySomeoneElse({
            message: `Secret '${secretId}' is scheduled for deletion and was not created by this resource, so it was not restored. Restore or delete it in Secrets Manager, or choose another name.`,
            resourceType: Secret.Type,
            logicalId: id,
            physicalName: secretId,
          });
        }
        yield* secretsmanager.restoreSecret({ SecretId: secretId });
      });

      // Force deletion is asynchronous. `DeletedDate` means the operation was
      // accepted, not that the resource is absent, so deletion completion must
      // be checked with the raw API rather than `readSecret`.
      const waitForSecretAbsence = (secretId: string) =>
        Effect.retry(
          secretsmanager
            .describeSecret({ SecretId: secretId })
            .pipe(Effect.flatMap(() => Effect.fail(new SecretStillExists({ secretId })))),
          {
            while: (error) => error._tag === "SecretStillExists",
            schedule: Schedule.max([Schedule.fixed("3 seconds"), Schedule.recurs(10)]),
          },
        ).pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));

      return {
        stables: ["secretArn", "secretName"],
        diff: Effect.fn(function* ({ id, olds, news }) {
          if (!isResolved(news)) return undefined;
          if ((yield* toSecretName(id, olds ?? {})) !== (yield* toSecretName(id, news ?? {}))) {
            return { action: "replace" } as const;
          }
        }),
        lookup: Effect.fn(function* (props) {
          const described = yield* readSecret(
            "secretArn" in props ? props.secretArn : props.secretName,
          );
          if (!described?.ARN || !described.Name) return undefined;
          return yield* observeSecretAttributes({
            ...described,
            ARN: described.ARN,
            Name: described.Name,
          });
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const secretName = output?.secretName ?? (yield* toSecretName(id, olds ?? {}));
          const described = yield* readSecret(output?.secretArn ?? secretName);
          if (!described?.ARN || !described.Name) {
            return undefined;
          }

          return yield* observeSecretAttributes({
            ...described,
            ARN: described.ARN,
            Name: described.Name,
          });
        }),
        reconcile: Effect.fn(function* ({ id, instanceId, olds, news, output, session }) {
          yield* validateRecoveryWindow(news.recoveryWindowInDays);
          const secretName = output?.secretName ?? (yield* toSecretName(id, news));
          const internalTags = yield* createInternalTags(id);
          const desiredTags = { ...internalTags, ...news.tags };
          const hasValue =
            news.secretString !== undefined ||
            news.secretBinary !== undefined ||
            news.generateSecretString !== undefined;
          const generator = generationConfig(news);
          const generationChanged =
            generator !== undefined &&
            olds !== undefined &&
            !deepEqual(generator, generationConfig(olds));

          // The engine retains the previous successful props and version during
          // an interrupted update. A token scoped to that transition lets us
          // recognize a rotation that succeeded before state was committed,
          // without persisting or reading the generated password.
          const rotationToken = generationChanged
            ? yield* sha256Object({ instanceId, previousVersionId: output?.versionId, generator })
            : undefined;

          // Observe — describe the secret using whichever identifier we
          // have (ARN preferred, name as fallback).
          let observed = yield* readSecret(output?.secretArn ?? secretName);

          // Ensure — create if missing. Tolerate `ResourceExistsException`
          // by re-describing; the sync step below converges metadata and
          // value. Recreating a physical name right after our own
          // `ForceDeleteWithoutRecovery` can race the asynchronous deletion
          // and fail with `InvalidRequestException` ("already scheduled for
          // deletion") — force deletions complete within seconds, so retry
          // through that window (bounded).
          if (!observed?.ARN && news.recoveryWindowInDays !== undefined) {
            yield* restoreIfPendingDeletion(id, secretName);
            observed = yield* readSecret(secretName);
          }

          let created: secretsmanager.CreateSecretResponse | undefined;
          if (!observed?.ARN) {
            // Data-FIRST `Effect.retry(self, options)`: the data-last form
            // infers `Retry.Options<E>`'s `E` from BOTH `while` and the
            // schedule's input slot (`unknown` for `Schedule.fixed`), and the
            // unioned candidates collapse this provider's layer to an
            // `unknown` R that then poisons all of `AWS.providers()`.
            created = yield* retryThroughDeletionWindow(
              secretsmanager
                .createSecret({
                  Name: secretName,
                  ClientRequestToken: rotationToken,
                  Description: news.description,
                  KmsKeyId: news.kmsKeyId,
                  Tags: Object.entries(desiredTags).map(([Key, Value]) => ({
                    Key,
                    Value,
                  })),
                  ...(yield* createValue(news)),
                })
                .pipe(Effect.catchTag("ResourceExistsException", () => Effect.undefined)),
            );
            observed = yield* readSecretAfterCreate(secretName, created !== undefined && hasValue);
          }

          if (!observed?.ARN || !observed.Name) {
            return yield* new SecretUnexpectedResponse({
              message: `Failed to describe Secret '${secretName}'`,
            });
          }

          const secretArn = observed.ARN;

          // A successful CreateSecret already initialized the value. When
          // adopting or restoring a secret without prior props, retain an
          // existing generated password. An explicit value is compared with
          // the observed `AWSCURRENT` value, not with `olds`: drift repair
          // must restore a declared value written over out of band, and an
          // unchanged one must not become a new version on every deploy.
          const rotationApplied =
            rotationToken !== undefined &&
            observed.VersionIdsToStages?.[rotationToken] !== undefined;
          const writeValue =
            created === undefined &&
            hasValue &&
            (generator === undefined
              ? !(yield* holdsDeclaredValue(secretArn, observed, news))
              : !rotationApplied &&
                (currentVersionId(observed) === undefined || generationChanged));
          let writtenVersionId = hasValue ? created?.VersionId : undefined;

          // Metadata-only UpdateSecret requests do not create a version.
          if (
            writeValue ||
            (news.description !== undefined && news.description !== observed.Description) ||
            (news.kmsKeyId !== undefined && news.kmsKeyId !== observed.KmsKeyId)
          ) {
            const valuePayload = writeValue ? yield* createValue(news) : {};
            const updated = yield* secretsmanager.updateSecret({
              SecretId: secretArn,
              Description: news.description,
              KmsKeyId: news.kmsKeyId,
              ClientRequestToken: writeValue ? rotationToken : undefined,
              ...valuePayload,
            });
            if (writeValue) writtenVersionId = updated.VersionId;
          }

          // Sync tags — diff observed cloud tags against desired.
          const observedTags = toTagRecord(observed.Tags);
          const { removed, upsert } = diffTags(observedTags, desiredTags);

          if (upsert.length > 0) {
            yield* secretsmanager.tagResource({
              SecretId: secretArn,
              Tags: upsert,
            });
          }

          if (removed.length > 0) {
            yield* secretsmanager.untagResource({
              SecretId: secretArn,
              TagKeys: removed,
            });
          }

          // Sync the resource-based policy — diff the observed policy
          // against the desired one (both canonicalized via
          // `normalizePolicyDocument`) so a re-deploy of an equivalent
          // document is a no-op API-wise.
          const desiredPolicy =
            news.resourcePolicy === undefined
              ? undefined
              : typeof news.resourcePolicy === "string"
                ? news.resourcePolicy
                : stringifyPolicyDocument(news.resourcePolicy);
          const observedPolicy = yield* secretsmanager
            .getResourcePolicy({ SecretId: secretArn })
            .pipe(
              Effect.map((response) => response.ResourcePolicy),
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );

          if (desiredPolicy !== undefined) {
            // AWS checks `BlockPublicPolicy` only on the call that carries it
            // and never stores it, so re-put the policy whenever the check is
            // on: enabling it must catch a public policy already attached.
            if (
              news.blockPublicPolicy === true ||
              observedPolicy === undefined ||
              normalizePolicyDocument(observedPolicy) !== normalizePolicyDocument(desiredPolicy)
            ) {
              yield* secretsmanager.putResourcePolicy({
                SecretId: secretArn,
                ResourcePolicy: desiredPolicy,
                BlockPublicPolicy: news.blockPublicPolicy,
              });
            }
          } else if (observedPolicy !== undefined) {
            yield* secretsmanager
              .deleteResourcePolicy({ SecretId: secretArn })
              .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.void));
          }

          yield* session.note(secretArn);
          // DescribeSecret lags writes (and a just-restored secret), so poll
          // until it reflects the description written above.
          const final = yield* secretsmanager.describeSecret({ SecretId: secretArn }).pipe(
            Effect.retry({
              while: (e) => e._tag === "ResourceNotFoundException",
              schedule: Schedule.spaced("1 second"),
              times: 10,
            }),
            Effect.repeat({
              until: (described) =>
                news.description === undefined || described.Description === news.description,
              schedule: Schedule.spaced("1 second"),
              times: 10,
            }),
          );
          const attributes = yield* observeSecretAttributes({
            ...final,
            ARN: secretArn,
            Name: observed.Name,
          });
          return {
            ...attributes,
            // DescribeSecret can lag a just-written value.
            versionId: writtenVersionId ?? attributes.versionId,
            tags: desiredTags,
          };
        }),
        delete: Effect.fn(function* ({ olds, output }) {
          const recoveryWindowInDays = olds?.recoveryWindowInDays;
          yield* secretsmanager
            .deleteSecret({
              SecretId: output.secretArn,
              ...(recoveryWindowInDays === undefined
                ? { ForceDeleteWithoutRecovery: true }
                : { RecoveryWindowInDays: recoveryWindowInDays }),
            })
            .pipe(
              Effect.catchTags({
                ResourceNotFoundException: () => Effect.void,
                InvalidRequestException: (error) =>
                  isDeletionInProgress(error.message) ? Effect.void : Effect.fail(error),
              }),
            );
          // With a recovery window the secret intentionally stays visible to
          // `DescribeSecret` (scheduled for deletion) until the window ends.
          if (recoveryWindowInDays === undefined) {
            yield* waitForSecretAbsence(output.secretArn);
          }
        }),
        // `listSecrets` returns full secret metadata (ARN, name, description,
        // KMS key, and tags) inline, so we hydrate the exact `read` Attributes
        // shape directly — without fetching plaintext values via
        // `getSecretValue`. `versionId` is per-value state not surfaced by the
        // list API, so it is `undefined` (matching `read` when there is no
        // prior output).
        list: () =>
          secretsmanager.listSecrets.pages({}).pipe(
            Stream.runCollect,
            Effect.map((chunk) =>
              Array.from(chunk).flatMap((page) =>
                (page.SecretList ?? [])
                  .filter(
                    (
                      entry,
                    ): entry is secretsmanager.SecretListEntry & {
                      ARN: string;
                      Name: string;
                    } => entry.ARN != null && entry.Name != null,
                  )
                  .map((entry) => ({
                    secretArn: entry.ARN,
                    secretName: entry.Name,
                    versionId: undefined,
                    description: entry.Description,
                    kmsKeyId: entry.KmsKeyId,
                    tags: toTagRecord(entry.Tags),
                  })),
              ),
            ),
          ),
      };
    }),
  );
