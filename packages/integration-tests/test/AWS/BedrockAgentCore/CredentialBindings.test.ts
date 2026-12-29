import { createHash } from "node:crypto";
import * as AWS from "@alchemy.run/aws";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import * as lambda from "@distilled.cloud/aws/lambda";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Schedule from "effect/Schedule";
import AgentCoreCredentialsFunctionLive, {
  AgentCoreCredentialsFunction,
  TEST_API_KEY,
  TEST_SCOPE,
} from "./credentials-handler";

const testOptions = { providers: AWS.providers() };
const { test, beforeAll, afterAll } = Test.make(testOptions);
const sharedStack = Core.scratchStack(testOptions, "AgentCoreCredentialBindings");

let baseUrl: string;
let functionName: string;

interface Answer {
  readonly sha256?: string;
  readonly scope?: string;
  readonly tokenUse?: string;
  readonly issuer?: string;
  readonly error?: string;
  readonly message?: string;
}

describe.sequential(
  "BedrockAgentCore Credential Bindings",
  {
    tags: ["provider:aws", "provider:aws:bedrockagentcore", "provider:aws:lambda", "live"],
  },
  () => {
    beforeAll(
      Effect.gen(function* () {
        yield* sharedStack.destroy();
        const fn = yield* sharedStack.deploy(
          Effect.gen(function* () {
            return yield* AgentCoreCredentialsFunction;
          }).pipe(Effect.provide(AgentCoreCredentialsFunctionLive)),
        );
        baseUrl = fn.functionUrl!.replace(/\/+$/, "");
        functionName = fn.functionName;
        yield* HttpClient.get(`${baseUrl}/ping`).pipe(
          Effect.flatMap((response) =>
            response.status === 200 ? Effect.void : Effect.fail(new Error(`${response.status}`)),
          ),
          Effect.retry({ schedule: Schedule.fixed("2 seconds"), times: 40 }),
        );
      }),
      { timeout: 300_000 },
    );

    afterAll.skipIf(!!process.env.NO_DESTROY)(sharedStack.destroy(), { timeout: 300_000 });

    describe("GetResourceOauth2Token", () => {
      test(
        "the host gets a token for its scope, and the service does the exchange",
        Effect.gen(function* () {
          // A role's new policy takes a moment to reach the service.
          const answer = yield* HttpClient.get(`${baseUrl}/token`).pipe(
            Effect.flatMap((response) => response.json),
            Effect.map((json) => json as Answer),
            Effect.repeat({
              schedule: Schedule.spaced("3 seconds"),
              until: (body) => body.error !== "AccessDeniedException",
              times: 15,
            }),
          );
          expect(answer.error).toBeUndefined();
          // The authorization server's own token, for the scope asked for.
          expect(answer.scope).toBe(TEST_SCOPE);
          expect(answer.tokenUse).toBe("access");
          expect(answer.issuer).toContain("https://cognito-idp.");
        }),
        { timeout: 120_000 },
      );
    });

    describe("GetResourceApiKey", () => {
      test(
        "the host reads the key AgentCore Identity keeps, as its workload identity",
        Effect.gen(function* () {
          // A role's new policy takes a moment to reach the service.
          const answer = yield* HttpClient.get(`${baseUrl}/key`).pipe(
            Effect.flatMap((response) => response.json),
            Effect.map((json) => json as Answer),
            Effect.repeat({
              schedule: Schedule.spaced("3 seconds"),
              until: (body) => body.error !== "AccessDeniedException",
              times: 15,
            }),
          );
          expect(answer.error).toBeUndefined();
          expect(answer.sha256).toBe(
            yield* Effect.sync(() => createHash("sha256").update(TEST_API_KEY).digest("hex")),
          );
        }),
        { timeout: 120_000 },
      );

      test.provider(
        "the key is not in the Function's environment",
        () =>
          Effect.gen(function* () {
            const config = yield* lambda.getFunctionConfiguration({ FunctionName: functionName });
            expect(JSON.stringify(config.Environment?.Variables ?? {})).not.toContain(TEST_API_KEY);
          }),
        { timeout: 60_000 },
      );
    });
  },
);
