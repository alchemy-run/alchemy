import * as AI from "@alchemy.run/ai";
import { tenancy } from "./Tenancy.ts";

class Tenancy extends AI.Process<Tenancy>()("Tenancy", {}) {}

export default tenancy(
  import.meta.url,
  Tenancy.toLayer({ description: "Tenancy" })`Answer with revision-one.`,
);
