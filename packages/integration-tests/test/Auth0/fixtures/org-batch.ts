import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";

/**
 * Helpers shared by the organization, group and tenant binding batches
 * (`Organization*Bindings.test.ts`, `Group*Bindings.test.ts`,
 * `Tenant*Bindings.test.ts`). Runtime data is named after the scenario's
 * application, so a retried token finds what an earlier attempt left.
 */

/**
 * The ID of the user a scenario works on: `auth0|<label>-<client id>`. The
 * test creates it out of band before the scenario runs (`createScenarioUser`
 * in `orgBindingBatch.ts`), so the Action carries only the bindings under
 * test (Auth0 caps an Action's code at 100 KB).
 */
export const scenarioUserId = (label: string, clientId: string) =>
  `auth0|${scenarioUserKey(label, clientId)}`;

/** The `user_id` to create a scenario's user with (without the `auth0|` prefix). */
export const scenarioUserKey = (label: string, clientId: string) =>
  `${label}-${clientId.toLowerCase()}`;

/** The address of a scenario's user or invitee: on `example.com`, which never receives mail. */
export const scenarioEmail = (label: string, clientId: string) =>
  `${scenarioUserKey(label, clientId)}@example.com`;

/** The user a scenario works on, from inside the Action. */
export const eventUserId = (label: string, event: Auth0.CredentialsExchangeEvent) =>
  scenarioUserId(label, event.client.client_id);

/**
 * The `key` of every item of a list response: the response itself when it
 * is an array, else its first array member (`{ roles: [...] }`,
 * `{ members: [...], total }`).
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
 * How a call ended: `"ok"`, or the tag of its typed error (with Auth0's
 * message when it is not a not-found, so an unexpected refusal says why).
 * Probes call an operation with an ID that does not exist and expect the
 * not-found tag: a missing scope answers 403 `Forbidden` before the 404.
 */
export const outcome = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.as("ok"),
    Effect.catch((error) =>
      Effect.succeed(
        "message" in error && !error._tag.endsWith("NotFound")
          ? `${error._tag}: ${String(error.message).slice(0, 160)}`
          : error._tag,
      ),
    ),
  );

/** A group ID in Auth0's format (`grp_` + 14–22 base58 characters) that no group has. */
export const MISSING_GROUP_ID = "grp_1111111111111111";
