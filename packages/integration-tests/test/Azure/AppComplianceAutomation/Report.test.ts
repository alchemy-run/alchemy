import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as acat from "@distilled.cloud/azure/appcomplianceautomation";
import * as Effect from "effect/Effect";
import { getReport, gone, logLevel, tags, userToken, runAppCompliance } from "./util.ts";

const { test } = Test.make({ providers: Azure.providers() });

const program = (props: { name?: string; timeZone: string; secondAccount: boolean }) =>
  Effect.gen(function* () {
    const account = yield* Azure.Storage.StorageAccount("Evidence");
    const second = yield* Azure.Storage.StorageAccount("Second");
    const report = yield* Azure.AppComplianceAutomation.Report("Report", {
      name: props.name,
      timeZone: props.timeZone,
      triggerTime: "2024-01-01T09:00:00Z",
      resources: [
        {
          resourceId: account.storageAccountId,
          resourceType: "Microsoft.Storage/storageAccounts",
        },
        ...(props.secondAccount
          ? [
              {
                resourceId: second.storageAccountId,
                resourceType: "Microsoft.Storage/storageAccounts",
              },
            ]
          : []),
      ],
    });
    return { account, second, report };
  });

// Free: reads only; seconds.
test.provider(
  "reading a missing report is a typed not-found",
  (stack) =>
    Effect.gen(function* () {
      const token = yield* userToken;
      const listed = yield* acat.ListReport({});
      expect(Array.isArray(listed.value)).toBe(true);
      const missing = yield* acat
        .GetReport({ reportName: "alchemy-acat-probe", userToken: token })
        .pipe(Effect.flip);
      expect(missing._tag).toEqual("NotFound");
    }).pipe(logLevel),
  { tags, timeout: 120_000 },
);

// Gated: deploying a report onboards the subscription, which assigns ACAT's
// policy sets to every resource in it (they add managed identities and the
// Guest Configuration extension to VMs), changing what other suites observe.
// Set AZURE_TEST_APP_COMPLIANCE=1 on a subscription of its own. Two storage accounts (~$0) + report (free); ~5 min.
test.provider.skipIf(!runAppCompliance)(
  "create, update, replace, and delete an app compliance report",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const { account, second, report } = yield* stack.deploy(
        program({ timeZone: "UTC", secondAccount: false }),
      );
      expect(report.reportName).toMatch(/^[-a-zA-Z0-9_]{1,50}$/);
      expect(report.reportId).toEqual(
        `/providers/Microsoft.AppComplianceAutomation/reports/${report.reportName}`,
      );
      const observed = yield* getReport(report.reportName);
      expect(observed.properties.timeZone).toEqual("UTC");
      expect(observed.properties.resources.map((r) => r.resourceId.toLowerCase())).toEqual([
        account.storageAccountId.toLowerCase(),
      ]);

      // In place: time zone and the assessed resources.
      const updated = yield* stack.deploy(
        program({ timeZone: "Pacific Standard Time", secondAccount: true }),
      );
      expect(updated.report.reportName).toEqual(report.reportName);
      const reobserved = yield* getReport(report.reportName);
      expect(reobserved.properties.timeZone).toEqual("Pacific Standard Time");
      expect(reobserved.properties.resources.map((r) => r.resourceId.toLowerCase()).sort()).toEqual(
        [account.storageAccountId.toLowerCase(), second.storageAccountId.toLowerCase()].sort(),
      );

      // Replacement: the name is the report's identity.
      const replaced = yield* stack.deploy(
        program({
          name: "alchemy-test-acat-report-replaced",
          timeZone: "Pacific Standard Time",
          secondAccount: true,
        }),
      );
      expect(replaced.report.reportName).toEqual("alchemy-test-acat-report-replaced");
      const renamed = yield* getReport(replaced.report.reportName);
      expect(renamed.properties.timeZone).toEqual("Pacific Standard Time");
      const replacedOne = yield* gone(getReport(report.reportName));
      expect(replacedOne).toEqual("gone");

      yield* stack.destroy();
      const destroyed = yield* gone(getReport(replaced.report.reportName));
      expect(destroyed).toEqual("gone");
    }).pipe(logLevel),
  { tags, timeout: 900_000 },
);
