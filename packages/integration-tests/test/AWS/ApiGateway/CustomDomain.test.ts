/**
 * `AWS.ApiGateway.CustomDomain`: a REST API stage served on a hostname
 * through a regional API Gateway domain, a base-path mapping, an ACM
 * certificate, and the DNS host's records.
 *
 * The serving cases are skipped under --fast: ACM issuance plus API Gateway
 * domain activation take minutes. The invalid-props case is cheap and
 * ungated.
 */
import * as AWS from "@alchemy.run/aws";
import { AWSEnvironment } from "@alchemy.run/aws/Environment";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import { findZoneByName } from "@alchemy.run/cloudflare/Zone/lookup";
import { expect } from "@alchemy.run/test";
import * as acm from "@distilled.cloud/aws/acm";
import * as ag from "@distilled.cloud/aws/api-gateway";
import * as route53 from "@distilled.cloud/aws/route-53";
import * as dns from "@distilled.cloud/cloudflare/dns";
import * as Output from "alchemy/Output";
import { crc32c } from "alchemy/Util/crc32c";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { resolveAuthoritativeIpv4, waitForDns } from "../../Cloudflare/Utils/Http.ts";
import { TestFunction, TestFunctionLive } from "../Lambda/handler.ts";
import { assertDomainNameDeleted, assertRestApiDeleted } from "./assertions.ts";
import * as Test from "./Test.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(AWS.providers(), Cloudflare.providers()),
});

const zoneName = process.env.CLOUDFLARE_TEST_DNS_ZONE_NAME ?? "alchemy-test-2.us";
const BODY = "Hello, world!";

const tags = [
  "provider:aws",
  "provider:aws:acm",
  "provider:aws:apigateway",
  "provider:aws:lambda",
  "provider:aws:route53",
  "provider:cloudflare",
  "provider:cloudflare:dns",
  "live",
];

class DomainNotServing extends Data.TaggedError("DomainNotServing")<{
  readonly url: string;
  readonly status: number;
}> {}

const trimDot = (name: string) => name.replace(/\.$/, "").toLowerCase();

/** A hostname in the shared test zone that is this user's and this worktree's alone. */
const hostname = (prefix: string, stage: string) =>
  `${prefix}-${crc32c(stage).toString(16)}.${zoneName}`;

const lookupZoneId = Effect.gen(function* () {
  const { accountId } = yield* yield* CloudflareEnvironment;
  const zone = yield* findZoneByName({ accountId, name: zoneName });
  if (!zone) {
    return yield* Effect.die(new Error(`zone "${zoneName}" not found`));
  }
  return zone.id;
});

const cloudflareRecords = (zoneId: string, name: string, type: "A" | "CNAME" | "NS") =>
  dns.listRecords.items({ zoneId, name: { exact: name }, type }).pipe(
    Stream.runCollect,
    Effect.map((chunk) => Array.from(chunk)),
  );

/** The validation CNAME names ACM asks for on a certificate. */
const validationRecordNames = (certificateArn: string) =>
  acm
    .describeCertificate({ CertificateArn: certificateArn })
    .pipe(
      Effect.map((response) => [
        ...new Set(
          (response.Certificate?.DomainValidationOptions ?? []).flatMap((option) =>
            option.ResourceRecord ? [trimDot(option.ResourceRecord.Name)] : [],
          ),
        ),
      ]),
    );

/**
 * `domainCertificate` retains a certificate's validation CNAMEs on destroy
 * (ACM reuses one per name). Remove this test's copies.
 */
const deleteCloudflareCnames = (zoneId: string, names: readonly string[]) =>
  Effect.forEach(
    names,
    (name) =>
      cloudflareRecords(zoneId, name, "CNAME").pipe(
        Effect.flatMap((records) =>
          Effect.forEach(records, (r) => dns.deleteRecord({ zoneId, dnsRecordId: r.id }), {
            discard: true,
          }),
        ),
      ),
    { discard: true },
  );

/** GET `url` until it answers 200, returning the body. */
const fetchBody = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    return yield* client.get(url).pipe(
      Effect.flatMap((res): Effect.Effect<string, unknown> =>
        res.status === 200
          ? res.text
          : Effect.fail(new DomainNotServing({ url, status: res.status })),
      ),
      Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 36 }),
    );
  });

/** A REST API whose `test` stage proxies every request to a Lambda. */
const restApi = Effect.fn(function* (region: string, accountId: string) {
  const fn = yield* TestFunction.pipe(Effect.provide(TestFunctionLive));
  const api = yield* AWS.ApiGateway.RestApi("Api", {
    endpointConfiguration: { types: ["REGIONAL"] },
  });
  const proxy = yield* AWS.ApiGateway.Resource("Proxy", {
    restApi: api,
    parentId: api.rootResourceId,
    pathPart: "{proxy+}",
  });
  const integration = {
    type: "AWS_PROXY" as const,
    integrationHttpMethod: "POST",
    uri: Output.map(
      fn.functionArn,
      (arn: string) =>
        `arn:aws:apigateway:${region}:lambda:path/2015-03-31/functions/${arn}/invocations`,
    ),
  };
  yield* AWS.ApiGateway.Method("RootAny", {
    restApi: api,
    httpMethod: "ANY",
    authorizationType: "NONE",
    integration,
  });
  yield* AWS.ApiGateway.Method("ProxyAny", {
    restApi: api,
    resourceId: proxy.resourceId,
    httpMethod: "ANY",
    authorizationType: "NONE",
    integration,
  });
  const deployment = yield* AWS.ApiGateway.Deployment("Deployment", { restApi: api });
  const stage = yield* AWS.ApiGateway.Stage("Stage", {
    restApi: api,
    stageName: "test",
    deploymentId: deployment.deploymentId,
  });
  yield* AWS.Lambda.Permission("Invoke", {
    action: "lambda:InvokeFunction",
    functionName: fn.functionName,
    principal: "apigateway.amazonaws.com",
    sourceArn: Output.map(
      api.restApiId,
      (id: string) => `arn:aws:execute-api:${region}:${accountId}:${id}/*/*/*`,
    ),
  });
  return { api, stage };
});

test.provider.skipIf(!!process.env.FAST)(
  "serves a stage under a base path on a Cloudflare-hosted hostname, and moves the base path",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const zoneId = yield* lookupZoneId;
      const { region, accountId } = yield* AWSEnvironment.current;
      const name = hostname("rest-cf", stack.stage);

      const program = (basePath: string) =>
        Effect.gen(function* () {
          const { api, stage } = yield* restApi(region, accountId);
          const domain = yield* AWS.ApiGateway.CustomDomain("ApiDomain", {
            stage,
            name,
            dns: Cloudflare.DNS.Adapter({ zone: zoneName }),
            basePath,
          });
          return {
            restApiId: api.restApiId,
            url: domain.url,
            target: domain.target,
            certificateArn: domain.certificateArn,
          };
        });

      const deployed = yield* stack.deploy(program("/v1/"));
      expect(deployed.url).toBe(`https://${name}/v1`);
      const validationNames = yield* validationRecordNames(deployed.certificateArn);
      expect(validationNames).toHaveLength(1);

      // Out-of-band: a regional TLS 1.2 domain on the issued certificate.
      const domain = yield* ag.getDomainName({ domainName: name });
      expect(domain.endpointConfiguration?.types).toEqual(["REGIONAL"]);
      expect(domain.securityPolicy).toBe("TLS_1_2");
      expect(domain.regionalCertificateArn).toBe(deployed.certificateArn);
      expect(domain.regionalDomainName).toBe(deployed.target);

      // The base path maps to the stage's own REST API.
      const v1 = yield* ag.getBasePathMapping({ domainName: name, basePath: "v1" });
      expect(v1.restApiId).toBe(deployed.restApiId);
      expect(v1.stage).toBe("test");

      // The Cloudflare CNAME points at the regional target, DNS-only.
      const cnames = yield* cloudflareRecords(zoneId, name, "CNAME");
      expect(cnames).toHaveLength(1);
      expect(trimDot(cnames[0]!.content ?? "")).toBe(trimDot(deployed.target));
      expect(cnames[0]!.proxied).toBe(false);

      // Follow the CNAME to API Gateway's own nameservers before fetching: a
      // recursive resolver asked for the regional target before AWS
      // publishes it caches the miss and fails every later fetch.
      yield* resolveAuthoritativeIpv4(name);
      expect(yield* fetchBody(`${deployed.url}/`)).toBe(BODY);

      // Moving the base path replaces the mapping; the domain is untouched.
      const moved = yield* stack.deploy(program("v2"));
      expect(moved.url).toBe(`https://${name}/v2`);
      expect(moved.target).toBe(deployed.target);
      const v2 = yield* ag.getBasePathMapping({ domainName: name, basePath: "v2" });
      expect(v2.restApiId).toBe(deployed.restApiId);
      const oldMapping = yield* ag.getBasePathMapping({ domainName: name, basePath: "v1" }).pipe(
        Effect.as("present" as const),
        Effect.catchTag("NotFoundException", () => Effect.succeed("gone" as const)),
      );
      expect(oldMapping).toBe("gone");
      expect(yield* fetchBody(`${moved.url}/`)).toBe(BODY);

      yield* stack.destroy();

      yield* assertDomainNameDeleted(name);
      yield* assertRestApiDeleted(deployed.restApiId);
      expect(yield* cloudflareRecords(zoneId, name, "CNAME")).toHaveLength(0);
      yield* deleteCloudflareCnames(zoneId, validationNames);
    }),
  { tags, timeout: 900_000 },
);

test.provider.skipIf(!!process.env.FAST)(
  "serves a stage through a delegated Route 53 zone",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const zoneId = yield* lookupZoneId;
      const { region, accountId } = yield* AWSEnvironment.current;
      const zone = hostname("rest-r53", stack.stage);
      const name = `api.${zone}`;

      const program = (withDomain: boolean) =>
        Effect.gen(function* () {
          const hostedZone = yield* AWS.Route53.HostedZone("Zone", {
            name: zone,
            // Removes the certificate's validation CNAME with the zone.
            forceDestroy: true,
          });
          // Delegate the sub-zone from the Cloudflare test zone so ACM
          // validation and HTTPS resolve publicly. A public Route 53 zone
          // always has four nameservers.
          for (const index of [0, 1, 2, 3]) {
            yield* Cloudflare.DNS.Record(`Delegation${index}`, {
              zoneId,
              name: zone,
              type: "NS",
              content: Output.map(hostedZone.nameServers, (servers: string[]) => servers[index]!),
              ttl: 300,
            });
          }
          const out = { hostedZoneId: hostedZone.hostedZoneId };
          if (!withDomain)
            return { ...out, restApiId: undefined, url: undefined, target: undefined };
          const { api, stage } = yield* restApi(region, accountId);
          const domain = yield* AWS.ApiGateway.CustomDomain("ApiDomain", {
            stage,
            name,
            hostedZoneId: hostedZone.hostedZoneId,
          });
          return { ...out, restApiId: api.restApiId, url: domain.url, target: domain.target };
        });

      // The zone is delegated before the certificate asks ACM to validate
      // through it.
      yield* stack.deploy(program(false));
      const deployed = yield* stack.deploy(program(true));
      expect(deployed.url).toBe(`https://${name}`);

      // Out-of-band: the root mapping, and an `A` alias to the regional
      // target in the delegated zone.
      const mapping = yield* ag.getBasePathMapping({ domainName: name, basePath: "(none)" });
      expect(mapping.restApiId).toBe(deployed.restApiId);
      expect(mapping.stage).toBe("test");
      const domain = yield* ag.getDomainName({ domainName: name });
      const recordSets = yield* route53.listResourceRecordSets({
        HostedZoneId: deployed.hostedZoneId,
      });
      const aliases = (recordSets.ResourceRecordSets ?? []).filter(
        (record) => trimDot(record.Name) === name && record.Type === "A",
      );
      expect(aliases).toHaveLength(1);
      expect(trimDot(aliases[0]!.AliasTarget?.DNSName ?? "")).toBe(trimDot(deployed.target!));
      expect(aliases[0]!.AliasTarget?.HostedZoneId).toBe(domain.regionalHostedZoneId);

      yield* waitForDns(name, ["A"]);
      expect(yield* fetchBody(`${deployed.url}/`)).toBe(BODY);

      yield* stack.destroy();

      yield* assertDomainNameDeleted(name);
      yield* assertRestApiDeleted(deployed.restApiId!);
      const zoneGone = yield* route53.getHostedZone({ Id: deployed.hostedZoneId }).pipe(
        Effect.as(false),
        Effect.catchTag("NoSuchHostedZone", () => Effect.succeed(true)),
      );
      expect(zoneGone).toBe(true);
      expect(yield* cloudflareRecords(zoneId, zone, "NS")).toHaveLength(0);
    }),
  { tags, timeout: 900_000 },
);

test.provider.skipIf(!!process.env.FAST)(
  "an existing certificate with `dns: false` publishes no records",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const zoneId = yield* lookupZoneId;
      const { region, accountId } = yield* AWSEnvironment.current;
      const name = hostname("rest-own", stack.stage);

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          // The caller's own certificate, validated through records the
          // stack owns (and so removes on destroy).
          const cert = yield* AWS.ACM.Certificate("Cert", {
            domainName: name,
            region,
            dnsValidation: "external",
          });
          const records = yield* Cloudflare.DNS.RecordList("CertValidation", {
            zone: zoneName,
            records: Output.map(cert.domainValidationOptions, AWS.ACM.validationRecordsOf),
          });
          const issued = yield* AWS.ACM.CertificateValidation("CertIssued", {
            certificateArn: Output.map(
              Output.all(cert.certificateArn, Output.of(records)),
              ([arn]) => arn,
            ),
          });
          const { api, stage } = yield* restApi(region, accountId);
          const domain = yield* AWS.ApiGateway.CustomDomain("ApiDomain", {
            stage,
            name,
            cert: issued.certificateArn,
            dns: false,
          });
          return {
            restApiId: api.restApiId,
            url: domain.url,
            target: domain.target,
            certificateArn: issued.certificateArn,
          };
        }),
      );
      expect(deployed.url).toBe(`https://${name}`);
      const validationNames = yield* validationRecordNames(deployed.certificateArn);

      const domain = yield* ag.getDomainName({ domainName: name });
      expect(domain.regionalCertificateArn).toBe(deployed.certificateArn);
      expect(domain.regionalDomainName).toBe(deployed.target);
      const mapping = yield* ag.getBasePathMapping({ domainName: name, basePath: "(none)" });
      expect(mapping.restApiId).toBe(deployed.restApiId);

      // Nothing points the hostname anywhere: that is the caller's job.
      expect(yield* cloudflareRecords(zoneId, name, "CNAME")).toHaveLength(0);
      expect(yield* cloudflareRecords(zoneId, name, "A")).toHaveLength(0);

      yield* stack.destroy();

      yield* assertDomainNameDeleted(name);
      yield* assertRestApiDeleted(deployed.restApiId);
      for (const validationName of validationNames) {
        expect(yield* cloudflareRecords(zoneId, validationName, "CNAME")).toHaveLength(0);
      }
    }),
  { tags, timeout: 900_000 },
);

test.provider(
  "`dns: false` without a certificate fails the deploy with InvalidCustomDomain",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { region, accountId } = yield* AWSEnvironment.current;
      const name = hostname("rest-invalid", stack.stage);

      const exit = yield* stack
        .deploy(
          Effect.gen(function* () {
            const { stage } = yield* restApi(region, accountId);
            const domain = yield* AWS.ApiGateway.CustomDomain("ApiDomain", {
              stage,
              name,
              dns: false,
            });
            return { url: domain.url };
          }),
        )
        .pipe(Effect.exit);

      expect(Exit.isFailure(exit)).toBe(true);
      const defects = Exit.isFailure(exit)
        ? exit.cause.reasons.flatMap((reason) => (Cause.isDieReason(reason) ? [reason.defect] : []))
        : [];
      expect(defects.some((defect) => Predicate.isTagged(defect, "InvalidCustomDomain"))).toBe(
        true,
      );
      expect(Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "").toContain(
        "needs an existing `cert`",
      );

      // Construction died before any plan: nothing was deployed.
      const leftover = yield* ag.getDomainName({ domainName: name }).pipe(
        Effect.as("present" as const),
        Effect.catchTag("NotFoundException", () => Effect.succeed("gone" as const)),
      );
      expect(leftover).toBe("gone");

      yield* stack.destroy();
    }),
  { tags: ["provider:aws", "provider:aws:apigateway", "live"], timeout: 120_000 },
);
