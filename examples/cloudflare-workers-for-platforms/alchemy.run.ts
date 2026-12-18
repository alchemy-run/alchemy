import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Platform from "./src/Platform.ts";
import { Egress, TenantTemplate, Tenants } from "./src/Tenants.ts";

export default Alchemy.Stack(
  "CloudflareWorkersForPlatformsExample",
  {
    providers: Cloudflare.providers(),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const namespace = yield* Tenants;
    const egress = yield* Egress;
    const template = yield* TenantTemplate;
    const platform = yield* Platform;

    return {
      url: platform.url.as<string>(),
      namespace: namespace.name,
      egress: egress.workerName,
      template: template.workerName,
      templateEtag: template.etag,
    };
  }),
);
