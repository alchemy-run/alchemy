import * as Daytona from "@alchemy.run/daytona";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as reservations from "@distilled.cloud/daytona/v2/reservations";
import * as Effect from "effect/Effect";
import { expectDeployFails } from "../lookup.ts";

const { test } = Test.make({ providers: Daytona.providers() });

test.provider(
  "a lookup of a missing reservation fails the deploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const id = "00000000-0000-4000-8000-000000000000";
      yield* expectDeployFails(
        stack.deploy(
          Effect.gen(function* () {
            const found = Daytona.Reservation.lookup({ id });
            return { regionId: found.regionId };
          }),
        ),
        ["LookupNotFoundError", id],
      );
      yield* stack.destroy();
    }),
  { tags: ["provider:daytona", "live"], timeout: 60_000 },
);

// Reserving a Mac is a paid rental that Daytona can't cancel: it runs until
// its period ends. Set DAYTONA_TEST_MAC_RESERVATION=1 on an organization with
// macOS sandboxes to run the lifecycle.
test.provider.skipIf(!process.env.DAYTONA_TEST_MAC_RESERVATION)(
  "reserve a Mac, turn auto-renew on in place, and stop renewing it on destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const program = (autoRenew: boolean) =>
        Daytona.Reservation("Mac", { regionId: "us", periods: 1, autoRenew });

      const created = yield* stack.deploy(program(false));
      expect(created.autoRenew).toBe(false);
      expect(created.regionId).toBe("us");

      const renewing = yield* stack.deploy(program(true));
      expect(renewing.reservationId).toBe(created.reservationId);
      expect((yield* reservations.getReservation({ id: created.reservationId })).auto_renew).toBe(
        true,
      );

      yield* stack.destroy();
      expect((yield* reservations.getReservation({ id: created.reservationId })).auto_renew).toBe(
        false,
      );
    }),
  { tags: ["provider:daytona", "live"], timeout: 300_000 },
);
