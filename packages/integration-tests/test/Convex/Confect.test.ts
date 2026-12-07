import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Convex from "@alchemy.run/convex";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import ConfectWorker from "./fixtures/confect-worker.ts";
import { ConfectDeployment } from "./fixtures/resources.ts";
import { CONFECT_FIXTURE_DIR, scratchApp } from "./support.ts";

const providers = Layer.mergeAll(Convex.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers, dev: true });

/** The fixture without what `confect codegen` writes, so only the deploy can make it. */
const ungenerated = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* scratchApp("confect", CONFECT_FIXTURE_DIR);
  yield* fs.remove(path.join(dir, "confect/_generated"), { recursive: true });
  for (const file of yield* fs.readDirectory(path.join(dir, "convex"))) {
    yield* fs.remove(path.join(dir, "convex", file), { recursive: true });
  }
  return dir;
}).pipe(Effect.orDie);

const Stack = Alchemy.Stack(
  "ConvexConfectStack",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const deployment = yield* ConfectDeployment;
    yield* Convex.Functions("ConfectFunctions", { deployment, rootDir: yield* ungenerated });
    const worker = yield* ConfectWorker;
    return { url: worker.url.as<string>() };
  }).pipe(
    // The deploying machine's value, which a dependency layer reads with Config.
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({ MESSAGE_PREFIX: "> " }),
    ),
  ),
);

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

type Reply = { value?: any; tag?: string };

const get = (path: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
    const res = yield* client
      .get(`${url}${path}`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
    return (yield* res.json) as Reply;
  });

const options = {
  tags: ["provider:convex", "provider:convex:functions", "live"],
  timeout: 120_000,
};

test(
  "the push runs confect codegen, and a Worker calls the functions by their refs",
  Effect.gen(function* () {
    const added = yield* get("/add?channel=general&body=hello");
    expect(added.tag).toBeUndefined();
    expect(typeof added.value).toBe("string");

    const { value } = yield* get("/list?channel=general");
    const message = value.find((row: { _id: string }) => row._id === added.value);
    // The dependency layer read MESSAGE_PREFIX at deploy, and
    // Convex.Functions set it on the deployment.
    expect(message.body).toBe("> hello");
  }),
  options,
);

test(
  "a failure the spec declares reaches the Worker as its tagged error",
  Effect.gen(function* () {
    const { tag } = yield* get("/add?channel=&body=hello");
    expect(tag).toBe("EmptyChannel");
  }),
  options,
);
