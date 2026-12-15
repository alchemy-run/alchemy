import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";
import * as Schema from "effect/Schema";

export class Tenant extends Domain.RequestContext<Tenant>()(
  "Seats/Tenant",
  Schema.Struct({ id: Schema.String }),
) {}

/** Says which tenant sends a command. */
export class TenantSession extends RpcMiddleware.Service<TenantSession, { provides: Tenant }>()(
  "Seats/TenantSession",
) {}

export class SeatsAdded extends Domain.Event("SeatsAdded", { seats: Schema.Int }) {}

export class SeatsRemoved extends Domain.Event("SeatsRemoved", { seats: Schema.Int }) {}

const Positive = Schema.Int.check(Schema.isGreaterThan(0));

export class AddSeats extends Domain.Command("AddSeats", {
  middleware: [TenantSession],
  input: { seats: Positive },
  events: [SeatsAdded],
}) {}

export class RemoveSeats extends Domain.Command("RemoveSeats", {
  middleware: [TenantSession],
  input: { seats: Positive },
  events: [SeatsRemoved],
}) {}

/**
 * A tenant's seats. No command names the tenant: `keyOf` reads it from the
 * command's context. `RemoveSeats` takes away seats the tenant may not have.
 */
export class Seats extends Domain.Aggregate("Seats", {
  id: Schema.String,
  state: Schema.Struct({ seats: Schema.Int }),
  initial: { seats: 0 },
  invariants: { NotNegative: (tenant) => tenant.seats >= 0 },
  commands: [AddSeats, RemoveSeats],
  keyOf: Effect.fn(function* () {
    return (yield* Tenant).id;
  }),
  decide: {
    AddSeats: (_, command) => [new SeatsAdded({ seats: command.seats })],
    RemoveSeats: (_, command) => [new SeatsRemoved({ seats: command.seats })],
  },
  evolve: {
    SeatsAdded: (tenant, event) => ({ seats: tenant.seats + event.seats }),
    SeatsRemoved: (tenant, event) => ({ seats: tenant.seats - event.seats }),
  },
}) {}
