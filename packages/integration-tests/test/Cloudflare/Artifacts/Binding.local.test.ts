import * as path from "node:path";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import ArtifactsEffectWorker from "./fixtures/effect-worker.ts";
import { AsyncWorker } from "./fixtures/stack.ts";

const { test } = Test.make({ providers: Cloudflare.providers(), dev: true });

const request = <T = unknown>(worker: string, route: string, method: "get" | "post" | "del") =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const response = yield* http[method](new URL(route, worker));
    if (response.status !== 200) {
      throw new Error(`${method} ${route}: ${response.status} ${yield* response.text}`);
    }
    return (yield* response.json) as T;
  });

test.provider(
  "dispatches both Worker Artifacts bindings to the same local namespace",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { asyncUrl, effectUrl } = yield* stack.deploy(
        Effect.gen(function* () {
          const asyncWorker = yield* AsyncWorker;
          const effectWorker = yield* ArtifactsEffectWorker;
          return {
            asyncUrl: asyncWorker.url.as<string>(),
            effectUrl: effectWorker.url.as<string>(),
          };
        }),
      );
      expect(asyncUrl).toMatch(/^http:\/\/localhost:\d+$/);
      expect(effectUrl).toMatch(/^http:\/\/localhost:\d+$/);
      yield* request(asyncUrl, "/delete?name=binding-proof", "del");
      const created = yield* request<{ remote: string; hasToken: boolean }>(
        asyncUrl,
        "/create?name=binding-proof",
        "post",
      );
      expect(created.remote).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/git\//);
      expect(created.hasToken).toBe(true);
      expect(yield* request(effectUrl, "/list", "get")).toMatchObject({
        names: ["binding-proof"],
      });
      expect(yield* request(effectUrl, "/delete?name=binding-proof", "del")).toEqual({
        deleted: true,
      });
      expect(yield* request(asyncUrl, "/list", "get")).toMatchObject({ total: 0 });
      yield* stack.destroy();
    }),
  { tags: ["provider:cloudflare", "provider:cloudflare:artifacts", "local"], timeout: 60_000 },
);

test.provider(
  "remote opts out by binding name without changing the deployed descriptor",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const plan = yield* stack.plan(
        Cloudflare.Worker("RemoteRepos", {
          main: path.resolve(import.meta.dirname, "fixtures/async-worker.ts"),
          env: {
            REPOS: Cloudflare.Artifacts.Namespace("Source", { namespace: "templates" }).pipe(
              Alchemy.remote(),
            ),
          },
        }),
      );
      const remote = plan.resources.RemoteRepos?.bindings.find(
        (binding) => binding.sid === "REPOS",
      );
      expect(remote?.data).toMatchObject({ devRemote: { REPOS: true } });
      expect(remote?.data.bindings).toEqual([
        { type: "artifacts", name: "REPOS", namespace: "templates" },
      ]);
      yield* stack.destroy();
    }),
  { tags: ["provider:cloudflare", "provider:cloudflare:artifacts", "local"] },
);
