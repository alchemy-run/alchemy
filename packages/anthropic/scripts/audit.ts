/**
 * Operation coverage audit: every operation in every distilled Anthropic
 * service module, and whether the provider calls it.
 *
 * An operation is covered when a provider source file calls it
 * (`<module>.<operation>`). A beta module's operation is also covered when
 * the provider calls the GA operation of the same name, since the two are
 * one endpoint. What is left is either listed in `INTERNAL` below, with the
 * reason it is not a resource or a binding, or printed as a gap.
 *
 * Usage: node packages/anthropic/scripts/audit.ts [--json]
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../../..");
const distilled = path.join(root, "submodules/distilled/packages/anthropic/src");
const provider = path.join(root, "packages/anthropic/src");

/** Operations that are deliberately neither a resource nor a binding. */
const INTERNAL: ReadonlyArray<readonly [pattern: RegExp, reason: string]> = [
  [
    /^(getReviewCase|getReviewItem|listReviewCases|listReviewNotices|respondToReviewCase)$/,
    "compliance review cases: a request a person answers",
  ],
  [
    /SpendLimitIncreaseRequest/,
    "spend-limit increase requests: a billing workflow a person approves",
  ],
  [/GoogleManaged/, "Claude on Google Cloud only"],
  [/^(updateUser|removeUser|signOutUser)$/, "acts on a person's own account; left to the Console"],
  [/^createEnrollmentUrl$/, "superseded by createUserProfileActionUrl"],
  [
    /^getAnalytics(Artifacts|ChatProjects|Connectors|Plugins|Skills|Summaries|Users|CostReport|UsageReport|UserCostReport|UserUsageReport)$/,
    "claude.ai product analytics; needs the read:analytics scope",
  ],
  [
    /^(getPluginMarketplace|listPluginMarketplaces|updatePluginMarketplace|validatePluginMarketplaceArchive|validatePluginMarketplaceRepository|listPlugins|listPluginVersions|getPluginVersion|getPluginVersionContent|listPluginShares|listPluginInstallationSettings|removePluginInstallationSetting)$/,
    "plugin marketplace administration beyond publishing a plugin: not built",
  ],
  [
    /(Bundle|SlackWorkspace)/,
    "Claude Tag bundles and workspace-wide settings: not built; one channel's settings are ClaudeTagSlackChannel",
  ],
  [/^getSlackChannel$/, "a channel's settings are found by its Slack ids"],
  [
    /^(getClaudeCodeManagedSettingsConfiguration|updateClaudeCodeManagedSettingsConfiguration|getClaudeCodeRbacGroupDefaultManagedSettings|updateClaudeCodeRbacGroupDefaultManagedSettings)$/,
    "organization-wide Claude Code settings mode and group order: not built",
  ],
  [/^(listRbacRoles|getRbacRole|listRbacRolePermissions)$/, "read-only role catalogue: not built"],
  [
    /^(listTelemetryDestinationWorkspaces|addTelemetryDestinationWorkspace|removeTelemetryDestinationWorkspace|testTelemetryDestination)$/,
    "a destination's workspaces are set whole through the TelemetryDestination resource",
  ],
  [/^(listEffectiveSpendLimits)$/, "computed view of spend limits: not built"],
  [/^(validateExternalKey)$/, "one-off check of an external key: not built"],
  [/^(listFederationRuleWorkspaces)$/, "read through the FederationRule's own workspace_ids"],
  [
    /^(listWorkspacesForServiceAccount|addWorkspaceToServiceAccount|removeWorkspaceFromServiceAccount|listServiceAccountWorkspaceMembers)$/,
    "the same membership as ServiceAccountWorkspaceMember, addressed from the account",
  ],
  [/^(listTunnelCertificates)$/, "certificates are read by id"],
  [
    /^(archiveEnvironment|archiveMemoryStore)$/,
    "the resource deletes; archiving is the softer choice it does not make",
  ],
  [/^listClaudeCodeRbacGroupManagedSettings$/, "a group's settings are read by the group's id"],
  [/^deleteSkillVersion$/, "a skill's versions go with the skill"],
  [/^deleteAdminApiKey$/, "deletes an Admin API key: deliberately not bound into a host"],
  [
    /(Connector|ProjectTag|SessionProjects)/,
    "claude.ai apps administration (connectors, project tags), not the developer platform",
  ],
  [
    /EligibilityList/,
    "program eligibility lists Anthropic publishes: read-only reference data, not built",
  ],
  [
    /^(listVaults|listSkills|listAgents|listEnvironments|listMemoryStores|listDeployments|listUserProfiles)$/,
    "used by the resource's own list",
  ],
];

const operationsOf = (file: string) =>
  [...readFileSync(file, "utf8").matchAll(/^export const ([a-z][A-Za-z0-9]*): API\./gm)].map(
    (match) => match[1]!,
  );

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(path.join(dir, entry.name))
      : entry.name.endsWith(".ts")
        ? [path.join(dir, entry.name)]
        : [],
  );

const code = sources(provider)
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");
const called = (operation: string) => new RegExp(`\\.${operation}\\b`).test(code);

const modules = [
  ...readdirSync(path.join(distilled, "services")).map((name) => path.join("services", name)),
  ...readdirSync(path.join(distilled, "unstable-services")).map((name) =>
    path.join("unstable-services", name),
  ),
].filter((name) => !name.endsWith("index.ts"));

const report = modules.map((module) => {
  const operations = operationsOf(path.join(distilled, module));
  const covered: string[] = [];
  const internal: Array<{ operation: string; reason: string }> = [];
  const missing: string[] = [];
  for (const operation of operations) {
    if (called(operation)) {
      covered.push(operation);
      continue;
    }
    const reason = INTERNAL.find(([pattern]) => pattern.test(operation))?.[1];
    if (reason === undefined) missing.push(operation);
    else internal.push({ operation, reason });
  }
  return {
    module: path.basename(module, ".ts"),
    total: operations.length,
    covered,
    internal,
    missing,
  };
});

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  for (const entry of report) {
    console.log(
      `${entry.module.padEnd(24)} ${String(entry.covered.length).padStart(3)}/${String(entry.total).padEnd(3)} covered  ${String(entry.internal.length).padStart(3)} internal  ${String(entry.missing.length).padStart(3)} missing${entry.missing.length > 0 ? `: ${entry.missing.join(", ")}` : ""}`,
    );
  }
  const total = report.reduce((sum, entry) => sum + entry.total, 0);
  const covered = report.reduce((sum, entry) => sum + entry.covered.length, 0);
  const internal = report.reduce((sum, entry) => sum + entry.internal.length, 0);
  console.log(
    `\n${covered}/${total} covered, ${internal} internal, ${total - covered - internal} missing`,
  );
}
