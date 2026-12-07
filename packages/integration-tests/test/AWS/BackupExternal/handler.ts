import * as BackupExternal from "@alchemy.run/aws/BackupExternal";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";
import { PendingAppliance } from "./fixtures.ts";

const main = path.resolve(import.meta.dirname, "handler.ts");

// Well-formed identifiers of things that do not exist, used to drive typed
// error paths. Nodes and resource targets only exist behind an activated
// appliance, so their bindings are exercised through the service's refusal.
const MISSING_NODE_ID = "00000000-0000-0000-0000-000000000000";
const MISSING_TARGET_ID = "vmware-vm/00000000000000000000000000000000";

// The outcome of a call that is expected to be refused: the error's tag.
const outcome = <A, E extends { _tag: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.map(() => "ok"),
    Effect.catch((error) => Effect.succeed(error._tag)),
  );

export class BackupExternalTestFunction extends Lambda.Function<Lambda.Function>()(
  "BackupExternalTestFunction",
) {}

export default BackupExternalTestFunction.make(
  {
    main,
    functionUrl: true,
  },
  Effect.gen(function* () {
    // Registered but never activated: as far as an account without appliance
    // hardware can take one.
    const appliance = yield* PendingAppliance("BindingsAppliance");

    // --- account-level bindings ---
    const listAppliances = yield* BackupExternal.ListAppliances();
    const getApplianceSizingRecommendation =
      yield* BackupExternal.GetApplianceSizingRecommendation();
    const listResourceProviders = yield* BackupExternal.ListResourceProviders();
    const listResourceTargets = yield* BackupExternal.ListResourceTargets();
    const getResourceTarget = yield* BackupExternal.GetResourceTarget();
    const updateResourceTarget = yield* BackupExternal.UpdateResourceTarget();
    const deleteResourceTarget = yield* BackupExternal.DeleteResourceTarget();

    // --- appliance-scoped bindings ---
    const getAppliance = yield* BackupExternal.GetAppliance(appliance);
    const getActivationCredentials = yield* BackupExternal.GetActivationCredentials(appliance);
    const getAgentDownload = yield* BackupExternal.GetAgentDownload(appliance);
    const listNodes = yield* BackupExternal.ListNodes(appliance);
    const getNode = yield* BackupExternal.GetNode(appliance);
    const verifyNodes = yield* BackupExternal.VerifyNodes(appliance);
    const listDisks = yield* BackupExternal.ListDisks(appliance);
    const associateDisk = yield* BackupExternal.AssociateDisk(appliance);

    const bound = {
      listAppliances,
      getApplianceSizingRecommendation,
      listResourceProviders,
      listResourceTargets,
      getResourceTarget,
      updateResourceTarget,
      deleteResourceTarget,
      getAppliance,
      getActivationCredentials,
      getAgentDownload,
      listNodes,
      getNode,
      verifyNodes,
      listDisks,
      associateDisk,
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const pathname = new URL(request.originalUrl).pathname;
        const json = HttpServerResponse.json;

        if (pathname === "/bindings") {
          return yield* json({ bound: Object.keys(bound) });
        }

        if (pathname === "/get-appliance") {
          const found = yield* getAppliance();
          return yield* json({
            applianceArn: found.ApplianceArn,
            applianceName: found.ApplianceName,
            managementStatus: found.ApplianceManagementStatus,
          });
        }

        // Missing siblings of the fixture appliance, in its account and Region.
        const { ApplianceArn } = yield* getAppliance();
        const missingNodeArn = ApplianceArn.replace(
          /:appliance:[^:]+$/,
          `:appliance-node:${MISSING_NODE_ID}`,
        );
        const missingTargetArn = ApplianceArn.replace(
          /:appliance:[^:]+$/,
          `:resource-target:${MISSING_TARGET_ID}`,
        );

        if (pathname === "/list-appliances") {
          const result = yield* listAppliances({ MaxResults: 50 });
          return yield* json({
            applianceArns: result.Appliances.map((item) => item.ApplianceArn),
          });
        }

        if (pathname === "/sizing-recommendation") {
          const result = yield* getApplianceSizingRecommendation({
            NodeType: "VMWARE",
            ProjectionYears: 3,
            Workloads: [
              {
                InitialSizeTiB: 10,
                ChangeRatePercent: 2,
                AnnualGrowthRatePercent: 10,
                BackupConfiguration: {
                  VmwareVm: {
                    BackupRules: [{ Frequency: 1, FrequencyUnit: "DAYS", DeleteAfterDays: 30 }],
                  },
                },
              },
            ],
          });
          return yield* json({ projections: result.Projections });
        }

        if (pathname === "/list-resource-providers") {
          const result = yield* listResourceProviders({ ApplianceArn });
          return yield* json({ count: result.Items.length });
        }

        if (pathname === "/list-resource-targets") {
          const result = yield* listResourceTargets({ MaxResults: 25 });
          return yield* json({ count: result.Items.length });
        }

        if (pathname === "/get-resource-target-missing") {
          return yield* json({
            tag: yield* outcome(getResourceTarget({ Arn: missingTargetArn })),
          });
        }

        if (pathname === "/update-resource-target-missing") {
          return yield* json({
            tag: yield* outcome(
              updateResourceTarget({ Arn: missingTargetArn, Name: "renamed-by-test" }),
            ),
          });
        }

        if (pathname === "/delete-resource-target-missing") {
          return yield* json({
            tag: yield* outcome(deleteResourceTarget({ Arn: missingTargetArn })),
          });
        }

        if (pathname === "/activation-credentials") {
          const result = yield* getActivationCredentials();
          return yield* json({
            hasToken: result.ActivationToken !== undefined,
            expiresAt: result.ActivationTokenExpiresAt.toISOString(),
          });
        }

        if (pathname === "/agent-download") {
          return yield* json({
            tag: yield* outcome(getAgentDownload({ Platform: "LINUX_RPM" })),
          });
        }

        if (pathname === "/list-nodes") {
          const result = yield* listNodes();
          return yield* json({ count: result.Nodes.length });
        }

        if (pathname === "/get-node-missing") {
          return yield* json({ tag: yield* outcome(getNode({ NodeArn: missingNodeArn })) });
        }

        if (pathname === "/verify-nodes-missing") {
          return yield* json({
            tag: yield* outcome(verifyNodes({ NodeArns: [missingNodeArn] })),
          });
        }

        if (pathname === "/list-disks-missing") {
          return yield* json({ tag: yield* outcome(listDisks({ NodeArn: missingNodeArn })) });
        }

        if (pathname === "/associate-disk-missing") {
          return yield* json({
            tag: yield* outcome(
              associateDisk({
                NodeArn: missingNodeArn,
                DiskIdentifier: "missing-disk",
                DiskType: "DATA",
              }),
            ),
          });
        }

        return yield* json({ error: "Not found", pathname }, { status: 404 });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        BackupExternal.ListAppliancesHttp,
        BackupExternal.GetApplianceSizingRecommendationHttp,
        BackupExternal.ListResourceProvidersHttp,
        BackupExternal.ListResourceTargetsHttp,
        BackupExternal.GetResourceTargetHttp,
        BackupExternal.UpdateResourceTargetHttp,
        BackupExternal.DeleteResourceTargetHttp,
        BackupExternal.GetApplianceHttp,
        BackupExternal.GetActivationCredentialsHttp,
        BackupExternal.GetAgentDownloadHttp,
        BackupExternal.ListNodesHttp,
        BackupExternal.GetNodeHttp,
        BackupExternal.VerifyNodesHttp,
        BackupExternal.ListDisksHttp,
        BackupExternal.AssociateDiskHttp,
      ),
    ),
  ),
);
