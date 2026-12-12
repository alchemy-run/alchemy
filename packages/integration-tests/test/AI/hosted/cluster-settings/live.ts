/**
 * A process whose Layer reads a setting when it is built. Its sessions run
 * on the pool's runners, so the setting has to be in their environment, not
 * in the environment of whichever host calls them.
 */
import * as AI from "@alchemy.run/ai";
import * as Cluster from "@alchemy.run/effect-cluster";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { SettingsPool } from "./cluster.ts";

export class Signer extends AI.Process<Signer>()("Signer", {}) {}

/** Signs what it is told with a name read from the deploy's configuration. */
const SignerPlayed = AI.scripted(
  Signer,
  Effect.gen(function* () {
    const name = yield* Config.String("SIGNER_NAME").pipe(Effect.orDie);
    return ({ text }: AI.Turn) => Effect.succeed(`${text}, signed ${name}`);
  }),
);

export default AI.ObjectSessions(SignerPlayed).pipe(
  Layer.provide(Cluster.layerObjectHost("Settings", { main: import.meta.url, pool: SettingsPool })),
);
