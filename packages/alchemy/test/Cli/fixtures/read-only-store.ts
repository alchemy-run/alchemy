import * as Alchemy from "alchemy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { State } from "alchemy/State";
import * as Provisioning from "alchemy/State/Provisioning";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * A stack whose state store is missing on first use, as a provider store
 * reports it: the local store behind `Provisioning.deployMissing`, which
 * prints `FIXTURE_STORE_DEPLOYED` when it deploys. Pins which commands may
 * provision a store and which only read.
 */
interface Probe extends Resource<"CliReadOnly.Probe", {}, { id: string }> {}
const Probe = Resource<Probe>("CliReadOnly.Probe");

const ProbeProvider = Provider.effect(
  Probe,
  Effect.succeed({
    list: () => Effect.succeed([]),
    reconcile: Effect.fn(function* ({ id }) {
      return { id };
    }),
    delete: () => Effect.void,
  }),
);

const missingStore = Layer.effect(
  State,
  Effect.map(State, (local) =>
    Provisioning.deployMissing(
      { backend: "fixture", label: "Fixture state store", configured: true },
      Effect.sync(() => console.log("FIXTURE_STORE_DEPLOYED")),
    ).pipe(
      Effect.andThen(local),
      // As the provider stores do: a store that can't open is a defect.
      Effect.orDie,
    ),
  ),
).pipe(Layer.provide(Alchemy.localState()));

export default Alchemy.Stack(
  "CliReadOnlyStore",
  { providers: ProbeProvider, state: missingStore },
  Effect.gen(function* () {
    yield* Probe("Probe", {});
  }),
);
