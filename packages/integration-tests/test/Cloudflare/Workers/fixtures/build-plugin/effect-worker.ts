import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

// An Effect-native Worker whose own `build` carries a rolldown plugin: the
// bundle goes through the Effect entry (bridge + exports) and the plugin.
// The deploy process imports this module too, so the plugin-only module is
// imported only when a request runs.
export default class BuildPluginEffectWorker extends Cloudflare.Worker<BuildPluginEffectWorker>()(
  "BuildPluginEffectWorker",
  {
    main: import.meta.url,
    build: {
      input: {
        plugins: [
          {
            name: "answer",
            resolveId: (id: string) => (id === "virtual:answer" ? `\0${id}` : undefined),
            load: (id: string) =>
              id === "\0virtual:answer" ? `export default "effect:${7 * 6}";` : undefined,
          },
        ],
      },
    },
  },
  Effect.gen(function* () {
    return {
      fetch: Effect.promise(
        // @ts-expect-error -- resolved by the Worker's build plugin
        () => import("virtual:answer") as Promise<{ default: string }>,
      ).pipe(Effect.map(({ default: answer }) => HttpServerResponse.text(answer))),
    };
  }),
) {}
