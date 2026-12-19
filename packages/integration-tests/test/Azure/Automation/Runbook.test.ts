import * as Azure from "@alchemy.run/azure";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as automation from "@distilled.cloud/azure/automation";
import * as Effect from "effect/Effect";
import {
  account,
  logLevel,
  subscription,
  tags,
  waitGone,
  sharedAccountLimit,
  sharedAccountTest,
} from "./util.ts";

const { test } = Test.make({ limit: sharedAccountLimit, providers: Azure.providers() });

const program = (props: {
  runbookType: Azure.Automation.RunbookType;
  content: string;
  description?: string;
  env: string;
}) =>
  Effect.gen(function* () {
    const { where } = yield* account;
    const runbook = yield* Azure.Automation.Runbook("Runbook", {
      ...where,
      runbookType: props.runbookType,
      content: props.content,
      description: props.description,
      logVerbose: props.description !== undefined,
      tags: { env: props.env },
    });
    return { where, runbook };
  });

const request = (
  subscriptionId: string,
  resourceGroupName: string,
  automationAccountName: string,
  runbookName: string,
) => ({
  subscriptionId,
  resourceGroupName,
  automationAccountName,
  runbookName,
});

// Free: an Automation account plus one runbook (no jobs run), < 1 minute.
test.provider(
  "create, update content, replace, and delete a runbook",
  (stack) =>
    sharedAccountTest(stack)(
      Effect.gen(function* () {
        yield* stack.destroy();

        const { where, runbook } = yield* stack.deploy(
          program({
            runbookType: "PowerShell72",
            content: 'Write-Output "one"',
            env: "a",
          }),
        );
        const subscriptionId = yield* subscription;
        const req = (name: string) =>
          request(subscriptionId, where.resourceGroup, where.automationAccount, name);
        expect(runbook.state).toEqual("Published");
        const observed = yield* automation.GetRunbook(req(runbook.runbookName));
        expect(observed.properties?.runbookType).toEqual("PowerShell72");
        expect(observed.tags?.env).toEqual("a");
        const content = yield* automation.GetRunbookContent(req(runbook.runbookName));
        expect(content).toContain('Write-Output "one"');

        // In-place: content, description, log flags, tags.
        const updated = yield* stack.deploy(
          program({
            runbookType: "PowerShell72",
            content: 'Write-Output "two"',
            description: "second",
            env: "b",
          }),
        );
        expect(updated.runbook.runbookId).toEqual(runbook.runbookId);
        expect(updated.runbook.state).toEqual("Published");
        const updatedContent = yield* automation.GetRunbookContent(req(runbook.runbookName));
        expect(updatedContent).toContain('Write-Output "two"');
        const reobserved = yield* automation.GetRunbook(req(runbook.runbookName));
        expect(reobserved.properties?.description).toEqual("second");
        expect(reobserved.properties?.logVerbose).toEqual(true);
        expect(reobserved.tags?.env).toEqual("b");

        // Replacement: the runbook type is immutable.
        const replaced = yield* stack.deploy(
          program({
            runbookType: "Python3",
            content: 'print("three")',
            description: "second",
            env: "b",
          }),
        );
        expect(replaced.runbook.runbookName).not.toEqual(runbook.runbookName);
        expect(replaced.runbook.runbookType).toEqual("Python3");
        const original = yield* waitGone(automation.GetRunbook(req(runbook.runbookName)));
        expect(original).toEqual("gone");

        yield* stack.destroy();
        const final = yield* waitGone(automation.GetRunbook(req(replaced.runbook.runbookName)));
        expect(final).toEqual("gone");
      }),
    ).pipe(logLevel),
  { tags, timeout: 600_000 },
);
