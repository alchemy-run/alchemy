import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Effect from "effect/Effect";
import type { SecurityGroupId, SecurityGroupRuleData } from "../EC2/SecurityGroup.ts";

const toIpPermission = (rule: SecurityGroupRuleData): ec2.IpPermission => ({
  IpProtocol: rule.ipProtocol,
  FromPort: rule.fromPort,
  ToPort: rule.toPort,
  IpRanges: rule.cidrIpv4 ? [{ CidrIp: rule.cidrIpv4, Description: rule.description }] : undefined,
  Ipv6Ranges: rule.cidrIpv6
    ? [{ CidrIpv6: rule.cidrIpv6, Description: rule.description }]
    : undefined,
  UserIdGroupPairs: rule.referencedGroupId
    ? [{ GroupId: rule.referencedGroupId, Description: rule.description }]
    : undefined,
  PrefixListIds: rule.prefixListId
    ? [{ PrefixListId: rule.prefixListId, Description: rule.description }]
    : undefined,
});

const observedIpPermission = (rule: ec2.SecurityGroupRule): ec2.IpPermission => ({
  IpProtocol: rule.IpProtocol,
  FromPort: rule.FromPort,
  ToPort: rule.ToPort,
  IpRanges: rule.CidrIpv4 ? [{ CidrIp: rule.CidrIpv4, Description: rule.Description }] : undefined,
  Ipv6Ranges: rule.CidrIpv6
    ? [{ CidrIpv6: rule.CidrIpv6, Description: rule.Description }]
    : undefined,
  UserIdGroupPairs: rule.ReferencedGroupInfo
    ? [
        {
          GroupId: rule.ReferencedGroupInfo.GroupId,
          UserId: rule.ReferencedGroupInfo.UserId,
          VpcPeeringConnectionId: rule.ReferencedGroupInfo.VpcPeeringConnectionId,
          Description: rule.Description,
        },
      ]
    : undefined,
  PrefixListIds: rule.PrefixListId
    ? [{ PrefixListId: rule.PrefixListId, Description: rule.Description }]
    : undefined,
});

/**
 * Adds and removes one direction's rules on a security group.
 *
 * New rules are authorized before old ones are revoked, so replacing a rule
 * never blocks traffic, and a rule EC2 rejects leaves the old one in place.
 *
 * A group whose old and new rules don't fit its quota together can't overlap
 * them: the old rules are revoked first, and put back if the new ones still
 * don't fit.
 */
export const replaceSecurityGroupRules = Effect.fn(function* ({
  groupId,
  isEgress,
  added,
  removed,
}: {
  groupId: SecurityGroupId;
  isEgress: boolean;
  added: SecurityGroupRuleData[];
  removed: ec2.SecurityGroupRule[];
}) {
  const authorize = Effect.fn(function* (permissions: ec2.IpPermission[]) {
    const request = { GroupId: groupId, IpPermissions: permissions, DryRun: false };
    if (isEgress) yield* ec2.authorizeSecurityGroupEgress(request);
    else yield* ec2.authorizeSecurityGroupIngress(request);
  });

  const permissions = added.map(toIpPermission);
  const overQuota =
    permissions.length > 0 &&
    (yield* authorize(permissions).pipe(
      Effect.as(false),
      Effect.catchTag("RulesPerSecurityGroupLimitExceeded", (error) =>
        removed.length > 0 ? Effect.succeed(true) : Effect.fail(error),
      ),
    ));

  if (removed.length > 0) {
    const request = {
      GroupId: groupId,
      SecurityGroupRuleIds: removed.map((rule) => rule.SecurityGroupRuleId!),
      DryRun: false,
    };
    // Rules that are already gone need no revoking.
    if (isEgress) {
      yield* ec2
        .revokeSecurityGroupEgress(request)
        .pipe(
          Effect.catchTag(
            ["InvalidPermission.NotFound", "InvalidSecurityGroupRuleId.NotFound"],
            () => Effect.void,
          ),
        );
    } else {
      yield* ec2
        .revokeSecurityGroupIngress(request)
        .pipe(
          Effect.catchTag(
            ["InvalidPermission.NotFound", "InvalidSecurityGroupRuleId.NotFound"],
            () => Effect.void,
          ),
        );
    }
  }

  if (overQuota) {
    yield* authorize(permissions).pipe(
      // Report why the new rules were rejected, not a failure to restore.
      Effect.tapError(() => authorize(removed.map(observedIpPermission)).pipe(Effect.ignore)),
    );
  }
});
