import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as control from "@distilled.cloud/aws/credentialbroker-control";
import * as IAM from "@distilled.cloud/aws/iam";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import CredentialBrokerTestFunctionLive, {
  CredentialBrokerTestFunction,
  FIXTURE_API_KEY,
} from "./handler.ts";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(
  testOptions,
  "CredentialBrokerBindings",
  "test/AWS/CredentialBroker/Bindings.test.ts",
);

const Info = Schema.Struct({
  apiKeyProviderArn: Schema.String,
  apiKeySecretArns: Schema.Array(Schema.String),
  oauthProviderArn: Schema.String,
  oauthSecretArns: Schema.Array(Schema.String),
  clientId: Schema.String,
  scope: Schema.String,
});

let baseUrl: string;
let roleName: string;
let info: typeof Info.Type;

class NotReady extends Data.TaggedError("NotReady")<{
  readonly message: string;
}> {}

// A fresh function URL, and the IAM statements just attached to the
// function's role, take a few seconds to take effect. Until then a route
// answers 5xx, or 409 with the broker's AccessDeniedException.
const getJson = <A>(path: string, schema: Schema.Codec<A>) =>
  HttpClient.get(`${baseUrl}${path}`).pipe(
    Effect.flatMap((response) =>
      response.status === 200
        ? response.json
        : response.text.pipe(
            Effect.flatMap((body) =>
              Effect.fail(
                new NotReady({ message: `${path} answered ${response.status}: ${body}` }),
              ),
            ),
          ),
    ),
    Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 20 }),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
  );

const PolicyDocument = Schema.fromJsonString(
  Schema.Struct({
    Statement: Schema.Array(
      Schema.Struct({
        Effect: Schema.String,
        Action: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
        Resource: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
        Condition: Schema.optional(
          Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Array(Schema.String))),
        ),
      }),
    ),
  }),
);

const brokerPermissions = Effect.fn(function* (RoleName: string) {
  const names = yield* IAM.listRolePolicies.items({ RoleName }).pipe(Stream.runCollect);
  const documents = yield* Effect.forEach(
    names,
    Effect.fn(function* (PolicyName) {
      const policy = yield* IAM.getRolePolicy({ RoleName, PolicyName });
      const decoded = yield* Effect.try(() => decodeURIComponent(policy.PolicyDocument));
      return yield* Schema.decodeUnknownEffect(PolicyDocument)(decoded);
    }),
  );
  return documents
    .flatMap((document) =>
      document.Statement.flatMap((statement) =>
        [statement.Action].flat().flatMap((action) =>
          [statement.Resource].flat().map((resource) => ({
            effect: statement.Effect,
            action,
            resource,
            condition: statement.Condition,
          })),
        ),
      ),
    )
    .filter(
      (permission) =>
        permission.action.startsWith("credentialbroker:") ||
        permission.action.startsWith("secretsmanager:"),
    )
    .sort((a, b) => `${a.action} ${a.resource}`.localeCompare(`${b.action} ${b.resource}`));
});

class StillExists extends Data.TaggedError("StillExists")<{ readonly arn: string }> {}

// Tags are readable for as long as the provider exists.
const assertProviderGone = (resourceArn: string) =>
  control.listTagsForResource({ resourceArn }).pipe(
    Effect.flatMap(() => Effect.fail(new StillExists({ arn: resourceArn }))),
    Effect.catchTag("ResourceNotFoundException", () => Effect.void),
    Effect.retry({
      while: (error) => error._tag === "StillExists",
      schedule: Schedule.spaced("3 seconds"),
      times: 20,
    }),
  );

describe(
  "CredentialBroker Bindings",
  {
    tags: [
      "provider:aws",
      "provider:aws:cognito",
      "provider:aws:credentialbroker",
      "provider:aws:lambda",
      "live",
    ],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* Effect.logInfo("CredentialBroker test setup: destroying previous resources");
        yield* sharedStack.destroy();

        yield* Effect.logInfo("CredentialBroker test setup: deploying fixture");
        const fn = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* CredentialBrokerTestFunction;
          }).pipe(Effect.provide(CredentialBrokerTestFunctionLive)),
        );
        expect(fn.functionUrl).toBeTruthy();
        baseUrl = fn.functionUrl!.replace(/\/+$/, "");
        roleName = fn.roleName;

        yield* Effect.logInfo(`CredentialBroker test setup: probing readiness at ${baseUrl}/info`);
        info = yield* getJson("/info", Info);
        yield* Effect.logInfo("CredentialBroker test setup: fixture responded successfully");
      }),
      { timeout: 300_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(
      sharedStack.destroy().pipe(
        Effect.andThen(
          Core.withProviders(
            Effect.gen(function* () {
              yield* assertProviderGone(info.apiKeyProviderArn);
              yield* assertProviderGone(info.oauthProviderArn);
            }),
            testOptions,
            "CredentialBrokerBindings",
          ),
        ),
      ),
      { timeout: 240_000 },
    );

    test.provider(
      "the function is granted each operation on its own provider, and that provider's secret through the broker",
      (_stack) =>
        Effect.gen(function* () {
          // The broker reads a provider's secret with the caller's own
          // permissions, so each binding also grants that one read, to
          // requests the broker makes.
          const viaBroker = {
            "ForAnyValue:StringEquals": { "aws:CalledVia": ["credentialbroker.amazonaws.com"] },
          };
          expect(info.apiKeySecretArns).toHaveLength(1);
          expect(info.oauthSecretArns).toHaveLength(1);
          expect(yield* brokerPermissions(roleName)).toEqual([
            {
              effect: "Allow",
              action: "credentialbroker:GetApiKey",
              resource: info.apiKeyProviderArn,
              condition: undefined,
            },
            {
              effect: "Allow",
              action: "credentialbroker:GetOAuthToken",
              resource: info.oauthProviderArn,
              condition: undefined,
            },
            ...[...info.apiKeySecretArns, ...info.oauthSecretArns].sort().map((resource) => ({
              effect: "Allow",
              action: "secretsmanager:GetSecretValue",
              resource,
              condition: viaBroker,
            })),
          ]);
        }),
      { tags: ["provider:aws:iam"], timeout: 120_000 },
    );

    test.provider(
      "the function can't read a provider's secret directly",
      (_stack) =>
        Effect.gen(function* () {
          const body = yield* getJson("/secret-denied", Schema.Struct({ tag: Schema.String }));
          expect(body.tag).toBe("AccessDeniedException");
        }),
      { timeout: 120_000 },
    );

    describe("GetApiKey", () => {
      test.provider(
        "returns the provider's key, redacted",
        (_stack) =>
          Effect.gen(function* () {
            const body = yield* getJson(
              "/api-key",
              Schema.Struct({ redacted: Schema.Boolean, apiKey: Schema.String }),
            );
            expect(body.redacted).toBe(true);
            expect(body.apiKey).toBe(FIXTURE_API_KEY);
          }),
        { timeout: 120_000 },
      );
    });

    describe("GetOAuthToken", () => {
      test.provider(
        "returns a client-credentials token from the provider's authorization server, redacted",
        (_stack) =>
          Effect.gen(function* () {
            const Token = Schema.Struct({
              redacted: Schema.Boolean,
              accessToken: Schema.String,
              expiresAt: Schema.optional(Schema.String),
            });
            const body = yield* getJson("/oauth-token", Token);
            expect(body.redacted).toBe(true);

            // The token is the JWT Cognito issued to the provider's client.
            const [, payload] = body.accessToken.split(".");
            const claims = yield* Effect.try(() =>
              Buffer.from(payload ?? "", "base64url").toString("utf8"),
            ).pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(
                  Schema.fromJsonString(
                    Schema.Struct({ client_id: Schema.String, scope: Schema.String }),
                  ),
                ),
              ),
            );
            expect(claims.client_id).toBe(info.clientId);
            expect(claims.scope).toBe(info.scope);

            // The broker caches a token until it expires...
            const cached = yield* getJson("/oauth-token", Token);
            expect(cached.accessToken).toBe(body.accessToken);
            // ...and `forceAuthentication` asks the authorization server again.
            const forced = yield* getJson("/oauth-token?force=true", Token);
            expect(forced.accessToken).not.toBe(body.accessToken);
          }),
        { timeout: 120_000 },
      );
    });
  },
);
