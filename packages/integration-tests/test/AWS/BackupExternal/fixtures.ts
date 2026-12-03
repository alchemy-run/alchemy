import * as AWS from "@alchemy.run/aws";
import { Appliance } from "@alchemy.run/aws/BackupExternal";
import * as Effect from "effect/Effect";

/**
 * The role an appliance uses to reach AWS Backup. Registering an appliance
 * passes it to the service, which checks that its principal may both assume
 * the role and tag the session, and that the role carries the appliance
 * permissions.
 */
export const ApplianceRole = (id: string) =>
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

/**
 * An appliance registered with AWS Backup that no node has activated: it
 * stays `PENDING`, which is as far as an account without appliance hardware
 * can take one.
 */
export const PendingAppliance = Effect.fn(function* (id: string) {
  const role = yield* ApplianceRole(`${id}Role`);
  return yield* Appliance(id, {
    environmentType: "VMWARE",
    applianceIamRoleArn: role.roleArn,
    nodeFaultTolerance: 1,
    networkConfiguration: {
      subnetGateway: "10.0.0.1",
      subnetMask: "255.255.255.0",
      dnsServers: ["10.0.0.2"],
      ntpServers: ["169.254.169.123"],
    },
  });
});
