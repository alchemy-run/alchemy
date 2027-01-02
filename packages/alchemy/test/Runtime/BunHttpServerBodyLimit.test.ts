import { once } from "node:events";
import { request } from "node:http";
import { createServer } from "node:net";
import { describe, expect, test } from "@alchemy.run/test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { BunHttpServer, HttpServer } from "@/Http.ts";

const freePort = async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  await once(probe, "close");
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return address.port;
};

const post = (env: Record<string, string>, limit?: number, chunked = false) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const port = yield* Effect.promise(freePort);
      const http = yield* HttpServer;
      yield* http.serve(
        Effect.gen(function* () {
          const request = yield* HttpServerRequest;
          const body = yield* request.text;
          return HttpServerResponse.text(String(body.length));
        }),
        { port },
      );
      return yield* Effect.promise(
        () =>
          new Promise<number | undefined>((resolve, reject) => {
            const bytes = new Uint8Array(4097).fill(97);
            const req = request(
              {
                host: "127.0.0.1",
                port,
                method: "POST",
                agent: false,
                headers: chunked
                  ? { "Transfer-Encoding": "chunked" }
                  : { "Content-Length": bytes.length },
              },
              (res) => {
                res.resume();
                res.once("end", () => resolve(res.statusCode));
                res.once("error", reject);
              },
            );
            req.once("error", reject);
            req.end(bytes);
          }),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        BunHttpServer({
          hostname: "127.0.0.1",
          ...(limit === undefined ? {} : { maxRequestBodySize: limit }),
        }),
      ),
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(env)),
    ),
  );

describe("BunHttpServer request body limit", { tags: ["unit", "local"] }, () => {
  test("rejects a request one byte over the configured limit", async () => {
    expect(await post({ MAX_REQUEST_BODY_SIZE: "4096" })).toBe(413);
  });

  test("the explicit limit overrides the environment in both directions", async () => {
    expect(await post({ MAX_REQUEST_BODY_SIZE: "4097" }, 4096)).toBe(413);
    expect(await post({ MAX_REQUEST_BODY_SIZE: "4096" }, 4097)).toBe(200);
  });

  test("leaves Bun's default in place without a limit", async () => {
    expect(await post({})).toBe(200);
  });

  // Bun started enforcing the limit without Content-Length in 1.4.
  test.runIf(Bun.semver.order(Bun.version, "1.4.0") >= 0)(
    "rejects an oversized chunked request",
    async () => {
      expect(await post({ MAX_REQUEST_BODY_SIZE: "4096" }, undefined, true)).toBe(413);
    },
  );
});
