import * as Cloudflare from "@alchemy.run/cloudflare";
import { ConfectClient, ConfectClientHttp } from "@alchemy.run/convex/ConfectClient";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import refs from "./confect/confect/_generated/refs";
import { ConfectDeployment } from "./resources.ts";

type Failure = { readonly _tag: string };

/** Answers with the value, or the tag of a typed failure. */
const tagged = <A, R>(effect: Effect.Effect<A, Failure, R>) =>
  effect.pipe(
    Effect.map((value): { value?: A; tag?: string } => ({ value })),
    Effect.catch((error) => Effect.succeed({ tag: error._tag })),
    Effect.flatMap((body) => HttpServerResponse.json(body)),
  );

export default class ConfectWorker extends Cloudflare.Worker<ConfectWorker>()(
  "ConfectWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const convex = yield* ConfectClient(ConfectDeployment);
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://worker");
        const param = (name: string) => url.searchParams.get(name) ?? "";
        switch (url.pathname) {
          case "/add":
            return yield* tagged(
              convex.mutation(refs.public.messages.add, {
                channel: param("channel"),
                body: param("body"),
              }),
            );
          case "/list":
            return yield* tagged(
              convex.query(refs.public.messages.list, { channel: param("channel") }),
            );
          default:
            return HttpServerResponse.text("ok");
        }
      }),
    };
  }).pipe(Effect.provide(ConfectClientHttp)),
) {}
