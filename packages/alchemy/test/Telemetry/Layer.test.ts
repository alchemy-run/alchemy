import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { layerOtlp } from "@/Telemetry/Layer.ts";

describe("CLI telemetry", { tags: ["unit"] }, () => {
  it.live("export failures never log (#4188)", () =>
    Effect.gen(function* () {
      const requests: HttpClientRequest.HttpClientRequest[] = [];
      const unavailable = HttpClient.make((request) =>
        Effect.sync(() => {
          requests.push(request);
          return HttpClientResponse.fromWeb(request, new Response("unavailable", { status: 503 }));
        }),
      );
      const logs: unknown[] = [];
      const recording = Logger.layer([Logger.make(({ message }) => void logs.push(message))]);

      // A command that outlives the 1s export interval and its 3 retries,
      // so the failed export settles while the command is still running.
      yield* Effect.sleep("5 seconds").pipe(
        Effect.withSpan("command"),
        Effect.provide(
          layerOtlp({}).pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, unavailable)),
            Layer.provide(recording),
          ),
        ),
        Effect.provide(recording),
      );

      expect(requests.length).toBeGreaterThan(0);
      expect(logs).toEqual([]);
    }),
  );
});
