import { describe, expect, test } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
// The embedded dispatcher and the Agent's Worker both send what `outbound`
// answers, so its cases cover both. The Worker's own entry needs workerd.
import {
  bedrockEndpoint,
  declaredBackend,
  outbound,
  routed,
} from "../../../nanocode/src/internal/endpoints.ts";

const messages = (model: string, beta?: string) => ({
  url: new URL("https://api.anthropic.com/v1/messages"),
  headers: new Headers({
    authorization: "Bearer caller",
    "content-length": "1",
    ...(beta ? { "anthropic-beta": beta } : {}),
  }),
  body: JSON.stringify({
    model,
    system: "be brief",
    messages: [
      { role: "user", content: "hi" },
      { role: "system", content: "later rule" },
    ],
  }),
});
const json = (body: BodyInit | undefined) =>
  Effect.promise((): Promise<{ messages?: unknown[] } & Record<string, unknown>> =>
    new Response(body).json(),
  );

describe("a model request as its backend takes it", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect("Bedrock takes the Messages request on its runtime host with the caller's key", () =>
    Effect.gen(function* () {
      const out = yield* Effect.promise(() =>
        outbound("claude", { type: "bedrock", region: "us-east-1" }, "key", {
          ...messages("claude-sonnet-4-6"),
          url: new URL("https://api.anthropic.com/v1/messages/count_tokens?beta=true"),
        }),
      );
      expect(out?.url.href).toBe(
        "https://bedrock-runtime.us-east-1.amazonaws.com/anthropic/v1/messages/count_tokens?beta=true",
      );
      expect(out?.headers.get("x-api-key")).toBe("key");
      expect(out?.headers.has("authorization")).toBe(false);
      // Bedrock refuses the SDK's session metadata.
      const sent = yield* Effect.promise(() =>
        outbound("claude", { type: "bedrock", region: "us-east-1" }, "key", {
          ...messages("claude-sonnet-5-5"),
          body: JSON.stringify({ model: "m", metadata: { user_id: "{}" }, messages: [] }),
        }),
      );
      expect(yield* json(sent?.body)).toEqual({ model: "m", messages: [] });
    }),
  );

  test.effect("Azure names the deployment, sends its own key and drops the stale length", () =>
    Effect.gen(function* () {
      const out = yield* Effect.promise(() =>
        outbound(
          "codex",
          { type: "azure", host: "acme.openai.azure.com", deployment: "chat" },
          "k",
          {
            url: new URL("https://api.openai.com/v1/responses"),
            headers: new Headers({ authorization: "Bearer caller", "content-length": "1" }),
            body: JSON.stringify({ model: "gpt-6.1-sol", stream: true }),
          },
        ),
      );
      expect(out?.url.href).toBe("https://acme.openai.azure.com/openai/v1/responses");
      expect(out?.headers.get("api-key")).toBe("k");
      expect(out?.headers.has("authorization")).toBe(false);
      expect(out?.headers.has("content-length")).toBe(false);
      expect(yield* json(out?.body)).toEqual({ model: "chat", stream: true });
    }),
  );

  test.effect("a request for another host or path does not leave", () =>
    Effect.gen(function* () {
      for (const url of ["https://api.anthropic.com/v1/files", "https://example.com/v1/messages"])
        expect(
          yield* Effect.promise(() =>
            outbound("claude", { type: "direct" }, "key", {
              ...messages("claude-sonnet-4-6"),
              url: new URL(url),
            }),
          ),
        ).toBeUndefined();
    }),
  );

  test.effect("an older Claude model gets conversation system messages folded into system", () =>
    Effect.gen(function* () {
      const beta = "mid-conversation-system-2026-01-01,other-beta";
      // The Worker names no model: the request's own decides.
      for (const model of ["claude-3-5-sonnet", undefined]) {
        const out = yield* Effect.promise(() =>
          outbound("claude", { type: "bedrock", region: "us-east-1" }, "key", {
            ...messages("claude-3-5-sonnet", beta),
            model,
          }),
        );
        expect(out?.headers.get("anthropic-beta")).toBe("other-beta");
        expect(out?.headers.has("content-length")).toBe(false);
        expect(yield* json(out?.body)).toEqual({
          model: "claude-3-5-sonnet",
          system: [
            { type: "text", text: "be brief" },
            { type: "text", text: "later rule" },
          ],
          messages: [{ role: "user", content: "hi" }],
        });
      }
      for (const [model, folded] of [
        ["anthropic.claude-sonnet-4-20250514-v1:0", true],
        ["us.anthropic.claude-sonnet-4-20250514-v1:0", true],
        [
          "arn:aws:bedrock:us-east-1:123456789012:inference-profile/eu.anthropic.claude-3-haiku-20240307-v1:0",
          true,
        ],
        ["us.anthropic.claude-sonnet-5-5", false],
      ] as const) {
        const keyed = yield* Effect.promise(() =>
          outbound(
            "claude",
            { type: "bedrock", region: "us-east-1" },
            "key",
            messages(model, beta),
          ),
        );
        const signed = yield* Effect.promise(() =>
          routed("claude", "bedrock", {
            ...messages(model, beta),
            url: new URL("https://api.anthropic.com/v1/messages"),
          }),
        );
        for (const body of [keyed?.body, signed?.body])
          expect((yield* json(body)).messages).toHaveLength(folded ? 1 : 2);
      }
      const current = yield* Effect.promise(() =>
        outbound("claude", { type: "direct" }, "key", messages("claude-opus-5-5", beta)),
      );
      expect(current?.headers.get("anthropic-beta")).toBe(beta);
      expect((yield* json(current?.body)).messages).toHaveLength(2);
    }),
  );

  test.effect("a binding takes the same request with its operation and without a credential", () =>
    Effect.gen(function* () {
      const beta = "tools-2024, mid-conversation-system-2026-04-07";
      const out = yield* Effect.promise(() =>
        routed("claude", "bedrock", {
          ...messages("claude-3-5-sonnet", beta),
          url: new URL("https://api.anthropic.com/v1/messages/count_tokens"),
        }),
      );
      expect(out?.path).toBe("messages/count_tokens");
      // The credential and the stale length are gone; the folding `outbound` does ran here too.
      expect(out?.headers).toEqual({ "anthropic-beta": "tools-2024" });
      expect((yield* json(out?.body)).messages).toEqual([{ role: "user", content: "hi" }]);

      const responses = {
        url: new URL("https://api.openai.com/v1/responses/compact"),
        headers: new Headers({ "api-key": "caller" }),
        body: JSON.stringify({ model: "gpt-6.1-sol" }),
      };
      const compact = yield* Effect.promise(() => routed("codex", "azure", responses));
      expect(compact?.path).toBe("responses/compact");
      expect(compact?.headers).toEqual({});
      // Azure's binding names the deployment: the body leaves here as the SDK wrote it.
      expect(yield* json(compact?.body)).toEqual({ model: "gpt-6.1-sol" });

      // Another wire, another host or no body is not this backend's request.
      for (const refused of <Promise<unknown>[]>[
        routed("claude", "azure", responses),
        routed("codex", "bedrock", responses),
        routed("codex", "azure", {
          ...responses,
          url: new URL("https://example.com/v1/responses"),
        }),
        routed("codex", "azure", { ...responses, body: undefined }),
      ])
        expect(yield* Effect.promise(() => refused)).toBeUndefined();
    }),
  );

  test("a declared backend with a missing name refuses and never falls back", () => {
    expect(() => declaredBackend({ type: "azure" }, { AZURE_OPENAI_SUBDOMAIN: "acme" })).toThrow(
      "Azure OpenAI requires a deployment name",
    );
    expect(() =>
      declaredBackend(
        { type: "azure" },
        { AZURE_OPENAI_DEPLOYMENT: " ", AZURE_OPENAI_SUBDOMAIN: "a" },
      ),
    ).toThrow("Azure OpenAI requires a deployment name");
    expect(() => declaredBackend({ type: "azure" }, { AZURE_OPENAI_DEPLOYMENT: "chat" })).toThrow(
      "Azure OpenAI requires an account with a custom subdomain",
    );
    expect(() => declaredBackend({ type: "bedrock" }, {})).toThrow("Invalid Bedrock region");
    for (const region of ["us-east-1.evil.example/", "us", "US-EAST-1"])
      expect(() => bedrockEndpoint(region)).toThrow("Invalid Bedrock region");
    // Each AWS partition has a domain of its own.
    for (const [region, suffix] of [
      ["eu-north-1", "amazonaws.com"],
      ["us-gov-west-1", "amazonaws.com"],
      ["cn-north-1", "amazonaws.com.cn"],
      ["eusc-de-east-1", "amazonaws.eu"],
    ] as const)
      expect(bedrockEndpoint(region)).toBe(
        `https://bedrock-runtime.${region}.${suffix}/anthropic/v1/messages`,
      );
    expect(
      declaredBackend(
        { type: "azure" },
        { AZURE_OPENAI_DEPLOYMENT: "chat", AZURE_OPENAI_SUBDOMAIN: "Acme" },
      ),
    ).toEqual({
      type: "azure",
      host: "acme.openai.azure.com",
      deployment: "chat",
    });
    expect(declaredBackend({ type: "direct" }, { AZURE_OPENAI_DEPLOYMENT: "chat" })).toEqual({
      type: "direct",
    });
  });
});
