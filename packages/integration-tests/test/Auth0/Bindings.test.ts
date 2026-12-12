import * as Auth0 from "@alchemy.run/auth0";
import { Auth0Auth } from "@alchemy.run/auth0/AuthProvider";
import { fromAuthProvider } from "@alchemy.run/auth0/Credentials";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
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
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import BindingsAction, {
  BindingsOrg,
  BindingsRole,
  CLAIMS,
  TEST_CLIENT_MARKER,
} from "./fixtures/bindings-action.ts";
import { auth0Api, batchExclusive } from "./limit.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  limit: auth0Api,
  providers: Auth0.providers(),
});

const tags = ["provider:auth0", "provider:auth0:bindings", "live"];
// The Action runs on every client-credentials token of the tenant, and its
// applications count against the tenant's limit: the fixture's whole life
// is one hook holding both (see `batchExclusive`).
const exclusive = batchExclusive;

/** The logical ids `Auth0Bindings` gives the Action's application and grant. */
const IDENTITY_ID = "BindingsActionAuth0Identity";
const IDENTITY_GRANT_ID = "BindingsActionAuth0IdentityGrant";

/**
 * The test's Machine to Machine application (marked so the Action runs the
 * bindings for its tokens only), an API to request a token for, the
 * organization and role the bindings read, and the Action hosting them.
 */
const app = Effect.gen(function* () {
  const client = yield* Auth0.Client("Machine", {
    appType: "non_interactive",
    grantTypes: ["client_credentials"],
    metadata: { [TEST_CLIENT_MARKER]: "true" },
  });
  const api = yield* Auth0.ResourceServer("Api", { scopes: [{ value: "read:greeting" }] });
  const grant = yield* Auth0.ClientGrant("Grant", {
    clientId: client.clientId,
    audience: api.identifier,
    scope: ["read:greeting"],
  });
  const org = yield* BindingsOrg;
  const role = yield* BindingsRole;
  const action = yield* BindingsAction;
  return { client, api, grant, org, role, action };
});

test.provider(
  "five bindings on one host plan one Management API application and one grant with their scopes",
  (stack) =>
    Effect.gen(function* () {
      const plan = yield* stack.plan(app);
      const resources = plan.resources as Record<
        string,
        {
          resource: { Type: string };
          bindings: ReadonlyArray<{ sid: string; data?: { scope?: string[] } }>;
        }
      >;
      const identities = Object.entries(resources).filter(([, node]) =>
        ["Auth0.Client", "Auth0.ClientGrant"].includes(node.resource.Type),
      );
      expect(identities.map(([id]) => id).sort()).toEqual(
        ["Grant", "Machine", IDENTITY_ID, IDENTITY_GRANT_ID].sort(),
      );
      const grant = resources[IDENTITY_GRANT_ID]!;
      expect(grant.bindings.map((binding) => binding.sid).sort()).toEqual(
        [
          "Allow(BindingsAction, Auth0.GetOrganization(BindingsOrg))",
          "Allow(BindingsAction, Auth0.GetOrganizationByName)",
          "Allow(BindingsAction, Auth0.GetRole(BindingsRole))",
          "Allow(BindingsAction, Auth0.ListOrganizations)",
          "Allow(BindingsAction, Auth0.ListRoles)",
        ].sort(),
      );
      expect(
        Array.from(new Set(grant.bindings.flatMap((binding) => binding.data?.scope ?? []))).sort(),
      ).toEqual(["read:organizations", "read:roles"]);
    }),
  { tags },
);

class TokenRequestFailed extends Data.TaggedError("TokenRequestFailed")<{
  readonly status: number;
}> {}

/**
 * The claims the Action set on a client-credentials token for the test's
 * application. Only those claims are returned, never the token, and the
 * tenant domain is masked out of an error claim.
 */
const tokenClaims = (input: {
  domain: string;
  clientId: string;
  clientSecret: Redacted.Redacted<string> | undefined;
  audience: string;
}) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(`https://${input.domain}/oauth/token`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          grant_type: "client_credentials",
          client_id: input.clientId,
          client_secret: input.clientSecret ? Redacted.value(input.clientSecret) : "",
          audience: input.audience,
        }),
      ),
    );
    if (response.status !== 200) {
      return yield* new TokenRequestFailed({ status: response.status });
    }
    const body = (yield* response.json) as { access_token: string };
    const claims = yield* Effect.sync(
      () =>
        JSON.parse(
          Buffer.from(body.access_token.split(".")[1] ?? "", "base64url").toString("utf8"),
        ) as Record<string, unknown>,
    );
    const error = claims[CLAIMS.error];
    return {
      orgName: claims[CLAIMS.orgName],
      orgByName: claims[CLAIMS.orgByName],
      orgListed: claims[CLAIMS.orgListed],
      roleName: claims[CLAIMS.roleName],
      roleListed: claims[CLAIMS.roleListed],
      ...(typeof error === "string" ? { error: error.split(input.domain).join("<domain>") } : {}),
    };
  }).pipe(Effect.provide(FetchHttpClient.layer));

/**
 * Request tokens until the deployed Action reports its bindings (or an
 * error): a new deployment takes a few seconds to run on every token
 * request. Each attempt mints one token, so attempts stay few.
 */
const claimsOnceDeployed = (input: Parameters<typeof tokenClaims>[0]) =>
  tokenClaims(input).pipe(
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 4 }),
    Effect.repeat({
      schedule: Schedule.spaced("4 seconds"),
      until: (claims) => claims.orgName !== undefined || claims.error !== undefined,
      times: 10,
    }),
  );

/** Applications of the tenant carrying the stack and stage markers of `of`. */
const clientsOfStack = (of: { readonly [key: string]: unknown } | null | undefined) =>
  auth0.getClients
    .items({ per_page: 100, fields: "client_id,client_metadata", include_fields: true })
    .pipe(
      Stream.runCollect,
      Effect.map((clients) =>
        (Array.from(clients) as auth0.Client[]).filter(
          (client) =>
            client.client_metadata?.["alchemy::stack"] === of?.["alchemy::stack"] &&
            client.client_metadata?.["alchemy::stage"] === of?.["alchemy::stage"],
        ),
      ),
    );

const grantsOf = (clientId: string) =>
  auth0.getClientGrants.items({ client_id: clientId, per_page: 100 }).pipe(
    Stream.runCollect,
    Effect.map((grants) => Array.from(grants) as auth0.ClientGrantResponseContent[]),
  );

const clientGone = (clientId: string) =>
  auth0.getClient({ id: clientId, fields: "client_id", include_fields: true }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ClientNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

/**
 * Out-of-band Management API calls, with the credentials the providers use.
 * The tenant's global rate limit answers 429 while other suites deploy:
 * those calls are retried (the providers' own retry policy is not exported).
 */
const distilled = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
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

const Stack = Alchemy.Stack(
  "Auth0BindingsFixture",
  { providers: Auth0.providers(), state: Alchemy.localState() },
  app.pipe(
    Effect.map(({ client, api, org, role, action }) => ({
      actionId: action.actionId,
      domain: client.domain,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      audience: api.identifier,
      orgId: org.organizationId,
      orgName: org.name,
      roleName: role.name,
    })),
  ),
);

/**
 * One deploy for every binding: the Action, its secrets, the host
 * application and grant the bindings share, and the claims of one token
 * minted for the test's application (each binding reports one claim).
 */
const fixture = beforeAll(
  Effect.gen(function* () {
    const out = yield* deploy(Stack);
    const observed = yield* distilled(
      Effect.gen(function* () {
        const action = yield* auth0.getAction({ id: out.actionId });
        const machine = yield* auth0.getClient({
          id: out.clientId,
          fields: "client_id,client_metadata",
          include_fields: true,
        });
        const ours = yield* clientsOfStack(machine.client_metadata);
        const identity = ours.find(
          (client) => client.client_metadata?.["alchemy::id"] === IDENTITY_ID,
        );
        const grants = identity ? yield* grantsOf(identity.client_id!) : [];
        return {
          secretNames: (action.secrets ?? []).map((secret) => secret.name),
          clientIds: ours.map((client) => client.client_metadata?.["alchemy::id"]),
          identityClientId: identity?.client_id,
          grants: grants.map((grant) => ({
            audience: grant.audience,
            scope: [...(grant.scope ?? [])].sort(),
          })),
        };
      }),
    );
    const claims = yield* claimsOnceDeployed({
      domain: out.domain,
      clientId: out.clientId,
      clientSecret: out.clientSecret,
      audience: out.audience,
    });
    yield* destroy(Stack);
    // The host application and its grant go with the stack.
    const clientId = observed.identityClientId;
    const identityGone =
      clientId === undefined
        ? undefined
        : {
            client: yield* distilled(clientGone(clientId)),
            grants: (yield* distilled(grantsOf(clientId))).length,
          };
    return { out, observed, claims, identityGone };
  }),
  { exclusive, timeout: 240_000 },
);

// Cleanup when the hook failed half-way.
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { exclusive, timeout: 120_000 });

describe("Auth0 Action bindings", { tags }, () => {
  test(
    "the host's application and its grant go with the stack",
    Effect.gen(function* () {
      const { identityGone } = yield* fixture;
      expect(identityGone).toEqual({ client: "gone", grants: 0 });
    }),
  );

  test(
    "the Action holds one Management API application's credentials, granted the bindings' scopes",
    Effect.gen(function* () {
      const { out, observed } = yield* fixture;
      expect(
        ["AUTH0_DOMAIN", "AUTH0_CLIENT_ID", "AUTH0_CLIENT_SECRET"].filter(
          (name) => !observed.secretNames.includes(name),
        ),
      ).toEqual([]);
      // Exactly one more application than the test's own, and one grant on
      // the Management API with the union of the five bindings' scopes.
      expect([...observed.clientIds].sort()).toEqual([IDENTITY_ID, "Machine"].sort());
      expect(observed.grants).toEqual([
        {
          audience: `https://${out.domain}/api/v2/`,
          scope: ["read:organizations", "read:roles"],
        },
      ]);
    }),
  );

  describe("GetOrganization", () => {
    test(
      "reads the bound organization",
      Effect.gen(function* () {
        const { out, claims } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.orgName).toEqual(out.orgName);
      }),
    );
  });

  describe("GetOrganizationByName", () => {
    test(
      "finds an organization by its name",
      Effect.gen(function* () {
        const { out, claims } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.orgByName).toEqual(out.orgId);
      }),
    );
  });

  describe("ListOrganizations", () => {
    test(
      "lists the tenant's organizations",
      Effect.gen(function* () {
        const { claims } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.orgListed).toEqual(true);
      }),
    );
  });

  describe("GetRole", () => {
    test(
      "reads the bound role",
      Effect.gen(function* () {
        const { out, claims } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.roleName).toEqual(out.roleName);
      }),
    );
  });

  describe("ListRoles", () => {
    test(
      "lists the tenant's roles",
      Effect.gen(function* () {
        const { claims } = yield* fixture;
        expect(claims.error).toBeUndefined();
        expect(claims.roleListed).toEqual(true);
      }),
    );
  });
});
