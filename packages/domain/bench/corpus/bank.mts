import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
const B = new URL("../../../../examples/cloudflare-domain/packages/domain/src/", import.meta.url)
  .pathname;
const m: any = await import(`${B}Bank.model.ts`);
const a: any = await import(`${B}CustomerApi.api.ts`);
const b: any = await import(`${B}SupportApi.api.ts`);
const began = performance.now();
const report = await Effect.runPromise(
  Verify.report(m.Bank, {
    source: `${B}Bank.model.ts`,
    apis: [a.CustomerApi, b.SupportApi],
    depth: Number(process.env.DEPTH ?? 1),
    walks: { count: 0 },
  }).pipe(Effect.provide(NodeServices.layer)),
);
for (const rule of report.rules)
  console.log(
    rule.standing.padEnd(10),
    rule.name,
    rule.unproved
      ? `| ${rule.unproved.by}: ${
          "reason" in rule.unproved.verdict
            ? String(rule.unproved.verdict.reason)
                .replace(/\S+\/(\S+\.ts)/, "$1")
                .slice(0, 170)
            : ""
        }`
      : "",
  );
console.log(Math.round(performance.now() - began), "ms");
process.exit(0);
