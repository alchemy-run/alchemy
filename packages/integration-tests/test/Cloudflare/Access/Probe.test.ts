import * as Cloudflare from "@alchemy.run/cloudflare";
import * as RemoteBindingsAccess from "@alchemy.run/cloudflare-runtime/core/remote-bindings/Access";
import * as Access from "@alchemy.run/cloudflare/Access";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as pathe from "pathe";

const { test } = Test.make({ providers: Cloudflare.providers() });

const main = pathe.resolve(import.meta.dirname, "fixtures", "slow-access-host.ts");

const ready = (url: string) =>
  Effect.promise((signal) =>
    fetch(`${url}/ready`, { cache: "no-store", signal }).then(
      (res) => res.ok,
      () => false,
    ),
  );

test.provider(
  "a host behind Access that takes seconds to answer gets the service token",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { url } = yield* stack.deploy(
        Effect.gen(function* () {
          const host = yield* Cloudflare.Worker("SlowAccessHost", { main });
          return { url: host.url };
        }),
      );
      expect(url).toBeDefined();
      // A fresh workers.dev script takes seconds to reach every request: one
      // can get the script while the next gets the 404 placeholder. Wait until
      // it answers several in a row.
      const settled = Effect.forEach(Array.from({ length: 5 }), () => ready(url!)).pipe(
        Effect.map((answers) => answers.every(Boolean)),
      );
      expect(
        yield* settled.pipe(
          Effect.repeat({ until: (ok) => ok, schedule: Schedule.spaced("2 seconds"), times: 30 }),
        ),
      ).toBe(true);

      const host = new URL(url!).host;
      // The service token reaches Alchemy as configuration, as it would from
      // the shell or `.env`.
      const serviceToken = Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: {
              CLOUDFLARE_ACCESS_CLIENT_ID: "client-id.access",
              CLOUDFLARE_ACCESS_CLIENT_SECRET: "client-secret",
            },
          }),
        ),
      );
      const expected = {
        "CF-Access-Client-Id": "client-id.access",
        "CF-Access-Client-Secret": "client-secret",
      };

      // The deploy CLI's probe, with a fresh cache rather than the one the
      // providers already built.
      expect(
        yield* Effect.gen(function* () {
          const access = yield* Access.Access;
          return yield* access.getAccessHeaders(host);
        }).pipe(
          Effect.provide(Access.AccessLive),
          Effect.provideService(Layer.CurrentMemoMap, Layer.makeMemoMapUnsafe()),
          serviceToken,
        ),
      ).toEqual(expected);

      // The remote-bindings probe `alchemy dev` uses.
      expect(
        yield* Effect.gen(function* () {
          const access = yield* RemoteBindingsAccess.Access;
          return yield* access.getAccessHeaders(host);
        }).pipe(
          Effect.provide(RemoteBindingsAccess.layer),
          Effect.provideService(Layer.CurrentMemoMap, Layer.makeMemoMapUnsafe()),
          serviceToken,
        ),
      ).toEqual(expected);

      yield* stack.destroy();
    }),
  { tags: ["provider:cloudflare", "provider:cloudflare:access", "live"], timeout: 180_000 },
);
