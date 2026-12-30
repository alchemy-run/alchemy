import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { sameValue } from "./internal/Compare.ts";
import { isInputObject } from "./internal/Input.ts";
import { desiredMetadata, hasOwnMarkers, isAlchemyManaged } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

export interface UserProps {
  /**
   * Name of the database connection (strategy `auth0`) the user signs in
   * with, e.g. a {@link Connection}'s `name`. Auth0 creates a user only on
   * a connection enabled for the application the deploy authenticates as
   * (`AUTH0_CLIENT_ID`). Changing it replaces the user.
   */
  connection: string;
  /** The user's email. Updates in place. */
  email: string;
  /**
   * The user's password. Auth0 never returns it, so Alchemy keeps a hash of
   * the last one it set and sets it again when the value changes. A user
   * adopted with `--adopt` gets this password on its first deploy.
   */
  password: Redacted.Redacted<string>;
  /**
   * Whether the email is marked verified. Auth0 sends no verification email
   * either way.
   * @default true
   */
  emailVerified?: boolean;
  /** Full name. When it is left out, the user's name is left as it is. */
  name?: string;
  /** Given name. When it is left out, it is left as it is. */
  givenName?: string;
  /** Family name. When it is left out, it is left as it is. */
  familyName?: string;
  /** Nickname. When it is left out, it is left as it is. */
  nickname?: string;
  /** URL of the user's picture. When it is left out, it is left as it is. */
  picture?: string;
  /**
   * Whether an administrator blocked the user. When it is left out, it is
   * left as it is.
   */
  blocked?: boolean;
  /**
   * Your own `user_metadata` keys (first level). A key removed here is
   * removed from the user; keys set elsewhere (by the user or an Action) are
   * left alone.
   */
  userMetadata?: Record<string, unknown>;
}

export interface UserAttributes {
  /** ID of the user (`auth0|…`). */
  userId: string;
  /** The user's email. */
  email: string;
  /** Name of the connection the user signs in with. */
  connection: string;
  /** Whether the email is marked verified. */
  emailVerified: boolean;
  /** Full name. */
  name: string | undefined;
  /** Nickname. */
  nickname: string | undefined;
  /** Whether an administrator blocked the user. */
  blocked: boolean;
  /** The `user_metadata` keys the props set, as Auth0 holds them. */
  userMetadata: Record<string, unknown>;
  /**
   * A hash of the password Alchemy last set, salted with the user's ID;
   * `undefined` for a user Alchemy hasn't set a password on yet.
   */
  passwordHash: string | undefined;
}

/** Props for {@link User.lookup}: find a user this stack doesn't manage. */
export type UserLookup =
  | {
      /** The user's ID (`auth0|…`). */
      userId: string;
    }
  | {
      /** The user's email (Auth0 stores it lower case). */
      email: string;
      /** Name of the database connection the user signs in with. */
      connection: string;
    };

export type User = Resource<"Auth0.User", UserProps, UserAttributes, never, Providers, UserLookup>;

/**
 * A user of an Auth0 database connection, made by the stack: an account for
 * a test, a demo or a service, not a person signing up. Its password is set
 * again when it changes, and its email is marked verified so Auth0 sends no
 * email.
 *
 * Alchemy writes its markers (`alchemy::stack`, `alchemy::stage`,
 * `alchemy::id`) in the user's `app_metadata`. A user found by its email
 * without them belongs to someone else and is taken over only with
 * `--adopt`. Changing the connection replaces the user; every other setting
 * updates in place.
 *
 * @see https://auth0.com/docs/manage-users/user-accounts/create-users
 *
 * ### Creating a user
 * **Example:** A test account on a database connection
 * ```typescript
 * // Auth0 creates users only on a connection enabled for the deploy's own
 * // application. Set its client ID here even if you deploy with a stored login.
 * const users = yield* Auth0.Connection("Users", {
 *   strategy: "auth0",
 *   enabledClients: [yield* Config.String("AUTH0_CLIENT_ID")],
 * });
 * const tester = yield* Auth0.User("Tester", {
 *   connection: users.name,
 *   email: "tester@example.com",
 *   password: yield* Config.Redacted("TESTER_PASSWORD"),
 * });
 * ```
 *
 * **Example:** A user with a profile and metadata
 * ```typescript
 * const demo = yield* Auth0.User("Demo", {
 *   connection: users.name,
 *   email: "demo@example.com",
 *   password: Redacted.make("a-long-random-password"),
 *   name: "Demo User",
 *   userMetadata: { plan: "pro" },
 * });
 * ```
 *
 * ### Looking up an existing user
 * `User.lookup` references a user Alchemy doesn't manage. It is read during
 * plan and deploy, never changed or deleted.
 *
 * **Example:** Reference a user by its email
 * ```typescript
 * const admin = Auth0.User.lookup({
 *   email: "admin@example.com",
 *   connection: "Username-Password-Authentication",
 * });
 * ```
 *
 * @resource
 * @product User Management
 */
export const User = Resource<User>("Auth0.User");

type ObservedUser =
  | auth0.GetUserResponseContent
  | auth0.CreateUserResponseContent
  | auth0.UpdateUserResponseContent;

const PAGE_SIZE = 100;

const connectionOf = (user: ObservedUser, fallback: string): string =>
  user.identities?.find((identity) => identity.provider === "auth0")?.connection ??
  user.identities?.[0]?.connection ??
  fallback;

/** The first-level `user_metadata` keys the props set, as Auth0 holds them. */
const managedUserMetadata = (
  observed: { readonly [key: string]: unknown } | undefined,
  props: UserProps | undefined,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.keys(props?.userMetadata ?? {})
      .filter((key) => observed?.[key] !== undefined)
      .map((key) => [key, observed?.[key]]),
  );

const toAttrs = (
  user: ObservedUser,
  props: UserProps | undefined,
  passwordHash: string | undefined,
  fallback: { email: string; connection: string },
): UserAttributes => ({
  userId: user.user_id!,
  email: user.email ?? fallback.email,
  connection: connectionOf(user, fallback.connection),
  emailVerified: user.email_verified ?? false,
  name: user.name,
  nickname: user.nickname,
  blocked: user.blocked ?? false,
  userMetadata: managedUserMetadata(user.user_metadata, props),
  passwordHash,
});

/** Get a user by its ID; `undefined` when missing. */
const getById = (userId: string) =>
  auth0.getUser({ id: userId }).pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined)));

/** The connection's user with this email (Auth0 stores emails lower case). */
const findByEmail = Effect.fn(function* (email: string, connection: string) {
  const users = yield* auth0.getUsersByEmail({ email: email.toLowerCase() });
  return (Array.isArray(users) ? users : []).find(
    (user) =>
      user.user_id !== undefined &&
      (user.identities ?? []).some((identity) => identity.connection === connection),
  ) as ObservedUser | undefined;
});

/** By the ID in state, else by the email in the connection. */
const observe = Effect.fn(function* (
  userId: string | undefined,
  email: string,
  connection: string,
) {
  if (userId !== undefined) {
    const byId = yield* getById(userId);
    if (byId !== undefined) return byId as ObservedUser;
  }
  return yield* findByEmail(email, connection);
});

/** A hash of the password, salted with the user's ID: state never holds the password. */
const hashPassword = (userId: string, password: Redacted.Redacted<string>) =>
  sha256(JSON.stringify(["alchemy:auth0-user-password", userId, reveal(password)]));

/**
 * The `user_metadata` PATCH, or `undefined` when Auth0 already holds it.
 * Auth0 merges first-level keys and removes a key sent as `null`.
 */
const userMetadataPatch = (
  observed: { readonly [key: string]: unknown } | undefined,
  news: UserProps,
  olds: UserProps | undefined,
): Record<string, unknown> | undefined => {
  const desired = news.userMetadata ?? {};
  const removed = Object.keys(olds?.userMetadata ?? {}).filter(
    (key) => !(key in desired) && observed?.[key] !== undefined,
  );
  const changed = Object.entries(desired).filter(
    ([key, value]) => !sameValue(observed?.[key], value),
  );
  if (changed.length === 0 && removed.length === 0) return undefined;
  return {
    ...Object.fromEntries(changed),
    ...Object.fromEntries(removed.map((key) => [key, null])),
  };
};

/** The `app_metadata` PATCH that adds Alchemy's markers, or `undefined` when they are there. */
const markersPatch = (
  observed: { readonly [key: string]: unknown } | undefined,
  markers: Record<string, string>,
): Record<string, string> | undefined => {
  const missing = Object.entries(markers).filter(([key, value]) => observed?.[key] !== value);
  return missing.length === 0 ? undefined : Object.fromEntries(missing);
};

export const UserProvider = () =>
  Provider.succeed(User, {
    stables: ["userId"],
    // A user signs in with a connection: delete the user first.
    nuke: { dependsOn: ["Auth0.Connection"] },

    diff: Effect.fn(function* ({ news, olds }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // A user can't move to another connection. A connection keeps its name
      // across updates, so an unresolved one is a new connection, whose
      // cleanup deletes the old one with its users.
      if (!isResolved(news.connection) || news.connection !== olds.connection) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* (props) {
      const user =
        "userId" in props
          ? yield* getById(props.userId)
          : yield* findByEmail(props.email, props.connection);
      if (user === undefined || user.user_id === undefined) return undefined;
      return toAttrs(user, undefined, undefined, {
        email: "email" in props ? props.email : "",
        connection: "connection" in props ? props.connection : "",
      });
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      // Props of an interrupted create can hold holes where unresolved
      // references were stripped: without a string email and connection
      // there is no identity to find.
      const email = output?.email ?? olds?.email;
      const connection = output?.connection ?? olds?.connection;
      if (output === undefined && (typeof email !== "string" || typeof connection !== "string")) {
        return undefined;
      }
      const user = yield* observe(output?.userId, email ?? "", connection ?? "");
      if (user === undefined) return undefined;
      const attrs = toAttrs(user, olds, output?.passwordHash, {
        email: email ?? "",
        connection: connection ?? "",
      });
      return user.user_id === output?.userId || (yield* hasOwnMarkers(id, user.app_metadata))
        ? attrs
        : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      // Only users carrying Alchemy's markers: a tenant's people are never listed.
      const users = yield* auth0.getUsers
        .items({
          q: "_exists_:app_metadata.alchemy\\:\\:id",
          search_engine: "v3",
          per_page: PAGE_SIZE,
        })
        .pipe(Stream.runCollect);
      return (Array.from(users) as ObservedUser[])
        .filter((user) => user.user_id !== undefined && isAlchemyManaged(user.app_metadata))
        .map((user) => toAttrs(user, undefined, undefined, { email: "", connection: "" }));
    }),

    reconcile: Effect.fn(function* ({ id, news, olds, output }) {
      const markers = yield* desiredMetadata(id, undefined);
      const emailVerified = news.emailVerified ?? true;
      const profile = {
        ...(news.name !== undefined ? { name: news.name } : {}),
        ...(news.givenName !== undefined ? { given_name: news.givenName } : {}),
        ...(news.familyName !== undefined ? { family_name: news.familyName } : {}),
        ...(news.nickname !== undefined ? { nickname: news.nickname } : {}),
        ...(news.picture !== undefined ? { picture: news.picture } : {}),
        ...(news.blocked !== undefined ? { blocked: news.blocked } : {}),
      };

      // Observe: by the ID in state, else by the email in the connection.
      let user: ObservedUser | undefined = yield* observe(
        output?.userId,
        output?.email ?? news.email,
        news.connection,
      );
      let passwordSet = false;

      // Ensure: create with everything. A concurrent create of the same
      // email answers 409: observe the winner.
      if (user === undefined) {
        const created = yield* auth0
          .createUser({
            connection: news.connection,
            email: news.email,
            password: news.password,
            email_verified: emailVerified,
            verify_email: false,
            ...profile,
            ...(news.userMetadata !== undefined ? { user_metadata: news.userMetadata } : {}),
            app_metadata: markers,
          })
          .pipe(
            Effect.map((made) => ({ user: made as ObservedUser, fresh: true })),
            Effect.catchTag("Conflict", (conflict) =>
              findByEmail(news.email, news.connection).pipe(
                Effect.flatMap((found) =>
                  found === undefined
                    ? Effect.fail(conflict)
                    : Effect.succeed({ user: found, fresh: false }),
                ),
              ),
            ),
          );
        user = created.user;
        passwordSet = created.fresh;
      }
      const userId = user.user_id!;

      // Sync: PATCH only what differs from what Auth0 holds.
      const update: Omit<auth0.UpdateUserRequest, "id"> = {};
      if ((user.email ?? "").toLowerCase() !== news.email.toLowerCase()) {
        update.email = news.email;
        update.verify_email = false;
      }
      if ((user.email_verified ?? false) !== emailVerified || update.email !== undefined) {
        update.email_verified = emailVerified;
      }
      for (const [key, value] of Object.entries(profile)) {
        if (!sameValue((user as Record<string, unknown>)[key], value)) {
          (update as Record<string, unknown>)[key] = value;
        }
      }
      const metadata = userMetadataPatch(user.user_metadata, news, olds);
      if (metadata !== undefined) update.user_metadata = metadata;
      const appMetadata = markersPatch(user.app_metadata, markers);
      if (appMetadata !== undefined) update.app_metadata = appMetadata;
      if (Object.keys(update).length > 0) {
        // Email and verification are a database connection's own fields.
        user = yield* auth0.updateUser({ id: userId, connection: news.connection, ...update });
      }

      // The password, when it changed since Alchemy last set it. Sent on its
      // own: Auth0 refuses a password and an email in one update.
      const passwordHash = yield* hashPassword(userId, news.password);
      if (!passwordSet && output?.passwordHash !== passwordHash) {
        yield* auth0.updateUser({
          id: userId,
          connection: news.connection,
          password: news.password,
        });
      }

      return toAttrs(user, news, passwordHash, { email: news.email, connection: news.connection });
    }),

    delete: Effect.fn(function* ({ output }) {
      // Auth0 answers 204 for a user that is already gone.
      yield* auth0.deleteUser({ id: output.userId });
    }),
  });
