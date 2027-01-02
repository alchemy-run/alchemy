import { expect } from "bun:test";
import * as Auth0 from "@alchemy.run/auth0";
import { Auth0Auth } from "@alchemy.run/auth0/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/auth0/Credentials";
import * as Test from "@alchemy.run/test/Bun";
import * as auth0 from "@distilled.cloud/auth0";
import * as Alchemy from "alchemy";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import Stack from "../alchemy.run.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Auth0.providers(),
  state: Alchemy.localState(),
});

/**
 * Out-of-band Management API calls, with the same credentials the deploy
 * uses. A throttled call (429) is retried.
 */
const management = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
    Effect.provide(
      fromAuthProvider().pipe(
        Layer.provide(Auth0Auth),
        Layer.provide(ProfileStoreLive),
        Layer.provide(CredentialsStoreLive),
        Layer.provide(FetchHttpClient.layer),
      ),
    ),
  );

class SignupFailed extends Data.TaggedError("SignupFailed")<{ readonly status: number }> {}

/** Sign a user up through the web app, as Auth0's login page does. */
const signUp = (input: { domain: string; clientId: string; connection: string; email: string }) =>
  Effect.gen(function* () {
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(`https://${input.domain}/dbconnections/signup`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          client_id: input.clientId,
          connection: input.connection,
          email: input.email,
          password: "Correct-Horse-Battery-9-Staple",
        }),
      ),
    );
    if (response.status !== 200) {
      return yield* new SignupFailed({ status: response.status });
    }
    const body = (yield* response.json) as { _id: string };
    return `auth0|${body._id}`;
  }).pipe(Effect.provide(FetchHttpClient.layer));

/** Whether the user is an Acme member, and the roles they hold there. */
const membership = (organizationId: string, userId: string) =>
  Effect.gen(function* () {
    const members = yield* auth0.getOrganizationMembers
      .items({ id: organizationId, per_page: 50 })
      .pipe(Stream.runCollect);
    const isMember = (Array.from(members) as auth0.OrganizationMember[]).some(
      (member) => member.user_id === userId,
    );
    if (!isMember) return { isMember, roles: [] as string[] };
    const roles = yield* auth0.getOrganizationMemberRoles
      .items({ id: organizationId, user_id: userId, per_page: 50 })
      .pipe(Stream.runCollect);
    return {
      isMember,
      roles: (Array.from(roles) as auth0.Role[]).map((role) => role.id ?? ""),
    };
  });

const stack = beforeAll(deploy(Stack), { timeout: 240_000 });

afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 180_000 });

test(
  "a user who signs up through Acme's connection joins Acme with the member role",
  Effect.gen(function* () {
    const out = yield* stack;
    const signedUp: string[] = [];

    // A newly bound Action takes a few seconds to run on every sign-up, and
    // it runs just after the sign-up, asynchronously: sign a new user up
    // until one has joined, at most four times.
    const attempt = (n: number) =>
      Effect.gen(function* () {
        const userId = yield* signUp({
          domain: out.domain,
          clientId: out.webClientId,
          connection: out.connectionName,
          email: `ada+${n}@example.com`,
        });
        signedUp.push(userId);
        return yield* membership(out.organizationId, userId).pipe(
          Effect.repeat({
            schedule: Schedule.spaced("3 seconds"),
            until: (m) => m.roles.includes(out.memberRoleId),
            times: 5,
          }),
        );
      });
    const joined = yield* management(
      Effect.gen(function* () {
        for (let n = 1; n <= 4; n++) {
          const m = yield* attempt(n);
          if (m.roles.includes(out.memberRoleId)) return m;
        }
        return { isMember: false, roles: [] as string[] };
      }),
    );
    expect(joined).toEqual({ isMember: true, roles: [out.memberRoleId] });

    yield* management(
      Effect.forEach(signedUp, (id) => auth0.deleteUser({ id }), { discard: true }),
    );
  }),
  { timeout: 150_000 },
);
