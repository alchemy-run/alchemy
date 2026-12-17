import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as pathe from "pathe";
import EntrypointEffectCaller from "./entrypoint-effect-caller.ts";
import type { Api } from "./entrypoint-target-worker.ts";
import { Target } from "./target.ts";

export { Target };

const callerMain = pathe.resolve(import.meta.dirname, "entrypoint-caller-worker.ts");

export const Caller = (target: Cloudflare.Worker) =>
  Cloudflare.Worker("EntrypointCaller", {
    main: callerMain,
    env: {
      API: Cloudflare.WorkerEntrypoint<Api>(target, {
        entrypoint: "Api",
        props: { tenant: "acme" },
      }),
    },
  });

export type CallerEnv = Cloudflare.InferEnv<ReturnType<typeof Caller>>;

/**
 * Stack with two plain Workers:
 *
 * - `EntrypointTarget` — exports a named `Api` entrypoint (greet + a
 *   ctx.props echo) alongside its default handler, and binds its own `Api`
 *   via `Cloudflare.WorkerEntrypoint({ entrypoint: "Api", props })`.
 * - `EntrypointCaller` — binds the target's `Api` entrypoint via
 *   `Cloudflare.WorkerEntrypoint(target, { entrypoint: "Api", props })`.
 *
 * And one Effect Worker, `EntrypointEffectCaller`, which binds the target's
 * `Api` and `Admin` entrypoints with `bindWorker(target, { entrypoint })`.
 */
export default Alchemy.Stack(
  "WorkerEntrypointBindingStack",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const target = yield* Target();

    const caller = yield* Caller(target);
    const effectCaller = yield* EntrypointEffectCaller;

    return {
      targetUrl: target.url.as<string>(),
      callerUrl: caller.url.as<string>(),
      effectCallerUrl: effectCaller.url.as<string>(),
    };
  }),
);
