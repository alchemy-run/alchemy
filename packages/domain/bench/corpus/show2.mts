import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
const [file, name, api] = process.argv.slice(2);
const m: any = await import(file!);
const report = await Effect.runPromise(
  Verify.report(m[name!], {
    source: file!,
    apis: [m[api!]],
    depth: Number(process.env.DEPTH ?? 2),
    walks: { count: 0 },
  }).pipe(Effect.provide(NodeServices.layer)),
);
console.log(Verify.render(report));
process.exit(0);
