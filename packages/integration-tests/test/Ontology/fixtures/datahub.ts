import * as Docker from "@alchemy.run/docker";
import * as Effect from "effect/Effect";

// DataHub's own quickstart, as its compose file declares it (v1.9.1): the
// metadata service, and the MySQL, OpenSearch and Kafka it keeps its data in.
const VERSION = "v1.9.1";

const kafka = {
  KAFKA_ADVERTISED_LISTENERS: "BROKER://broker:29092,EXTERNAL://localhost:9092",
  KAFKA_BROKER_ID: "1",
  KAFKA_CONFLUENT_SUPPORT_METRICS_ENABLE: "false",
  KAFKA_CONTROLLER_LISTENER_NAMES: "CONTROLLER",
  KAFKA_CONTROLLER_QUORUM_VOTERS: "1@broker:39092",
  KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: "0",
  KAFKA_HEAP_OPTS: "-Xms512m -Xmx512m",
  KAFKA_INTER_BROKER_LISTENER_NAME: "BROKER",
  KAFKA_LISTENERS: "BROKER://broker:29092,EXTERNAL://broker:9092,CONTROLLER://broker:39092",
  KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: "CONTROLLER:PLAINTEXT,BROKER:PLAINTEXT,EXTERNAL:PLAINTEXT",
  KAFKA_LOG4J_LOGGERS: "org.apache.kafka.image.loader.MetadataLoader=WARN",
  KAFKA_MAX_MESSAGE_BYTES: "5242880",
  KAFKA_MESSAGE_MAX_BYTES: "5242880",
  KAFKA_NODE_ID: "1",
  KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: "1",
  KAFKA_PROCESS_ROLES: "controller, broker",
};

const mysql = {
  MYSQL_DATABASE: "datahub",
  MYSQL_PASSWORD: "datahub",
  MYSQL_ROOT_HOST: "%",
  MYSQL_ROOT_PASSWORD: "datahub",
  MYSQL_USER: "datahub",
};

const search = {
  DISABLE_SECURITY_PLUGIN: "true",
  ES_JAVA_OPTS: "-Xms256m -Xmx512m -Dlog4j2.formatMsgNoLookups=true",
  OPENSEARCH_JAVA_OPTS: "-Xms768m -Xmx1024m -Dlog4j2.formatMsgNoLookups=true",
  "discovery.type": "single-node",
};

const update = {
  BACKFILL_BROWSE_PATHS_V2: "true",
  CREATE_USER: "false",
  CREATE_USER_PASSWORD: "datahub",
  CREATE_USER_USERNAME: "datahub",
  DATAHUB_BASE_PATH: "/",
  DATAHUB_GMS_BASE_PATH: "/",
  DATAHUB_GMS_HOST: "datahub-gms",
  DATAHUB_GMS_PORT: "8080",
  DATAHUB_PRECREATE_TOPICS: "true",
  DATAHUB_SQL_SETUP_ENABLED: "true",
  DATAHUB_SYSTEM_CLIENT_SECRET: "JohnSnowKnowsNothing",
  DATAHUB_TOKEN_SERVICE_SALT: "ontologysalt",
  DATAHUB_TOKEN_SERVICE_SIGNING_KEY: "ontologysigningkey",
  EBEAN_DATASOURCE_DRIVER: "com.mysql.jdbc.Driver",
  EBEAN_DATASOURCE_HOST: "mysql:3306",
  EBEAN_DATASOURCE_PASSWORD: "datahub",
  EBEAN_DATASOURCE_URL:
    "jdbc:mysql://mysql:3306/datahub?verifyServerCertificate=false&useSSL=true&useUnicode=yes&characterEncoding=UTF-8&rewriteBatchedStatements=true&enabledTLSProtocols=TLSv1.2",
  EBEAN_DATASOURCE_USERNAME: "root",
  ELASTICSEARCH_BUILD_INDICES_CLONE_INDICES: "false",
  ELASTICSEARCH_HOST: "search",
  ELASTICSEARCH_IMPLEMENTATION: "opensearch",
  ELASTICSEARCH_INDEX_BUILDER_MAPPINGS_REINDEX: "true",
  ELASTICSEARCH_INDEX_BUILDER_REFRESH_INTERVAL_SECONDS: "3",
  ELASTICSEARCH_INDEX_BUILDER_SETTINGS_REINDEX: "true",
  ELASTICSEARCH_INDEX_DOC_IDS_SCHEMA_FIELD_HASH_ID_ENABLED: "true",
  ELASTICSEARCH_INDEX_REFRESH_INTERVAL_TIMESERIES_SECONDS: "3",
  ELASTICSEARCH_INDEX_REFRESH_INTERVAL_USAGE_SECONDS: "3",
  ELASTICSEARCH_PORT: "9200",
  ELASTICSEARCH_PROTOCOL: "http",
  ELASTICSEARCH_USE_SSL: "false",
  ENTITY_REGISTRY_CONFIG_PATH: "/datahub/datahub-gms/resources/entity-registry.yml",
  ENTITY_VERSIONING_ENABLED: "true",
  GRAPH_SERVICE_IMPL: "elasticsearch",
  KAFKA_BOOTSTRAP_SERVER: "broker:29092",
  KAFKA_SCHEMAREGISTRY_URL: "http://datahub-gms:8080/schema-registry/api/",
  LOG_AGGREGATOR_ENDPOINT: "",
  NEO4J_HOST: "http://neo4j:7474",
  NEO4J_PASSWORD: "datahub",
  NEO4J_URI: "bolt://neo4j",
  NEO4J_USERNAME: "neo4j",
  PARTITIONS: "3",
  REPROCESS_DEFAULT_BROWSE_PATHS_V2: "false",
  SCHEMA_REGISTRY_SYSTEM_UPDATE: "true",
  SCHEMA_REGISTRY_TYPE: "INTERNAL",
  SPRING_KAFKA_PROPERTIES_AUTO_REGISTER_SCHEMAS: "true",
  SPRING_KAFKA_PROPERTIES_USE_LATEST_VERSION: "true",
  USE_CONFLUENT_SCHEMA_REGISTRY: "false",
  VIEW_AUTHORIZATION_ENABLED: "false",
  ZDU_STAGE_10: "true",
  ZDU_STAGE_20: "true",
};

const gms = {
  ALTERNATE_MCP_VALIDATION: "true",
  CONFIG_ENTITY_REGISTRY_USE_OPTIMIZED_LOADING: "true",
  DATAHUB_BASE_PATH: "/",
  DATAHUB_GMS_BASE_PATH: "/",
  DATAHUB_OBJECT_STORAGE_URI: "file:///tmp/datahub-object-storage",
  DATAHUB_SERVER_TYPE: "quickstart",
  DATAHUB_SYSTEM_CLIENT_SECRET: "JohnSnowKnowsNothing",
  DATAHUB_TELEMETRY_ENABLED: "false",
  DATAHUB_TOKEN_SERVICE_SALT: "ontologysalt",
  DATAHUB_TOKEN_SERVICE_SIGNING_KEY: "ontologysigningkey",
  DEV_TOOLING_ENABLED: "false",
  EBEAN_DATASOURCE_DRIVER: "com.mysql.jdbc.Driver",
  EBEAN_DATASOURCE_HOST: "mysql:3306",
  EBEAN_DATASOURCE_PASSWORD: "datahub",
  EBEAN_DATASOURCE_URL:
    "jdbc:mysql://mysql:3306/datahub?verifyServerCertificate=false&useSSL=true&useUnicode=yes&characterEncoding=UTF-8&rewriteBatchedStatements=true&enabledTLSProtocols=TLSv1.2",
  EBEAN_DATASOURCE_USERNAME: "root",
  ELASTICSEARCH_HOST: "search",
  ELASTICSEARCH_IMPLEMENTATION: "opensearch",
  ELASTICSEARCH_INDEX_BUILDER_MAPPINGS_REINDEX: "true",
  ELASTICSEARCH_INDEX_BUILDER_SETTINGS_REINDEX: "true",
  ELASTICSEARCH_INDEX_DOC_IDS_SCHEMA_FIELD_HASH_ID_ENABLED: "true",
  ELASTICSEARCH_INDEX_REFRESH_INTERVAL_TIMESERIES_SECONDS: "3",
  ELASTICSEARCH_INDEX_REFRESH_INTERVAL_USAGE_SECONDS: "3",
  ELASTICSEARCH_LIMIT_RESULTS_STRICT: "true",
  ELASTICSEARCH_PORT: "9200",
  ELASTICSEARCH_PROTOCOL: "http",
  ELASTICSEARCH_USE_SSL: "false",
  ENTITY_REGISTRY_CONFIG_PATH: "/datahub/datahub-gms/resources/entity-registry.yml",
  ENTITY_SERVICE_ENABLE_RETENTION: "true",
  ENTITY_VERSIONING_ENABLED: "true",
  ES_BULK_REFRESH_POLICY: "NONE",
  EXTRACT_JAR_ENABLED: "true",
  GMS_LIFECYCLE_TIMEOUT: "65s",
  GRAPHQL_SHAPE_LOGGING_DURATION_THRESHOLD_MS: "3000",
  GRAPHQL_SHAPE_LOGGING_ENABLED: "false",
  GRAPHQL_SHAPE_LOGGING_ERROR_COUNT_THRESHOLD: "1",
  GRAPHQL_SHAPE_LOGGING_FIELD_COUNT_THRESHOLD: "100",
  GRAPHQL_SHAPE_LOGGING_RESPONSE_SIZE_THRESHOLD_BYTES: "1048576",
  GRAPH_SERVICE_DIFF_MODE_ENABLED: "true",
  GRAPH_SERVICE_IMPL: "elasticsearch",
  JAVA_OPTS: "-Xms1g -Xmx1g -Dhazelcast.wait.seconds.before.join=0",
  KAFKA_BOOTSTRAP_SERVER: "broker:29092",
  KAFKA_SCHEMAREGISTRY_URL: "http://datahub-gms:8080/schema-registry/api/",
  LOG_AGGREGATOR_ENDPOINT: "",
  MAE_CONSUMER_ENABLED: "true",
  MCE_CONSUMER_ENABLED: "true",
  MCL_CONSUMER_BATCH_ENABLED: "true",
  MCP_CONSUMER_BATCH_ENABLED: "true",
  MCP_SERVER_ENABLED: "false",
  METADATA_SERVICE_AUTH_ENABLED: "false",
  NEO4J_HOST: "http://neo4j:7474",
  NEO4J_PASSWORD: "datahub",
  NEO4J_URI: "bolt://neo4j",
  NEO4J_USERNAME: "neo4j",
  PE_CONSUMER_ENABLED: "true",
  POLICY_CACHE_REFRESH_INTERVAL_SECONDS: "120",
  SCHEMA_REGISTRY_TYPE: "INTERNAL",
  SEARCH_BAR_API_VARIANT: "SEARCH_ACROSS_ENTITIES",
  SERVER_SHUTDOWN_MODE: "immediate",
  SHOW_HAS_SIBLINGS_FILTER: "true",
  SHOW_HOME_PAGE_REDESIGN: "true",
  SHOW_SEARCH_BAR_AUTOCOMPLETE_REDESIGN: "true",
  STRICT_URN_VALIDATION_ENABLED: "true",
  THEME_V2_DEFAULT: "true",
  UI_INGESTION_DEFAULT_CLI_VERSION: "1.9.1",
  UI_INGESTION_ENABLED: "true",
  USAGE_AGGREGATION_ALIGNMENT_PERIOD_SECONDS: "3600",
  USAGE_AGGREGATION_ENABLED: "true",
  USAGE_AGGREGATION_FLUSH_INTERVAL_SECONDS: "30",
  USAGE_AGGREGATION_INCLUDE_AGENT_NAME: "true",
  VIEW_AUTHORIZATION_ENABLED: "false",
  ZDU_STAGE_10: "true",
  ZDU_STAGE_20: "true",
};

/**
 * DataHub's metadata service on this machine, on a network of its own. It
 * answers on the port Docker gives `8080/tcp`, a few minutes after it is
 * deployed.
 */
export const DataHub = Effect.gen(function* () {
  const network = yield* Docker.Network("DataHub", {});
  const on = (alias: string) => [{ name: network.name, aliases: [alias] }];
  yield* Docker.Container("DataHubMySql", {
    image: "mysql:8.2",
    command: [
      "--character-set-server=utf8mb4",
      "--collation-server=utf8mb4_bin",
      "--default-authentication-plugin=caching_sha2_password",
    ],
    environment: mysql,
    networks: on("mysql"),
    start: true,
  });
  yield* Docker.Container("DataHubSearch", {
    image: "opensearchproject/opensearch:3.7.0",
    environment: search,
    networks: on("search"),
    start: true,
  });
  yield* Docker.Container("DataHubKafka", {
    image: "confluentinc/cp-kafka:8.2.2",
    hostname: "broker",
    command: [
      "/bin/bash",
      "-c",
      '# Generate KRaft clusterID\nfile_path="/var/lib/kafka/data/clusterID"\n\nif [ ! -f "$file_path" ]; then\n   /bin/kafka-storage random-uuid > $file_path\n   echo "Cluster id has been created..."\n   # KRaft required step: Format the storage directory with a new cluster ID\n   kafka-storage format --ignore-formatted -t $(cat "$file_path") -c /etc/kafka/kafka.properties\nfi\n\nexport CLUSTER_ID=$(cat "$file_path")\necho "CLUSTER_ID=$CLUSTER_ID"\n\n/etc/confluent/docker/run\n',
    ],
    environment: kafka,
    networks: on("broker"),
    start: true,
  });
  // The update sets up the database, the indices and the topics, then exits.
  // It is run again until what it sets up is there to reach, and says when
  // it is done on a volume the service waits on: a service started before
  // then answers, and keeps nothing it is given.
  const done = yield* Docker.Volume("DataHubUpdated", {});
  const signal = [{ hostPath: done.name, containerPath: "/var/tmp" }];
  yield* Docker.Container("DataHubUpdate", {
    image: `acryldata/datahub-upgrade:${VERSION}`,
    entrypoint: "sh",
    command: [
      "-c",
      "/datahub/datahub-upgrade/scripts/start.sh -u SystemUpdate && touch /var/tmp/updated",
    ],
    environment: update,
    networks: on("datahub-system-update"),
    volumes: signal,
    restart: "on-failure",
    start: true,
  });
  return yield* Docker.Container("DataHubGms", {
    image: `acryldata/datahub-gms:${VERSION}`,
    entrypoint: "sh",
    command: [
      "-c",
      "until [ -f /var/tmp/updated ]; do sleep 2; done; exec /datahub/datahub-gms/scripts/start.sh",
    ],
    environment: gms,
    networks: on("datahub-gms"),
    volumes: signal,
    ports: [{ external: 0, internal: 8080 }],
    start: true,
  });
});
