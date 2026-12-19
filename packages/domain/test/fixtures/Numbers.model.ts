import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

// Numbers as JavaScript has them. Every rule of `Tab` is true of a filled tab when the real
// code runs, and every rule of `Smudge` is false: the engine has to say the same of each.

const ZERO = 0;

const Marks = {
  zero: Schema.Number,
  negativeZero: Schema.Number,
  nan: Schema.Number,
  otherNan: Schema.Number,
  infinity: Schema.Number,
  negativeInfinity: Schema.Number,
  huge: Schema.Number,
  long: Schema.Number,
  tiny: Schema.Number,
  small: Schema.Number,
  most: Schema.Number,
  least: Schema.Number,
  edge: Schema.Number,
  sum: Schema.Number,
  half: Schema.Number,
  seven: Schema.Number,
  nothing: Schema.NullOr(Schema.Number),
  list: Schema.Array(Schema.Number),
  face: Schema.String,
  text: Schema.String,
};

export class TabFilled extends Domain.Event("TabFilled", Marks) {}
export class FillTab extends Domain.Command("FillTab", {
  input: { tabId: Schema.String },
  events: [TabFilled],
}) {}

const marks = () => ({
  zero: ZERO,
  negativeZero: ZERO * -1,
  nan: ZERO / ZERO,
  otherNan: ZERO / ZERO,
  infinity: 1 / ZERO,
  negativeInfinity: -1 / ZERO,
  huge: 1e21,
  long: 123456789012345680000,
  tiny: 1e-7,
  small: 0.000001,
  most: 1.7976931348623157e308,
  least: 5e-324,
  edge: 9007199254740992,
  sum: 0.1 + 0.2,
  half: 0.5,
  seven: 7,
  nothing: null,
  list: [1, 2, 3],
  face: "😀",
  text: "abc",
});

const State = Schema.Struct({ filled: Schema.Boolean, ...Marks });
const blank = {
  filled: false,
  zero: 0,
  negativeZero: 0,
  nan: 0,
  otherNan: 0,
  infinity: 0,
  negativeInfinity: 0,
  huge: 0,
  long: 0,
  tiny: 0,
  small: 0,
  most: 0,
  least: 0,
  edge: 0,
  sum: 0,
  half: 0,
  seven: 0,
  nothing: null,
  list: [],
  face: "",
  text: "",
};

/** Every rule is true of a filled tab in JavaScript. */
export class Tab extends Domain.Aggregate("Tab", {
  id: Schema.String,
  state: State,
  initial: blank,
  commands: [FillTab],
  keyOf: (cmd) => cmd.tabId,
  decide: { FillTab: () => [new TabFilled(marks())] },
  evolve: { TabFilled: (_, event) => ({ ...event, filled: true }) },
  invariants: {
    // A number written into text.
    WritesAHugeNumberWithAnExponent: (t) => !t.filled || `${t.huge}` === "1e+21",
    WritesALongNumberInFull: (t) => !t.filled || `${t.long}` === "123456789012345680000",
    WritesATinyNumberWithAnExponent: (t) => !t.filled || `${t.tiny}` === "1e-7",
    WritesASmallNumberInFull: (t) => !t.filled || `${t.small}` === "0.000001",
    WritesTheMostANumberIs: (t) => !t.filled || `${t.most}` === "1.7976931348623157e+308",
    WritesTheLeastANumberIs: (t) => !t.filled || `${t.least}` === "5e-324",
    WritesNegativeZeroAsZero: (t) => !t.filled || `${t.negativeZero}` === "0",
    WritesInfinity: (t) => !t.filled || `${t.infinity}` === "Infinity",
    WritesNegativeInfinity: (t) => !t.filled || `${t.negativeInfinity}` === "-Infinity",
    WritesNotANumber: (t) => !t.filled || `${t.nan}` === "NaN",
    WritesASumAsItRounds: (t) => !t.filled || `${t.sum}` === "0.30000000000000004",
    WritesAWholeNumberBare: (t) => !t.filled || `${t.seven}:${t.list[2]}` === "7:3",
    WritesAFraction: (t) => !t.filled || `${t.half}|${-t.half * 5}` === "0.5|-2.5",
    WritesTheEdge: (t) => !t.filled || `${t.edge}` === "9007199254740992",
    JoinsANumberToText: (t) => !t.filled || "n" + t.half === "n0.5",
    JoinsTextToANumber: (t) => !t.filled || t.huge + "" === "1e+21",
    JoinsNegativeZeroAsZero: (t) => !t.filled || "" + t.negativeZero === "0",
    JoinsATruth: (t) => !t.filled || "is " + t.filled === "is true",
    JoinsNothing: (t) => !t.filled || "is " + t.nothing === "is null",

    // The same, and not the same.
    ZeroIsNegativeZero: (t) => !t.filled || t.zero === t.negativeZero,
    ZeroIsNotOtherThanNegativeZero: (t) => !t.filled || !(t.zero !== t.negativeZero),
    NotANumberIsNotItself: (t) => !t.filled || t.nan !== t.otherNan,
    NotANumberIsNeverTheSame: (t) => !t.filled || !(t.nan === t.otherNan),
    InfinityIsItself: (t) => !t.filled || t.infinity === 1 / t.zero,
    AListHoldsNegativeZeroAsZero: (t) => !t.filled || [t.zero].includes(t.negativeZero),
    AListHoldsNotANumber: (t) => !t.filled || [t.nan].includes(t.otherNan),
    AListHoldsAWholeNumber: (t) => !t.filled || t.list.includes(2),
    NothingIsLooselyUndefined: (t) => !t.filled || (t.nothing == null && t.list[9] == null),
    ANumberIsNotLooselyNothing: (t) => !t.filled || (t.zero != null && !(t.nothing != null)),

    // Before and after.
    NotANumberIsNeitherSide: (t) =>
      !t.filled || (!(t.nan < 1) && !(t.nan >= 1) && !(t.nan <= t.otherNan)),
    InfinityIsPastEverything: (t) =>
      !t.filled || (t.negativeInfinity < t.most && t.most < t.infinity),
    NegativeZeroIsNotBelowZero: (t) =>
      !t.filled || (t.negativeZero >= t.zero && !(t.negativeZero < t.zero)),
    TextIsOrderedByLetter: (t) => !t.filled || ("10" < "9" && "Z" < "a" && t.text < "abd"),
    TextIsOrderedByHalves: (t) => !t.filled || t.face < "￿",

    // What counts as true.
    NotANumberIsFalse: (t) => !t.filled || (t.nan ? 1 : 2) === 2,
    NegativeZeroIsFalse: (t) => !t.filled || (t.negativeZero ? 1 : 2) === 2,
    InfinityIsTrue: (t) => !t.filled || (t.infinity ? 1 : 2) === 1,

    // Sums.
    ASumRounds: (t) => !t.filled || t.sum !== 0.3,
    PastTheEdgeNothingIsAdded: (t) => !t.filled || t.edge + 1 === t.edge,
    ARemainderKeepsTheSignOfWhatIsDivided: (t) =>
      !t.filled || (t.seven % 3 === 1 && -t.seven % 3 === -1 && t.seven % -3 === 1),
    ARemainderOfAFraction: (t) => !t.filled || (t.half * 11) % 2 === 1.5,
    ARemainderByZeroIsNotANumber: (t) => !t.filled || `${t.seven % t.zero}` === "NaN",
    DividingByZeroIsInfinity: (t) =>
      !t.filled || (t.seven / t.zero === t.infinity && -t.seven / t.zero === t.negativeInfinity),
    InfinityLessInfinityIsNotANumber: (t) =>
      !t.filled || `${t.infinity - t.infinity}|${t.infinity * t.zero}` === "NaN|NaN",
    NegatingZeroIsNegativeZero: (t) => !t.filled || 1 / -t.zero === t.negativeInfinity,

    // Math.
    RoundsAHalfUp: (t) => !t.filled || (Math.round(t.half * 5) === 3 && Math.round(1.5) === 2),
    RoundsANegativeHalfUp: (t) =>
      !t.filled || (Math.round(-t.half * 5) === -2 && Math.round(-1.5) === -1),
    RoundsJustUnderAHalfDown: (t) => !t.filled || Math.round(0.49999999999999994) === 0,
    RoundsAWholeNumberToItself: (t) =>
      !t.filled || Math.round(4503599627370497) === 4503599627370497,
    RoundsToNegativeZero: (t) => !t.filled || 1 / Math.round(-0.4) === t.negativeInfinity,
    CeilsToNegativeZero: (t) => !t.filled || 1 / Math.ceil(-t.half) === t.negativeInfinity,
    TruncatesToNegativeZero: (t) => !t.filled || 1 / Math.trunc(-0.9) === t.negativeInfinity,
    FloorsBelowZero: (t) => !t.filled || Math.floor(-t.half) === -1,
    RoundsWhatIsNoNumber: (t) =>
      !t.filled || `${Math.round(t.nan)}|${Math.floor(t.infinity)}` === "NaN|Infinity",
    TheMostOfNotANumberIsNotANumber: (t) =>
      !t.filled || `${Math.max(1, t.nan)}|${Math.min(t.nan, 1)}` === "NaN|NaN",
    TheMostOfTheZeroesIsZero: (t) =>
      !t.filled || 1 / Math.max(t.negativeZero, t.zero) === t.infinity,
    TheLeastOfTheZeroesIsNegativeZero: (t) =>
      !t.filled || 1 / Math.min(t.zero, t.negativeZero) === t.negativeInfinity,
    TheMostOfNothingIsNegativeInfinity: (t) =>
      !t.filled || (Math.max() === t.negativeInfinity && Math.min() === t.infinity),
    TheSizeOfNegativeInfinity: (t) => !t.filled || Math.abs(t.negativeInfinity) === t.infinity,

    // A place in a list or a text.
    APlaceBeforeTheFirstHoldsNothing: (t) => !t.filled || t.list[-1] === undefined,
    APlaceBetweenTwoHoldsNothing: (t) => !t.filled || t.list[1.5] === undefined,
    APlaceThatIsNoNumberHoldsNothing: (t) => !t.filled || t.list[t.nan] === undefined,
    APlacePastTheLastHoldsNothing: (t) => !t.filled || t.list[3] === undefined,
    APlaceHoldsWhatIsThere: (t) => !t.filled || (t.list[1] === 2 && t.list[t.negativeZero] === 1),
    APlaceInAText: (t) => !t.filled || (t.text[1] === "b" && t.text[3] === undefined),
    ATextIsAsLongAsItsHalves: (t) => !t.filled || (t.face.length === 2 && "é".length === 1),
    AListIsAsLongAsItIs: (t) => !t.filled || t.list.length === 3,

    // What a list hands the function it is given.
    AListHandsEachPlace: (t) =>
      !t.filled || t.list.map((item, at) => item * at).reduce((sum, item) => sum + item, 0) === 8,
    AListKeepsByPlace: (t) => !t.filled || t.list.filter((_, at) => at > 0).length === 2,
    AListAddsUpFromItsFirst: (t) => !t.filled || t.list.reduce((sum, item) => sum + item) === 6,
    AListAddsUpItsPlaces: (t) => !t.filled || t.list.reduce((sum, _, at) => sum + at, 0) === 3,
  },
}) {}

export class TabSmudged extends Domain.Event("TabSmudged", Marks) {}
export class SmudgeTab extends Domain.Command("SmudgeTab", {
  input: { smudgeId: Schema.String },
  events: [TabSmudged],
}) {}

/** Every rule is false of a filled smudge in JavaScript: none is one the engine may let stand. */
export class Smudge extends Domain.Aggregate("Smudge", {
  id: Schema.String,
  state: State,
  initial: blank,
  commands: [SmudgeTab],
  keyOf: (cmd) => cmd.smudgeId,
  decide: { SmudgeTab: () => [new TabSmudged(marks())] },
  evolve: { TabSmudged: (_, event) => ({ ...event, filled: true }) },
  invariants: {
    WritesAHugeNumberInFull: (t) => !t.filled || `${t.huge}` === "1000000000000000000000",
    WritesNegativeZero: (t) => !t.filled || `${t.negativeZero}` === "-0",
    WritesInfinityShort: (t) => !t.filled || `${t.infinity}` === "inf",
    ZeroIsNotNegativeZero: (t) => !t.filled || t.zero !== t.negativeZero,
    NotANumberIsItself: (t) => !t.filled || t.nan === t.otherNan,
    NotANumberIsBelow: (t) => !t.filled || t.nan < 1 || t.nan >= 1,
    RoundsAHalfDown: (t) => !t.filled || Math.round(t.half * 5) === 2,
    APlaceBeforeTheFirstIsTheFirst: (t) => !t.filled || t.list[-1] === 1,
    ATextIsAsLongAsItsLetters: (t) => !t.filled || t.face.length === 1,
    ARemainderIsNeverNegative: (t) => !t.filled || -t.seven % 3 >= 0,
    ASumIsExact: (t) => !t.filled || t.sum === 0.3,
  },
}) {}

export class Numbers extends Domain.Model("Numbers", { aggregates: [Tab, Smudge] }) {}

export class NumbersApi extends Domain.Api("NumbersApi", {
  model: Numbers,
  commands: ["FillTab", "SmudgeTab"],
  views: [],
  streams: [],
  queries: [],
}) {}

// What a number can be. Each aggregate below takes a number from a caller, and its schema
// says how much is known of it: a bare `Schema.Number` can be `NaN` or infinite.

export class TooLow extends Domain.Rejection("TooLow", {}) {}
export class TooMuch extends Domain.Rejection("TooMuch", {}) {}

export class GaugeSet extends Domain.Event("GaugeSet", { level: Schema.Number }) {}
export class SetGauge extends Domain.Command("SetGauge", {
  input: { gaugeId: Schema.String, level: Schema.Number },
  events: [GaugeSet],
  rejects: [TooLow],
}) {}

/** Refuses a level below zero. What is no number is not below zero, and is kept. */
export class Gauge extends Domain.Aggregate("Gauge", {
  id: Schema.String,
  state: Schema.Struct({ level: Schema.Number }),
  initial: { level: 0 },
  commands: [SetGauge],
  keyOf: (cmd) => cmd.gaugeId,
  decide: {
    SetGauge: (_, cmd) => (cmd.level < 0 ? new TooLow() : [new GaugeSet({ level: cmd.level })]),
  },
  evolve: { GaugeSet: (_, event) => ({ level: event.level }) },
  invariants: { IsNeverBelowZero: (gauge) => gauge.level >= 0 },
}) {}

export class ValveSet extends Domain.Event("ValveSet", { level: Schema.Finite }) {}
export class SetValve extends Domain.Command("SetValve", {
  input: { valveId: Schema.String, level: Schema.Finite },
  events: [ValveSet],
  rejects: [TooLow],
}) {}

/** The same as a gauge, of a number its schemas say is finite: the rule holds, and is proved. */
export class Valve extends Domain.Aggregate("Valve", {
  id: Schema.String,
  state: Schema.Struct({ level: Schema.Number }),
  initial: { level: 0 },
  commands: [SetValve],
  keyOf: (cmd) => cmd.valveId,
  decide: {
    SetValve: (_, cmd) => (cmd.level < 0 ? new TooLow() : [new ValveSet({ level: cmd.level })]),
  },
  evolve: { ValveSet: (_, event) => ({ level: event.level }) },
  invariants: { IsNeverBelowZero: (valve) => valve.level >= 0 },
}) {}

export class TankPoured extends Domain.Event("TankPoured", { amount: Schema.Number }) {}
export class TankDrained extends Domain.Event("TankDrained", { amount: Schema.Number }) {}
const Amount = Schema.Number.check(Schema.isGreaterThan(0));
export class PourTank extends Domain.Command("PourTank", {
  input: { tankId: Schema.String, amount: Amount },
  events: [TankPoured],
}) {}
export class DrainTank extends Domain.Command("DrainTank", {
  input: { tankId: Schema.String, amount: Amount },
  events: [TankDrained],
  rejects: [TooMuch],
}) {}

/**
 * Holds what is poured in, and lets no more out than it holds. An amount above zero can be
 * infinite: a tank that holds infinity lets infinity out, and holds what is no number.
 */
export class Tank extends Domain.Aggregate("Tank", {
  id: Schema.String,
  state: Schema.Struct({ held: Schema.Number }),
  initial: { held: 0 },
  commands: [PourTank, DrainTank],
  keyOf: (cmd) => cmd.tankId,
  decide: {
    PourTank: (_, cmd) => [new TankPoured({ amount: cmd.amount })],
    DrainTank: (tank, cmd) =>
      cmd.amount > tank.held ? new TooMuch() : [new TankDrained({ amount: cmd.amount })],
  },
  evolve: {
    TankPoured: (tank, event) => ({ held: tank.held + event.amount }),
    TankDrained: (tank, event) => ({ held: tank.held - event.amount }),
  },
  invariants: { HoldsNoLessThanNothing: (tank) => tank.held >= 0 },
}) {}

export class StakeDoubled extends Domain.Event("StakeDoubled", {}) {}
export class DoubleStake extends Domain.Command("DoubleStake", {
  input: { stakeId: Schema.String },
  events: [StakeDoubled],
}) {}

/** Starts at a half and doubles: a number that is not whole, and comes to one. */
export class Stake extends Domain.Aggregate("Stake", {
  id: Schema.String,
  state: Schema.Struct({ size: Schema.Number }),
  initial: { size: 0.5 },
  commands: [DoubleStake],
  keyOf: (cmd) => cmd.stakeId,
  decide: { DoubleStake: () => [new StakeDoubled({})] },
  evolve: { StakeDoubled: (stake) => ({ size: stake.size * 2 }) },
  invariants: { IsNeverOne: (stake) => stake.size !== 1 },
}) {}

const Level = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 10 }));
export class NotchSet extends Domain.Event("NotchSet", { level: Level }) {}
export class SetNotch extends Domain.Command("SetNotch", {
  input: { notchId: Schema.String, level: Level },
  events: [NotchSet],
}) {}

/** Takes any number from zero to ten: one between zero and one is neither. */
export class Notch extends Domain.Aggregate("Notch", {
  id: Schema.String,
  state: Schema.Struct({ level: Schema.Number }),
  initial: { level: 0 },
  commands: [SetNotch],
  keyOf: (cmd) => cmd.notchId,
  decide: { SetNotch: (_, cmd) => [new NotchSet({ level: cmd.level })] },
  evolve: { NotchSet: (_, event) => ({ level: event.level }) },
  invariants: {
    IsZeroOrAtLeastOne: (notch) => notch.level <= 0 || notch.level >= 1,
    IsNeverPastTen: (notch) => notch.level <= 10,
  },
}) {}

const Turn = Schema.Int.check(Schema.isBetween({ minimum: -10, maximum: 10 }));
export class WheelTurned extends Domain.Event("WheelTurned", { by: Turn }) {}
export class TurnWheel extends Domain.Command("TurnWheel", {
  input: { wheelId: Schema.String, by: Turn },
  events: [WheelTurned],
}) {}

/** A remainder keeps the sign of what is divided: below zero, it is below zero. */
export class Wheel extends Domain.Aggregate("Wheel", {
  id: Schema.String,
  state: Schema.Struct({ at: Schema.Int }),
  initial: { at: 0 },
  commands: [TurnWheel],
  keyOf: (cmd) => cmd.wheelId,
  decide: { TurnWheel: (_, cmd) => [new WheelTurned({ by: cmd.by })] },
  evolve: { WheelTurned: (_, event) => ({ at: event.by }) },
  invariants: {
    ARemainderIsNeverBelowZero: (wheel) => wheel.at % 3 >= 0,
    IsWithinTen: (wheel) => wheel.at >= -10 && wheel.at <= 10,
  },
}) {}

export class Gauges extends Domain.Model("Gauges", {
  aggregates: [Gauge, Valve, Tank, Stake, Notch, Wheel],
}) {}

export class GaugesApi extends Domain.Api("GaugesApi", {
  model: Gauges,
  commands: [
    "SetGauge",
    "SetValve",
    "PourTank",
    "DrainTank",
    "DoubleStake",
    "SetNotch",
    "TurnWheel",
  ],
  views: [],
  streams: [],
  queries: [],
}) {}

// Sums worked out of two numbers a caller sends, with what JavaScript made of them: the
// engine works them out again, and has to come to the same text.

/** Everything the engine works out of two numbers, written out as JavaScript writes it. */
export const worked = (a: number, b: number): string =>
  `${a} ${b} ${a + b} ${a - b} ${a * b} ${a / b} ${a % b} ${-a} ${1 / (a * b)} ` +
  `${a < b} ${a <= b} ${a === b} ${a !== b} ${a > b} ${a >= b} ${a ? 1 : 0} ` +
  `${Math.round(a)} ${1 / Math.round(a)} ${Math.floor(a)} ${1 / Math.floor(a)} ` +
  `${Math.ceil(a)} ${1 / Math.ceil(a)} ${Math.trunc(a)} ${1 / Math.trunc(a)} ${Math.abs(a)} ` +
  `${Math.max(a, b)} ${1 / Math.max(a, b)} ${Math.min(a, b)} ${1 / Math.min(a, b)} ` +
  `${[a].includes(b)} ${"<" + a + ">"}`;

export class SumWorked extends Domain.Event("SumWorked", { right: Schema.Boolean }) {}
export class WorkSum extends Domain.Command("WorkSum", {
  input: {
    sumId: Schema.String,
    sum: Schema.Struct({ a: Schema.Number, b: Schema.Number, said: Schema.String }),
  },
  events: [SumWorked],
}) {}

export class Sum extends Domain.Aggregate("Sum", {
  id: Schema.String,
  state: Schema.Struct({ worked: Schema.Boolean, wrong: Schema.Boolean }),
  initial: { worked: false, wrong: false },
  commands: [WorkSum],
  keyOf: (cmd) => cmd.sumId,
  decide: {
    WorkSum: (_, cmd) => [new SumWorked({ right: worked(cmd.sum.a, cmd.sum.b) === cmd.sum.said })],
  },
  evolve: {
    SumWorked: (sum, event) => ({ worked: true, wrong: sum.wrong || !event.right }),
  },
  invariants: { NothingIsWorkedOutWrong: (sum) => !sum.wrong },
}) {}

export class Sums extends Domain.Model("Sums", {
  aggregates: [Sum],
  sometimes: { ASumIsWorked: (sums) => sums.Sum.some((sum) => sum.state.worked) },
}) {}

export class SumsApi extends Domain.Api("SumsApi", {
  model: Sums,
  commands: ["WorkSum"],
  views: [],
  streams: [],
  queries: [],
}) {}
