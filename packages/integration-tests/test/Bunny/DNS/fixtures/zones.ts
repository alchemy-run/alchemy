import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

// The test account owns no domain. bunny.net takes a zone for any domain no
// other account has added, so each zone uses a made-up one, derived from the
// stage: the same on every run, at deploy and in the deployed Worker, and
// distinct per user.
const domainOf = (label: string) =>
  Effect.map(
    Alchemy.Stage,
    (stage) => `${stage.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${label}-alchemy-bunny.dev`,
  );

/** The zone both fixture Workers bind. */
export const BoundZone = Effect.flatMap(domainOf("bindings"), (domain) =>
  Bunny.DNS.Zone("BindingsZone", { domain }),
);

/** A zone no Worker binds: no host key may touch it. */
export const OtherZone = Effect.flatMap(domainOf("bindings-other"), (domain) =>
  Bunny.DNS.Zone("BindingsOtherZone", { domain }),
);
