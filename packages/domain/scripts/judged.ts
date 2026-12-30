/**
 * What of `effect` is not a handler's to call, with why.
 *
 * A `decide`, an `evolve` and a rule run once, alone, at one time, on what they are given.
 * A function that needs another fiber, the passing of time, the machine it runs on, or
 * something kept and changed in place between two calls is not one they can be written
 * with: the engine reports a call of it, and `compat` leaves it out of what is counted.
 *
 * This adds to the list the prover keeps (`@alchemy.run/symbolic`'s `Judged.ts`), which
 * says the same of what runs outside a handler altogether.
 */

const FIBER = "runs or waits on another fiber: a handler runs alone";
const TIME = "runs again or gives up as time passes: a handler runs once, at one time";
const SCOPE = "holds something open in a scope, past the handler that opened it";
const METRICS =
  "reads or registers the runtime's metrics, which watch a handler and are not what it decides by";
const DATE = "works on a `Date` of the language, which is changed in place";
const MACHINE_CLOCK = "reads the machine's clock: a handler is given the time it runs at";
const LOCALE = "answers by the locale of the machine it runs on";
const ZONES = "reads a named time zone from the machine it runs on";
const CURRENT_ZONE = "reads or provides the zone a program runs in, which is wiring";
const IN_PLACE = "changes what it is given in place, which a handler may not";

const each = (
  module: string,
  names: ReadonlyArray<string>,
  reason: string,
): ReadonlyArray<readonly [string, string]> =>
  names.map((name) => [`effect/${module}:${name}`, reason] as const);

/** Why each of these is not counted, by `module:name`. */
export const BESIDE: ReadonlyMap<string, string> = new Map([
  ...each(
    "Effect",
    [
      "forkChild",
      "forkDetach",
      "forkIn",
      "forkScoped",
      "awaitAllChildren",
      "race",
      "raceAll",
      "raceAllFirst",
      "raceFirst",
      "interrupt",
      "never",
      "onInterrupt",
      "callback",
    ],
    FIBER,
  ),
  ...each(
    "Effect",
    [
      "timeout",
      "timeoutOption",
      "timeoutOrElse",
      "repeat",
      "repeatOrElse",
      "retry",
      "retryOrElse",
      "schedule",
      "scheduleFrom",
      "eventually",
      "forever",
      "cached",
      "cachedWithTTL",
      "cachedInvalidateWithTTL",
      "clockWith",
    ],
    TIME,
  ),
  ...each(
    "Effect",
    [
      "scope",
      "scoped",
      "scopedWith",
      "annotateLogsScoped",
      "withSpanScoped",
      "updateServiceScoped",
    ],
    SCOPE,
  ),
  ...each(
    "Effect",
    ["track", "trackDefects", "trackDuration", "trackErrors", "trackSuccesses"],
    METRICS,
  ),
  ...each("Effect", ["tx", "txRetry"], "runs a transaction over state that is changed in place"),
  ...each(
    "Effect",
    ["request"],
    "batches a request with others, to a resolver outside the handler",
  ),
  ...each(
    "Effect",
    ["runSyncWith", "runSyncExitWith"],
    "runs an effect with services given from outside the handler",
  ),
  ...each(
    "DateTime",
    [
      "fromDateUnsafe",
      "toDate",
      "toDateUtc",
      "withDate",
      "withDateUtc",
      "mutate",
      "mutateUtc",
      "nowAsDate",
    ],
    DATE,
  ),
  ...each("DateTime", ["nowUnsafe", "isFutureUnsafe", "isPastUnsafe"], MACHINE_CLOCK),
  ...each("DateTime", ["format", "formatLocal", "formatUtc", "formatIntl"], LOCALE),
  ...each(
    "DateTime",
    [
      "zoneMakeNamed",
      "zoneMakeNamedEffect",
      "zoneMakeNamedUnsafe",
      "zoneMakeLocal",
      "setZoneNamed",
      "setZoneNamedUnsafe",
    ],
    ZONES,
  ),
  ...each(
    "DateTime",
    [
      "CurrentTimeZone",
      "layerCurrentZone",
      "layerCurrentZoneLocal",
      "layerCurrentZoneNamed",
      "layerCurrentZoneOffset",
      "withCurrentZone",
      "withCurrentZoneLocal",
      "withCurrentZoneNamed",
      "withCurrentZoneOffset",
      "nowInCurrentZone",
      "setZoneCurrent",
    ],
    CURRENT_ZONE,
  ),
  ...each("HashMap", ["beginMutation", "endMutation", "mutate"], IN_PLACE),
  ...each(
    "HashMap",
    ["getHash", "hasHash", "modifyHash"],
    "looks under a hash the caller gives, which is the library's own way of keeping a map",
  ),
  ...each("Redacted", ["wipeUnsafe"], IN_PLACE),
  ...each("Iterable", ["forever"], "gives values without end"),
  ...each(
    "Equal",
    ["byReference", "byReferenceUnsafe"],
    "makes a value the same only as itself, by where it is kept in memory",
  ),
  ...each("String", ["localeCompare", "toLocaleLowerCase", "toLocaleUpperCase"], LOCALE),
  ...each(
    "Equal",
    ["makeCompareMap", "makeCompareSet"],
    "is internal to the library: its types do not export it",
  ),
  ...each("Record", ["assignProperty"], IN_PLACE),
  // A graph is built by changing one in place, inside the function `directed` or `mutate`
  // is given.
  ...each(
    "Graph",
    [
      "make",
      "directed",
      "undirected",
      "beginMutation",
      "endMutation",
      "mutate",
      "addNode",
      "addEdge",
      "updateNode",
      "updateEdge",
      "mapNodes",
      "mapEdges",
      "reverse",
      "filterMapNodes",
      "filterMapEdges",
      "filterNodes",
      "filterEdges",
      "removeNode",
      "removeNodes",
      "removeEdge",
      "removeEdges",
    ],
    IN_PLACE,
  ),
  ...each(
    "Graph",
    ["unweightedDistances", "floydWarshall", "maximumFlow"],
    "gives a `Map` of the language, which is changed in place",
  ),
  // A schema of what a handler does not hold: a `Date`, a `Map` or a `Set` of the language,
  // a zone read by its name, and what waits on a promise.
  ...each(
    "Schema",
    [
      "Date",
      "DateFromMillis",
      "DateFromString",
      "DateTimeUtcFromDate",
      "isBetweenDate",
      "isGreaterThanDate",
      "isGreaterThanOrEqualToDate",
      "isLessThanDate",
      "isLessThanOrEqualToDate",
    ],
    DATE,
  ),
  ...each(
    "Schema",
    ["ReadonlyMap", "ReadonlySet"],
    "reads a `Map` or a `Set` of the language, which is changed in place",
  ),
  ...each("Schema", ["TimeZoneNamed", "TimeZoneNamedFromString"], ZONES),
  ...each(
    "Schema",
    ["decodePromise", "decodeUnknownPromise", "encodePromise", "encodeUnknownPromise"],
    "gives a promise, which is waited on outside the handler",
  ),
  ...each("Effect", ["acquireRelease"], SCOPE),
  ...each("Effect", ["addFinalizer"], SCOPE),
  ...each(
    "Effect",
    ["whileLoop"],
    "loops on something its own functions change in place between turns",
  ),
  ...each("Array", ["allocate"], "makes a list of empty places, to be filled in place"),
  ...each("Context", ["makeUnsafe"], "takes a `Map` of the language, which is changed in place"),
  ...each("Filter", ["has"], "asks a `Map` or a `Set` of the language, which is changed in place"),
  ...each(
    "String",
    ["normalize"],
    "answers by the Unicode tables of the machine it runs on, which change from one to the next",
  ),
  ...each("Order", ["Date"], DATE),
  ...each("Equivalence", ["Date"], DATE),
]);

/**
 * Modules that run beside a handler and not in one: everything of them the engine does not
 * run is left out, with why.
 */
export const BESIDE_MODULES: ReadonlyMap<string, string> = new Map([
  ["Stream", "gives values one after another over time: a handler decides once"],
  ["Sink", "takes values one after another over time: a handler decides once"],
  ["Channel", "passes values one after another over time: a handler decides once"],
  ["Ref", "keeps a value that is changed in place between calls, which a handler may not"],
  [
    "SynchronizedRef",
    "keeps a value that is changed in place between calls, which a handler may not",
  ],
  [
    "SubscriptionRef",
    "keeps a value that is changed in place between calls, which a handler may not",
  ],
  ["MutableRef", IN_PLACE],
  ["MutableHashMap", IN_PLACE],
  ["MutableHashSet", IN_PLACE],
  ["MutableList", IN_PLACE],
  ["Queue", FIBER],
  ["PubSub", FIBER],
  ["Deferred", FIBER],
  ["Fiber", FIBER],
  ["Schedule", TIME],
  ["Scope", SCOPE],
  ["Layer", "wires up what a program runs with, before any handler runs"],
  ["Cache", "keeps answers for a time, between calls, which a handler may not"],
  ["Random", "draws from a generator the runtime keeps, which no two runs share"],
  ["Clock", MACHINE_CLOCK],
]);
