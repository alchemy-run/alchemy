// Use a disposable backend. A push replaces the app and starts a job every second.
// Set the four variables below and run `pnpm exec alchemy deploy --stage local` here.
import * as Convex from "@alchemy.run/convex";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import { Audit } from "./src/audit/component.ts";
import { recent, record } from "./src/audited.ts";
import { AppCrons } from "./src/crons.ts";
import { digest } from "./src/digest.ts";
import { Counter, hitFunctions } from "./src/hits.ts";
import { AppHttp } from "./src/http.ts";
import { whoami } from "./src/identity.ts";
import { messageFunctions } from "./src/messages.live.ts";
import { Messages } from "./src/messages.ts";
import { camelCase } from "./src/names.ts";

export default Alchemy.Stack(
  "Messages",
  { providers: Convex.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const site = yield* Config.String("CONVEX_SITE_URL");
    const backend = {
      url: yield* Config.String("CONVEX_URL"),
      adminKey: yield* Config.Redacted("CONVEX_ADMIN_KEY"),
    };
    yield* Convex.Functions("Backend", {
      backend,
      functions: [...messageFunctions, digest, camelCase, whoami, record, recent, ...hitFunctions],
      schema: [Messages],
      http: AppHttp,
      crons: AppCrons,
      components: [Audit, Counter],
      auth: {
        providers: [{ domain: yield* Config.String("OIDC_ISSUER"), applicationID: "convex" }],
      },
      node: { externalPackages: ["camelcase"] },
      bundler: { includeSourcesContent: true },
    }).pipe(
      // Optional. Check that a request reaches the query through the new HTTP route.
      Convex.withPush({
        fingerprint: () => Effect.succeed(site),
        deploy: (_, push) =>
          Effect.gen(function* () {
            yield* push;
            const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
            yield* client.get(`${site}/channels/general/messages`).pipe(Effect.orDie);
          }),
      }),
    );
    return { site };
  }),
);
