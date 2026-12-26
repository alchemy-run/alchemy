import * as AWS from "@alchemy.run/aws";
import { LaunchTemplate } from "@alchemy.run/aws/AutoScaling";
import { amazonLinux2023 } from "@alchemy.run/aws/EC2";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Provider from "alchemy/Provider";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { expectSourceChangeUpdates } from "../../Utils/SourceChange.ts";

const { test } = Test.make({ providers: AWS.providers() });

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
      expect(yield* observeMetadata(first.launchTemplateId)).toMatchObject({
        HttpTokens: "required",
        HttpPutResponseHopLimit: 1,
      });

      const second = yield* stack.deploy(program(2));
      expect(second.launchTemplateId).toBe(first.launchTemplateId);
      expect(second.defaultVersionNumber).toBeGreaterThan(first.defaultVersionNumber);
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

const templateTags = (tags: ec2.Tag[] | undefined): Record<string, string> =>
  Object.fromEntries((tags ?? []).map((tag) => [tag.Key ?? "", tag.Value ?? ""]));

const isTemplateNotFound = (error: { readonly _tag: string }) =>
  [
    "InvalidLaunchTemplateName.NotFoundException",
    "InvalidLaunchTemplateId.NotFoundException",
    "InvalidLaunchTemplateId.NotFound",
    "InvalidLaunchTemplateNameNotFoundException",
    "InvalidLaunchTemplateIdNotFound",
  ].includes(error._tag);

const assertTemplateGone = (launchTemplateId: string) =>
  ec2.describeLaunchTemplates({ LaunchTemplateIds: [launchTemplateId] }).pipe(
    Effect.map((response) => (response.LaunchTemplates ?? []).length),
    Effect.catchIf(isTemplateNotFound, () => Effect.succeed(0)),
    Effect.map((count) => expect(count).toBe(0)),
  );

// https://github.com/alchemy-run/alchemy/issues/4799
test.provider(
  "adds, updates, and removes tags on an owned launch template",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const imageId = amazonLinux2023();
      const internalTags = {
        "alchemy::stack": stack.name,
        "alchemy::stage": stack.stage,
        "alchemy::id": "TaggedLaunchTemplate",
      };
      const initialUserData = "#!/bin/bash\necho initial";
      const updatedUserData = "#!/bin/bash\necho updated";

      const program = (tags: Record<string, string> | undefined, userData = initialUserData) =>
        Effect.gen(function* () {
          return yield* LaunchTemplate("TaggedLaunchTemplate", {
            imageId,
            instanceType: "t3.micro",
            metadataOptions: { httpTokens: "required", httpPutResponseHopLimit: 2 },
            userData,
            tags,
          });
        });

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          return yield* LaunchTemplate("TaggedLaunchTemplate", {
            imageId,
            instanceType: "t3.micro",
            metadataOptions: { httpTokens: "required", httpPutResponseHopLimit: 2 },
            userData: initialUserData,
          });
        }),
      );

      const verify = Effect.fn(function* (
        result: typeof first,
        tags: Record<string, string>,
        userData = initialUserData,
      ) {
        expect(result.launchTemplateId).toBe(first.launchTemplateId);
        expect(result.launchTemplateArn).toBe(first.launchTemplateArn);
        expect(result.launchTemplateName).toBe(first.launchTemplateName);

        const live = (yield* ec2.describeLaunchTemplates({
          LaunchTemplateIds: [first.launchTemplateId],
        })).LaunchTemplates?.[0];
        const expectedTags = { ...internalTags, ...tags };
        expect(live?.LaunchTemplateId).toBe(first.launchTemplateId);
        expect(live?.LaunchTemplateName).toBe(first.launchTemplateName);
        expect(live?.DefaultVersionNumber).toBe(result.defaultVersionNumber);
        expect(templateTags(live?.Tags)).toEqual(expectedTags);
        expect(result.tags).toEqual(expectedTags);

        const version = (yield* ec2.describeLaunchTemplateVersions({
          LaunchTemplateId: first.launchTemplateId,
          Versions: ["$Default"],
        })).LaunchTemplateVersions?.[0];
        expect(version?.VersionNumber).toBe(result.defaultVersionNumber);
        expect(version?.LaunchTemplateData).toMatchObject({
          InstanceType: "t3.micro",
          MetadataOptions: { HttpTokens: "required", HttpPutResponseHopLimit: 2 },
        });
        const data = version?.LaunchTemplateData?.UserData;
        expect(data).toBeDefined();
        if (data !== undefined) {
          expect(Buffer.from(Redacted.value(data), "base64").toString("utf8")).toBe(userData);
        }
      });

      expect(first.defaultVersionNumber).toBe(1);
      expect(first.launchTemplateArn).toContain(`launch-template/${first.launchTemplateId}`);
      yield* verify(first, {});

      let previous = first;
      const update = Effect.fn(function* (
        tags: Record<string, string> | undefined,
        userData = initialUserData,
      ) {
        const result = yield* stack.deploy(program(tags, userData));
        expect(result.defaultVersionNumber).toBeGreaterThan(previous.defaultVersionNumber);
        yield* verify(result, tags ?? {}, userData);
        previous = result;
        return result;
      });

      yield* update({ team: "web" });
      yield* update({ team: "web", env: "prod" });
      yield* update({ team: "platform", env: "prod" }, updatedUserData);
      yield* update({ team: "platform" }, updatedUserData);
      const cleared = yield* update(undefined, updatedUserData);

      const unchanged = yield* stack.deploy(program(undefined, updatedUserData));
      expect(unchanged.defaultVersionNumber).toBe(cleared.defaultVersionNumber);
      yield* verify(unchanged, {}, updatedUserData);

      yield* stack.destroy();
      yield* assertTemplateGone(first.launchTemplateId);
    }).pipe(Effect.ensuring(Effect.orDie(stack.destroy()))),
  {
    tags: ["provider:aws", "provider:aws:autoscaling", "provider:aws:ec2", "live"],
    timeout: 120_000,
  },
);

test.provider(
  "refuses to take over a launch template owned by another tool or stack",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const launchTemplateName = `alchemy-test-lt-foreign-${stack.stage}`;
      const foreignTags = { "managed-by": "another-tool" };

      yield* Effect.acquireUseRelease(
        ec2.createLaunchTemplate({
          LaunchTemplateName: launchTemplateName,
          LaunchTemplateData: { InstanceType: "t3.micro" },
          TagSpecifications: [
            {
              ResourceType: "launch-template",
              Tags: Object.entries(foreignTags).map(([Key, Value]) => ({ Key, Value })),
            },
          ],
        }),
        (created) =>
          Effect.gen(function* () {
            const foreign = created.LaunchTemplate!;
            const launchTemplateId = foreign.LaunchTemplateId!;
            expect(launchTemplateId).toBeDefined();

            const program = Effect.gen(function* () {
              return yield* LaunchTemplate("ForeignLaunchTemplate", {
                launchTemplateName,
                imageId: amazonLinux2023(),
                instanceType: "t3.small",
                tags: { team: "web" },
              });
            });

            const expectConflict = Effect.fn(function* (expectedTags: Record<string, string>) {
              const error = yield* stack.deploy(program).pipe(Effect.flip);
              expect(error._tag).toBe("LaunchTemplateConflict");

              const live = (yield* ec2.describeLaunchTemplates({
                LaunchTemplateNames: [launchTemplateName],
              })).LaunchTemplates?.[0];
              expect(live?.LaunchTemplateId).toBe(launchTemplateId);
              expect(live?.DefaultVersionNumber).toBe(1);
              expect(live?.LatestVersionNumber).toBe(1);
              expect(templateTags(live?.Tags)).toEqual(expectedTags);

              const versions = (yield* ec2.describeLaunchTemplateVersions({
                LaunchTemplateId: launchTemplateId,
              })).LaunchTemplateVersions;
              expect(versions?.length).toBe(1);
              expect(versions?.[0]?.LaunchTemplateData?.InstanceType).toBe("t3.micro");
            });

            yield* expectConflict(foreignTags);

            const otherOwnerTags = {
              ...foreignTags,
              "alchemy::stack": `${stack.name}-other`,
              "alchemy::stage": `${stack.stage}-other`,
              "alchemy::id": "ForeignLaunchTemplate",
            };
            yield* ec2.createTags({
              Resources: [launchTemplateId],
              Tags: Object.entries(otherOwnerTags).map(([Key, Value]) => ({ Key, Value })),
            });
            yield* expectConflict(otherOwnerTags);
          }),
        (created) =>
          // Remove the test-owned fixture directly, then clear the stack state.
          ec2
            .deleteLaunchTemplate(
              created.LaunchTemplate?.LaunchTemplateId
                ? { LaunchTemplateId: created.LaunchTemplate.LaunchTemplateId }
                : { LaunchTemplateName: launchTemplateName },
            )
            .pipe(
              Effect.catchIf(isTemplateNotFound, () => Effect.void),
              Effect.asVoid,
              Effect.ensuring(Effect.orDie(stack.destroy())),
              Effect.orDie,
            ),
      );

      const remaining = yield* ec2
        .describeLaunchTemplates({ LaunchTemplateNames: [launchTemplateName] })
        .pipe(
          Effect.map((response) => (response.LaunchTemplates ?? []).length),
          Effect.catchIf(isTemplateNotFound, () => Effect.succeed(0)),
        );
      expect(remaining).toBe(0);
    }),
  {
    tags: ["provider:aws", "provider:aws:autoscaling", "provider:aws:ec2", "live"],
    timeout: 120_000,
  },
);
