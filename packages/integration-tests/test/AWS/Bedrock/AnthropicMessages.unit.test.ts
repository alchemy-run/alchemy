import * as Bedrock from "@alchemy.run/aws/Bedrock";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import * as NanocodeAWS from "@alchemy.run/nanocode/AWS";
import { describe, expect, test } from "@alchemy.run/test";
import { Credentials } from "@distilled.cloud/aws/Credentials";
import { Region } from "@distilled.cloud/aws/Region";
import * as Binding from "alchemy/Binding";
import * as Output from "alchemy/Output";
import type { ResourceLike } from "alchemy/Resource";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { State } from "alchemy/State";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type { HttpClientRequest } from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/** The binding with a role's credentials and a Bedrock that answers `answer`. */
const bound = (sent: HttpClientRequest[], answer: () => Response) =>
  Bedrock.AnthropicMessagesHttp.pipe(
    Layer.merge(RuntimeContext.phantom),
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          Credentials,
          Effect.succeed({
            accessKeyId: Redacted.make("AKIDEXAMPLE"),
            secretAccessKey: Redacted.make("secret"),
            sessionToken: Redacted.make("session"),
            region: "eu-west-1",
          }),
        ),
        Layer.succeed(Region, Effect.succeed("us-west-2")),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => {
              sent.push(request);
              return HttpClientResponse.fromWeb(request, answer());
            }),
          ),
        ),
      ),
    ),
  );

const bytes = (request: HttpClientRequest) =>
  request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : undefined;

/** A Lambda that records what is bound to it. */
const host = (bound: Array<{ label: string; data: unknown }>) =>
  ({
    Type: "AWS.Lambda.Function",
    LogicalId: "Host",
    FQN: "Host",
    bind:
      (strings: TemplateStringsArray, ...args: unknown[]) =>
      (data: unknown) =>
        Effect.sync(() => {
          const names = args.map((arg) => (typeof arg === "string" ? arg : "Host"));
          bound.push({ label: String.raw(strings, ...names), data });
        }),
  }) as unknown as ResourceLike;

describe("Bedrock.AnthropicMessages", { tags: ["unit", "provider:aws:bedrock"] }, () => {
  test.effect("signs the caller's request for the region's runtime host and sends it whole", () => {
    const sent: HttpClientRequest[] = [];
    const body = JSON.stringify({ model: "us.anthropic.claude-sonnet-5-5", messages: [] });
    return Effect.gen(function* () {
      const messages = yield* Bedrock.AnthropicMessages("us.anthropic.claude-sonnet-5-5");
      yield* messages({
        body,
        headers: {
          "Anthropic-Beta": "tools-2024",
          "x-api-key": "caller-key",
          Authorization: "Bearer caller",
          "content-length": "1",
          "x-amz-date": "forged",
        },
      });
      const [request] = sent;
      expect(request!.url).toBe(
        "https://bedrock-runtime.us-west-2.amazonaws.com/anthropic/v1/messages",
      );
      expect(request!.method).toBe("POST");
      expect(bytes(request!)).toBe(body);
      const headers = request!.headers;
      expect(headers.authorization).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-west-2\/bedrock\/aws4_request, SignedHeaders=[^,]*anthropic-beta[^,]*, Signature=[0-9a-f]{64}$/,
      );
      expect(headers["x-amz-security-token"]).toBe("session");
      expect(headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
      expect(headers["anthropic-beta"]).toBe("tools-2024");
      expect(headers["anthropic-version"]).toBe("2023-06-01");
      expect(headers["content-type"]).toBe("application/json");
      expect(headers["x-api-key"]).toBeUndefined();
    }).pipe(Effect.provide(bound(sent, () => new Response("{}"))));
  });

  test.effect("grants a model whose ARN is known only at deploy", () => {
    const grants: Array<{ label: string; data: unknown }> = [];
    const arn = "arn:aws:bedrock:us-west-2:123456789012:application-inference-profile/team";
    const profile = Output.named(Output.literal(arn), "Profile.arn");
    const claude = "anthropic.claude-sonnet-5-5";
    return Effect.gen(function* () {
      yield* Bedrock.AnthropicMessages(profile, claude, claude);
      yield* Bedrock.AnthropicMessages(claude, profile);
      const label = `Allow(Host, AWS.Bedrock.AnthropicMessages(Output("Profile.arn"),${claude}))`;
      expect(grants.map((grant) => grant.label)).toEqual([label, label]);
      expect(yield* Output.evaluate(grants[0]!.data, {})).toMatchObject({
        policyStatements: [
          { Resource: [arn, `arn:aws:bedrock:us-west-2::foundation-model/${claude}`] },
        ],
      });
      // Two of these read the same, so one's grant would replace the other's.
      const looked = Output.fromEffect(Effect.succeed(arn));
      expect(
        String(yield* Effect.flip(Effect.sandbox(Bedrock.AnthropicMessages(looked)))),
      ).toContain("Output.named");
      yield* Bedrock.AnthropicMessages(Output.named(looked, "Team"));
      expect(grants[2]!.label).toBe('Allow(Host, AWS.Bedrock.AnthropicMessages(Output("Team")))');
      // These read the same too, and are told apart by what they name.
      const selected = Output.named(Output.literal("blue"), "prod");
      yield* Bedrock.AnthropicMessages(Output.interpolate`anthropic.${selected}`);
      yield* Bedrock.AnthropicMessages(Output.interpolate`anthropic.${"prod"}`);
      yield* Bedrock.AnthropicMessages(Output.named(Output.literal("anthropic.blue"), claude));
      yield* Bedrock.AnthropicMessages(claude);
      const labels = grants.slice(3).map((grant) => grant.label);
      expect(new Set(labels).size).toBe(4);
      const granted = yield* Effect.forEach(grants.slice(3, 5), ({ data }) =>
        Output.evaluate(data, {}),
      );
      expect(granted).toMatchObject(
        ["blue", "prod"].map((name) => ({
          policyStatements: [
            { Resource: [`arn:aws:bedrock:us-west-2::foundation-model/anthropic.${name}`] },
          ],
        })),
      );
    }).pipe(
      Binding.withHost(host(grants)),
      Effect.provide(bound([], () => new Response("{}"))),
      Effect.provideService(
        AWSEnvironment,
        Effect.succeed({ accountId: "123456789012", region: "us-west-2" }) as never,
      ),
      Effect.provideService(State, undefined as never),
    );
  });

  test.effect("reads its models from configuration", () => {
    const grants: Array<{ label: string; data: unknown }> = [];
    const model = Config.NonEmptyString("MODEL");
    const missing = Config.NonEmptyString("OTHER");
    return Effect.gen(function* () {
      yield* Bedrock.AnthropicMessages(model);
      expect(yield* Output.evaluate(grants[0]!.data, {})).toMatchObject({
        policyStatements: [
          { Resource: ["arn:aws:bedrock:us-west-2::foundation-model/anthropic.blue"] },
        ],
      });
      for (const unset of [
        Effect.asVoid(Bedrock.AnthropicMessages(missing)),
        Effect.asVoid(Bedrock.AnthropicMessages(model, missing)),
        Effect.asVoid(NanocodeAWS.bedrock(missing)),
      ])
        expect(yield* Effect.flip(unset)).toMatchObject({ _tag: "ConfigError" });
      expect(grants).toHaveLength(1);
    }).pipe(
      Binding.withHost(host(grants)),
      Effect.provide(bound([], () => new Response("{}"))),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ MODEL: "anthropic.blue" }))),
      Effect.provideService(
        AWSEnvironment,
        Effect.succeed({ accountId: "123456789012", region: "us-west-2" }) as never,
      ),
      Effect.provideService(State, undefined as never),
    );
  });

  test.effect("returns an error status with its headers and body, not a failure", () => {
    const sent: HttpClientRequest[] = [];
    const refusal = '{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}';
    return Effect.gen(function* () {
      const messages = yield* Bedrock.AnthropicMessages("us.anthropic.claude-sonnet-5-5");
      const response = yield* messages({
        body: new TextEncoder().encode("{}"),
        path: "messages/count_tokens",
      });
      expect(sent[0]!.url).toBe(
        "https://bedrock-runtime.us-west-2.amazonaws.com/anthropic/v1/messages/count_tokens",
      );
      expect(response.status).toBe(429);
      expect(response.headers["retry-after"]).toBe("7");
      expect(yield* response.text).toBe(refusal);
    }).pipe(
      Effect.provide(
        bound(sent, () => new Response(refusal, { status: 429, headers: { "retry-after": "7" } })),
      ),
    );
  });
});
