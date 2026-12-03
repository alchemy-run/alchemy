// One share of a search, in a process of its own: what `workers` starts. It
// loads the model and its Apis from their files, runs every sequence but the
// longest as the search that started it does, then the longest that fall to
// it, and prints what they came to as a line of JSON.
import * as Effect from "effect/Effect";
import * as Explore from "../../Explore.ts";
import type * as ModelSearch from "./ModelSearch.ts";

interface Input {
  readonly source: string;
  readonly model: string;
  readonly apis: ReadonlyArray<string>;
  readonly names: ReadonlyArray<string>;
  readonly implemented?: ReadonlyArray<
    readonly [string, { file: string; line: number; column: number }]
  >;
  readonly options: {
    readonly depth: number;
    readonly budget: number;
    readonly instances: number;
    readonly faults: {
      readonly redeliver: boolean;
      readonly reorder: boolean;
      readonly rerun: boolean;
    };
    readonly merge: boolean;
  };
  readonly share: NonNullable<ModelSearch.Options["share"]>;
}

interface Named {
  readonly modelName?: string;
  readonly apiName?: string;
  readonly model?: unknown;
}

const diverged: ModelSearch.Shared = {
  sequences: 0,
  states: 0,
  merged: 0,
  unsettled: 0,
  looked: [],
  undecided: [],
  truncated: false,
  stoppedShort: false,
  found: [],
  diverged: true,
};

const input: Input = JSON.parse(process.argv[2] ?? "{}");
const declared = (module: Record<string, Named>): ReadonlyArray<Named> =>
  Object.values(module).filter(
    (value) => typeof value === "function" || (typeof value === "object" && value !== null),
  );
const model = declared(await import(input.source)).find((value) => value.modelName === input.model);
const apis = (await Promise.all(input.apis.map((file) => import(file))))
  .flatMap(declared)
  .filter(
    (value) =>
      value.apiName !== undefined && value.model === model && input.names.includes(value.apiName),
  );
// A share of another search than the one that asked: it counts for nothing.
if (!model || new Set(apis.map((api) => api.apiName)).size !== input.names.length) {
  console.log(JSON.stringify(diverged));
  process.exit(0);
}
const { layer } = await import("@effect/platform-node/NodeServices");
const shared = await Effect.runPromise(
  Explore.report(model as never, {
    source: input.source,
    apis: apis as never,
    ...(input.implemented ? { implemented: new Map(input.implemented) } : {}),
    ...input.options,
    walks: { count: 0 },
    share: input.share,
  }).pipe(
    Effect.map((report) => report.shared ?? diverged),
    Effect.catchCause(() => Effect.succeed(diverged)),
    Effect.provide(layer),
  ),
);
console.log(JSON.stringify(shared));
process.exit(0);
