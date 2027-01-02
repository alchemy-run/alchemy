import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { findZoneByName } from "@alchemy.run/cloudflare/Zone/lookup";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ssl from "@distilled.cloud/cloudflare/ssl";
import * as Provider from "alchemy/Provider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

type PatchRecord = { zoneId: string; body: string };
type PatchBody = { enabled: boolean };

class AutoOriginTlsKexSpy extends Context.Service<
  AutoOriginTlsKexSpy,
  { patches: Ref.Ref<Array<PatchRecord>> }
>()("test/Ssl/AutoOriginTlsKexSpy") {}

const AutoOriginTlsKexSpyLayer = Layer.effect(
  AutoOriginTlsKexSpy,
  Effect.map(Ref.make<Array<PatchRecord>>([]), (patches) => ({ patches })),
);

// Forward every request to Cloudflare unchanged, recording only the PATCHes
// that target the Auto-Origin TLS KEX setting so the tests can assert the
// exact request count and `{ enabled }` body.
const AutoOriginTlsKexHttpClient = Layer.effect(
  HttpClient.HttpClient,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const { patches } = yield* AutoOriginTlsKexSpy;
    return HttpClient.transform(client, (response, request) =>
      Effect.gen(function* () {
        if (request.method === "PATCH" && request.url.includes("/settings/auto_origin_tls_kex")) {
          const zoneId = /\/zones\/([^/]+)\/settings\/auto_origin_tls_kex/.exec(request.url)?.[1];
          const body =
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
          if (zoneId !== undefined) {
            yield* Ref.update(patches, (list) => [...list, { zoneId, body }]);
          }
        }
        return yield* response;
      }),
    );
  }),
);

const { test } = Test.make({
  providers: Cloudflare.providers().pipe(
    Layer.provide(AutoOriginTlsKexHttpClient),
    Layer.provideMerge(AutoOriginTlsKexSpyLayer),
  ),
});

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

const zoneName = process.env.CLOUDFLARE_TEST_DNS_ZONE_NAME ?? "alchemy-test-2.us";
// Standing secondary test zone, used to prove a zoneId change replaces the
// resource and restores the old zone independently of the new one. When a
// primary zone override is configured without a secondary override, treat the
// secondary zone as absent so single-zone accounts can still run the suite.
const secondaryZoneName =
  process.env.CLOUDFLARE_TEST_DNS_ZONE_NAME_2 ??
  (process.env.CLOUDFLARE_TEST_DNS_ZONE_NAME ? undefined : "alchemy-test-3.us");

const resolveZoneId = (name: string) =>
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    const zone = yield* findZoneByName({ accountId, name });
    if (!zone) {
      return yield* Effect.die(new Error(`zone "${name}" not found in account`));
    }
    return zone.id;
  });

// The scoped API token the test harness mints propagates eventually-
// consistently across Cloudflare's edge — a fresh token intermittently 403s
// with "Unable to authenticate request". Ride out the blips on the test's
// own out-of-band calls by retrying the typed `Forbidden` error, and back off
// on `TooManyRequests` in case the setting's PATCH endpoint is rate-limited.
const transientRetrySchedule = Schedule.exponential("500 millis");

const getSetting = (zoneId: string) =>
  ssl.getAutoOriginTlsKex({ zoneId }).pipe(
    Effect.retry({
      while: (e) => e._tag === "Forbidden" || e._tag === "TooManyRequests",
      schedule: transientRetrySchedule,
      times: 8,
    }),
  );

// Normalize the singleton to a known baseline so each run starts from the
// same cloud state regardless of what a previous (possibly interrupted) run
// left behind.
const setBaseline = (zoneId: string, enabled: boolean) =>
  ssl.editAutoOriginTlsKex({ zoneId, enabled }).pipe(
    Effect.retry({
      while: (e) => e._tag === "Forbidden" || e._tag === "TooManyRequests",
      schedule: transientRetrySchedule,
      times: 8,
    }),
  );

const patchesFor = (patches: ReadonlyArray<PatchRecord>, zoneId: string) =>
  patches.filter((patch) => patch.zoneId === zoneId);

const parsePatchBody = (body: string): PatchBody => {
  const parsed: unknown = JSON.parse(body);
  if (
    typeof parsed === "object" &&
    parsed !== null &&
    "enabled" in parsed &&
    typeof parsed.enabled === "boolean"
  ) {
    return { enabled: parsed.enabled };
  }
  throw new Error(`unexpected Auto-Origin TLS KEX PATCH body: ${body}`);
};

const bodiesFor = (patches: ReadonlyArray<PatchRecord>, zoneId: string) =>
  patchesFor(patches, zoneId).map((patch) => parsePatchBody(patch.body));

// Every case toggles the same zone-level singleton(s); run them serially so
// they don't corrupt each other's captured `initialEnabled` under the global
// concurrent test config.
describe.sequential(
  "AutoOriginTlsKex",
  { tags: ["provider:cloudflare", "provider:cloudflare:ssl", "provider:cloudflare:zone", "live"] },
  () => {
    test.provider(
      "enables Auto-Origin TLS KEX with one PATCH and restores the original value on destroy",
      (stack) =>
        Effect.gen(function* () {
          const zoneId = yield* resolveZoneId(zoneName);
          const { patches } = yield* AutoOriginTlsKexSpy;
          const program = Cloudflare.Ssl.AutoOriginTlsKex("OriginKex", { zoneId, enabled: true });

          yield* stack.destroy();
          const original = yield* getSetting(zoneId);
          yield* setBaseline(zoneId, false);
          yield* Ref.set(patches, []);

          const setting = yield* stack.deploy(program);

          expect(setting.zoneId).toEqual(zoneId);
          expect(setting.enabled).toEqual(true);
          // The pre-management value is captured for restore-on-destroy.
          expect(setting.initialEnabled).toEqual(false);

          const observed = yield* getSetting(zoneId);
          expect(observed.enabled).toEqual(true);

          // One PATCH with `{ enabled: true }` — not `{ value: ... }`.
          expect(bodiesFor(yield* Ref.get(patches), zoneId)).toEqual([{ enabled: true }]);

          yield* stack.destroy();

          // Destroy restores the captured baseline, not a hardcoded default.
          const restored = yield* getSetting(zoneId);
          expect(restored.enabled).toEqual(false);
          expect(bodiesFor(yield* Ref.get(patches), zoneId)).toEqual([
            { enabled: true },
            { enabled: false },
          ]);

          if (original.enabled !== false) {
            yield* setBaseline(zoneId, original.enabled);
          }
        }).pipe(logLevel),
      { timeout: 180_000 },
    );

    test.provider(
      "does not write on a second deploy when the setting already matches",
      (stack) =>
        Effect.gen(function* () {
          const zoneId = yield* resolveZoneId(zoneName);
          const { patches } = yield* AutoOriginTlsKexSpy;
          const program = () =>
            Cloudflare.Ssl.AutoOriginTlsKex("OriginKex", { zoneId, enabled: true });
          const firstProgram = program();

          yield* stack.destroy();
          const original = yield* getSetting(zoneId);
          yield* setBaseline(zoneId, false);
          yield* Ref.set(patches, []);

          const first = yield* stack.deploy(firstProgram);
          expect(first.enabled).toEqual(true);
          expect(first.initialEnabled).toEqual(false);
          expect(bodiesFor(yield* Ref.get(patches), zoneId)).toEqual([{ enabled: true }]);

          yield* Ref.set(patches, []);

          const second = yield* stack.deploy(program());
          expect(second.enabled).toEqual(true);
          expect(second.initialEnabled).toEqual(false);
          expect(bodiesFor(yield* Ref.get(patches), zoneId)).toEqual([]);

          // A forced redeploy runs reconcile even when the plan is a noop;
          // reconcile observes the live value already matches and skips the PATCH.
          const forced = yield* stack.deploy(program(), { force: true });
          expect(forced.enabled).toEqual(true);
          expect(forced.initialEnabled).toEqual(false);
          expect(bodiesFor(yield* Ref.get(patches), zoneId)).toEqual([]);

          const observed = yield* getSetting(zoneId);
          expect(observed.enabled).toEqual(true);

          yield* stack.destroy();

          const restored = yield* getSetting(zoneId);
          expect(restored.enabled).toEqual(false);

          if (original.enabled !== false) {
            yield* setBaseline(zoneId, original.enabled);
          }
        }).pipe(logLevel),
      { timeout: 180_000 },
    );

    test.provider(
      "updates enabled in place and keeps the captured initial value",
      (stack) =>
        Effect.gen(function* () {
          const zoneId = yield* resolveZoneId(zoneName);
          const { patches } = yield* AutoOriginTlsKexSpy;
          const enableProgram = Cloudflare.Ssl.AutoOriginTlsKex("OriginKexUpdate", {
            zoneId,
            enabled: true,
          });

          yield* stack.destroy();
          const original = yield* getSetting(zoneId);
          yield* setBaseline(zoneId, false);
          yield* Ref.set(patches, []);

          const enabled = yield* stack.deploy(enableProgram);
          expect(enabled.enabled).toEqual(true);
          expect(enabled.initialEnabled).toEqual(false);

          // In-place update — the singleton is never replaced.
          const disabled = yield* stack.deploy(
            Cloudflare.Ssl.AutoOriginTlsKex("OriginKexUpdate", { zoneId, enabled: false }),
          );
          expect(disabled.enabled).toEqual(false);
          // The original baseline survives the update.
          expect(disabled.initialEnabled).toEqual(false);

          const observed = yield* getSetting(zoneId);
          expect(observed.enabled).toEqual(false);
          expect(bodiesFor(yield* Ref.get(patches), zoneId)).toEqual([
            { enabled: true },
            { enabled: false },
          ]);

          yield* stack.destroy();

          const restored = yield* getSetting(zoneId);
          expect(restored.enabled).toEqual(false);
          // Already at the captured initial value, so destroy skips the PATCH.
          expect(bodiesFor(yield* Ref.get(patches), zoneId)).toEqual([
            { enabled: true },
            { enabled: false },
          ]);

          if (original.enabled !== false) {
            yield* setBaseline(zoneId, original.enabled);
          }
        }).pipe(logLevel),
      { timeout: 180_000 },
    );

    // Skipped on single-zone accounts: the zone-change replacement needs a
    // second zone to move the singleton to.
    test.provider.skipIf(secondaryZoneName === undefined)(
      "replaces and isolates the setting when zoneId changes",
      (stack) =>
        Effect.gen(function* () {
          if (secondaryZoneName === undefined) {
            return yield* Effect.die(new Error("secondary zone not configured"));
          }
          const primaryZoneId = yield* resolveZoneId(zoneName);
          const secondaryZoneId = yield* resolveZoneId(secondaryZoneName);
          const { patches } = yield* AutoOriginTlsKexSpy;
          const primaryProgram = Cloudflare.Ssl.AutoOriginTlsKex("OriginKexZone", {
            zoneId: primaryZoneId,
            enabled: true,
          });

          yield* stack.destroy();
          const originalPrimary = yield* getSetting(primaryZoneId);
          const originalSecondary = yield* getSetting(secondaryZoneId);
          yield* setBaseline(primaryZoneId, false);
          yield* setBaseline(secondaryZoneId, false);
          yield* Ref.set(patches, []);

          const primary = yield* stack.deploy(primaryProgram);
          expect(primary.zoneId).toEqual(primaryZoneId);
          expect(primary.enabled).toEqual(true);
          expect(primary.initialEnabled).toEqual(false);

          expect((yield* getSetting(primaryZoneId)).enabled).toEqual(true);
          expect((yield* getSetting(secondaryZoneId)).enabled).toEqual(false);

          yield* Ref.set(patches, []);

          // Same logical ID, different zone: the old instance is deleted
          // (restoring the primary zone) and a new instance is reconciled on
          // the secondary zone.
          const secondary = yield* stack.deploy(
            Cloudflare.Ssl.AutoOriginTlsKex("OriginKexZone", {
              zoneId: secondaryZoneId,
              enabled: true,
            }),
          );
          expect(secondary.zoneId).toEqual(secondaryZoneId);
          expect(secondary.enabled).toEqual(true);
          expect(secondary.initialEnabled).toEqual(false);

          expect((yield* getSetting(primaryZoneId)).enabled).toEqual(false);
          expect((yield* getSetting(secondaryZoneId)).enabled).toEqual(true);

          const replacementPatches = yield* Ref.get(patches);
          expect(bodiesFor(replacementPatches, primaryZoneId)).toEqual([{ enabled: false }]);
          expect(bodiesFor(replacementPatches, secondaryZoneId)).toEqual([{ enabled: true }]);

          yield* Ref.set(patches, []);

          yield* stack.destroy();

          expect((yield* getSetting(primaryZoneId)).enabled).toEqual(false);
          expect((yield* getSetting(secondaryZoneId)).enabled).toEqual(false);

          const destroyPatches = yield* Ref.get(patches);
          expect(bodiesFor(destroyPatches, primaryZoneId)).toEqual([]);
          expect(bodiesFor(destroyPatches, secondaryZoneId)).toEqual([{ enabled: false }]);

          if (originalPrimary.enabled !== false) {
            yield* setBaseline(primaryZoneId, originalPrimary.enabled);
          }
          if (originalSecondary.enabled !== false) {
            yield* setBaseline(secondaryZoneId, originalSecondary.enabled);
          }
        }).pipe(logLevel),
      { timeout: 240_000 },
    );

    // Canonical `list()` test (zone-scoped singleton): there is no account-wide
    // API for this per-zone setting, so `list()` enumerates every zone via
    // `listAllZones` and reads the singleton in each. Assert the result is
    // non-empty and contains the standing test zone with boolean fields.
    test.provider(
      "list enumerates the setting across all zones",
      (stack) =>
        Effect.gen(function* () {
          const zoneId = yield* resolveZoneId(zoneName);

          yield* stack.destroy();

          const provider = yield* Provider.findProvider(Cloudflare.Ssl.AutoOriginTlsKex);
          // Ride out fresh-token 403/401 blips on the account-wide enumeration,
          // like every other out-of-band call in this suite.
          const all = yield* provider.list().pipe(
            Effect.retry({
              while: (e) => e._tag === "Forbidden" || e._tag === "Unauthorized",
              schedule: transientRetrySchedule,
              times: 8,
            }),
          );

          expect(all.length).toBeGreaterThan(0);
          const entry = all.find((setting) => setting.zoneId === zoneId);
          expect(entry).toBeDefined();
          if (entry !== undefined) {
            expect(typeof entry.enabled).toEqual("boolean");
            expect(typeof entry.initialEnabled).toEqual("boolean");
          }

          // `stack` is unused here (the singleton always exists on every zone),
          // but keep the destroy bookend so the harness state stays clean.
          yield* stack.destroy();
        }).pipe(logLevel),
      { timeout: 180_000 },
    );
  },
);
