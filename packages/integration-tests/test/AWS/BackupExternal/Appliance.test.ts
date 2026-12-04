import * as AWS from "@alchemy.run/aws";
import { Appliance } from "@alchemy.run/aws/BackupExternal";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as external from "@distilled.cloud/aws/backup-external";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:backup-external", "live"];

// The role an appliance uses to reach AWS Backup. Registering an appliance
// passes it to the service, which checks that its principal may both assume
// the role and tag the session.
const ApplianceRole = (id: string) =>
  AWS.IAM.Role(id, {
    assumeRolePolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Service: "backup-external.amazonaws.com" },
          Action: ["sts:AssumeRole", "sts:TagSession"],
        },
      ],
    },
    managedPolicyArns: [
      "arn:aws:iam::aws:policy/service-role/AWSBackupServiceRolePolicyForBackupAppliance",
    ],
  });

// A deleted appliance either stops resolving or lingers as DELETED.
const expectApplianceGone = (applianceArn: string) =>
  external.getAppliance({ ApplianceArn: applianceArn }).pipe(
    Effect.map((appliance) => appliance.ApplianceManagementStatus),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed("DELETED" as const)),
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (status) => status === "DELETED",
      times: 15,
    }),
    Effect.map((status) => expect(status).toBe("DELETED")),
  );

test.provider(
  "appliance lifecycle: register, retag in place, replace while pending, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: { dnsServers: string[]; tags: Record<string, string> }) =>
        Effect.gen(function* () {
          const role = yield* ApplianceRole("ApplianceRole");
          const appliance = yield* Appliance("LifecycleAppliance", {
            environmentType: "VMWARE",
            applianceIamRoleArn: role.roleArn,
            nodeFaultTolerance: 1,
            networkConfiguration: {
              subnetGateway: "10.0.0.1",
              subnetMask: "255.255.255.0",
              dnsServers: props.dnsServers,
              ntpServers: ["169.254.169.123"],
            },
            tags: props.tags,
          });
          return {
            applianceArn: appliance.applianceArn,
            applianceName: appliance.applianceName,
            managementStatus: appliance.managementStatus,
            activationToken: appliance.activationToken,
            activationTokenExpiresAt: appliance.activationTokenExpiresAt,
            image: appliance.image,
            roleArn: role.roleArn,
          };
        });

      const initial = { dnsServers: ["10.0.0.2"], tags: { env: "test" } };
      const created = yield* stack.deploy(program(initial));
      expect(created.applianceArn).toContain(":appliance:");
      // No node has activated, so the appliance waits for its token.
      expect(created.managementStatus).toBe("PENDING");
      expect(Redacted.value(created.activationToken!).length).toBeGreaterThan(0);
      expect(Redacted.value(created.image!).length).toBeGreaterThan(0);
      expect(created.activationTokenExpiresAt).toBeDefined();

      // Out-of-band verification via distilled.
      const observed = yield* external.getAppliance({ ApplianceArn: created.applianceArn });
      expect(observed.ApplianceName).toBe(created.applianceName);
      expect(observed.EnvironmentType).toBe("VMWARE");
      expect(observed.ApplianceIamRoleArn).toBe(created.roleArn);
      expect(observed.NodeFaultTolerance).toBe(1);
      expect(observed.NetworkConfiguration.SubnetGateway).toBe("10.0.0.1");
      expect(observed.NetworkConfiguration.DnsServers).toEqual(["10.0.0.2"]);
      const createdTags = yield* external.listTags({ ResourceArn: created.applianceArn });
      expect(createdTags.Tags.env).toBe("test");
      expect(createdTags.Tags["alchemy::id"]).toBe("LifecycleAppliance");

      // An unchanged program plans nothing.
      const unchanged = yield* stack.plan(program(initial));
      expect(unchanged.resources.LifecycleAppliance?.action).toBe("noop");

      // Tags change in place — same appliance.
      const retagged = yield* stack.deploy(
        program({ ...initial, tags: { env: "test", team: "storage" } }),
      );
      expect(retagged.applianceArn).toBe(created.applianceArn);
      const retaggedTags = yield* external.listTags({ ResourceArn: created.applianceArn });
      expect(retaggedTags.Tags.team).toBe("storage");
      expect(retaggedTags.Tags.env).toBe("test");

      // A pending appliance rejects settings updates, so changing one
      // registers a new appliance and removes the old one.
      const replaced = yield* stack.deploy(
        program({ dnsServers: ["10.0.0.2", "10.0.0.3"], tags: { env: "test", team: "storage" } }),
      );
      expect(replaced.applianceArn).not.toBe(created.applianceArn);
      const replacement = yield* external.getAppliance({ ApplianceArn: replaced.applianceArn });
      expect(replacement.NetworkConfiguration.DnsServers).toEqual(["10.0.0.2", "10.0.0.3"]);
      expect(replacement.NetworkConfiguration.NtpServers).toEqual(["169.254.169.123"]);
      yield* expectApplianceGone(created.applianceArn);

      yield* stack.destroy();
      yield* expectApplianceGone(replaced.applianceArn);
    }),
  { tags, timeout: 240_000 },
);
