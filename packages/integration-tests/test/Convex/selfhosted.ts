import { mintAdminKey } from "@alchemy.run/convex/internal/adminKey";
import * as Docker from "@alchemy.run/docker";
import type { ScratchStack } from "@alchemy.run/test/Alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { findAvailablePort } from "../Docker/Runtime.ts";
import { BACKEND_IMAGE } from "./aws/support.ts";

export const options = {
  tags: ["local", "provider:convex", "provider:convex:functions"],
  timeout: 120_000,
};

const INSTANCE_NAME = "alchemy-push-test";
/** A fixed test secret: 32 bytes, hex. */
const INSTANCE_SECRET = Redacted.make(
  "4361726c4d6172784361726c4d6172784361726c4d6172784361726c4d617278",
);

export const mintTestKey = mintAdminKey({
  instanceName: INSTANCE_NAME,
  instanceSecret: INSTANCE_SECRET,
});

export const makeBackend = Effect.gen(function* () {
  const port = yield* findAvailablePort();
  return { url: `http://127.0.0.1:${port}`, adminKey: yield* mintTestKey, port };
});

export const makeSiteBackend = Effect.gen(function* () {
  const backend = yield* makeBackend;
  const sitePort = yield* findAvailablePort();
  return { ...backend, sitePort, siteUrl: `http://127.0.0.1:${sitePort}` };
});

export type Backend = Effect.Success<typeof makeBackend>;
export type SiteBackend = Effect.Success<typeof makeSiteBackend>;

export const containerFor = (id: string, backend: Backend | SiteBackend) => {
  const ports = [{ external: backend.port, internal: 3210 }];
  const site = "sitePort" in backend;
  if (site) ports.push({ external: backend.sitePort, internal: 3211 });
  return Docker.Container(id, {
    image: BACKEND_IMAGE,
    environment: {
      INSTANCE_NAME,
      INSTANCE_SECRET,
      // Node actions call the backend from inside the container.
      ...(site && {
        CONVEX_CLOUD_ORIGIN: "http://127.0.0.1:3210",
        CONVEX_SITE_ORIGIN: "http://127.0.0.1:3211",
      }),
    },
    ports,
    start: true,
    stopTimeout: "1 second",
  });
};

export const ready = (backend: Backend) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    yield* HttpClient.filterStatusOk(client)
      .get(`${backend.url}/version`)
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 }));
  });

export const startBackend = Effect.fn(function* (
  stack: ScratchStack,
  suffix: string,
  backend: Backend | SiteBackend,
) {
  yield* stack.deploy(containerFor(`Backend-${suffix}`, backend).pipe(Effect.asVoid));
  yield* ready(backend);
});
