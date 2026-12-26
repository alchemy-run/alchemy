import * as Client from "@alchemy.run/nanocode/Client";
import { expect, test } from "@alchemy.run/test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

const sdk = Effect.fn(function* (specifier: string) {
  const path = yield* Path.Path;
  return yield* Effect.promise(() => {
    const own = Bun.resolveSync("@alchemy.run/nanocode/Client", import.meta.dir);
    return import(Bun.resolveSync(specifier, path.dirname(own)));
  });
});

test.live(
  "browser utilities are the bundled SDK's own objects",
  () =>
    Effect.gen(function* () {
      const client = yield* sdk("nanocode-ts/client");
      const transport = yield* sdk("nanocode-ts/cloudflare/transport");
      for (const name of Object.keys(client).filter((name) => name !== "Plans"))
        expect(Client[name as keyof typeof Client]).toBe(client[name]);
      expect("Plans" in Client).toBe(false);
      expect(Client.ReconnectExhaustedError).toBe(transport.ReconnectExhaustedError);
    }).pipe(Effect.provide(BunServices.layer)),
  { timeout: 30_000, tags: ["unit", "provider:nanocode"] },
);

test.live(
  "create addresses the runner below its base path",
  () =>
    Effect.promise(async () => {
      const paths: string[] = [];
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          paths.push(new URL(request.url).pathname);
          return Response.json({ ok: true });
        },
      });
      try {
        const model = () => ({ provider: "p", model: "m" });
        const client = Client.create({ url: `${server.url.href}agents/a?x=1#h`, model });
        expect((await client.health())?.status).toBe(200);
        expect(paths).toEqual(["/agents/a/health"]);
        expect(() => Client.create({ url: "https://u:p@example.com", model })).toThrow(
          "Credentials are not allowed in the URL",
        );
        expect(() => Client.create({ url: "ftp://example.com", model })).toThrow(
          "Invalid URL protocol",
        );
      } finally {
        server.stop(true);
      }
    }),
  { timeout: 30_000, tags: ["unit", "provider:nanocode"] },
);
