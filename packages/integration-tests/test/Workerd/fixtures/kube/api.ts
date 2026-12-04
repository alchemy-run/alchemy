import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import Counter from "../counter.ts";
import { Default } from "./cluster.ts";
import { API_NODE_PORT } from "./cluster.ts";

export const Notes = Workerd.KV.Namespace("KubeNotes");

/** A Worker on a node port, with a Durable Object class and a KV namespace. */
export default class KubeApi extends Workerd.Worker<KubeApi>()(
  "KubeApi",
  { main: import.meta.url, port: API_NODE_PORT },
  Effect.gen(function* () {
    const counters = yield* Counter;
    const notes = yield* Workerd.KV.ReadWriteNamespace(Notes);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.url, "http://api");
        const [, route, name = "default"] = url.pathname.split("/");
        switch (route) {
          case "increment":
            return yield* HttpServerResponse.json({
              count: yield* counters.getByName(name).increment(),
            });
          case "kv-put":
            yield* notes.put(name, url.searchParams.get("value") ?? "");
            return yield* HttpServerResponse.json({ ok: true });
          case "kv-get":
            return yield* HttpServerResponse.json({ value: yield* notes.get(name) });
          default:
            return HttpServerResponse.text("ok");
        }
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Default, Workerd.KV.ReadWriteNamespaceBinding))),
) {}
