import * as control from "@distilled.cloud/aws/credentialbroker-control";
import { Unowned } from "alchemy/AdoptPolicy";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createInternalTags, hasAlchemyTags } from "alchemy/Tags";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { Providers } from "../Providers.ts";
import {
  CredentialBrokerProvisioningFailed,
  isTransitional,
  readCredentialBrokerTags,
  retryWhileConflict,
  syncCredentialBrokerTags,
} from "./internal.ts";

export interface CredentialProviderPoolProps {
  /**
   * Name of the pool. If omitted, a deterministic name is generated from the
   * app, stage and logical ID. Changing it renames the pool in place.
   */
  name?: string;
  /**
   * Identifier of a customer managed KMS key that encrypts the credentials
   * the pool's providers cache. A provider follows the pool's key unless it
   * sets its own, so changing the key moves every inheriting provider onto
   * it. Deploying needs `kms:CreateGrant` and `kms:DescribeKey` on the key.
   * @default the service-owned key
   */
  kmsKeyIdentifier?: string;
  /**
   * ARN of an IAM Identity Center instance to associate with the pool.
   * Removing it disassociates the instance.
   */
  identityCenterInstanceArn?: string;
  /**
   * Tags to apply to the pool. Merged with internal Alchemy tags.
   */
  tags?: Record<string, string>;
}

export interface CredentialProviderPool extends Resource<
  "AWS.CredentialBroker.CredentialProviderPool",
  CredentialProviderPoolProps,
  {
    /**
     * The service-generated identifier of the pool.
     */
    credentialProviderPoolId: string;
    /**
     * The ARN of the pool.
     */
    credentialProviderPoolArn: string;
    /**
     * Name of the pool.
     */
    name: string;
    /**
     * Status of the pool, `READY` once a deploy returns.
     */
    status: string;
    /**
     * The customer managed KMS key encrypting the pool's credentials, or
     * `undefined` when the pool uses the service-owned key.
     */
    kmsKeyIdentifier: string | undefined;
    /**
     * ARN of the associated IAM Identity Center instance, if any.
     */
    identityCenterInstanceArn: string | undefined;
    /**
     * ARN of the IAM Identity Center application the service created for the
     * association, if any.
     */
    identityCenterApplicationArn: string | undefined;
  },
  never,
  Providers,
  CredentialProviderPoolLookup
> {}

/**
 * Props for {@link CredentialProviderPool.lookup}: find a pool this stack
 * doesn't manage, in the ambient account and region.
 */
export type CredentialProviderPoolLookup =
  | {
      /** The id or ARN of the existing pool. */
      credentialProviderPoolId: string;
    }
  | {
      /** The exact name of the existing pool. */
      name: string;
    };

/**
 * An AWS Credential Broker credential provider pool: the container for
 * credential providers, and the place their encryption is configured.
 *
 * Provisioning is asynchronous. A deploy waits for the pool to reach `READY`
 * and a destroy waits until it is gone.
 *
 * ### Creating Pools
 * **Example:** A pool encrypted with the service-owned key
 * ```typescript
 * import * as AWS from "@alchemy.run/aws";
 *
 * const pool = yield* AWS.CredentialBroker.CredentialProviderPool("Credentials");
 * ```
 *
 * **Example:** A pool encrypted with your own KMS key
 * ```typescript
 * const key = yield* AWS.KMS.Key("CredentialsKey");
 *
 * const pool = yield* AWS.CredentialBroker.CredentialProviderPool("Credentials", {
 *   kmsKeyIdentifier: key.keyArn,
 * });
 * ```
 *
 * ### Adding Providers
 * **Example:** An API key provider in the pool
 * ```typescript
 * const openai = yield* AWS.CredentialBroker.CredentialProvider("OpenAI", {
 *   credentialProviderPoolId: pool.credentialProviderPoolId,
 *   apiKey: Redacted.make("sk-..."),
 * });
 * ```
 *
 * ### Looking up an existing pool
 * `CredentialProviderPool.lookup` references a pool Alchemy doesn't manage,
 * found by id or by name. It is read during plan/deploy and never created,
 * updated or deleted.
 *
 * **Example:** Reference an existing pool
 * ```typescript
 * const shared = AWS.CredentialBroker.CredentialProviderPool.lookup({ name: "shared" });
 *
 * const provider = yield* AWS.CredentialBroker.CredentialProvider("OpenAI", {
 *   credentialProviderPoolId: shared.credentialProviderPoolId,
 *   apiKey: Redacted.make("sk-..."),
 * });
 * ```
 *
 * @resource
 */
export const CredentialProviderPool = Resource<CredentialProviderPool>(
  "AWS.CredentialBroker.CredentialProviderPool",
);

export const CredentialProviderPoolProvider = () =>
  Provider.effect(
    CredentialProviderPool,
    Effect.gen(function* () {
      const createName = Effect.fn(function* (
        id: string,
        props: Pick<CredentialProviderPoolProps, "name">,
      ) {
        return props.name ?? (yield* createPhysicalName({ id, maxLength: 64 }));
      });

      const getPool = Effect.fn(function* (credentialProviderPoolIdentifier: string) {
        return yield* control
          .getCredentialProviderPool({ credentialProviderPoolIdentifier })
          .pipe(Effect.catchTag("ResourceNotFoundException", () => Effect.undefined));
      });

      // `nameContains` is a substring filter, so match the exact name on top.
      const findByName = Effect.fn(function* (name: string) {
        const summary = yield* control.listCredentialProviderPools
          .items({ nameContains: name })
          .pipe(
            Stream.filter((pool) => pool.name === name && pool.status !== "DELETING"),
            Stream.runHead,
          );
        return summary._tag === "Some"
          ? yield* getPool(summary.value.credentialProviderPoolId)
          : undefined;
      });

      const waitForSettled = Effect.fn(function* (credentialProviderPoolId: string) {
        return yield* getPool(credentialProviderPoolId).pipe(
          Effect.repeat({
            schedule: Schedule.fixed("3 seconds"),
            until: (pool) => pool === undefined || !isTransitional(pool.status),
            times: 40,
          }),
        );
      });

      const toAttributes = (pool: control.GetCredentialProviderPoolResponse) => ({
        credentialProviderPoolId: pool.credentialProviderPoolId,
        credentialProviderPoolArn: pool.credentialProviderPoolArn,
        name: pool.name,
        status: pool.status as string,
        kmsKeyIdentifier: pool.encryptionConfiguration?.customerManaged?.kmsKeyIdentifier,
        identityCenterInstanceArn: pool.identityCenterConfiguration?.idcInstanceArn,
        identityCenterApplicationArn: pool.identityCenterApplicationArn,
      });

      return CredentialProviderPool.Provider.of({
        stables: ["credentialProviderPoolId", "credentialProviderPoolArn"],

        list: () =>
          control.listCredentialProviderPools.items({}).pipe(
            Stream.filter((pool) => pool.status !== "DELETING"),
            Stream.mapEffect((pool) => getPool(pool.credentialProviderPoolId)),
            Stream.runCollect,
            Effect.map((pools) =>
              Array.from(pools)
                .filter((pool) => pool !== undefined)
                .map(toAttributes),
            ),
          ),

        lookup: Effect.fn(function* (props) {
          const pool =
            "name" in props
              ? yield* findByName(props.name)
              : yield* getPool(props.credentialProviderPoolId);
          if (pool === undefined || pool.status === "DELETING") return undefined;
          return toAttributes(pool);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const pool = output?.credentialProviderPoolId
            ? yield* getPool(output.credentialProviderPoolId)
            : yield* findByName(yield* createName(id, olds ?? {}));
          if (pool === undefined || pool.status === "DELETING") return undefined;
          const attrs = toAttributes(pool);
          const tags = yield* readCredentialBrokerTags(pool.credentialProviderPoolArn);
          return (yield* hasAlchemyTags(id, tags)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const props = news ?? {};
          // An explicit name is the user's; a generated one is kept as first
          // generated, so a change to the generator never renames the pool.
          const name = props.name ?? output?.name ?? (yield* createName(id, props));
          const desiredTags = { ...props.tags, ...(yield* createInternalTags(id)) };
          const desiredEncryption: control.EncryptionConfiguration =
            props.kmsKeyIdentifier === undefined
              ? { serviceManaged: {} }
              : { customerManaged: { kmsKeyIdentifier: props.kmsKeyIdentifier } };

          // 1. Observe: the cloud is authoritative, `output` only caches the id.
          let pool = output?.credentialProviderPoolId
            ? yield* getPool(output.credentialProviderPoolId)
            : undefined;
          if (pool === undefined || pool.status === "DELETING") {
            pool = yield* findByName(name);
          }

          // 2. Ensure: create if missing, and treat a name conflict as a race.
          if (pool === undefined) {
            pool = yield* control
              .createCredentialProviderPool({
                name,
                encryptionConfiguration: desiredEncryption,
                identityCenterConfiguration: props.identityCenterInstanceArn
                  ? { idcInstanceArn: props.identityCenterInstanceArn }
                  : undefined,
                tags: desiredTags,
              })
              .pipe(Effect.catchTag("ConflictException", () => findByName(name)));
          }
          if (pool === undefined) {
            return yield* new CredentialBrokerProvisioningFailed({
              message: `credential provider pool '${name}' was neither created nor found`,
            });
          }

          const settle = Effect.fn(function* (credentialProviderPoolId: string) {
            const settled = yield* waitForSettled(credentialProviderPoolId);
            if (settled === undefined || settled.status !== "READY") {
              return yield* new CredentialBrokerProvisioningFailed({
                message: `credential provider pool '${name}' is ${settled?.status ?? "gone"}${
                  settled?.statusReason ? `: ${settled.statusReason}` : ""
                }`,
              });
            }
            return settled;
          });
          pool = yield* settle(pool.credentialProviderPoolId);

          // 3. Sync: send only what differs from the observed pool.
          const observedKey = pool.encryptionConfiguration?.customerManaged?.kmsKeyIdentifier;
          const observedInstance = pool.identityCenterConfiguration?.idcInstanceArn;
          const update: Omit<
            control.UpdateCredentialProviderPoolRequest,
            "credentialProviderPoolIdentifier"
          > = {
            name: pool.name === name ? undefined : name,
            encryptionConfiguration:
              observedKey === props.kmsKeyIdentifier ? undefined : desiredEncryption,
            identityCenterUpdate:
              observedInstance === props.identityCenterInstanceArn
                ? undefined
                : props.identityCenterInstanceArn
                  ? { associate: { idcInstanceArn: props.identityCenterInstanceArn } }
                  : { disassociate: {} },
          };
          if (
            update.name !== undefined ||
            update.encryptionConfiguration !== undefined ||
            update.identityCenterUpdate !== undefined
          ) {
            yield* control
              .updateCredentialProviderPool({
                credentialProviderPoolIdentifier: pool.credentialProviderPoolId,
                ...update,
              })
              .pipe(retryWhileConflict);
            pool = yield* settle(pool.credentialProviderPoolId);
          }

          yield* syncCredentialBrokerTags(pool.credentialProviderPoolArn, desiredTags);

          // 4. Return what the pool is now.
          yield* session.note(pool.credentialProviderPoolId);
          return toAttributes(pool);
        }),

        // Deletion is asynchronous. Wait until the pool is gone, so the same
        // name can be created again right away.
        delete: Effect.fn(function* ({ output }) {
          yield* control
            .deleteCredentialProviderPool({
              credentialProviderPoolIdentifier: output.credentialProviderPoolId,
            })
            .pipe(
              retryWhileConflict,
              Effect.catchTag("ResourceNotFoundException", () => Effect.undefined),
            );
          yield* getPool(output.credentialProviderPoolId).pipe(
            Effect.repeat({
              schedule: Schedule.fixed("3 seconds"),
              until: (pool) => pool === undefined,
              times: 30,
            }),
          );
        }),
      });
    }),
  );
