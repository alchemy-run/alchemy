import * as AWS from "@alchemy.run/aws";
import { Registry, RegistryRecord } from "@alchemy.run/aws/BedrockAgentCore";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as control from "@distilled.cloud/aws/bedrock-agentcore-control";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:bedrockagentcore", "live"];

const text = (value: string | Redacted.Redacted<string> | undefined) =>
  value === undefined ? undefined : Redacted.isRedacted(value) ? Redacted.value(value) : value;

// Agent Registry is enabled account by account. The testing account is not
// enabled: every registry action answers AccessDeniedException ("is not
// authorized to perform: bedrock-agentcore:ListRegistries") to a user with
// AdministratorAccess. An enabled account sets the gate and runs the lifecycle.
const enabled = !!process.env.AWS_TEST_AGENTCORE_REGISTRY;

// An ungated probe: the typed tags the gate and the read path depend on.
test.provider(
  "getRegistry on a nonexistent id fails with a typed tag",
  () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(control.getRegistry({ registryId: "aaaaaaaaaaaa" }));
      expect(error._tag).toBe(enabled ? "ResourceNotFoundException" : "AccessDeniedException");
    }),
  { tags },
);

test.provider.skipIf(!enabled)(
  "a registry lists a record: declared, changed in place, submitted, and deleted",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (options: { readonly description: string; readonly submit: boolean }) =>
        Effect.gen(function* () {
          const registry = yield* Registry("Catalog", {
            description: options.description,
            autoApproval: true,
          });
          const record = yield* RegistryRecord("Runbook", {
            registryId: registry.registryId,
            description: options.description,
            descriptorType: "CUSTOM",
            descriptors: {
              custom: { inlineContent: JSON.stringify({ url: "https://example.com/runbook" }) },
            },
            recordVersion: "1.0.0",
            submit: options.submit,
          });
          return { registry, record };
        });

      const first = yield* stack.deploy(program({ description: "first", submit: false }));
      expect(first.registry.registryArn).toContain(":registry/");
      expect(first.registry.status).toBe("READY");
      expect(first.record.status).toBe("DRAFT");
      const stored = yield* control.getRegistryRecord({
        registryId: first.registry.registryId,
        recordId: first.record.recordId,
      });
      expect(text(stored.description)).toBe("first");
      expect(stored.descriptors.custom?.inlineContent).toContain("example.com/runbook");

      // The same again changes nothing.
      const unchanged = yield* stack.plan(program({ description: "first", submit: false }));
      expect(unchanged.resources.Catalog?.action).toBe("noop");
      expect(unchanged.resources.Runbook?.action).toBe("noop");

      // Another description is stored on the same registry and record,
      // and the record is submitted: the registry approves it at once.
      const second = yield* stack.deploy(program({ description: "second", submit: true }));
      expect(second.registry.registryId).toBe(first.registry.registryId);
      expect(second.record.recordId).toBe(first.record.recordId);
      expect(
        text((yield* control.getRegistry({ registryId: first.registry.registryId })).description),
      ).toBe("second");
      const submitted = yield* control.getRegistryRecord({
        registryId: first.registry.registryId,
        recordId: first.record.recordId,
      });
      expect(text(submitted.description)).toBe("second");
      expect(submitted.status).toBe("APPROVED");

      yield* stack.destroy();
      const gone = yield* Effect.flip(
        control.getRegistry({ registryId: first.registry.registryId }),
      );
      expect(gone._tag).toBe("ResourceNotFoundException");
    }),
  { timeout: 600_000, tags },
);
