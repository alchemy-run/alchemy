import * as AI from "@alchemy.run/ai";
import { Owner, Tenant, tenancy } from "./Tenancy.ts";

class Tenancy extends AI.Process<Tenancy>()("Tenancy", { as: [Owner, Tenant] }) {}

export default tenancy(
  import.meta.url,
  Tenancy.toLayer({ description: "Tenancy" })`Answer with revision-two.`,
);
