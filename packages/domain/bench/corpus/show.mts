import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
if (process.env.X_EXIT) setTimeout(() => process.exit(0), Number(process.env.X_EXIT));
const [file, name] = process.argv.slice(2);
const m: any = await import(file!);
const report = await Effect.runPromise(
  Verify.replayed(m[name!], {
    source: file!,
    apis: [m[`${name}Api`]],
    depth: Number(process.env.DEPTH ?? 1),
    walks: { count: 0 },
  }).pipe(Effect.provide(NodeServices.layer)),
);
console.log(Verify.render(report));
process.exit(0);
