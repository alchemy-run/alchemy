import workerdModule from "alchemy/Workers/Workerd/Module";
import type * as Effect from "effect/Effect";
import type { WorkersModule } from "./internal/Globals.ts";

const cloudflare_workers = workerdModule as unknown as Effect.Effect<WorkersModule>;

export default cloudflare_workers;
