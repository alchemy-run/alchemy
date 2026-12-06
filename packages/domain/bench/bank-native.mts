// Checks the example bank with the native engine and prints its report.
//   node bank-native.mts [depth]
import * as Native from "@alchemy.run/domain/Native";
import * as Effect from "effect/Effect";
const B = new URL("../../../examples/cloudflare-domain/packages/domain/src/", import.meta.url)
  .pathname;
const m: any = await import(`${B}Bank.model.ts`);
const a: any = await import(`${B}CustomerApi.api.ts`);
const b: any = await import(`${B}SupportApi.api.ts`);
const fraud: any = await import(`${B}Fraud/FraudCheck.external.ts`);
const actor: any = await import(`${B}CurrentActor.context.ts`);
const payments: any = await import(`${B}Settlement/Payments.external.ts`);
const report = await Effect.runPromise(
  Native.check(m.Bank, {
    source: `${B}Bank.model.ts`,
    apis: [a.CustomerApi, b.SupportApi],
    depth: Number(process.argv[2] ?? 1),
    scope: {
      ids: ["a", "b"],
      numbers: [1, 2000],
      // One transfer, between the main accounts the bank opens for two customers.
      fields: {
        transferId: ["t"],
        accountId: ["a-main", "b-main"],
        from: ["a-main", "b-main"],
        to: ["a-main", "b-main"],
        customerId: ["a", "b"],
        username: ["u"],
        name: ["n"],
        owner: ["n"],
        reason: ["r"],
        settlementId: ["s"],
      },
    },
    externals: [fraud.FraudCheck, payments.Payments],
    contexts: [
      [actor.CurrentActor, { _tag: "Customer", customerId: "a" }, { _tag: "Agent", agentId: "a" }],
    ],
  }).pipe(
    Effect.catchTag("NativeError", (error) => Effect.succeed({ failed: error.reason } as const)),
  ),
);
console.log(JSON.stringify(report, null, 1).slice(0, 4000));
