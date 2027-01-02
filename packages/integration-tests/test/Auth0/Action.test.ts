import * as Auth0 from "@alchemy.run/auth0";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Provider from "alchemy/Provider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import EffectClaimsV2 from "./fixtures/effect-credentials-exchange-v2.ts";
import EffectClaimsV1 from "./fixtures/effect-credentials-exchange.ts";
import { auth0Api, batchExclusive } from "./limit.ts";
import { expectFound } from "./lookup.ts";

const { test } = Test.make({ limit: auth0Api, providers: Auth0.providers() });

const tags = ["provider:auth0", "provider:auth0:action", "live"];
// Actions bound to credentials-exchange run on every client-credentials
// token of the tenant: the cases of this file take turns on the trigger.
// Actions on credentials-exchange run on every client-credentials token of
// the tenant, and the cases create applications: see `batchExclusive`.
const exclusive = batchExclusive;

const TRIGGER = "credentials-exchange";
const GREETING_CLAIM = "https://alchemy.test/greeting";
const VERSION_CLAIM = "https://alchemy.test/version";
const COMPUTED_CLAIM = "https://alchemy.test/computed";

const fixtures = {
  v1: new URL("./fixtures/credentials-exchange.ts", import.meta.url).pathname,
  v2: new URL("./fixtures/credentials-exchange-v2.ts", import.meta.url).pathname,
};

/** The async Action under test: a handler file and one secret. */
const addClaims = (main: string, greeting: string) =>
  Auth0.Action("AddClaims", {
    main,
    trigger: TRIGGER,
    env: { GREETING: greeting },
  });

// `InferEnv` types the handler's `event.secrets` from `env`.
type AddClaimsEnv = Auth0.InferEnv<ReturnType<typeof addClaims>>;
const typedSecrets: AddClaimsEnv = { GREETING: "hello" };

/**
 * A Machine to Machine application granted a scope on an API, and the
 * Action that adds a claim to its tokens.
 */
const app = (main: string, greeting: string) =>
  Effect.gen(function* () {
    const client = yield* Auth0.Client("Machine", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    const api = yield* Auth0.ResourceServer("Api", { scopes: [{ value: "read:greeting" }] });
    const grant = yield* Auth0.ClientGrant("Grant", {
      clientId: client.clientId,
      audience: api.identifier,
      scope: ["read:greeting"],
    });
    const action = yield* addClaims(main, greeting);
    return { client, api, grant, action };
  });

class TokenRequestFailed extends Data.TaggedError("TokenRequestFailed")<{
  readonly status: number;
}> {}

/**
 * The claims of a client-credentials access token for the deployed
 * application. Only the claims under test are returned, never the token.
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
    return {
      greeting: claims[GREETING_CLAIM],
      version: claims[VERSION_CLAIM],
      // Set by the effectful Action only.
      ...(claims[COMPUTED_CLAIM] === undefined ? {} : { computed: claims[COMPUTED_CLAIM] }),
    };
  }).pipe(Effect.provide(FetchHttpClient.layer));

/**
 * Request tokens until the claim shows the expected greeting: a new
 * deployment takes a few seconds to run on every token request. Each
 * attempt mints one token, so attempts stay few.
 */
const claimsOnceDeployed = (
  input: Parameters<typeof tokenClaims>[0],
  expected: { greeting: string; version: unknown },
) =>
  tokenClaims(input).pipe(
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 4 }),
    Effect.repeat({
      schedule: Schedule.spaced("4 seconds"),
      until: (claims) =>
        claims.greeting === expected.greeting && claims.version === expected.version,
      times: 10,
    }),
  );

const triggerBindings = auth0.getBindings.items({ triggerId: TRIGGER, per_page: 50 }).pipe(
  Stream.runCollect,
  Effect.map((bindings) => Array.from(bindings) as auth0.ActionBinding[]),
);

const waitUntilGone = (actionId: string) =>
  auth0.getAction({ id: actionId }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("ActionNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("2 seconds"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "deploy an async Action on credentials-exchange, change its code and secrets, then destroy it",
  (stack) =>
    Effect.gen(function* () {
      expect(typedSecrets.GREETING).toBe("hello");
      yield* stack.destroy();

      // Bindings other stacks or users keep on the trigger: never touched.
      const othersBefore = (yield* triggerBindings).map((binding) => binding.id);

      const first = yield* stack.deploy(app(fixtures.v1, "hello"));
      expect(first.action.trigger.id).toEqual(TRIGGER);
      expect(first.action.status).toEqual("built");
      expect(first.action.deployedVersionNumber).toEqual(1);
      const token = {
        domain: first.client.domain,
        clientId: first.client.clientId,
        clientSecret: first.client.clientSecret,
        audience: first.api.identifier,
      };
      const firstClaims = yield* claimsOnceDeployed(token, {
        greeting: "hello",
        version: undefined,
      });
      expect(firstClaims.greeting).toEqual("hello");

      // New code and a new secret value: one in-place update, one new version.
      const second = yield* stack.deploy(app(fixtures.v2, "bonjour"));
      expect(second.action.actionId).toEqual(first.action.actionId);
      expect(second.action.codeHash).not.toEqual(first.action.codeHash);
      expect(second.action.secretsHash).not.toEqual(first.action.secretsHash);
      const secondClaims = yield* claimsOnceDeployed(token, { greeting: "bonjour", version: 2 });
      expect(secondClaims).toEqual({ greeting: "bonjour", version: 2 });

      const fetched = yield* auth0.getAction({ id: second.action.actionId });
      expect(fetched.deployed_version?.id).toEqual(second.action.deployedVersionId);
      expect(fetched.deployed_version?.id).not.toEqual(first.action.deployedVersionId);
      expect(fetched.all_changes_deployed).toBe(true);
      expect((fetched.secrets ?? []).map((secret) => secret.name)).toEqual(["GREETING"]);

      // Bound once, after every binding that was there before, in order.
      const bindings = yield* triggerBindings;
      const own = bindings.filter((binding) => binding.action?.id === second.action.actionId);
      expect(own).toHaveLength(1);
      expect(
        bindings
          .filter((binding) => binding.action?.id !== second.action.actionId)
          .map((binding) => binding.id),
      ).toEqual(othersBefore);

      // Redeploying unchanged deploys nothing new.
      const third = yield* stack.deploy(app(fixtures.v2, "bonjour"));
      expect(third.action.deployedVersionId).toEqual(second.action.deployedVersionId);

      // `list` holds the Action for nuke.
      const provider = yield* Provider.findProvider(Auth0.Action);
      const listed = yield* provider.list();
      expect(listed.some((action) => action.actionId === second.action.actionId)).toBe(true);

      // Auth0 never returns secret values: a lookup can't know their hash.
      yield* expectFound(Auth0.Action.lookup({ actionId: second.action.actionId }), second.action, {
        ignore: ["secretsHash"],
      });

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.action.actionId)).toEqual("gone");
      const after = yield* triggerBindings;
      expect(after.some((binding) => binding.action?.id === second.action.actionId)).toBe(false);
      expect(after.map((binding) => binding.id)).toEqual(othersBefore);
    }),
  { tags, exclusive, timeout: 180_000 },
);

/** The same application, with an effectful Action: a class whose program returns the handler. */
const effectApp = (action: typeof EffectClaimsV1 | typeof EffectClaimsV2) =>
  Effect.gen(function* () {
    const client = yield* Auth0.Client("Machine", {
      appType: "non_interactive",
      grantTypes: ["client_credentials"],
    });
    const api = yield* Auth0.ResourceServer("Api", { scopes: [{ value: "read:greeting" }] });
    const grant = yield* Auth0.ClientGrant("Grant", {
      clientId: client.clientId,
      audience: api.identifier,
      scope: ["read:greeting"],
    });
    return { client, api, grant, action: yield* action };
  });

test.provider(
  "deploy an effectful Action on credentials-exchange, change its code and secrets, then destroy it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(effectApp(EffectClaimsV1));
      expect(first.action.trigger.id).toEqual(TRIGGER);
      expect(first.action.status).toEqual("built");
      expect(first.action.deployedVersionNumber).toEqual(1);

      // Auth0 installs Effect for the bootstrap, and distilled for the
      // bindings; the stack reaches the program as secrets beside the `env`
      // entries.
      const created = yield* auth0.getAction({ id: first.action.actionId });
      expect((created.dependencies ?? []).map((dependency) => dependency.name).sort()).toEqual([
        "@distilled.cloud/auth0",
        "@distilled.cloud/core",
        "effect",
      ]);
      expect((created.secrets ?? []).map((secret) => secret.name).sort()).toEqual([
        "ALCHEMY_STACK_NAME",
        "ALCHEMY_STAGE",
        "GREETING",
      ]);

      // `computed` comes out of the Effect program, `greeting` from the
      // `GREETING` secret through `Config`.
      const token = {
        domain: first.client.domain,
        clientId: first.client.clientId,
        clientSecret: first.client.clientSecret,
        audience: first.api.identifier,
      };
      const firstClaims = yield* claimsOnceDeployed(token, {
        greeting: "hello",
        version: undefined,
      });
      expect(firstClaims.greeting).toEqual("hello");
      expect(firstClaims.computed).toEqual(42);

      // New code and a new secret value: one in-place update, one new version.
      const second = yield* stack.deploy(effectApp(EffectClaimsV2));
      expect(second.action.actionId).toEqual(first.action.actionId);
      expect(second.action.codeHash).not.toEqual(first.action.codeHash);
      expect(second.action.secretsHash).not.toEqual(first.action.secretsHash);
      const secondClaims = yield* claimsOnceDeployed(token, { greeting: "bonjour", version: 2 });
      expect(secondClaims).toEqual({ greeting: "bonjour", version: 2, computed: 42 });

      const bindings = yield* triggerBindings;
      expect(
        bindings.filter((binding) => binding.action?.id === second.action.actionId),
      ).toHaveLength(1);

      yield* stack.destroy();
      expect(yield* waitUntilGone(second.action.actionId)).toEqual("gone");
      const after = yield* triggerBindings;
      expect(after.some((binding) => binding.action?.id === second.action.actionId)).toBe(false);
    }),
  { tags, exclusive, timeout: 180_000 },
);

test.provider(
  "a trigger change under the same name replaces the Action",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      // An explicit name kept across the change: the replacement must not
      // find the old Action by that name and take it. Never bound, so it runs
      // on nobody's tokens or logins.
      const name = `alchemy-trigger-${stack.stage.replace(/[^a-zA-Z0-9]+/g, "-")}`.slice(0, 60);
      const deployOn = (trigger: string) =>
        stack.deploy(
          Auth0.Action("Named", {
            name,
            main: fixtures.v1,
            trigger,
            env: { GREETING: "hello" },
            bind: false,
          }),
        );
      const first = yield* deployOn(TRIGGER);
      expect(first.name).toEqual(name);
      const second = yield* deployOn("post-login");
      expect(second.actionId).not.toEqual(first.actionId);
      expect(second.trigger.id).toEqual("post-login");
      const kept = yield* auth0.getAction({ id: second.actionId });
      expect(kept.name).toEqual(name);
      expect(kept.supported_triggers?.[0]?.id).toEqual("post-login");
      const old = yield* auth0.getAction({ id: first.actionId }).pipe(
        Effect.as("found" as const),
        Effect.catchTag("ActionNotFound", () => Effect.succeed("gone" as const)),
      );
      expect(old).toEqual("gone");
      yield* stack.destroy();
    }),
  { tags, exclusive, timeout: 120_000 },
);
