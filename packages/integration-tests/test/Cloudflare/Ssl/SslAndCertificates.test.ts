import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { findZoneByName } from "@alchemy.run/cloudflare/Zone/lookup";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as accounts from "@distilled.cloud/cloudflare/accounts";
import * as customHostnames from "@distilled.cloud/cloudflare/custom-hostnames";
import * as dns from "@distilled.cloud/cloudflare/dns";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import { isResourceState, State, type ResourceState } from "alchemy/State";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { stageSuffix } from "../../names.ts";
import HostnameTokenWorker, {
  OperatorStore,
  operatorTokenSecretName,
} from "./fixtures/hostname-token-worker.ts";
import HostnameWorker, { ZONE_NAME } from "./fixtures/hostname-worker.ts";

/**
 * Live tests for the zone-level `SSL and Certificates` bindings,
 * `WriteSslAndCertificates` and `ReadSslAndCertificates`: a zone's custom hostnames
 * added, read and removed at runtime, each binding on a token with exactly
 * its one permission group, on the zone alone.
 *
 * The fixtures look the zone up and never declare it, so no destroy can reach
 * it. The tests write only custom hostnames named with {@link PREFIX} under
 * the zone itself, which only the zone's owner could validate, and every test
 * checks the zone's DNS records, fallback origin and other custom hostnames
 * are as they were.
 *
 * The zone needs Cloudflare for SaaS, so the suite runs when
 * `CLOUDFLARE_SAAS_ENABLED` is set, as the CustomHostname and FallbackOrigin
 * suites do; `CLOUDFLARE_TEST_DNS_ZONE_NAME` names the zone.
 */
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  state: Cloudflare.state(),
});

const tags = ["provider:cloudflare", "provider:cloudflare:ssl", "live"];

const SAAS_ENABLED = !!process.env.CLOUDFLARE_SAAS_ENABLED;

/** The prefix of every hostname the suite writes, set by `CLOUDFLARE_TEST_HOSTNAME_PREFIX`. */
const PREFIX = process.env.CLOUDFLARE_TEST_HOSTNAME_PREFIX ?? "alchemy-ch";

/** A deterministic hostname per test and user, under the zone, never validated. */
const host = (base: string) => `${PREFIX}-${base}-${stageSuffix()}.${ZONE_NAME}`;

const Stack = Alchemy.Stack(
  "SslAndCertificatesBindingsStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* HostnameWorker;
    const withToken = yield* HostnameTokenWorker;
    return {
      url: worker.url.as<string>(),
      tokenUrl: withToken.url.as<string>(),
      stage: yield* Alchemy.Stage,
    };
  }),
);

/**
 * The operator's side, deployed first and destroyed last: an `SSL and
 * Certificates Write` token on the zone, kept in the account's Secrets Store,
 * standing in for one made by hand. {@link HostnameTokenWorker} finds it with
 * `Secret.lookup`.
 */
const OperatorStack = Alchemy.Stack(
  "SslAndCertificatesBindingsOperatorStack",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const zone = Cloudflare.Zone.Zone.lookup({ name: ZONE_NAME });
    const token = yield* Cloudflare.ApiToken.AccountApiToken("OperatorHostnameWriteToken", {
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: ["SSL and Certificates Write"],
          resources: zone.zoneId.pipe(
            Output.flatMap(
              (zoneId) => Output.interpolate`com.cloudflare.api.account.zone.${zoneId}`,
            ),
            Output.map((resource) => ({ [resource]: "*" })),
          ),
        },
      ],
    });
    yield* Cloudflare.SecretsStore.Secret("OperatorHostnameWriteTokenSecret", {
      store: yield* OperatorStore,
      name: yield* operatorTokenSecretName,
      value: token.value,
    });
    return {};
  }),
);

// Deploy only when enabled, else hand the (skipped) tests an empty handle.
const stack = beforeAll(
  SAAS_ENABLED
    ? deploy(OperatorStack).pipe(Effect.andThen(deploy(Stack)))
    : Effect.succeed({ url: "", tokenUrl: "", stage: "" }),
  { timeout: 300_000 },
);
afterAll.skipIf(!SAAS_ENABLED || !!process.env.NO_DESTROY)(
  destroy(Stack).pipe(Effect.andThen(destroy(OperatorStack))),
  { timeout: 300_000 },
);

/**
 * The API tokens the stack's own deploy minted, by logical id, each with the
 * permission groups Cloudflare reports on the live token.
 */
const mintedTokens = (stage: string) =>
  Effect.gen(function* () {
    const where = { stack: "SslAndCertificatesBindingsStack", stage };
    const state = yield* yield* State;
    const rows = yield* Effect.forEach(yield* state.list(where), (fqn) =>
      state.get({ ...where, fqn }),
    );
    const tokens = rows.filter(
      (row): row is ResourceState =>
        isResourceState(row) && row.resourceType === "Cloudflare.ApiToken.AccountApiToken",
    );
    const minted: Record<string, string[]> = {};
    for (const row of tokens) {
      const { accountId, tokenId } = row.attr as { accountId: string; tokenId: string };
      const live = yield* accounts.getToken({ accountId, tokenId });
      minted[row.logicalId] = (live.policies ?? [])
        .flatMap((policy) => policy.permissionGroups.map((group) => group.name ?? group.id))
        .sort();
    }
    return minted;
  }).pipe(Effect.provide(Cloudflare.state()));

/** Cloudflare's HTML 404 page: a workers.dev URL that doesn't serve yet. */
const isNotServing = (res: { status: number; body: unknown }) =>
  res.status === 404 &&
  typeof res.body === "string" &&
  res.body.trimStart().startsWith("<!DOCTYPE");

/** Cloudflare's 404 page from a workers.dev URL not yet served everywhere. */
class NotServing extends Data.TaggedError("NotServing")<{ url: string }> {}

/**
 * A call's status and body, within 10 s. For a while after a deploy any
 * request can meet Cloudflare's 404 page, so that page alone is retried, for
 * up to 90 s, as upstream's test/Cloudflare/Utils/Http.ts allows for it.
 */
const send = (method: "GET" | "POST" | "DELETE", url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const res = yield* client.execute(HttpClientRequest.make(method)(url));
    const text = yield* res.text;
    const body = yield* Effect.try(() => JSON.parse(text) as any).pipe(
      Effect.orElseSucceed(() => text),
    );
    return { status: res.status, body };
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.flatMap((res) =>
      isNotServing(res) ? Effect.fail(new NotServing({ url })) : Effect.succeed(res),
    ),
    Effect.retry({
      while: (e) => e._tag === "NotServing",
      schedule: Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(30)]),
    }),
  );

/** An answer the call didn't expect. */
class Unexpected extends Data.TaggedError("Unexpected")<{ status: number; body: unknown }> {
  override get message() {
    return `${this.status} ${JSON.stringify(this.body)?.slice(0, 400)}`;
  }
}

/** The body of a call that answered 200; any other answer fails, unretried. */
const ok = (method: "GET" | "POST" | "DELETE", url: string) =>
  send(method, url).pipe(
    Effect.flatMap((res) =>
      res.status === 200 ? Effect.succeed(res.body) : Effect.fail(new Unexpected(res)),
    ),
  );

const zoneId = Effect.gen(function* () {
  const { accountId } = yield* yield* CloudflareEnvironment;
  const zone = yield* findZoneByName({ accountId, name: ZONE_NAME });
  if (!zone) return yield* Effect.die(new Error(`zone "${ZONE_NAME}" not found`));
  return zone.id;
});

/**
 * What this suite must leave as it found it: every DNS record, the fallback
 * origin, and every custom hostname that isn't this suite's.
 */
const zoneSnapshot = (id: string) =>
  Effect.gen(function* () {
    const records = Array.from(yield* Stream.runCollect(dns.listRecords.items({ zoneId: id })))
      .map((r) => JSON.stringify(r))
      .sort();
    const fallbackOrigin = yield* customHostnames.getFallbackOrigin({ zoneId: id }).pipe(
      Effect.map((o) => JSON.stringify(o)),
      Effect.catchTag("FallbackOriginNotFound", () => Effect.succeed("none")),
    );
    const others = Array.from(
      yield* Stream.runCollect(customHostnames.listCustomHostnames.items({ zoneId: id })),
    )
      .filter((h) => !h.hostname.startsWith(`${PREFIX}-`))
      .map((h) => JSON.stringify(h))
      .sort();
    return { records, fallbackOrigin, others };
  });

/** Run a test's body, and check the zone is as it was before it. */
const leavesZoneAsFound = <A, E, R>(body: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const id = yield* zoneId;
    const before = yield* zoneSnapshot(id);
    expect(before.records.length).toBeGreaterThan(0);
    const result = yield* body;
    expect(yield* zoneSnapshot(id)).toEqual(before);
    return result;
  });

/** Every custom hostname this suite writes on the zone, read out of band. */
const ours = (id: string) =>
  Effect.map(Stream.runCollect(customHostnames.listCustomHostnames.items({ zoneId: id })), (all) =>
    Array.from(all)
      .map((h) => h.hostname)
      .filter((h) => h.startsWith(`${PREFIX}-`)),
  );

describe.sequential("SSL and Certificates bindings", () => {
  test.provider.skipIf(!SAAS_ENABLED)(
    "WriteSslAndCertificates creates, gets, lists and deletes a custom hostname",
    () =>
      leavesZoneAsFound(
        Effect.gen(function* () {
          const { url } = yield* stack;
          const id = yield* zoneId;
          const hostname = host("life");
          yield* ok("DELETE", `${url}/hostnames/${hostname}`);

          const made = yield* ok("POST", `${url}/hostnames/${hostname}`);
          expect(made.hostname).toBe(hostname);
          expect(made.zoneId).toBe(id);
          expect(made.customHostnameId).toMatch(/^[0-9a-f-]{36}$/);
          expect(made.status).toBe("pending");
          // How the owner proves the hostname is theirs.
          expect(made.ownershipVerification?.name).toBe(`_cf-custom-hostname.${hostname}`);

          expect((yield* ok("GET", `${url}/ids/${made.customHostnameId}`)).hostname).toBe(hostname);
          expect((yield* ok("GET", `${url}/hostnames/${hostname}`)).customHostnameId).toBe(
            made.customHostnameId,
          );
          expect(
            (yield* ok("GET", `${url}/hostnames`)).map((h: { hostname: string }) => h.hostname),
          ).toContain(hostname);
          expect(yield* ours(id)).toContain(hostname);

          yield* ok("DELETE", `${url}/hostnames/${hostname}`);
          expect(yield* ok("GET", `${url}/ids/${made.customHostnameId}`)).toBeNull();
          expect(yield* ours(id)).not.toContain(hostname);
        }),
      ),
    { tags, timeout: 240_000 },
  );

  test.provider.skipIf(!SAAS_ENABLED)(
    "WriteSslAndCertificates createCustomHostname of an existing hostname fails CustomHostnameAlreadyExists",
    () =>
      leavesZoneAsFound(
        Effect.gen(function* () {
          const { url } = yield* stack;
          const hostname = host("twice");
          yield* ok("DELETE", `${url}/hostnames/${hostname}`);
          yield* ok("POST", `${url}/hostnames/${hostname}`);
          const again = yield* send("POST", `${url}/hostnames/${hostname}`);
          expect(again.status).toBe(500);
          expect(again.body._tag).toBe("CustomHostnameAlreadyExists");
          yield* ok("DELETE", `${url}/hostnames/${hostname}`);
        }),
      ),
    { tags, timeout: 180_000 },
  );

  test.provider.skipIf(!SAAS_ENABLED)(
    "WriteSslAndCertificates createCustomHostname of a name nobody can own fails InvalidCustomHostname",
    () =>
      leavesZoneAsFound(
        Effect.gen(function* () {
          const { url } = yield* stack;
          const id = yield* zoneId;
          for (const hostname of [
            `${PREFIX}-refused-${stageSuffix()}.example.com`,
            `${PREFIX}-refused-${stageSuffix()}.test`,
          ]) {
            const refused = yield* send("POST", `${url}/hostnames/${hostname}`);
            expect(refused.status).toBe(500);
            expect(refused.body._tag).toBe("InvalidCustomHostname");
            expect(yield* ours(id)).not.toContain(hostname);
          }
        }),
      ),
    { tags, timeout: 180_000 },
  );

  test.provider.skipIf(!SAAS_ENABLED)(
    "listCustomHostnames finds a hostname in either case, as Cloudflare folds it",
    () =>
      leavesZoneAsFound(
        Effect.gen(function* () {
          const { url } = yield* stack;
          const hostname = host("case");
          const upper = hostname.toUpperCase();
          yield* ok("DELETE", `${url}/hostnames/${hostname}`);
          const made = yield* ok("POST", `${url}/hostnames/${upper}`);
          // Cloudflare stores a custom hostname lowercased.
          expect(made.hostname).toBe(hostname);
          expect((yield* ok("GET", `${url}/hostnames/${upper}`))?.customHostnameId).toBe(
            made.customHostnameId,
          );
          yield* ok("DELETE", `${url}/hostnames/${upper}`);
          expect(yield* ok("GET", `${url}/hostnames/${hostname}`)).toBeNull();
        }),
      ),
    { tags, timeout: 180_000 },
  );

  test.provider.skipIf(!SAAS_ENABLED)(
    "WriteSslAndCertificates with a token from the Secrets Store, and ReadSslAndCertificates, read and write",
    () =>
      leavesZoneAsFound(
        Effect.gen(function* () {
          const { tokenUrl } = yield* stack;
          const hostname = host("token");
          yield* ok("DELETE", `${tokenUrl}/hostnames/${hostname}`);
          const made = yield* ok("POST", `${tokenUrl}/hostnames/${hostname}`);
          expect((yield* ok("GET", `${tokenUrl}/read/${hostname}`)).customHostnameId).toBe(
            made.customHostnameId,
          );
          expect(
            (yield* ok("GET", `${tokenUrl}/read`)).map((h: { hostname: string }) => h.hostname),
          ).toContain(hostname);
          yield* ok("DELETE", `${tokenUrl}/hostnames/${hostname}`);
          expect(yield* ok("GET", `${tokenUrl}/read/${hostname}`)).toBeNull();
        }),
      ),
    { tags, timeout: 180_000 },
  );

  test.provider.skipIf(!SAAS_ENABLED)(
    "each binding mints a token with exactly its one permission group",
    () =>
      Effect.gen(function* () {
        const { stage } = yield* stack;
        // The token Worker's WriteSslAndCertificates reads its token from the
        // Secrets Store, so its minted token is for ReadSslAndCertificates alone.
        expect(yield* mintedTokens(stage)).toEqual({
          HostnameWorkerToken: ["SSL and Certificates Write"],
          HostnameTokenWorkerToken: ["SSL and Certificates Read"],
        });
      }),
    { tags, timeout: 60_000 },
  );
});
