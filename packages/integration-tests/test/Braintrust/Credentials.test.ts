import * as Braintrust from "@alchemy.run/braintrust";
import { expect, test } from "@alchemy.run/test";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

test.effect("a scoped credential overrides the deployment key on the host", () =>
  Effect.gen(function* () {
    const env: Record<string, unknown> = {};
    const scoped = Redacted.make("scoped");
    const writer = Braintrust.Logs.InsertHttp.pipe(
      Layer.provide(
        Braintrust.runtimeCredentials({
          apiKey: scoped,
          apiBaseUrl: "https://api-eu.braintrust.dev/",
        }),
      ),
    );
    yield* Braintrust.Logs.Insert.pipe(
      Effect.provide(writer),
      Effect.provide(Braintrust.fromApiKey({ apiKey: Redacted.make("deploy") })),
      Effect.provideService(RuntimeContext, {
        Type: "Test",
        id: "Writer",
        env,
        set: (key, value) =>
          Effect.sync(() => {
            if (!Output.isNamedExpr(value) || !Output.isLiteralExpr(value.expr))
              throw new Error("Expected named literal");
            env[key] = value.expr.value;
            return key;
          }),
        get: <A>(key: string) => Effect.succeed(env[key] as A | undefined),
      }),
    );
    expect(env.BRAINTRUST_API_KEY).toBe(scoped);
    expect(env.BRAINTRUST_API_URL).toBe("https://api-eu.braintrust.dev");
  }),
);

test.effect("deployment credentials alone cannot authorize a host", () =>
  Effect.gen(function* () {
    const exit = yield* Braintrust.BraintrustBindings.bindBraintrust.pipe(
      Effect.provide(Braintrust.fromApiKey({ apiKey: Redacted.make("deploy") })),
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})),
      Effect.exit,
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure")
      expect(Cause.pretty(exit.cause)).toContain("BRAINTRUST_RUNTIME_API_KEY");
  }),
);
