import * as Bunny from "@alchemy.run/bunny";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as core from "@distilled.cloud/bunny/core";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import { CERTIFICATE, PRIVATE_KEY } from "./fixtures/certificate.ts";

const { test } = Test.make({ providers: Bunny.providers() });

const tags = ["provider:bunny", "provider:bunny:cdn", "live"];

// The test account owns no domain. bunny.net registers a hostname without
// checking its DNS, so the tests use names under the reserved `.test` TLD,
// which the fixture certificate (`*.alchemy-bunny.test`) covers.
const stageLabel = (stage: string) => stage.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const hostnameOf = (stage: string, label: string) =>
  `${stageLabel(stage)}-${label}.alchemy-bunny.test`;

const hostnamesOf = (pullZoneId: number) =>
  core
    .getPullZone({ id: pullZoneId, includeCertificate: true })
    .pipe(Effect.map((zone) => (zone.Hostnames ?? []).filter((host) => !host.IsSystemHostname)));

const waitUntilGone = (id: number) =>
  core.getPullZone({ id }).pipe(
    Effect.map(() => "found" as const),
    Effect.catchTag("PullZoneNotFound", () => Effect.succeed("gone" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 10,
    }),
  );

test.provider(
  "add a hostname, give it a certificate, and remove it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hostname = hostnameOf(stack.stage, "cdn");

      const created = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const host = yield* Bunny.CDN.Hostname("SiteHostname", {
            pullZoneId: cdn.pullZoneId,
            // Hostnames are case-insensitive; the resource lowercases them.
            hostname: hostname.toUpperCase(),
          });
          return { cdn, host };
        }),
      );
      expect(created.host.pullZoneId).toEqual(created.cdn.pullZoneId);
      expect(created.host.hostname).toEqual(hostname);
      expect(created.host.cnameTarget).toEqual(created.cdn.hostname);
      expect(created.host.forceSsl).toEqual(false);
      expect(created.host.hasCertificate).toEqual(false);
      expect(created.host.privateKeyType).toEqual("ecdsa");

      const added = yield* hostnamesOf(created.cdn.pullZoneId);
      expect(added.map((host) => host.Value)).toEqual([hostname]);
      expect(added[0]?.Id).toEqual(created.host.hostnameId);
      expect(added[0]?.HasCertificate).toEqual(false);

      // Upload a certificate, force SSL and change the key type in place.
      const secured = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const host = yield* Bunny.CDN.Hostname("SiteHostname", {
            pullZoneId: cdn.pullZoneId,
            hostname,
            certificate: { certificate: CERTIFICATE, privateKey: PRIVATE_KEY },
            forceSsl: true,
            privateKeyType: "rsa",
          });
          return { cdn, host };
        }),
      );
      expect(secured.host.hostnameId).toEqual(created.host.hostnameId);
      expect(secured.host.forceSsl).toEqual(true);
      expect(secured.host.hasCertificate).toEqual(true);
      expect(secured.host.privateKeyType).toEqual("rsa");

      const [withCertificate] = yield* hostnamesOf(created.cdn.pullZoneId);
      expect(withCertificate?.ForceSSL).toEqual(true);
      expect(withCertificate?.HasCertificate).toEqual(true);
      expect(withCertificate?.CertificateKeyType).toEqual(1);
      // The provider compares this value to decide whether to upload again.
      expect(withCertificate?.Certificate).toEqual(Buffer.from(CERTIFICATE).toString("base64"));

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const host = yield* Bunny.CDN.Hostname("SiteHostname", {
            pullZoneId: cdn.pullZoneId,
            hostname,
            certificate: { certificate: CERTIFICATE, privateKey: PRIVATE_KEY },
            forceSsl: true,
            privateKeyType: "rsa",
          });
          return { cdn, host };
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      // Clearing the props removes the certificate and restores the defaults.
      const cleared = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const host = yield* Bunny.CDN.Hostname("SiteHostname", {
            pullZoneId: cdn.pullZoneId,
            hostname,
          });
          return { cdn, host };
        }),
      );
      expect(cleared.host.hostnameId).toEqual(created.host.hostnameId);
      expect(cleared.host.forceSsl).toEqual(false);
      expect(cleared.host.hasCertificate).toEqual(false);
      expect(cleared.host.privateKeyType).toEqual("ecdsa");

      const [withoutCertificate] = yield* hostnamesOf(created.cdn.pullZoneId);
      expect(withoutCertificate?.ForceSSL).toEqual(false);
      expect(withoutCertificate?.HasCertificate).toEqual(false);

      // Removing the hostname from the stack removes it from the pull zone.
      yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          return { cdn };
        }),
      );
      expect(yield* hostnamesOf(created.cdn.pullZoneId)).toEqual([]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(created.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "replace when the hostname changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const before = hostnameOf(stack.stage, "before");
      const after = hostnameOf(stack.stage, "after");

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const host = yield* Bunny.CDN.Hostname("Moved", {
            pullZoneId: cdn.pullZoneId,
            hostname: before,
          });
          return { cdn, host };
        }),
      );
      const second = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const host = yield* Bunny.CDN.Hostname("Moved", {
            pullZoneId: cdn.pullZoneId,
            hostname: after,
          });
          return { cdn, host };
        }),
      );
      expect(second.host.hostname).toEqual(after);
      expect(second.host.hostnameId).not.toEqual(first.host.hostnameId);

      const remaining = yield* hostnamesOf(first.cdn.pullZoneId);
      expect(remaining.map((host) => host.Value)).toEqual([after]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(first.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

// A free certificate needs the hostname's DNS to point at the pull zone. The
// test account owns no domain, so this pins the typed refusal instead.
test.provider(
  "a free certificate for a hostname without DNS is refused with a typed error",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hostname = hostnameOf(stack.stage, "free");

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", { originUrl: "https://example.com" });
          const host = yield* Bunny.CDN.Hostname("Free", { pullZoneId: cdn.pullZoneId, hostname });
          return { cdn, host };
        }),
      );

      const refused = yield* core.loadFreeCertificate({ hostname }).pipe(Effect.flip);
      expect(refused._tag).toEqual("PullZoneCertificateRequestFailed");

      const forced = yield* core
        .setPullZoneForceSSL({ id: deployed.cdn.pullZoneId, Hostname: hostname, ForceSSL: true })
        .pipe(Effect.flip);
      expect(forced._tag).toEqual("PullZoneHostnameSslNotEnabled");

      yield* stack.destroy();
      expect(yield* waitUntilGone(deployed.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);

// Needs a hostname the tester controls: set `BUNNY_TEST_DOMAIN` to one that
// is a CNAME to `alchemy-<stage>-cert.b-cdn.net` (the pull zone this test
// names), e.g. `cdn-test.example.com`.
test.provider.skipIf(!process.env.BUNNY_TEST_DOMAIN)(
  "issue a free certificate and force SSL",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const hostname = (process.env.BUNNY_TEST_DOMAIN ?? "").toLowerCase();
      const name = `alchemy-${stageLabel(stack.stage)}-cert`;

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", {
            name,
            originUrl: "https://example.com",
          });
          const host = yield* Bunny.CDN.Hostname("Secured", {
            pullZoneId: cdn.pullZoneId,
            hostname,
            certificate: "free",
            forceSsl: true,
          });
          return { cdn, host };
        }),
      );
      expect(deployed.host.hasCertificate).toEqual(true);
      expect(deployed.host.forceSsl).toEqual(true);

      const [issued] = yield* hostnamesOf(deployed.cdn.pullZoneId);
      expect(issued?.Value).toEqual(hostname);
      expect(issued?.HasCertificate).toEqual(true);
      expect(issued?.ForceSSL).toEqual(true);

      const plan = yield* stack.plan(
        Effect.gen(function* () {
          const cdn = yield* Bunny.CDN.PullZone("Site", {
            name,
            originUrl: "https://example.com",
          });
          const host = yield* Bunny.CDN.Hostname("Secured", {
            pullZoneId: cdn.pullZoneId,
            hostname,
            certificate: "free",
            forceSsl: true,
          });
          return { cdn, host };
        }),
      );
      expect(Object.values(plan.resources).map((node) => node.action)).toEqual(["noop", "noop"]);

      yield* stack.destroy();
      expect(yield* waitUntilGone(deployed.cdn.pullZoneId)).toEqual("gone");
    }),
  { tags, timeout: 120_000 },
);
