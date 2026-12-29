import * as AWS from "@alchemy.run/aws";
import { ContainerPlatform } from "@alchemy.run/cloudflare/Containers/ContainerPlatform";
import * as GCP from "@alchemy.run/gcp";
import * as Kubernetes from "@alchemy.run/kubernetes";
import * as Prisma from "@alchemy.run/prisma";
import { describe, expect, it } from "@alchemy.run/test";
import { HttpServer } from "alchemy/Http";
import { ServerHost } from "alchemy/Runtime/ServerHost";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { testStackContext } from "../Prisma/fixtures/StackContext.ts";

class LoopName extends Context.Service<LoopName, string>()("Test.LoopName") {}

const main = import.meta.filename;

/** Every host with a `run` of its own, and the export its bootstrap runs. */
const hosts: ReadonlyArray<{
  name: string;
  program: "program" | "default";
  declare: (impl: Effect.Effect<any, never, any>) => Effect.Effect<any, any, any>;
}> = [
  {
    name: "AWS.ECS.Task",
    program: "program",
    declare: (impl) => AWS.ECS.Task("Task", { main }, impl),
  },
  {
    name: "AWS.Lambda.MicrovmImage",
    program: "default",
    declare: (impl) => AWS.Lambda.MicrovmImage("Microvm", { main } as any, impl),
  },
  {
    name: "Cloudflare.Container",
    program: "default",
    declare: (impl) => ContainerPlatform("Container", { main }, impl),
  },
  {
    name: "Kubernetes.Job",
    program: "program",
    declare: (impl) => Kubernetes.Job("Job", { main } as any, impl),
  },
  {
    name: "Prisma.Compute",
    program: "default",
    declare: (impl) => Prisma.Compute("Compute", { main } as any, impl),
  },
];

describe("host.run keeps the services provided around it", { tags: ["unit", "local"] }, () => {
  for (const { name, program, declare } of hosts) {
    it.effect(
      name,
      () =>
        Effect.gen(function* () {
          const ran = yield* Deferred.make<string>();
          const logged: unknown[] = [];

          const host = yield* declare(
            Effect.gen(function* () {
              const { run } = yield* ServerHost;
              yield* run(
                Effect.gen(function* () {
                  const loop = yield* LoopName;
                  yield* Effect.log("running");
                  yield* Deferred.succeed(ran, loop);
                  return yield* Effect.never;
                }),
              ).pipe(Effect.provideService(LoopName, "poller"));
            }),
          ).pipe(
            // The bootstrap's console logger is in context during Construction…
            Effect.provide(Layer.mergeAll(testStackContext, Logger.layer([Logger.make(() => {})]))),
          );

          const exports = yield* host.RuntimeContext.exports;
          const result = yield* Effect.raceFirst(
            Effect.andThen(exports[program] as Effect.Effect<unknown>, Effect.die("exited")),
            Deferred.await(ran),
          ).pipe(
            // …and telemetry adds its own around the program afterwards.
            Effect.provide(Logger.layer([Logger.make(({ message }) => void logged.push(message))])),
          );

          expect(result).toBe("poller");
          expect(logged.flat()).toContain("running");
        }) as Effect.Effect<void>,
    );
  }
});

describe("host.listen keeps the services provided around it", { tags: ["unit", "local"] }, () => {
  it.effect(
    "GCP.Run.Service",
    () =>
      Effect.gen(function* () {
        const answered = yield* Deferred.make<string>();
        const host: any = yield* GCP.Run.Service(
          "Service",
          { main } as any,
          Effect.gen(function* () {
            const service = yield* GCP.Run.Service;
            yield* service
              .listen(() => Effect.map(LoopName, (name) => HttpServerResponse.text(name)))
              .pipe(Effect.provideService(LoopName, "listener"));
          }) as Effect.Effect<any, never, any>,
        ).pipe(Effect.provide(testStackContext));

        // The bootstrap's HTTP server, answering one request.
        const server = HttpServer.of({
          serve: (handler) =>
            handler.pipe(
              Effect.flatMap((response) =>
                Effect.promise(() => HttpServerResponse.toWeb(response).text()),
              ),
              Effect.flatMap((body) => Deferred.succeed(answered, body)),
              Effect.provideService(
                HttpServerRequest.HttpServerRequest,
                HttpServerRequest.fromWeb(new Request("http://host/")),
              ),
              Effect.orDie,
            ) as Effect.Effect<any, never, any>,
        });
        const exports = yield* host.RuntimeContext.exports;
        const result = yield* Effect.raceFirst(
          Effect.andThen(exports.program as Effect.Effect<unknown>, Effect.die("exited")),
          Deferred.await(answered),
        ).pipe(Effect.provideService(HttpServer, server));
        expect(result).toBe("listener");
      }) as Effect.Effect<void>,
  );
});
