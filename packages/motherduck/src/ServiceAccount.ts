import * as motherduck from "@distilled.cloud/motherduck/motherduck";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { Providers } from "./Providers.ts";

/** The username is held by a person, or the account vanished right after its create. */
export class ServiceAccountUnavailable extends Data.TaggedError("ServiceAccountUnavailable")<{
  readonly username: string;
  readonly message: string;
}> {}

/** Size of a Duckling, MotherDuck's compute instance. */
export type DucklingSize = "pulse" | "standard" | "jumbo" | "mega" | "giga";

/** The Duckling settings a {@link ServiceAccount} manages. A setting left out keeps its current value. */
export interface DucklingProps {
  /** The read-write Duckling, which runs the account's own queries. */
  readWrite?: {
    /** Size of the read-write Duckling. */
    instanceSize?: DucklingSize;
    /** Seconds the Duckling stays up after its last query, 60 to 86400. */
    cooldownSeconds?: number;
  };
  /** The pool of read-scaling Ducklings that serve `read_scaling` tokens. */
  readScaling?: {
    /** Size of each read-scaling Duckling. */
    instanceSize?: DucklingSize;
    /** Number of Ducklings in the pool, at most 64. */
    flockSize?: number;
    /** Seconds a read-scaling Duckling stays up after its last query, 60 to 86400. */
    cooldownSeconds?: number;
  };
}

/** The Duckling configuration MotherDuck reports for an account. */
export interface DucklingAttributes {
  /** The read-write Duckling. */
  readWrite: {
    /** Size of the read-write Duckling. */
    instanceSize: DucklingSize;
    /** Seconds the Duckling stays up after its last query, when one is set. */
    cooldownSeconds: number | undefined;
  };
  /** The pool of read-scaling Ducklings. */
  readScaling: {
    /** Size of each read-scaling Duckling. */
    instanceSize: DucklingSize;
    /** Number of Ducklings in the pool. */
    flockSize: number;
    /** Seconds a read-scaling Duckling stays up after its last query, when one is set. */
    cooldownSeconds: number | undefined;
  };
}

export interface ServiceAccountProps {
  /**
   * Username of the service account, unique in the organization whatever
   * its letter case. It starts with a letter and holds only letters, digits
   * and underscores, at most 255 characters.
   *
   * It is required: the account outlives the stack, so a generated name
   * would leave one more account behind on every destroy and redeploy.
   *
   * Changing it creates a new account. The old account is left in place.
   */
  username: string;
  /**
   * Duckling (compute) configuration of the account. A setting left out
   * keeps its current value; without `duckling`, Alchemy leaves the
   * configuration alone.
   */
  duckling?: DucklingProps;
}

export interface ServiceAccountAttributes {
  /** UUID of the service account. */
  id: string;
  /** Username of the service account. */
  username: string;
  /** Roles the account holds in the organization, e.g. `["explorer"]`. */
  roles: string[];
  /** The account's Duckling configuration, as MotherDuck reports it. */
  duckling: DucklingAttributes;
}

/**
 * Props for {@link ServiceAccount.lookup}: find an account this stack
 * doesn't manage by its username.
 */
export interface ServiceAccountLookup {
  /** Username of the existing service account. */
  username: string;
}

export type ServiceAccount = Resource<
  "MotherDuck.ServiceAccount",
  ServiceAccountProps,
  ServiceAccountAttributes,
  never,
  Providers,
  ServiceAccountLookup
>;

/**
 * A MotherDuck service account: a user of the organization that an app or
 * a job signs in as, with its own databases and Ducklings. Mint its
 * credentials with {@link AccessToken}. The deploying token must belong to
 * an organization Admin.
 *
 * :::warning
 * **Alchemy never deletes a service account.** Deleting one permanently
 * deletes its databases and data, so `alchemy destroy`, removing the
 * resource, and replacing it (a changed `username`) only stop tracking the
 * account and log a warning. `RemovalPolicy.destroy()` does not change
 * this. To delete an account, do it yourself: Settings → Service Accounts
 * in the MotherDuck UI, or `DELETE /v1/users/{username}` on the REST API.
 * :::
 *
 * Because the account outlives the stack, `username` is required: you
 * choose a name that a later deploy finds again.
 * @see https://motherduck.com/docs/key-tasks/service-accounts-guide/
 *
 * ### Creating a Service Account
 * **Example:** Account with its username
 * ```typescript
 * const reporting = yield* MotherDuck.ServiceAccount("Reporting", {
 *   username: "reporting",
 * });
 * ```
 *
 * **Example:** Mint a token for the account
 * ```typescript
 * const token = yield* MotherDuck.AccessToken("ReportingToken", {
 *   serviceAccount: reporting.username,
 * });
 * ```
 *
 * ### Configuring Ducklings
 * **Example:** A larger read-write Duckling and a read-scaling pool of two
 * ```typescript
 * const reporting = yield* MotherDuck.ServiceAccount("Reporting", {
 *   username: "reporting",
 *   duckling: {
 *     readWrite: { instanceSize: "jumbo" },
 *     readScaling: { instanceSize: "standard", flockSize: 2 },
 *   },
 * });
 * ```
 *
 * ### Redeploying after a destroy
 * `alchemy destroy` forgets the account but leaves it in MotherDuck. The
 * next deploy finds the `username` taken by an account that is not in its
 * state, and MotherDuck has no tags to say who created it, so the deploy
 * stops with `OwnedBySomeoneElse` instead of taking it over. The same
 * happens for any `username` that already exists in the organization.
 * Adopt the account to continue with it and its data.
 *
 * **Example:** Adopt for one deploy
 * ```sh
 * alchemy deploy --adopt
 * ```
 *
 * **Example:** Always adopt this account
 * ```typescript
 * import { adopt } from "alchemy/AdoptPolicy";
 *
 * const reporting = yield* MotherDuck.ServiceAccount("Reporting", {
 *   username: "reporting",
 * }).pipe(adopt(true));
 * ```
 *
 * ### Deleting an account
 * Alchemy never does this for you. Deleting an account permanently deletes
 * its databases, shares and tokens. Destroy the stack first, then delete
 * the account in the MotherDuck UI under Settings → Service Accounts, or
 * through the REST API with the token of an organization Admin.
 *
 * **Example:** Delete an account through the REST API
 * ```sh
 * curl -X DELETE https://api.motherduck.com/v1/users/reporting \
 *   -H "Authorization: Bearer $MOTHERDUCK_TOKEN"
 * ```
 *
 * ### Looking up an existing account
 * `ServiceAccount.lookup` references an account Alchemy doesn't manage. It
 * is read during plan/deploy, never created or updated.
 *
 * **Example:** Mint a token for an existing account
 * ```typescript
 * const etl = MotherDuck.ServiceAccount.lookup({ username: "etl" });
 * const token = yield* MotherDuck.AccessToken("EtlToken", {
 *   serviceAccount: etl.username,
 * });
 * ```
 *
 * @resource
 * @product Service Account
 */
export const ServiceAccount = Resource<ServiceAccount>("MotherDuck.ServiceAccount");

/** Usernames are unique whatever their letter case. */
const sameUsername = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const toDuckling = (config: motherduck.GetDucklingConfigResponse): DucklingAttributes => ({
  readWrite: {
    instanceSize: config.read_write.instance_size,
    cooldownSeconds: config.read_write.cooldown_seconds,
  },
  readScaling: {
    instanceSize: config.read_scaling.instance_size,
    flockSize: config.read_scaling.flock_size,
    cooldownSeconds: config.read_scaling.cooldown_seconds,
  },
});

export const ServiceAccountProvider = () =>
  Provider.effect(
    ServiceAccount,
    Effect.gen(function* () {
      // The API has no get-by-username, so scan the organization's users.
      const observe = (username: string) =>
        motherduck.listUsers.items({ limit: 100 }).pipe(
          Stream.filter((user) => sameUsername(user.username, username)),
          Stream.runHead,
          Effect.map((found) => (found._tag === "Some" ? found.value : undefined)),
        );

      const attributes = Effect.fn(function* (user: motherduck.ListUsersResponseUsersItem) {
        const config = yield* motherduck.getDucklingConfig({ username: user.username });
        return {
          id: user.id,
          username: user.username,
          roles: [...user.roles],
          duckling: toDuckling(config),
        } satisfies ServiceAccountAttributes;
      });

      const find = Effect.fn(function* (username: string) {
        const user = yield* observe(username);
        // An account deleted between the two calls is gone.
        return user?.is_service_account
          ? yield* attributes(user).pipe(Effect.catchTag("NotFound", () => Effect.undefined))
          : undefined;
      });

      return {
        stables: ["id", "username"],
        diff: Effect.fn(function* ({ olds, news, output }) {
          if (!isResolved(news)) return undefined;
          if (!sameUsername(news.username, output?.username ?? olds.username)) {
            return { action: "replace" } as const;
          }
        }),
        lookup: ({ username }) => find(username),
        read: Effect.fn(function* ({ olds, output, previous }) {
          const username = output?.username ?? olds.username;
          const attrs = yield* find(username);
          if (!attrs) return undefined;
          // MotherDuck has no tags: an account this stack holds no state for
          // may be anyone's, so taking it over needs `--adopt`.
          const ours =
            output !== undefined ||
            (previous !== undefined && sameUsername(previous.username, username));
          return ours ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          const username = output?.username ?? news.username;

          // Observe
          let user = yield* observe(username);

          // Ensure
          if (!user) {
            yield* session.note(`Creating service account ${username}...`);
            yield* motherduck
              .createServiceAccount({ username })
              .pipe(Effect.catchTag("ServiceAccountAlreadyExists", () => Effect.void));
            user = yield* observe(username);
          }
          if (!user?.is_service_account) {
            return yield* new ServiceAccountUnavailable({
              username,
              message: user
                ? `MotherDuck user ${username} is a person, not a service account`
                : `MotherDuck service account ${username} vanished after create`,
            });
          }

          // Sync the Duckling configuration against the observed one. The API
          // replaces the whole configuration, so the sizes are always sent;
          // a cooldown is sent only when declared, and is otherwise the
          // default of the size.
          const observed = yield* motherduck.getDucklingConfig({ username: user.username });
          const want = news.duckling;
          const desired = {
            read_write: {
              instance_size: want?.readWrite?.instanceSize ?? observed.read_write.instance_size,
              cooldown_seconds: want?.readWrite?.cooldownSeconds,
            },
            read_scaling: {
              instance_size: want?.readScaling?.instanceSize ?? observed.read_scaling.instance_size,
              flock_size: want?.readScaling?.flockSize ?? observed.read_scaling.flock_size,
              cooldown_seconds: want?.readScaling?.cooldownSeconds,
            },
          };
          const drifted =
            desired.read_write.instance_size !== observed.read_write.instance_size ||
            desired.read_scaling.instance_size !== observed.read_scaling.instance_size ||
            desired.read_scaling.flock_size !== observed.read_scaling.flock_size ||
            (desired.read_write.cooldown_seconds !== undefined &&
              desired.read_write.cooldown_seconds !== observed.read_write.cooldown_seconds) ||
            (desired.read_scaling.cooldown_seconds !== undefined &&
              desired.read_scaling.cooldown_seconds !== observed.read_scaling.cooldown_seconds);
          const config = drifted
            ? yield* session
                .note(`Configuring Ducklings of ${user.username}...`)
                .pipe(
                  Effect.andThen(
                    motherduck.setDucklingConfig({ username: user.username, config: desired }),
                  ),
                )
            : observed;

          return {
            id: user.id,
            username: user.username,
            roles: [...user.roles],
            duckling: toDuckling(config),
          };
        }),
        // `delete` never removes the account, so an account-wide teardown
        // must not report it deleted.
        nuke: { skip: true },
        // Deleting a service account permanently deletes its data, so this
        // never calls the API, whatever the removal policy.
        delete: Effect.fn(function* ({ output }) {
          yield* Effect.logWarning(
            `MotherDuck service account "${output.username}" (${output.id}) was removed from state but still exists, with its data. Alchemy never deletes service accounts; delete it in the MotherDuck UI if it is no longer needed, or redeploy with --adopt to manage it again.`,
          );
        }),
      };
    }),
  );
