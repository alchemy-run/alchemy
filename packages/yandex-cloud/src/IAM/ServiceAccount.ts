import * as iam from "@distilled.cloud/yandex-cloud/iam_service_account";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource, type ResourceBinding } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { type AccessGrant, normalizeGrants, syncGrants } from "../AccessBindings.ts";
import { YandexCloudEnvironment } from "../Environment.ts";
import {
  desiredLabels,
  diffLabels,
  hasAlchemyLabels,
  isAlchemyOwned,
  labelRecord,
  stripInternalLabels,
} from "../Labels.ts";
import { waitOperation } from "../Operation.ts";
import type { Providers } from "../Providers.ts";

export interface ServiceAccountProps {
  /**
   * Name of the service account, unique in the folder: 3-63 lowercase
   * letters, digits and hyphens, starting with a letter. If omitted, a
   * unique name is generated from the stack, stage and logical id. A
   * rename updates the account in place.
   */
  name?: string;
  /** Description of the service account. */
  description?: string;
  /**
   * User-defined labels. Alchemy's ownership labels are merged in
   * automatically.
   */
  labels?: Record<string, string>;
}

export interface ServiceAccount extends Resource<
  "YandexCloud.IAM.ServiceAccount",
  ServiceAccountProps,
  {
    /** The service account's id, e.g. `ajej3ukfrqe0827jdi6g`. */
    serviceAccountId: string;
    /** The service account's name. */
    name: string;
    /** The folder the service account belongs to. */
    folderId: string;
    /** The description of the service account. */
    description: string;
    /** User-defined labels (Alchemy's ownership labels stripped). */
    labels: Record<string, string>;
    /**
     * The roles bindings granted this account on other resources, as last
     * applied, so a later deploy can revoke the ones no binding asks for.
     */
    accessBindings: AccessGrant[];
  },
  {
    /**
     * Roles contributed by bindings (a capability granting this account
     * `storage.uploader` on a bucket, say). Each is assigned on its own
     * resource, never on the folder.
     */
    accessBindings?: AccessGrant[];
  },
  Providers,
  ServiceAccountLookup
> {}

/**
 * Props for {@link ServiceAccount.lookup}: find a service account this
 * stack doesn't manage, in the profile's folder, by its name or id.
 */
export type ServiceAccountLookup =
  | {
      /** The name of the existing service account. */
      name: string;
    }
  | {
      /** The id of the existing service account. */
      serviceAccountId: string;
    };

/**
 * A Yandex Cloud IAM service account: the identity Cloud Functions,
 * containers and VMs run as.
 *
 * Capabilities bound to a host grant its service account a role on one
 * resource (e.g. `storage.uploader` on one bucket); the account records the
 * roles it was granted and revokes the ones no binding asks for any more,
 * the way an AWS role folds binding policy statements into its inline
 * policy.
 *
 * ### Creating a Service Account
 * **Example:** Generated name
 * ```typescript
 * const account = yield* YandexCloud.IAM.ServiceAccount("Worker", {});
 * ```
 *
 * **Example:** Explicit name, description and labels
 * ```typescript
 * const account = yield* YandexCloud.IAM.ServiceAccount("Worker", {
 *   name: "orders-worker",
 *   description: "Runs the orders worker",
 *   labels: { team: "orders" },
 * });
 * ```
 *
 * ### Looking up an existing service account
 * `ServiceAccount.lookup` references an account Alchemy doesn't manage. It
 * is read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Reference an existing account
 * ```typescript
 * const deployer = YandexCloud.IAM.ServiceAccount.lookup({ name: "ci-deployer" });
 * ```
 *
 * @resource
 */
export const ServiceAccount = Resource<ServiceAccount>("YandexCloud.IAM.ServiceAccount");

/** The service account did not show up after it was created. */
export class ServiceAccountNotResolved extends Data.TaggedError(
  "YandexCloud.IAM.ServiceAccountNotResolved",
)<{ readonly resourceName: string }> {}

type Observed = iam.ServiceAccount;

const toAttrs = (account: Observed, accessBindings: AccessGrant[]) => ({
  serviceAccountId: account.id,
  name: account.name,
  folderId: account.folderId,
  description: account.description,
  labels: stripInternalLabels(account.labels),
  accessBindings,
});

const toName = (id: string, props: { name?: string } = {}) =>
  props.name
    ? Effect.succeed(props.name)
    : createPhysicalName({ id, maxLength: 63, lowercase: true });

const getById = (serviceAccountId: string) =>
  iam
    .getServiceAccount({ serviceAccountId })
    .pipe(Effect.catchTag("NotFound", () => Effect.undefined));

const findByName = (folderId: string, name: string) =>
  iam.listServiceAccounts.items({ folderId, filter: `name="${name}"` }).pipe(
    Stream.filter((account) => account.name === name),
    Stream.runHead,
    Effect.map((head) => (head._tag === "Some" ? head.value : undefined)),
  );

/** The account by its recorded id, else by its name in the folder. */
const observe = Effect.fn(function* (input: {
  serviceAccountId?: string;
  folderId: string;
  name: string;
}) {
  if (input.serviceAccountId !== undefined) {
    const byId = yield* getById(input.serviceAccountId);
    if (byId !== undefined) return byId;
  }
  return yield* findByName(input.folderId, input.name);
});

/** The grants every live binding asks for. */
const boundGrants = (bindings: ReadonlyArray<ResourceBinding<ServiceAccount["Binding"]>>) =>
  normalizeGrants(
    bindings
      .filter((binding) => (binding as { action?: string }).action !== "delete")
      .flatMap((binding) => binding.data?.accessBindings ?? []),
  );

export const ServiceAccountProvider = () =>
  Provider.effect(
    ServiceAccount,
    Effect.gen(function* () {
      return {
        stables: ["serviceAccountId", "folderId"],

        diff: Effect.fn(function* ({ news }) {
          if (!isResolved(news)) return undefined;
          // Name, description and labels all update in place.
          return undefined;
        }),

        list: () =>
          Effect.gen(function* () {
            const { folderId } = yield* YandexCloudEnvironment.current;
            const accounts = yield* iam.listServiceAccounts.items({ folderId }).pipe(
              Stream.runCollect,
              Effect.map((chunk) => Array.from(chunk)),
            );
            return accounts
              .filter((account) => isAlchemyOwned(account.labels))
              .map((account) => toAttrs(account, []));
          }),

        lookup: Effect.fn(function* (props) {
          if ("serviceAccountId" in props) {
            const found = yield* getById(props.serviceAccountId);
            return found === undefined ? undefined : toAttrs(found, []);
          }
          const { folderId } = yield* YandexCloudEnvironment.current;
          const found = yield* findByName(folderId, props.name);
          return found === undefined ? undefined : toAttrs(found, []);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const { folderId } = yield* YandexCloudEnvironment.current;
          const name = output?.name ?? (yield* toName(id, olds ?? {}));
          const found = yield* observe({
            serviceAccountId: output?.serviceAccountId,
            folderId: output?.folderId ?? folderId,
            name,
          });
          if (found === undefined) return undefined;
          const attrs = toAttrs(found, output?.accessBindings ?? []);
          return (yield* hasAlchemyLabels(id, found.labels)) ? attrs : Unowned(attrs);
        }),

        reconcile: Effect.fn(function* ({ id, news = {}, output, bindings, session }) {
          const { folderId } = yield* YandexCloudEnvironment.current;
          const name = yield* toName(id, news);
          const labels = yield* desiredLabels(id, news.labels);
          const description = news.description ?? "";

          // Observe — the recorded id first, then the name in the folder.
          let account = yield* observe({
            serviceAccountId: output?.serviceAccountId,
            folderId: output?.folderId ?? folderId,
            name: output?.name ?? name,
          });

          // Ensure — create when missing; a concurrent create of the same
          // name surfaces as `ALREADY_EXISTS`, so re-observe.
          if (account === undefined) {
            const started = yield* iam.createServiceAccount({
              folderId,
              name,
              description,
              labels,
            });
            yield* waitOperation(started, { timeout: "1 minute" }).pipe(
              Effect.catchTag("YandexCloud.OperationAlreadyExists", () => Effect.void),
            );
            account = yield* findByName(folderId, name);
            if (account === undefined) {
              return yield* new ServiceAccountNotResolved({ resourceName: name });
            }
          }

          // Sync — name, description and labels against the observed account.
          const { upsert, removed } = diffLabels(labelRecord(account.labels), labels);
          const mask = [
            ...(account.name !== name ? ["name"] : []),
            ...(account.description !== description ? ["description"] : []),
            ...(upsert.length > 0 || removed.length > 0 ? ["labels"] : []),
          ];
          if (mask.length > 0) {
            const started = yield* iam.updateServiceAccount({
              serviceAccountId: account.id,
              updateMask: mask.join(","),
              name,
              description,
              labels,
            });
            yield* waitOperation(started, { timeout: "1 minute" });
            account = (yield* getById(account.id)) ?? account;
          }

          // Sync — the roles bindings ask for, on their own resources.
          const desired = boundGrants(bindings);
          yield* syncGrants({
            subject: { type: "serviceAccount", id: account.id },
            desired,
            previous: output?.accessBindings ?? [],
          });

          yield* session.note(account.id);
          return toAttrs(account, desired);
        }),

        delete: Effect.fn(function* ({ output }) {
          // Revoke what bindings granted, so no role outlives the account.
          yield* syncGrants({
            subject: { type: "serviceAccount", id: output.serviceAccountId },
            desired: [],
            previous: output.accessBindings,
          });
          const started = yield* iam
            .deleteServiceAccount({ serviceAccountId: output.serviceAccountId })
            .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
          if (started !== undefined) {
            yield* waitOperation(started, { timeout: "1 minute" }).pipe(
              Effect.catchTag("YandexCloud.OperationNotFound", () => Effect.void),
            );
          }
        }),
      };
    }),
  );
