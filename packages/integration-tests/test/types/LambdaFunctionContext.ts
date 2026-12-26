import * as AWS from "@alchemy.run/aws";
import { S3BucketEventSource } from "@alchemy.run/aws/Server/S3BucketEventSource";
import { SQSQueueEventSource } from "@alchemy.run/aws/Server/SQSQueueEventSource";
import type { FunctionContext } from "alchemy/Runtime/Function";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

class InitDependency extends Context.Service<InitDependency, {}>()(
  "FunctionContext.InitDependency",
) {}

class InvocationDependency extends Context.Service<InvocationDependency, {}>()(
  "FunctionContext.InvocationDependency",
) {}

class CustomInitDependency extends Context.Service<CustomInitDependency, {}>()(
  "FunctionContext.CustomInitDependency",
) {}

class CustomInvocationDependency extends Context.Service<CustomInvocationDependency, {}>()(
  "FunctionContext.CustomInvocationDependency",
) {}

type Requirements<T> = T extends Effect.Effect<unknown, unknown, infer R> ? R : never;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

declare const defaultContext: FunctionContext;

// @ts-expect-error listeners return an Effect or decline the event
defaultContext.listen(() => "invalid");
// @ts-expect-error deferred initialization still produces an Effect listener
defaultContext.listen(Effect.succeed(() => "invalid"));

const defaultDeferred = defaultContext.listen(
  Effect.gen(function* () {
    yield* CustomInitDependency;
    return () =>
      Effect.gen(function* () {
        yield* CustomInvocationDependency;
      });
  }),
);

type _DefaultRequirements = Expect<
  Equal<Requirements<typeof defaultDeferred>, CustomInitDependency | CustomInvocationDependency>
>;

declare const context: FunctionContext<
  Scope.Scope | InitDependency,
  Scope.Scope | InvocationDependency
>;

const direct = context.listen(() =>
  Effect.gen(function* () {
    yield* Scope.Scope;
    yield* InvocationDependency;
    yield* CustomInvocationDependency;
  }),
);

type _DirectRequirements = Expect<Equal<Requirements<typeof direct>, CustomInvocationDependency>>;

const served = context.serve(
  Effect.gen(function* () {
    yield* Scope.Scope;
    yield* InvocationDependency;
    yield* CustomInvocationDependency;
    return HttpServerResponse.text("ok");
  }),
);

type _ServeRequirements = Expect<Equal<Requirements<typeof served>, CustomInvocationDependency>>;

const deferred = context.listen(
  Effect.gen(function* () {
    yield* Scope.Scope;
    yield* InitDependency;
    yield* CustomInitDependency;
    return () =>
      Effect.gen(function* () {
        yield* Scope.Scope;
        yield* InvocationDependency;
        yield* CustomInvocationDependency;
      });
  }),
);

type _DeferredRequirements = Expect<
  Equal<Requirements<typeof deferred>, CustomInitDependency | CustomInvocationDependency>
>;

declare const lambdaContext: FunctionContext<
  AWS.Lambda.FunctionInitServices,
  AWS.Lambda.FunctionInvocationServices
>;

const lambdaDeferred = lambdaContext.listen(
  Effect.gen(function* () {
    yield* Scope.Scope;
    return () =>
      Effect.gen(function* () {
        yield* Scope.Scope;
        yield* AWS.Lambda.HandlerContext;
        yield* CustomInvocationDependency;
      });
  }),
);

type _LambdaRequirements = Expect<
  Equal<Requirements<typeof lambdaDeferred>, CustomInvocationDependency>
>;

const yieldedLambdaFunction = Effect.gen(function* () {
  const context = yield* AWS.Lambda.Function;
  yield* context.listen(
    Effect.gen(function* () {
      yield* Layer.build(Layer.empty);
      yield* Scope.Scope;
      return () =>
        Effect.gen(function* () {
          yield* Scope.Scope;
          yield* AWS.Lambda.HandlerContext;
          yield* CustomInvocationDependency;
        });
    }),
  );
});

type YieldedLambdaRequirements = Requirements<typeof yieldedLambdaFunction>;
type _YieldedLambdaRequirements = Expect<
  Equal<YieldedLambdaRequirements, AWS.Lambda.Function | CustomInvocationDependency>
>;

// Services provided around `host.listen` satisfy the deferred initializer and
// the handler; `Scope` and `HandlerContext` are Lambda's to supply.
class DeferredListenerFunction extends AWS.Lambda.Function<DeferredListenerFunction>()(
  "DeferredListenerFunctionTypeFixture",
  { main: import.meta.url },
  Effect.gen(function* () {
    const context = yield* AWS.Lambda.Function;
    yield* context
      .listen(
        Effect.gen(function* () {
          yield* Scope.Scope;
          yield* CustomInitDependency;
          return () =>
            Effect.gen(function* () {
              yield* Scope.Scope;
              yield* AWS.Lambda.HandlerContext;
              yield* CustomInvocationDependency;
            });
        }),
      )
      .pipe(
        Effect.provideService(CustomInitDependency, {}),
        Effect.provideService(CustomInvocationDependency, {}),
      );
  }),
) {}

type _DeferredListenerFunctionRequirements = Expect<
  Equal<Requirements<typeof DeferredListenerFunction>, AWS.Providers>
>;

class UnprovidedListenerFunction extends AWS.Lambda.Function<UnprovidedListenerFunction>()(
  "UnprovidedListenerFunctionTypeFixture",
  { main: import.meta.url },
  // @ts-expect-error — an application service nobody provides is still a compile error
  Effect.gen(function* () {
    const context = yield* AWS.Lambda.Function;
    yield* context.listen(
      Effect.gen(function* () {
        yield* CustomInitDependency;
        return () => Effect.void;
      }),
    );
  }),
) {}

class PropsDependency extends Context.Service<PropsDependency, {}>()(
  "FunctionContext.PropsDependency",
) {}

const props = Effect.gen(function* () {
  yield* PropsDependency;
  return { main: import.meta.url };
});

const implementation = Effect.gen(function* () {
  const host = yield* AWS.Lambda.Function;
  yield* host
    .listen(
      Effect.gen(function* () {
        yield* Scope.Scope;
        yield* CustomInitDependency;
        return () => Effect.asVoid(CustomInvocationDependency);
      }),
    )
    .pipe(
      Effect.provideService(CustomInitDependency, {}),
      Effect.provideService(CustomInvocationDependency, {}),
    );
});

const plain = AWS.Lambda.Function("PlainListener", props, implementation);
type _PlainRequirements = Expect<
  Equal<Requirements<typeof plain>, AWS.Providers | PropsDependency>
>;

class Inline extends AWS.Lambda.Function<Inline>()("InlineListener", props, implementation) {}
type _InlineRequirements = Expect<
  Equal<Requirements<typeof Inline>, AWS.Providers | PropsDependency>
>;

class Split extends AWS.Lambda.Function<Split>()("SplitListener") {}
const split = Split.make(props, implementation);
type LayerRequirements<T extends Layer.Any> = Layer.Services<T>;
type _SplitRequirements = Expect<
  Equal<LayerRequirements<typeof split>, AWS.Providers | PropsDependency>
>;

class Shaped extends AWS.Lambda.Function<Shaped, { label: string }>()("ShapedListener") {}
const shaped = Shaped.make(props, Effect.as(implementation, { label: "listener" }));
type _ShapedRequirements = Expect<
  Equal<LayerRequirements<typeof shaped>, AWS.Providers | PropsDependency>
>;

const wrongPhase = context.listen(
  Effect.gen(function* () {
    yield* InvocationDependency;
    return () => Effect.asVoid(InitDependency);
  }),
);
type _WrongPhaseRequirements = Expect<
  Equal<Requirements<typeof wrongPhase>, InvocationDependency | InitDependency>
>;

const initHandlerContext = lambdaContext.listen(
  Effect.gen(function* () {
    yield* AWS.Lambda.HandlerContext;
    return () => Effect.void;
  }),
);
type _InitHandlerContextRequirements = Expect<
  Equal<Requirements<typeof initHandlerContext>, AWS.Lambda.HandlerContext>
>;

// Every event source passes its handler's requirements on, minus what the host
// supplies per event, so an unprovided service fails to compile where it is used.
const handler = () =>
  Effect.gen(function* () {
    yield* RuntimeContext;
    yield* Scope.Scope;
    yield* AWS.Lambda.HandlerContext;
    yield* CustomInvocationDependency;
  });

declare const queue: AWS.SQS.Queue;
declare const topic: AWS.SNS.Topic;
declare const table: AWS.DynamoDB.Table;
declare const stream: AWS.Kinesis.Stream;
declare const bucket: AWS.S3.Bucket;
declare const bus: AWS.EventBridge.EventBus;
declare const logGroup: AWS.Logs.LogGroup;
declare const secret: AWS.SecretsManager.Secret;
declare const kafka: AWS.Kafka.ServerlessCluster;
declare const broker: AWS.MQ.Broker;
declare const docdb: AWS.DocDB.DBCluster;
declare const restApi: AWS.ApiGateway.RestApi;
declare const api: AWS.ApiGatewayV2.Api;
declare const userPool: AWS.Cognito.UserPool;
declare const application: AWS.AppConfig.Application;
declare const room: AWS.IVSChat.Room;
declare const destination: AWS.IoTWireless.Destination;
declare const botAlias: AWS.LexV2.BotAlias;

const sources = {
  sqs: AWS.SQS.consumeQueueMessages(queue, handler),
  sqsProps: AWS.SQS.consumeQueueMessages(queue, { batchSize: 1 }, handler),
  sns: AWS.SNS.consumeTopicNotifications(topic, handler),
  dynamodb: AWS.DynamoDB.consumeTableChanges(table, {}, handler),
  kinesis: AWS.Kinesis.consumeStreamRecords(stream, {}, handler),
  s3: AWS.S3.consumeBucketEvents(bucket, handler),
  schedule: AWS.Scheduler.consumeSchedule(AWS.Scheduler.every("5 minutes"), handler),
  bus: AWS.EventBridge.consumeBusEvents(bus, { source: ["app"] }, handler),
  busNamed: AWS.EventBridge.consumeBusEvents("Id", { source: ["app"] }, {}, handler),
  // built on `consumeBusEvents`, like the other AWS service events
  ecs: AWS.ECS.consumeClusterEvents({}, handler),
  logs: AWS.Logs.consumeLogEvents(logGroup, handler),
  iot: AWS.IoT.consumeTopicMessages("topic", handler),
  secret: AWS.SecretsManager.onSecretRotation(secret, handler),
  kafka: AWS.Kafka.consumeKafkaTopic(kafka, { topics: ["t"] }, handler),
  mq: AWS.MQ.consumeBrokerMessages(broker, {} as AWS.MQ.BrokerEventSourceProps, handler),
  docdb: AWS.DocDB.consumeClusterChanges(docdb, {} as AWS.DocDB.ClusterEventSourceProps, handler),
  rest: AWS.ApiGateway.onRestApiRoute(restApi, {}, handler),
  webSocket: AWS.ApiGatewayV2.onWebSocketRoute(
    api,
    {} as AWS.ApiGatewayV2.WebSocketRouteProps,
    handler,
  ),
  cognito: AWS.Cognito.onPreSignUp(userPool, handler),
  appConfig: AWS.AppConfig.consumeDeploymentEvents(application, handler),
  ivsChat: AWS.IVSChat.onReviewMessage(room, handler),
  iotWireless: AWS.IoTWireless.consumeUplinks(destination, handler),
};

type SourceRequirements = {
  [K in keyof typeof sources]: Extract<
    Requirements<(typeof sources)[K]>,
    CustomInvocationDependency | RuntimeContext | Scope.Scope | AWS.Lambda.HandlerContext
  >;
};
type _SourceRequirements = Expect<
  Equal<SourceRequirements, { [K in keyof typeof sources]: CustomInvocationDependency }>
>;

const lexCodeHook = AWS.LexV2.onCodeHook(botAlias, {} as AWS.LexV2.CodeHookProps, () =>
  Effect.gen(function* () {
    yield* CustomInvocationDependency;
    return {} as AWS.LexV2.CodeHookResponse;
  }),
);
type _LexRequirements = Expect<
  Equal<
    Requirements<typeof lexCodeHook>,
    AWS.LexV2.CodeHookEventSource | CustomInvocationDependency
  >
>;

// The bucket's event source Layer is a requirement too, and reading
// `HandlerContext` requires a Lambda Function as the host.
type _BucketRequirements = Expect<
  Equal<
    Requirements<typeof sources.s3>,
    AWS.S3.BucketEventSource | AWS.Lambda.Function | CustomInvocationDependency
  >
>;

class UnprovidedQueueConsumer extends AWS.Lambda.Function<UnprovidedQueueConsumer>()(
  "UnprovidedQueueConsumerTypeFixture",
  { main: import.meta.url },
  // @ts-expect-error — the queue handler's service is never provided
  Effect.gen(function* () {
    yield* AWS.SQS.consumeQueueMessages(yield* AWS.SQS.Queue("Jobs"), handler);
  }).pipe(Effect.provide(AWS.Lambda.QueueEventSource)),
) {}

class ProvidedQueueConsumer extends AWS.Lambda.Function<ProvidedQueueConsumer>()(
  "ProvidedQueueConsumerTypeFixture",
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* AWS.SQS.consumeQueueMessages(yield* AWS.SQS.Queue("Jobs"), handler);
  }).pipe(
    Effect.provide(AWS.Lambda.QueueEventSource),
    Effect.provideService(CustomInvocationDependency, {}),
  ),
) {}

// SQS and S3 event sources also run on ECS, where there is no `HandlerContext`.
const consumeOnServer = <Req>(process: () => Effect.Effect<void, never, Req>) =>
  Effect.gen(function* () {
    yield* AWS.SQS.consumeQueueMessages(yield* AWS.SQS.Queue("Jobs"), process);
    yield* AWS.S3.consumeBucketEvents(yield* AWS.S3.Bucket("Uploads"), process);
    return { run: Effect.never };
  });
const serverSources = Layer.mergeAll(S3BucketEventSource, SQSQueueEventSource).pipe(
  Layer.provide(Layer.mergeAll(AWS.SQS.ReceiveMessageHttp, AWS.SQS.DeleteMessageBatchHttp)),
);

class ServerConsumer extends AWS.ECS.Task<ServerConsumer>()(
  "ServerConsumerTypeFixture",
  { main: import.meta.url },
  consumeOnServer(() => Effect.asVoid(Scope.Scope)).pipe(Effect.provide(serverSources)),
) {}

class ServerHandlerContext extends AWS.ECS.Task<ServerHandlerContext>()(
  "ServerHandlerContextTypeFixture",
  { main: import.meta.url },
  // @ts-expect-error — a Task has no Lambda invocation to read
  consumeOnServer(() => Effect.asVoid(AWS.Lambda.HandlerContext)).pipe(
    Effect.provide(serverSources),
  ),
) {}
