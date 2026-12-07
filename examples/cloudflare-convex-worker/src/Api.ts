import * as Cloudflare from "@alchemy.run/cloudflare";
import { ConfectClient, ConfectClientHttp } from "@alchemy.run/convex/ConfectClient";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import refs from "../confect/_generated/refs";
import { Backend } from "./Backend.ts";

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    const convex = yield* ConfectClient(Backend);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        if (request.method === "POST") {
          yield* convex.mutation(refs.public.messages.add, { body: yield* request.text });
        }
        return yield* HttpServerResponse.json(yield* convex.query(refs.public.messages.list));
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(ConfectClientHttp)),
) {}
