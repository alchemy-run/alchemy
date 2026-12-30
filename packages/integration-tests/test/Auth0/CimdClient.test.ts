import * as Auth0 from "@alchemy.run/auth0";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as auth0 from "@distilled.cloud/auth0";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import CimdDocumentWorker, {
  DOCUMENT_PATH,
  setClientName,
} from "./fixtures/cimd-document-worker.ts";
import { auth0Api, auth0Applications } from "./limit.ts";

const { test } = Test.make({
  limit: auth0Api,
  providers: Layer.mergeAll(Auth0.providers(), Cloudflare.providers()),
});

const tags = ["provider:auth0", "provider:auth0:cimdclient", "live"];

/** An out-of-band call, retried while other suites drain the tenant's rate limit. */
const distilled = <A, E extends { readonly _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) => error._tag === "TooManyRequests",
      schedule: Schedule.spaced("1500 millis"),
      times: 10,
    }),
  );

test.provider(
  "a document Auth0 can't fetch is refused with ClientMetadataUnavailable",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const error = yield* stack
        .deploy(
          Auth0.CimdClient("Agent", {
            metadataUrl: "https://example.com/alchemy-auth0-test/cimd-client.json",
          }),
        )
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "ClientMetadataUnavailable" });
      yield* stack.destroy();
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);

/** The Worker and the application Auth0 registers from its document. */
const registered = (revision?: string, urlUnknown = false) =>
  Effect.gen(function* () {
    const worker = yield* CimdDocumentWorker;
    const client = yield* Auth0.CimdClient("Agent", {
      // With `urlUnknown`, the URL also reads the Worker's code hash, so an
      // update of the Worker hides it from the plan, as a Lambda update hides
      // the function's URL.
      metadataUrl: urlUnknown
        ? Output.map(Output.all(worker.url, worker.hash), ([url]) => `${url}${DOCUMENT_PATH}`)
        : Output.interpolate`${worker.url}${DOCUMENT_PATH}`,
      revision,
    });
    return { url: worker.url.as<string>(), client };
  });

/** The document the Worker serves now, once its URL answers. */
const servedDocument = (documentUrl: string) =>
  Test.getWhenReady(documentUrl).pipe(
    Effect.flatMap((response) => response.json),
    Effect.map((body) => body as { client_id: string; client_name: string }),
  );

test.provider(
  "register an application from a Worker's metadata document, pick up a changed document, and delete it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      setClientName("Alchemy CIMD Agent");

      // Register: Auth0 builds the application from the document the
      // Worker deployed with it serves (once its new URL answers).
      const deployed = yield* stack.deploy(registered());
      const { url } = deployed;
      const first = deployed.client;
      const metadataUrl = `${url.replace(/\/+$/, "")}${DOCUMENT_PATH}`;
      const document = yield* servedDocument(metadataUrl);
      expect(document.client_id).toEqual(metadataUrl);
      expect(first.metadataUrl).toEqual(metadataUrl);
      expect(first.name).toEqual("Alchemy CIMD Agent");
      expect(first.callbacks).toEqual([`${url.replace(/\/+$/, "")}/callback`]);
      expect(first.grantTypes).toEqual(["authorization_code"]);
      expect(first.tokenEndpointAuthMethod).toEqual("none");
      const observed = yield* distilled(auth0.getClient({ id: first.clientId }));
      expect(observed.external_client_id).toEqual(metadataUrl);
      expect(observed.external_metadata_type).toEqual("cimd");
      expect(observed.name).toEqual("Alchemy CIMD Agent");
      expect(
        Object.keys(observed.client_metadata ?? {}).some((key) => key.startsWith("alchemy")),
      ).toBe(true);

      // Redeploying unchanged props sends nothing.
      const unchanged = yield* stack.plan(registered());
      expect(unchanged.resources.Agent?.action).toEqual("noop");

      // Change the document: the application keeps the old name until a new
      // revision makes Auth0 read the document again.
      setClientName("Alchemy CIMD Agent v2");
      yield* stack.deploy(registered());
      yield* servedDocument(metadataUrl).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (served) => served.client_name === "Alchemy CIMD Agent v2",
          times: 15,
        }),
      );
      const second = (yield* stack.deploy(registered("2"))).client;
      expect(second.clientId).toEqual(first.clientId);
      expect(second.name).toEqual("Alchemy CIMD Agent v2");
      const updated = yield* distilled(auth0.getClient({ id: first.clientId }));
      expect(updated.name).toEqual("Alchemy CIMD Agent v2");

      // A URL unknown at plan time that turns out the same keeps the application.
      setClientName("Alchemy CIMD Agent v3");
      const third = (yield* stack.deploy(registered("2", true))).client;
      expect(third.clientId).toEqual(first.clientId);
      const kept = yield* distilled(auth0.getClient({ id: first.clientId }));
      expect(kept.external_client_id).toEqual(metadataUrl);

      // `list` finds the marked CIMD application.
      const provider = yield* Provider.findProvider(Auth0.CimdClient);
      const listed = yield* provider.list();
      expect(listed.some((item) => item.clientId === first.clientId)).toBe(true);

      yield* stack.destroy();
      const gone = yield* distilled(
        auth0.getClient({ id: first.clientId }).pipe(
          Effect.as("found" as const),
          Effect.catchTag("ClientNotFound", () => Effect.succeed("gone" as const)),
        ),
      );
      expect(gone).toEqual("gone");
    }),
  { tags, exclusive: auth0Applications, timeout: 120_000 },
);
