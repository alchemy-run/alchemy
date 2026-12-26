/**
 * Process bootstrap for `AWS.BedrockAgentCore.Runtime` containers. The
 * generated entry imports this module and the user's `main`, nothing else —
 * see `alchemy/Runtime/Bootstrap` for why.
 */
import * as Credentials from "@distilled.cloud/aws/Credentials";
import * as Region from "@distilled.cloud/aws/Region";
import { BunServices } from "@effect/platform-bun";
import { BunHttpServer, HttpServer } from "alchemy/Http";
import { RuntimeConfigProviderLive } from "alchemy/Runtime";
import {
  entrypointLayer,
  entrypointTag,
  resolveProgram,
  runProcess,
  stackFromEnv,
} from "alchemy/Runtime/Bootstrap";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import { RuntimeHost } from "../BedrockAgentCore/RuntimeHost.ts";

/**
 * The program's server, which also answers the service's health check:
 * AgentCore asks `GET /ping` of every session's container, and sends an
 * invocation as `POST /invocations`.
 */
const AgentCoreHttpServer = Layer.effect(
  HttpServer,
  Effect.gen(function* () {
    const server = yield* HttpServer;
    return {
      serve: (handler, options) =>
        server.serve(
          Effect.gen(function* () {
            const request = yield* HttpServerRequest;
            if (request.method === "GET" && request.url.split("?")[0] === "/ping") {
              return yield* Effect.orDie(HttpServerResponse.json({ status: "Healthy" }));
            }
            return yield* handler;
          }),
          options,
        ),
    };
  }),
).pipe(Layer.provide(BunHttpServer()));

/** Serve the bundled program with a Bun HTTP server on the injected `PORT`. */
export const bootstrap = (entrypoint: unknown): Promise<void> => {
  const platform = Layer.mergeAll(
    BunServices.layer,
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto,
    Logger.layer([Logger.consolePretty()]),
  );

  // The runtime the program is: its default export, or the one a Layer
  // exported as the default holds (`AgentCore.layerObjectHost`).
  const self = Layer.effectContext(
    Effect.gen(function* () {
      let hosted: Context.Context<never> | undefined;
      const built = yield* Layer.build(entrypointLayer(entrypoint)).pipe(
        Effect.provideService(RuntimeHost, {
          host: (context) => Effect.sync(() => void (hosted = context)),
        }),
      );
      if (built.pipe(Context.getOption(entrypointTag), Option.isSome)) return built;
      if (hosted !== undefined) return Context.merge(built, hosted);
      return yield* Effect.die(
        new Error("The program's default export is neither a runtime nor a Layer that holds one."),
      );
    }),
  );

  const program = resolveProgram("program").pipe(
    Effect.provide(
      self.pipe(
        Layer.provideMerge(stackFromEnv),
        // The runtime's role, wherever the microVM offers its credentials.
        Layer.provideMerge(Credentials.fromChain()),
        Layer.provideMerge(Region.fromEnv()),
        Layer.provideMerge(AgentCoreHttpServer),
        Layer.provideMerge(platform),
        Layer.provideMerge(RuntimeConfigProviderLive),
      ),
    ),
    Effect.scoped,
  );

  return runProcess("AgentCore runtime", program);
};
