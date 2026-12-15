import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import { Default } from "./fixtures/pool.ts";

type Has<T, U> = [Extract<T, U>] extends [never] ? false : true;
const expectType = <T>(_value: T) => undefined;

// A Worker written without Effect has no Effect to give a pool to, so its
// declaration requires one: leaving it out is a type error where the
// Worker is deployed, not a failed deploy.
const Plain = Workerd.Worker("Plain", { main: "./plain.ts", env: { GREETING: "hello" } });
expectType<true>(true as Has<Effect.Services<typeof Plain>, Workerd.PoolHost>);

const Site = Workerd.Worker("Site", { assets: "./public" });
expectType<true>(true as Has<Effect.Services<typeof Site>, Workerd.PoolHost>);

// Providing the pool to the declaration satisfies it.
const Hosted = Plain.pipe(Effect.provide(Default));
expectType<false>(false as Has<Effect.Services<typeof Hosted>, Workerd.PoolHost>);

// Its `env` still types the module.
expectType<{ GREETING: string }>({} as Workerd.InferEnv<typeof Hosted>);
