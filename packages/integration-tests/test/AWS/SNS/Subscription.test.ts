import * as AWS from "@alchemy.run/aws";
import { Subscription } from "@alchemy.run/aws/SNS";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as SNS from "@distilled.cloud/aws/sns";
import * as Provider from "alchemy/Provider";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import {
  SubscriptionTargetFunction,
  SubscriptionTargetFunctionLive,
} from "./subscription-handler.ts";

const { test } = Test.make({ providers: AWS.providers() });

test.provider(
  "create and delete lambda subscription",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const topic = yield* AWS.SNS.Topic("LambdaSubscriptionTopic");
          const target = yield* SubscriptionTargetFunction;
          const subscription = yield* Subscription("LambdaSubscription", {
            topicArn: topic.topicArn,
            protocol: "lambda",
            endpoint: target.functionArn,
            returnSubscriptionArn: true,
          });

          return {
            topic,
            subscription,
          };
        }).pipe(Effect.provide(SubscriptionTargetFunctionLive)),
      );

      expect(deployed.subscription.subscriptionArn).toBeDefined();

      const attributes = yield* SNS.getSubscriptionAttributes({
        SubscriptionArn: deployed.subscription.subscriptionArn,
      }).pipe(
        Effect.tapError((err) => Effect.logError(deployed.subscription.subscriptionArn, err)),
        Effect.retry({
          while: (error) => error._tag === "NotFoundException",
          schedule: Schedule.fixed(300),
          times: 10,
        }),
      );
      expect(attributes.Attributes?.Protocol).toBe("lambda");
      expect(attributes.Attributes?.TopicArn).toBe(deployed.topic.topicArn);

      yield* stack.destroy();
      yield* assertSubscriptionDeleted(deployed.subscription.subscriptionArn);
    }),
  // ~60s in isolation (Lambda bundling + role propagation + SNS eventual
  // consistency); budget headroom for full-suite contention.
  {
    tags: ["provider:aws", "provider:aws:lambda", "provider:aws:sns", "live"],
    timeout: 180_000,
  },
);

// Canonical `list()` test (AWS account/region-scoped collection): deploy a
// topic + queue + SQS subscription, resolve the provider from context via the
// typed `findProvider`, call `list()`, and assert the deployed subscription
// appears in the exhaustively-paginated result.
test.provider(
  "list enumerates the deployed subscription",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployed = yield* stack.deploy(
        Effect.gen(function* () {
          const topic = yield* AWS.SNS.Topic("ListTopic");
          const queue = yield* AWS.SQS.Queue("ListQueue");
          const subscription = yield* Subscription("ListSubscription", {
            topicArn: topic.topicArn,
            protocol: "sqs",
            endpoint: queue.queueArn,
            returnSubscriptionArn: true,
          });
          return { subscription };
        }),
      );

      expect(deployed.subscription.subscriptionArn).toBeDefined();

      const provider = yield* Provider.findProvider(Subscription);
      const all = yield* provider.list();

      expect(all.some((s) => s.subscriptionArn === deployed.subscription.subscriptionArn)).toBe(
        true,
      );

      yield* stack.destroy();
      yield* assertSubscriptionDeleted(deployed.subscription.subscriptionArn);
    }),
  {
    tags: ["provider:aws", "provider:aws:sns", "provider:aws:sqs", "live"],
    timeout: 180_000,
  },
);

// A renamed topic or queue is replaced, so the subscription's `topicArn` or
// `endpoint` is unresolved at plan time. The subscription must be replaced
// with it rather than keep pointing at the old, deleted resource.
test.provider(
  "follows a replaced topic and queue",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const deployWith = (names: { topic: string; queue: string }) =>
        stack.deploy(
          Effect.gen(function* () {
            const topic = yield* AWS.SNS.Topic("FollowTopic", {
              topicName: `${stack.stage}-sns-follow-${names.topic}`,
            });
            const queue = yield* AWS.SQS.Queue("FollowQueue", {
              queueName: `${stack.stage}-sns-follow-${names.queue}`,
            });
            const subscription = yield* Subscription("FollowSubscription", {
              topicArn: topic.topicArn,
              protocol: "sqs",
              endpoint: queue.queueArn,
              returnSubscriptionArn: true,
            });
            return { topic, queue, subscription };
          }),
        );

      const expectSubscribed = Effect.fn(function* (deployed: {
        topic: { topicArn: string };
        queue: { queueArn: string };
        subscription: { subscriptionArn: string };
      }) {
        const attributes = yield* SNS.getSubscriptionAttributes({
          SubscriptionArn: deployed.subscription.subscriptionArn,
        });
        expect(attributes.Attributes?.TopicArn).toBe(deployed.topic.topicArn);
        expect(attributes.Attributes?.Endpoint).toBe(deployed.queue.queueArn);
      });

      const initial = yield* deployWith({ topic: "a", queue: "a" });
      yield* expectSubscribed(initial);

      const topicReplaced = yield* deployWith({ topic: "b", queue: "a" });
      expect(topicReplaced.topic.topicArn).not.toEqual(initial.topic.topicArn);
      yield* expectSubscribed(topicReplaced);
      yield* assertSubscriptionDeleted(initial.subscription.subscriptionArn);

      const queueReplaced = yield* deployWith({ topic: "b", queue: "b" });
      expect(queueReplaced.queue.queueArn).not.toEqual(topicReplaced.queue.queueArn);
      yield* expectSubscribed(queueReplaced);
      yield* assertSubscriptionDeleted(topicReplaced.subscription.subscriptionArn);

      yield* stack.destroy();
      yield* assertSubscriptionDeleted(queueReplaced.subscription.subscriptionArn);
    }),
  {
    tags: ["provider:aws", "provider:aws:sns", "provider:aws:sqs", "live"],
    timeout: 180_000,
  },
);

class SubscriptionStillExists extends Data.TaggedError("SubscriptionStillExists") {}

const assertSubscriptionDeleted = Effect.fn(function* (subscriptionArn: string) {
  yield* SNS.getSubscriptionAttributes({
    SubscriptionArn: subscriptionArn,
  }).pipe(
    Effect.flatMap(() => Effect.fail(new SubscriptionStillExists())),
    Effect.retry({
      while: (error) => error._tag === "SubscriptionStillExists",
      schedule: Schedule.exponential(100),
      times: 8,
    }),
    Effect.catchTag("NotFoundException", () => Effect.void),
    Effect.catchTag("InvalidParameterException", () => Effect.void),
  );
});
