import { format as utilFormat } from "node:util";
import * as Prove from "@alchemy.run/formal-effect/Prove";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Schema from "effect/Schema";
import { layer as Declared } from "./conformance/declared.ts";
import { cases, sources } from "./conformance/modules.ts";

// A file and the files it reads. `conformance/modules.ts` is the table: each
// case is a name that reaches a function one way, by an import, an export or
// a line at the top of a file. Each is read by the prover and run by the real
// code on the same inputs, and has to give the same.

it.effect(
  "every way a name is imported, exported and declared in a file is what the real code gives",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const here = yield* path.fromFileUrl(new URL("./conformance/", import.meta.url));
      const directory = path.join(here, "modules.generated");
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* Effect.addFinalizer(() =>
        process.env.KEEP_GENERATED
          ? Effect.void
          : Effect.ignore(fs.remove(directory, { recursive: true })),
      );
      for (const [name, text] of Object.entries(sources()))
        yield* fs.writeFileString(path.join(directory, name), text);
      const url = yield* path.toFileUrl(path.join(directory, "Bench.ts"));
      const fixture: { readonly Input: Schema.Top } = yield* Effect.promise(
        () => import(/* @vite-ignore */ url.href),
      );
      const lib: { readonly formatted: (n: number) => string } = yield* Effect.promise(
        () => import(/* @vite-ignore */ url.href.replace("Bench.ts", "lib.ts")),
      );
      const reports = yield* Prove.functions({
        source: url,
        functions: Object.fromEntries(cases.map(({ name }) => [name, fixture.Input])),
        // A function of a package the caller names opaque is not read, wherever it is called.
        opaque: [lib.formatted, utilFormat],
      });
      const byName = new Map(reports.map((report) => [report.name, report]));
      // A name the prover reads is read on every path, and dies where the real code does; one it
      // does not read is reported with the reason given.
      const wrong = cases.flatMap(({ name, unread, dies }) => {
        const report = byName.get(name)!;
        const reason = report.unread[0]?.reason ?? "";
        const fine = unread
          ? report.unread.length > 0 && unread.test(reason)
          : report.complete &&
            report.unread.length === 0 &&
            report.dies.length > 0 === (dies === true);
        return fine ? [] : [`${name}: ${reason}${report.dies.length > 0 ? " dies" : ""}`];
      });
      expect(wrong).toEqual([]);
      // Where a function dies, the report says on which inputs, and what the real one threw.
      expect(byName.get("ExportedEventThatMayNotFit")!.dies).toContainEqual({
        input: { a: expect.toSatisfy((a: number) => a < 0 || a > 5) },
        defect: expect.stringMatching(/^Error: Schema validation failed/),
      });
      const sum = (count: (report: Prove.Report) => number) =>
        reports.reduce((total, report) => total + count(report), 0);
      expect(reports.flatMap((report) => report.differs)).toEqual([]);
      expect(sum((report) => report.uncompared)).toBe(0);
      expect(sum((report) => report.compared)).toBeGreaterThanOrEqual(
        cases.filter((each) => !each.unread).length,
      );
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, Declared))),
  120_000,
);
