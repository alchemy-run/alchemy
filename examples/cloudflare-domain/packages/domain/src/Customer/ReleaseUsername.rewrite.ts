import * as Domain from "@alchemy.run/domain";
import { UsernameClaim } from "./UsernameClaim.aggregate.ts";

/**
 * Removes a username's claim, so the name no longer leads to anyone.
 *
 * Run it only beside `DeleteCustomer`, as `EraseCustomer` does. By itself it
 * frees a name its customer is still registered under: the next customer to
 * ask is given it, and `ARegisteredCustomerHoldsTheirName` no longer holds.
 * A native search runs each rewrite by itself and reports exactly that.
 */
export class ReleaseUsername extends Domain.Rewrite("ReleaseUsername", {
  of: UsernameClaim,
  delete: true,
}) {}
