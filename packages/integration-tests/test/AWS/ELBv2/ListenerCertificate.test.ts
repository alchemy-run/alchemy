import * as AWS from "@alchemy.run/aws";
import { Subnet, type SubnetId } from "@alchemy.run/aws/EC2";
import { Listener, ListenerCertificate, LoadBalancer, TargetGroup } from "@alchemy.run/aws/ELBv2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as EC2 from "@distilled.cloud/aws/ec2";
import * as elbv2 from "@distilled.cloud/aws/elastic-load-balancing-v2";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import { getDefaultVpc, getDefaultVpcNetwork } from "../DefaultVpc.ts";
import { driftOf } from "../drift.ts";
import { deleteCertBestEffort, ensureImportedCert } from "./fixtures/acm.ts";
import { DEFAULT_CERT_PEM, DEFAULT_KEY_PEM, SNI_CERT_PEM, SNI_KEY_PEM } from "./fixtures/certs.ts";

const { test } = Test.make({ providers: AWS.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Attach an extra SNI certificate to an HTTPS listener via the standalone
// ListenerCertificate resource, verify out-of-band, then remove the resource
// (stage 2) and assert the certificate is detached while the listener (and
// its default certificate) survive.
test.provider(
  "listener certificate: SNI attach and detach",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const defaultCertArn = yield* ensureImportedCert(
        "default.elbv2-test.alchemy.internal",
        DEFAULT_CERT_PEM,
        DEFAULT_KEY_PEM,
      );
      const sniCertArn = yield* ensureImportedCert(
        "sni.elbv2-test.alchemy.internal",
        SNI_CERT_PEM,
        SNI_KEY_PEM,
      );

      // Everything below runs under `Effect.ensuring` finalizers so the
      // out-of-band certificates are deleted even when the body fails
      // mid-test (on success this runs after stack.destroy, so the certs are
      // detached and delete cleanly; a still-attached cert on a failure path
      // is left behind and reclaimed by the next run's ensureImportedCert).
      yield* Effect.gen(function* () {
        const azResult = yield* EC2.describeAvailabilityZones({});
        const azs =
          azResult.AvailabilityZones?.filter((az) => az.State === "available").flatMap((az) =>
            az.ZoneName ? [az.ZoneName] : [],
          ) ?? [];
        const [az1, az2] = azs;
        expect(az1).toBeTruthy();
        expect(az2).toBeTruthy();

        const defaultVpc = yield* getDefaultVpc;

        const stage = (attachSniCert: boolean, sslPolicy?: string) =>
          stack.deploy(
            Effect.gen(function* () {
              const subnet1 = yield* Subnet("LcSubnet1", {
                vpcId: defaultVpc.vpcId,
                cidrBlock: defaultVpc.subnetCidrBlock(230),
                availabilityZone: az1,
              });
              const subnet2 = yield* Subnet("LcSubnet2", {
                vpcId: defaultVpc.vpcId,
                cidrBlock: defaultVpc.subnetCidrBlock(231),
                availabilityZone: az2,
              });
              const lb = yield* LoadBalancer("LcLb", {
                subnets: [subnet1.subnetId, subnet2.subnetId],
                scheme: "internal",
                type: "application",
              });
              const listener = yield* Listener("LcListener", {
                loadBalancerArn: lb.loadBalancerArn,
                port: 443,
                protocol: "HTTPS",
                sslPolicy,
                certificateArn: defaultCertArn,
                defaultActions: [
                  {
                    type: "fixedResponse",
                    statusCode: "200",
                    contentType: "text/plain",
                    messageBody: "ok",
                  },
                ],
              });
              if (attachSniCert) {
                yield* ListenerCertificate("LcSniCert", {
                  listenerArn: listener.listenerArn,
                  certificateArn: sniCertArn,
                });
              }
              return { listenerArn: listener.listenerArn };
            }),
          );

        // STAGE 1: SNI certificate attached.
        const s1 = yield* stage(true);
        const readPolicy = elbv2
          .describeListeners({ ListenerArns: [s1.listenerArn] })
          .pipe(Effect.map((response) => response.Listeners?.[0]?.SslPolicy));
        expect(yield* readPolicy).toBe("ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09");

        // #4088: an HTTPS listener reads back AWS's default mutual
        // authentication ({ Mode: "off" }); a fresh deploy is not drift.
        expect((yield* driftOf(stack, "LcListener"))?.action).toBe("unchanged");

        const describeCerts = elbv2
          .describeListenerCertificates({ ListenerArn: s1.listenerArn })
          .pipe(Effect.map((r) => r.Certificates ?? []));

        let certs = yield* describeCerts;
        expect(certs.some((c) => c.IsDefault && c.CertificateArn === defaultCertArn)).toBe(true);
        expect(certs.some((c) => !c.IsDefault && c.CertificateArn === sniCertArn)).toBe(true);

        // STAGE 2: remove the ListenerCertificate resource — the SNI cert is
        // detached, the listener and its default certificate survive (and the
        // Listener's reconcile must NOT have pruned anything on its own).
        yield* stage(false);

        certs = yield* describeCerts;
        expect(certs.some((c) => c.IsDefault && c.CertificateArn === defaultCertArn)).toBe(true);
        expect(certs.some((c) => !c.IsDefault && c.CertificateArn === sniCertArn)).toBe(false);

        const customPolicy = "ELBSecurityPolicy-TLS13-1-2-2021-06";
        yield* stage(false, customPolicy);
        expect(yield* readPolicy).toBe(customPolicy);
        yield* stage(false);
        expect(yield* readPolicy).toBe(customPolicy);

        yield* stack.destroy();

        const after = yield* elbv2
          .describeListenerCertificates({ ListenerArn: s1.listenerArn })
          .pipe(
            Effect.map((r) => r.Certificates?.length ?? 0),
            Effect.catchTag("ListenerNotFoundException", () => Effect.succeed(0)),
          );
        expect(after).toBe(0);
      }).pipe(
        // Guaranteed cleanup of the out-of-band imported certificates.
        Effect.ensuring(deleteCertBestEffort(sniCertArn)),
        Effect.ensuring(deleteCertBestEffort(defaultCertArn)),
      );
    }).pipe(logLevel),
  {
    tags: ["provider:aws", "provider:aws:acm", "provider:aws:ec2", "provider:aws:elbv2", "live"],
    timeout: 600_000,
  },
);

test.provider(
  "network listener defaults to the post-quantum policy when upgrading TCP to TLS",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const network = yield* getDefaultVpcNetwork;
      const certArn = yield* ensureImportedCert(
        "default.elbv2-test.alchemy.internal",
        DEFAULT_CERT_PEM,
        DEFAULT_KEY_PEM,
      );
      const stage = (protocol: "TCP" | "TLS") =>
        stack.deploy(
          Effect.gen(function* () {
            const lb = yield* LoadBalancer("NetworkLb", {
              type: "network",
              scheme: "internal",
              subnets: [network.subnetIds[0] as SubnetId],
            });
            const group = yield* TargetGroup("TcpTargets", {
              vpcId: network.vpcId,
              port: 80,
              protocol: "TCP",
              targetType: "ip",
            });
            const listener = yield* Listener("NetworkListener", {
              loadBalancerArn: lb.loadBalancerArn,
              targetGroupArn: group.targetGroupArn,
              port: 443,
              protocol,
              certificateArn: protocol === "TLS" ? certArn : undefined,
            });
            return { listenerArn: listener.listenerArn };
          }),
        );

      yield* Effect.gen(function* () {
        const tcp = yield* stage("TCP");
        const describe = elbv2.describeListeners({ ListenerArns: [tcp.listenerArn] });
        expect((yield* describe).Listeners?.[0]?.SslPolicy).toBeUndefined();
        const tls = yield* stage("TLS");
        expect(tls.listenerArn).toBe(tcp.listenerArn);
        expect((yield* describe).Listeners?.[0]?.SslPolicy).toBe(
          "ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09",
        );
        yield* stack.destroy();
      }).pipe(Effect.ensuring(deleteCertBestEffort(certArn)));
    }).pipe(logLevel),
  {
    tags: ["provider:aws", "provider:aws:acm", "provider:aws:ec2", "provider:aws:elbv2", "live"],
    timeout: 120_000,
  },
);
