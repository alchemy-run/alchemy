import * as AWS from "@alchemy.run/aws";
import { EvaluationCriteria, Hub } from "@alchemy.run/aws/SageMaker";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sagemaker from "@distilled.cloud/aws/sagemaker";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:sagemaker", "live"];

const findCriteria = (hubName: string, name: string, version: string) =>
  sagemaker
    .describeHubContent({
      HubName: hubName,
      HubContentType: "JsonDoc",
      HubContentName: name,
      HubContentVersion: version,
    })
    .pipe(Effect.catchTag("ResourceNotFound", () => Effect.succeed(undefined)));

// Tags belong to the content, so they are read on the unversioned ARN.
const tagsOf = (versionedArn: string) =>
  sagemaker
    .listTags({ ResourceArn: versionedArn.replace(/\/[^/]+$/, "") })
    .pipe(Effect.map((r) => Object.fromEntries((r.Tags ?? []).map((t) => [t.Key, t.Value]))));

test.provider(
  "import criteria, retag in place, replace on document or version change, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: {
        evaluator: string;
        version?: string;
        tags: Record<string, string>;
      }) =>
        Effect.gen(function* () {
          const hub = yield* Hub("CriteriaHub", {});
          const criteria = yield* EvaluationCriteria("Criteria", {
            hubName: hub.hubName,
            version: props.version,
            description: "alchemy test criteria",
            document: { CustomBenchmark: { Scorers: [{ BuiltInEvaluator: props.evaluator }] } },
            tags: props.tags,
          });
          return { hub, criteria };
        });

      const first = {
        evaluator: "Builtin.Correctness",
        tags: { purpose: "alchemy-test", drop: "me" },
      };
      const { hub, criteria } = yield* stack.deploy(program(first));
      expect(criteria.version).toBe("1.0.0");
      expect(criteria.evaluationCriteriaArn).toBe(
        hub.hubArn.replace(":hub/", ":hub-content/") + `/JsonDoc/${criteria.name}/1.0.0`,
      );

      // out-of-band verification via distilled
      const created = yield* findCriteria(hub.hubName, criteria.name, "1.0.0");
      expect(created?.HubContentDescription).toBe("alchemy test criteria");
      const envelope = JSON.parse(created?.HubContentDocument ?? "{}");
      expect(envelope.SubType).toBe("AWS/EvaluationCriteria");
      expect(JSON.parse(envelope.JsonContent)).toEqual({
        SchemaVersion: "0.1.0",
        CustomBenchmark: { Scorers: [{ BuiltInEvaluator: "Builtin.Correctness" }] },
      });
      const createdTags = yield* tagsOf(criteria.evaluationCriteriaArn);
      expect(createdTags["alchemy::id"]).toBe("Criteria");
      expect(createdTags.drop).toBe("me");

      // An unchanged redeploy plans nothing.
      const unchanged = yield* stack.plan(program(first));
      expect(unchanged.resources.Criteria?.action).toBe("noop");

      // Tags update the same criteria.
      const retagged = { ...first, tags: { purpose: "alchemy-test", added: "yes" } };
      const { criteria: tagged } = yield* stack.deploy(program(retagged));
      expect(tagged.evaluationCriteriaArn).toBe(criteria.evaluationCriteriaArn);
      const updatedTags = yield* tagsOf(criteria.evaluationCriteriaArn);
      expect(updatedTags.added).toBe("yes");
      expect(updatedTags.drop).toBeUndefined();

      // Hub content can't be edited: a new document REPLACES the criteria.
      const { criteria: replaced } = yield* stack.deploy(
        program({ ...retagged, evaluator: "Builtin.Faithfulness" }),
      );
      expect(replaced.evaluationCriteriaArn).not.toBe(criteria.evaluationCriteriaArn);
      const afterReplace = yield* findCriteria(hub.hubName, replaced.name, replaced.version);
      expect(JSON.parse(JSON.parse(afterReplace?.HubContentDocument ?? "{}").JsonContent)).toEqual({
        SchemaVersion: "0.1.0",
        CustomBenchmark: { Scorers: [{ BuiltInEvaluator: "Builtin.Faithfulness" }] },
      });
      expect(yield* findCriteria(hub.hubName, criteria.name, "1.0.0")).toBeUndefined();

      // So does a new version.
      const { criteria: versioned } = yield* stack.deploy(
        program({ ...retagged, evaluator: "Builtin.Faithfulness", version: "1.1.0" }),
      );
      expect(versioned.version).toBe("1.1.0");
      expect(yield* findCriteria(hub.hubName, versioned.name, "1.1.0")).toBeDefined();
      expect(yield* findCriteria(hub.hubName, replaced.name, replaced.version)).toBeUndefined();

      // The hub can only be deleted once its content is.
      yield* stack.destroy();
      expect(yield* findCriteria(hub.hubName, versioned.name, "1.1.0")).toBeUndefined();
      const gone = yield* sagemaker
        .describeHub({ HubName: hub.hubName })
        .pipe(Effect.catchTag("ResourceNotFound", () => Effect.succeed(undefined)));
      expect(gone).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);
