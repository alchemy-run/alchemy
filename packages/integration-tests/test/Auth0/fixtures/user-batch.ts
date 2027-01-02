import type * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/**
 * Helpers shared by the user binding batches (`User*Bindings.test.ts`).
 * Runtime data is named after the scenario's application, so a retried
 * token finds and replaces what an earlier attempt left.
 */

/** The address of a scenario's user: on `example.com`, which never receives mail. */
export const userEmail = (label: string, event: Auth0.CredentialsExchangeEvent) =>
  `${label}-${event.client.client_id.toLowerCase()}@example.com`;

/** A password the default database policy accepts, the same on every retry. */
export const userPassword = (event: Auth0.CredentialsExchangeEvent) =>
  `Alchemy-${event.client.client_id.slice(0, 8)}-9aZ!`;

/**
 * Create a user in the bound connection under a fixed ID (`auth0|<label>-<client id>`),
 * first deleting the one an earlier attempt left (deleting a missing user
 * answers 204). Returns the user's ID. A fixed ID needs no lookup binding,
 * which keeps the Action under Auth0's 100 KB code limit.
 */
export const freshUser = (
  clients: {
    readonly deleteUser: Auth0.DeleteUserClient;
    readonly createUser: Auth0.CreateUserClient;
  },
  label: string,
  event: Auth0.CredentialsExchangeEvent,
) =>
  Effect.gen(function* () {
    const raw = `${label}-${event.client.client_id.toLowerCase()}`;
    yield* clients.deleteUser({ id: `auth0|${raw}` });
    const created = yield* clients.createUser({
      user_id: raw,
      email: userEmail(label, event),
      password: Redacted.make(userPassword(event)),
      email_verified: true,
    });
    return created.user_id ?? "";
  });

/**
 * The `key` of every item of a list response: the response itself when it
 * is an array, else its first array member (`{ roles: [...] }`,
 * `{ users: [...], total }`).
 */
export const listed = (response: unknown, key: string): Array<string> => {
  const items = Array.isArray(response)
    ? response
    : typeof response === "object" && response !== null
      ? (Object.values(response).find(Array.isArray) ?? [])
      : [];
  return items.flatMap((item: unknown) =>
    typeof item === "object" && item !== null && key in item
      ? [String((item as Record<string, unknown>)[key])]
      : [],
  );
};

/** Whether a list response holds a list (possibly empty). */
export const isList = (response: unknown) =>
  Array.isArray(response) ||
  (typeof response === "object" &&
    response !== null &&
    Object.values(response).some(Array.isArray));

/**
 * A typed error as a report entry: its tag, with Auth0's message unless it
 * is a not-found tag (so an unexpected refusal says why).
 */
export const failure = (error: { readonly _tag: string }) =>
  "message" in error && !error._tag.endsWith("NotFound")
    ? `${error._tag}: ${String(error.message).slice(0, 160)}`
    : error._tag;

/**
 * How a call ended: `"ok"`, or its typed error as {@link failure} reports
 * it. Probes call an operation with an ID that does not exist and expect
 * the not-found tag: a missing scope answers 403 `Forbidden` before the 404.
 */
export const outcome = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.as("ok"),
    Effect.catch((error) => Effect.succeed(failure(error))),
  );
