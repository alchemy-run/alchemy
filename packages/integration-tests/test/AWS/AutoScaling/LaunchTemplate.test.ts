import * as AWS from "@alchemy.run/aws";
import { LaunchTemplate } from "@alchemy.run/aws/AutoScaling";
import { amazonLinux2023 } from "@alchemy.run/aws/EC2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import { expectSourceChangeUpdates } from "../../Utils/SourceChange.ts";

const { test } = Test.make({ providers: AWS.providers() });

const toTagRecord = (tags: ReadonlyArray<ec2.Tag> | undefined): Record<string, string> =>
  Object.fromEntries((tags ?? []).map((tag) => [tag.Key ?? "", tag.Value ?? ""]));

// `list()` enumerates every launch template in the account/region via the
// paginated `ec2.describeLaunchTemplates` op. Deploy a real launch template,
// resolve the provider from context via the typed `findProvider`, call
// `list()`, and assert the deployed template appears in the exhaustively
// paginated result. (The greenfield read path depends on the distilled `ec2`
// patch that types `InvalidLaunchTemplateName.NotFoundException` on
// `describeLaunchTemplates` — landed in patches/ec2.json.)
test.provider(
  "list enumerates the deployed launch template",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Launch templates do not validate the AMI at creation time; fall back to a
      // syntactically valid id if the lookup returns nothing.
      const imageId = amazonLinux2023();

      const template = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* LaunchTemplate("ListLaunchTemplate", {
            launchTemplateName: "alchemy-test-lt-list",
            imageId,
            instanceType: "t3.micro",
          });
        }),
      );

      const provider = yield* Provider.findProvider(LaunchTemplate);
      const all = yield* provider.list();

      expect(all.some((t) => t.launchTemplateId === template.launchTemplateId)).toBe(true);

      yield* stack.destroy();

      // Out-of-band proof the template is gone: describing the deleted name
      // raises the typed `InvalidLaunchTemplateName.NotFoundException`.
      const remaining = yield* ec2
        .describeLaunchTemplates({ LaunchTemplateNames: ["alchemy-test-lt-list"] } as any)
        .pipe(
          Effect.map((r) => (r.LaunchTemplates ?? []).length),
          Effect.catchTag("InvalidLaunchTemplateName.NotFoundException", () => Effect.succeed(0)),
        );
      expect(remaining).toBe(0);
    }),
  { tags: ["provider:aws", "provider:aws:autoscaling", "provider:aws:ec2", "live"] },
);

// Read the instance tags of the default version, keeping the raw count so
// duplicate tag entries are detected regardless of order.
const observeInstanceTags = (launchTemplateId: string) =>
  ec2
    .describeLaunchTemplateVersions({
      LaunchTemplateId: launchTemplateId,
      Versions: ["$Default"],
    })
    .pipe(
      Effect.map((response) => {
        const tags = (
          response.LaunchTemplateVersions?.[0]?.LaunchTemplateData?.TagSpecifications ?? []
        )
          .filter((spec) => spec.ResourceType === "instance")
          .flatMap((spec) => spec.Tags ?? []);
        return { tagsRecord: toTagRecord(tags), count: tags.length };
      }),
    );

// Metadata options land in the template data; a change publishes a new
// default version carrying the new options.
test.provider(
  "metadataOptions land in the default template version",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const imageId = amazonLinux2023();

      const program = (httpPutResponseHopLimit: number) =>
        Effect.gen(function* () {
          return yield* LaunchTemplate("MetadataLaunchTemplate", {
            imageId,
            instanceType: "t3.micro",
            metadataOptions: { httpTokens: "required", httpPutResponseHopLimit },
          });
        });

      const observeMetadata = (launchTemplateId: string) =>
        ec2
          .describeLaunchTemplateVersions({
            LaunchTemplateId: launchTemplateId,
            Versions: ["$Default"],
          })
          .pipe(
            Effect.map((r) => r.LaunchTemplateVersions?.[0]?.LaunchTemplateData?.MetadataOptions),
          );

      const first = yield* stack.deploy(program(1));
      const expectedInstanceTags = {
        tagsRecord: {
          "alchemy::stack": stack.name,
          "alchemy::stage": stack.stage,
          "alchemy::id": "MetadataLaunchTemplate",
        },
        count: 3,
      };
      expect(first.defaultVersionNumber).toBe(1);
      expect(yield* observeInstanceTags(first.launchTemplateId)).toEqual(expectedInstanceTags);
      expect(yield* observeMetadata(first.launchTemplateId)).toMatchObject({
        HttpTokens: "required",
        HttpPutResponseHopLimit: 1,
      });

      const second = yield* stack.deploy(program(2));
      expect(second.launchTemplateId).toBe(first.launchTemplateId);
      expect(second.defaultVersionNumber).toBeGreaterThan(first.defaultVersionNumber);
      expect(second.defaultVersionNumber).toBe(2);
      expect(yield* observeInstanceTags(second.launchTemplateId)).toEqual(expectedInstanceTags);
      expect(yield* observeMetadata(second.launchTemplateId)).toMatchObject({
        HttpTokens: "required",
        HttpPutResponseHopLimit: 2,
      });

      yield* stack.destroy();

      const remaining = yield* ec2
        .describeLaunchTemplates({ LaunchTemplateIds: [second.launchTemplateId] })
        .pipe(
          Effect.map((r) => (r.LaunchTemplates ?? []).length),
          Effect.catchTag("InvalidLaunchTemplateId.NotFound", () => Effect.succeed(0)),
        );
      expect(remaining).toBe(0);
    }),
  { tags: ["provider:aws", "provider:aws:autoscaling", "provider:aws:ec2", "live"] },
);

test.provider(
  "a hosted program's launch template updates when an imported module changes",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const { created, updated } = yield* expectSourceChangeUpdates(stack, {
        fixture: new URL("./fixtures/source-change", import.meta.url),
        resource: "SourceChangeTemplate",
      });
      expect(updated.launchTemplateId).toBe(created.launchTemplateId);
      expect(updated.code?.hash).not.toBe(created.code?.hash);
      yield* stack.destroy();
    }).pipe(Effect.asVoid),
  {
    tags: ["provider:aws", "provider:aws:autoscaling", "provider:aws:ec2", "live"],
    timeout: 600_000,
  },
);

// https://github.com/alchemy-run/alchemy/issues/4800
test.provider(
  "new template versions preserve instance tags",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const imageId = amazonLinux2023();
      const program = (httpPutResponseHopLimit: number) =>
        Effect.gen(function* () {
          const tagged = yield* LaunchTemplate("InstanceTagsLaunchTemplate", {
            imageId,
            instanceType: "t3.micro",
            metadataOptions: { httpTokens: "required", httpPutResponseHopLimit },
            tags: { team: "web" },
          });
          const empty = yield* LaunchTemplate("EmptyInstanceTagsLaunchTemplate", {
            imageId,
            instanceType: "t3.micro",
            metadataOptions: { httpTokens: "required", httpPutResponseHopLimit },
            tags: {},
          });
          return { tagged, empty };
        });

      const expected = {
        tagged: {
          "alchemy::stack": stack.name,
          "alchemy::stage": stack.stage,
          "alchemy::id": "InstanceTagsLaunchTemplate",
          team: "web",
        },
        empty: {
          "alchemy::stack": stack.name,
          "alchemy::stage": stack.stage,
          "alchemy::id": "EmptyInstanceTagsLaunchTemplate",
        },
      };

      const first = yield* stack.deploy(program(1));
      const verify = Effect.fn(function* (result: typeof first, version: number) {
        for (const key of ["tagged", "empty"] as const) {
          const template = result[key];
          const expectedTags: Record<string, string> = expected[key];
          expect(template.launchTemplateId).toBe(first[key].launchTemplateId);
          expect(template.defaultVersionNumber).toBe(version);

          const live = (yield* ec2.describeLaunchTemplates({
            LaunchTemplateIds: [template.launchTemplateId],
          })).LaunchTemplates?.[0];
          expect(live?.DefaultVersionNumber).toBe(version);
          expect(toTagRecord(live?.Tags)).toEqual(expectedTags);
          expect(live?.Tags?.length).toBe(Object.keys(expectedTags).length);

          const defaultVersion = (yield* ec2.describeLaunchTemplateVersions({
            LaunchTemplateId: template.launchTemplateId,
            Versions: ["$Default"],
          })).LaunchTemplateVersions?.[0];
          expect(defaultVersion?.VersionNumber).toBe(version);
          expect(defaultVersion?.LaunchTemplateData?.MetadataOptions).toMatchObject({
            HttpTokens: "required",
            HttpPutResponseHopLimit: version,
          });

          expect(yield* observeInstanceTags(template.launchTemplateId)).toEqual({
            tagsRecord: expectedTags,
            count: Object.keys(expectedTags).length,
          });
        }
      });

      yield* verify(first, 1);
      const second = yield* stack.deploy(program(2));
      yield* verify(second, 2);

      yield* stack.destroy();
      for (const template of [second.tagged, second.empty]) {
        const remaining = yield* ec2
          .describeLaunchTemplates({ LaunchTemplateIds: [template.launchTemplateId] })
          .pipe(
            Effect.map((response) => (response.LaunchTemplates ?? []).length),
            Effect.catchTag("InvalidLaunchTemplateId.NotFound", () => Effect.succeed(0)),
          );
        expect(remaining).toBe(0);
      }
    }).pipe(Effect.ensuring(Effect.orDie(stack.destroy()))),
  {
    tags: ["provider:aws", "provider:aws:autoscaling", "provider:aws:ec2", "live"],
    timeout: 120_000,
  },
);
