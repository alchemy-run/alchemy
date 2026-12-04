import { existsSync } from "node:fs";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Docker, DockerLive } from "@alchemy.run/docker";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";
import { authenticatedRegistry } from "../../Docker/Runtime.ts";
import DockerfilePathWorker from "./fixtures/dockerfile-path/worker.ts";
import FuseStack from "./fixtures/fuse/stack.ts";
import PrivateImageWorker from "./fixtures/private/worker.ts";
import LocalRemoteStack, { state } from "./fixtures/remote/local-stack.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state,
  dev: true,
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// First request has to wait for the local runtime to `docker pull` the image
// and boot the container, so give it plenty of room.
const HOOK_TIMEOUT = 300_000;
const TEST_TIMEOUT = 240_000;

const readinessSchedule = Schedule.min([
  Schedule.exponential("500 millis"),
  Schedule.spaced("3 seconds"),
]);

/**
 * Remote container (`image`) under `alchemy dev`: the local provider must
 * resolve `dev: { imageUri }` so the local runtime can `docker pull` the
 * pre-built image (regression: it previously died with "Container requires a
 * `main` entrypoint" because it only handled the Effect-native variant).
 * The DO proxies a request to the echo server running inside the container.
 */
describe(
  "local remote container (image)",
  {
    tags: ["provider:cloudflare", "provider:cloudflare:container", "provider:cloudflare:worker"],
  },
  () => {
    const stack = beforeAll(deploy(LocalRemoteStack), {
      timeout: HOOK_TIMEOUT,
    });
    afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(LocalRemoteStack), {
      timeout: HOOK_TIMEOUT,
    });

    test(
      "pulls the remote image and serves it over its TCP port",
      Effect.gen(function* () {
        const { url } = yield* stack;
        const client = yield* HttpClient.HttpClient;

        // `new URL` (not `${url}/hello`): the dev url has a trailing slash, and
        // a `//hello` path is protocol-relative — the local dev proxy would
        // resolve it to host "hello" and die with a DNS error.
        const body = yield* client.get(new URL("/hello", url)).pipe(
          Effect.flatMap((r) =>
            r.status !== 200
              ? Effect.fail(new Error(`not ready: ${r.status}`))
              : Effect.flatMap(r.text, (text) =>
                  // mendhak/http-https-echo echoes the request (method, path,
                  // headers) back as JSON.
                  text.includes("method")
                    ? Effect.succeed(text)
                    : Effect.fail(new Error(`not ready: got ${text}`)),
                ),
          ),
          Effect.timeout("30 seconds"),
          Effect.retry({ schedule: readinessSchedule, times: 30 }),
        );
        expect(body).toContain("method");
      }).pipe(logLevel),
      { tags: ["local"], timeout: TEST_TIMEOUT },
    );
  },
);

/**
 * A private remote `image` under `alchemy dev` pulls with the Container's
 * `registry` credentials, like a deploy does. The registry is an
 * htpasswd-protected `registry:2` on a free port that no `docker login` on
 * this machine knows, and the pushed tag is removed locally so the runtime
 * cannot fall back to a local copy.
 */
describe(
  "local private container (image + registry)",
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:container",
      "provider:cloudflare:worker",
      "local",
    ],
  },
  () => {
    const ECHO_IMAGE = "mendhak/http-https-echo:latest";

    test.provider(
      "pulls the private image with the registry credentials",
      (stack) =>
        Effect.gen(function* () {
          const docker = yield* Docker;
          const registry = yield* authenticatedRegistry();
          const image = `${registry.host}/echo:1`;
          yield* Effect.addFinalizer(() => docker.image.remove(image, true).pipe(Effect.ignore));
          yield* docker.image.pull(ECHO_IMAGE, "linux/amd64");
          yield* docker.image.tag(ECHO_IMAGE, image);
          yield* docker.image.push(image, registry.credentials, "linux/amd64");
          yield* docker.image.remove(image, true);

          const config = ConfigProvider.orElse(
            ConfigProvider.fromUnknown({
              PRIVATE_CONTAINER_IMAGE: image,
              PRIVATE_CONTAINER_REGISTRY: registry.host,
              PRIVATE_CONTAINER_PASSWORD: "alchemy-test-password",
            }),
            yield* ConfigProvider.ConfigProvider,
          );

          yield* Effect.gen(function* () {
            yield* stack.destroy();
            const { worker } = yield* stack.deploy(
              Effect.gen(function* () {
                return { worker: yield* PrivateImageWorker };
              }),
            );
            const client = yield* HttpClient.HttpClient;
            const body = yield* client.get(new URL("/hello", worker.url!)).pipe(
              Effect.flatMap((r) =>
                r.status !== 200
                  ? Effect.fail(new Error(`not ready: ${r.status}`))
                  : Effect.flatMap(r.text, (text) =>
                      text.includes("method")
                        ? Effect.succeed(text)
                        : Effect.fail(new Error(`not ready: got ${text}`)),
                    ),
              ),
              Effect.timeout("30 seconds"),
              Effect.retry({ schedule: readinessSchedule, times: 30 }),
            );
            expect(body).toContain("method");
            yield* stack.destroy();
          }).pipe(Effect.provideService(ConfigProvider.ConfigProvider, config));
        }).pipe(
          Effect.provide(
            Layer.provideMerge(DockerLive, Layer.merge(NodeServices.layer, FetchHttpClient.layer)),
          ),
          logLevel,
        ),
      { timeout: TEST_TIMEOUT },
    );
  },
);

/**
 * #3320: a relative `dockerfile` resolves against `context` (it used to
 * resolve against the working directory and failed with `NotFound`), and an
 * absolute `dockerfile` is used as-is.
 */
describe(
  "local container dockerfile path",
  {
    tags: [
      "provider:cloudflare",
      "provider:cloudflare:container",
      "provider:cloudflare:worker",
      "local",
    ],
  },
  () => {
    test.provider(
      "resolves a relative dockerfile against context",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();
          // The deploy is the assertion: before #3320 it failed resolving the Dockerfile.
          const { worker } = yield* stack.deploy(
            Effect.gen(function* () {
              return { worker: yield* DockerfilePathWorker };
            }),
          );
          expect(worker.url).toMatch(/^http:\/\/localhost:/);
          yield* stack.destroy();
        }).pipe(logLevel),
      { timeout: 120_000 },
    );
  },
);

/**
 * A container that mounts a FUSE filesystem (as `s3fs` or `tigrisfs` mount R2)
 * under `alchemy dev`, as deployed Containers can. A Linux host without
 * /dev/fuse has no device to give the container.
 */
describe.skipIf(process.platform === "linux" && !existsSync("/dev/fuse"))(
  "local container FUSE mount",
  {
    tags: ["provider:cloudflare", "provider:cloudflare:container", "provider:cloudflare:worker"],
  },
  () => {
    const stack = beforeAll(deploy(FuseStack), { timeout: HOOK_TIMEOUT });
    afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(FuseStack), {
      timeout: HOOK_TIMEOUT,
    });

    test(
      "mounts a FUSE filesystem inside the container",
      Effect.gen(function* () {
        const { url } = yield* stack;
        const client = yield* HttpClient.HttpClient;

        const body = yield* client.get(new URL("/", url)).pipe(
          Effect.flatMap((r) =>
            r.status !== 200 ? Effect.fail(new Error(`not ready: ${r.status}`)) : r.text,
          ),
          Effect.timeout("30 seconds"),
          Effect.retry({ schedule: readinessSchedule, times: 30 }),
        );
        // Without the privileges bindfs fails: "fuse: device not found".
        expect(body.trim()).toBe("read through fuse");
      }).pipe(logLevel),
      { tags: ["local"], timeout: TEST_TIMEOUT },
    );
  },
);
