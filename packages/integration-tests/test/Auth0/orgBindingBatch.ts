import * as Auth0 from "@alchemy.run/auth0";
import * as auth0 from "@distilled.cloud/auth0";
import { fromClientCredentials } from "@distilled.cloud/auth0/Credentials";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { distilled } from "./bindingBatch.ts";
import { scenarioEmail, scenarioUserId, scenarioUserKey } from "./fixtures/org-batch.ts";

/**
 * Test side of the organization, group and tenant binding batches: the
 * users their scenarios work on are created out of band, so the Actions
 * carry only the bindings under test (Auth0 caps an Action's code at
 * 100 KB, about seven bindings).
 */

/**
 * The Machine to Machine application a batch creates its scenarios' users
 * through, with `create:users` on the Management API. Auth0 creates a user
 * only through an application the user's connection is enabled for, and
 * the tests' own application is never enabled on anything. It counts as one
 * of the batch's applications.
 */
export const scenarioUsersSetup = (prefix: string) =>
  Effect.gen(function* () {
    const setup = yield* Auth0.Client(`${prefix}UsersSetup`, {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    yield* Auth0.ClientGrant(`${prefix}UsersSetupGrant`, {
      clientId: setup.clientId,
      audience: Output.interpolate`https://${setup.domain}/api/v2/`,
      scope: ["create:users"],
    });
    return setup;
  });

/**
 * A batch's database connection for its scenarios' users, enabled for the
 * setup application ({@link scenarioUsersSetup}). Deleting the connection
 * deletes its users. Declared on the test side: a resource the Action's
 * own module yields costs its bundle about 7 KB.
 */
export const scenarioUsersConnection = (prefix: string) =>
  Effect.gen(function* () {
    const setup = yield* scenarioUsersSetup(prefix);
    const connection = yield* Auth0.Connection(`${prefix}UsersConnection`, {
      strategy: "auth0",
      enabledClients: [setup.clientId],
    });
    return { connection, setup };
  });

/**
 * Enable the setup application on a connection the Action binds (declared
 * in the Action's module with plain props, so it can't name the setup
 * application). Out of band, on a test-owned connection.
 */
export const enableSetupOn = (connectionId: string, setupClientId: string) =>
  distilled(
    auth0.patchClients({ id: connectionId, body: [{ client_id: setupClientId, status: true }] }),
  );

/**
 * Create a scenario's user in the batch's connection, through the setup
 * application ({@link scenarioUsersSetup}), under the user's
 * fixed ID. The one an earlier run left is deleted first (deleting a
 * missing user answers 204). Returns the user's ID.
 */
export const createScenarioUser = (input: {
  readonly domain: string;
  readonly setup: {
    readonly clientId: string;
    readonly clientSecret: Redacted.Redacted<string> | undefined;
  };
  readonly connection: string;
  readonly label: string;
  readonly clientId: string;
}) =>
  Effect.gen(function* () {
    const id = scenarioUserId(input.label, input.clientId);
    yield* deleteScenarioUser(input.label, input.clientId);
    yield* auth0
      .createUser({
        connection: input.connection,
        user_id: scenarioUserKey(input.label, input.clientId),
        email: scenarioEmail(input.label, input.clientId),
        password: Redacted.make(scenarioPassword(input.clientId)),
        email_verified: true,
      })
      .pipe(
        // A new grant can take a moment before its token works.
        Effect.retry({
          while: (error) => error._tag === "TooManyRequests" || error._tag === "TokenRequestFailed",
          schedule: Schedule.spaced("1500 millis"),
          times: 10,
        }),
        Effect.provide(
          fromClientCredentials({
            domain: input.domain,
            clientId: input.setup.clientId,
            clientSecret: input.setup.clientSecret ?? Redacted.make(""),
          }).pipe(Layer.provide(FetchHttpClient.layer)),
        ),
      );
    return id;
  });

/** The password {@link createScenarioUser} gives a scenario's user. */
export const scenarioPassword = (clientId: string) => `Alchemy-${clientId.slice(0, 8)}-9aZ!`;

/** Delete a scenario's user out of band (deleting a missing user answers 204). */
export const deleteScenarioUser = (label: string, clientId: string) =>
  distilled(auth0.deleteUser({ id: scenarioUserId(label, clientId) }));

/** Whether a user is gone (`NotFound`). */
export const userGone = (id: string) =>
  distilled(
    auth0.getUser({ id, fields: "user_id", include_fields: true }).pipe(
      Effect.as("found" as const),
      Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    ),
  );

/** Whether a connection is gone (`ConnectionNotFound`). */
export const connectionGone = (id: string) =>
  distilled(
    auth0.getConnection({ id }).pipe(
      Effect.as("found" as const),
      Effect.catchTag("ConnectionNotFound", () => Effect.succeed("gone" as const)),
    ),
  );

/** Whether an organization is gone (`OrganizationNotFound`). */
export const organizationGone = (id: string) =>
  distilled(
    auth0.getOrganization({ id }).pipe(
      Effect.as("found" as const),
      Effect.catchTag("OrganizationNotFound", () => Effect.succeed("gone" as const)),
    ),
  );
