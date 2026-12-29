import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { Account } from "../Account/Account.aggregate.ts";
import { AccountId } from "../Account/Account.id.ts";
import { Customer } from "./Customer.aggregate.ts";

/**
 * Every account a customer opened, closed and reassigned ones too: the ones
 * that hold their name. Only {@link EraseCustomer} reads it.
 */
export class OpenedAccounts extends Domain.View("OpenedAccounts", {
  from: [Account],
  key: Customer,
  keyOf: { AccountOpened: ({ event }) => Customer.ref(event.customerId) },
  state: Schema.Struct({ accounts: Schema.Array(AccountId) }),
  initial: { accounts: [] },
  evolve: {
    AccountOpened: (opened, _, { source }) => ({ accounts: [...opened.accounts, source.id] }),
  },
}) {}
