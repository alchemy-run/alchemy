//! A model as an engine is given it: the request TypeScript sent, joined with
//! the code read from its file.
//!
//! TypeScript sends one request and reads one report. What only the running
//! model knows goes in the request: which commands callers can send, and the
//! values worth trying for each field, which its schemas were asked for.
//! Everything else is read here, from the source.

use crate::eval::{Program, Stop};
use crate::ir::*;
use crate::lower::{self, Kind};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Arc;

#[derive(Deserialize)]
pub struct Request {
    /// The file the model is declared in.
    pub source: String,
    /// The model's class, by name.
    pub model: String,
    pub aggregates: Vec<AggregateRequest>,
    #[serde(default)]
    pub policies: Vec<PolicyRequest>,
    #[serde(default)]
    pub sagas: Vec<String>,
    /// The keys an operator can start a saga under, by saga: one that takes nothing but its key.
    #[serde(default)]
    pub starts: BTreeMap<String, Vec<String>>,
    /// The request contexts a caller's command is sent with, by class: each value to try.
    #[serde(default)]
    pub contexts: BTreeMap<String, Vec<serde_json::Value>>,
    #[serde(default)]
    pub decisions: Vec<DecisionRequest>,
    #[serde(default)]
    pub views: Vec<ViewRequest>,
    #[serde(default)]
    pub projections: Vec<ProjectionRequest>,
    /// What each operation of each external system can answer, by system and operation.
    #[serde(default)]
    pub externals: BTreeMap<String, BTreeMap<String, AnswersRequest>>,
    /// The rules to check: every invariant of the model, left out.
    pub rules: Option<Vec<String>>,
    /// The most commands callers send in a sequence.
    #[serde(default = "two")]
    pub depth: u32,
    /// The most states to hold before giving up.
    #[serde(default = "many")]
    pub limit: usize,
    /// The ways delivery goes wrong that every sequence is run with.
    #[serde(default)]
    pub faults: Faults,
    /// How many sequences an engine that picks them at random runs, and what it picks from.
    #[serde(default = "a_thousand")]
    pub walks: usize,
    #[serde(default)]
    pub seed: u64,
    /// The times a command can be handled at, each in milliseconds after the first, in
    /// order: a sequence starts at the first and moves on to each in turn, at any point.
    #[serde(default = "a_day")]
    pub times: Vec<f64>,
    /// Which engine to run: the fastest that can run the model, left out.
    pub engine: Option<String>,
    /// What each request context's schema says it is, by its class's name: a proof reads one
    /// as any value of it.
    #[serde(default, rename = "contextTypes")]
    pub context_types: BTreeMap<String, Type>,
    #[serde(default)]
    pub rewrites: Vec<RewriteRequest>,
    #[serde(default)]
    pub compactions: Vec<CompactionRequest>,
    /// Whether a search runs rewrites and compactions: a proof runs them either way.
    #[serde(default = "yes", rename = "runRewrites")]
    pub run_rewrites: bool,
    /// Whether to prove what can be proved: the rules an aggregate declares of itself.
    #[serde(default = "yes")]
    pub proofs: bool,
    /// How many of the calls of each handler and each rule a search makes to write down,
    /// with what each was given and what it gave: for holding them to the code as it runs.
    #[serde(default)]
    pub samples: usize,
    /// The ways of proving to try, each by its name in `prove::PASSES`: all of them, left
    /// out. For holding each to what it proves by itself.
    pub passes: Option<Vec<String>>,
    /// Ways of proving to try each by itself as well, once every rule has been: the report
    /// says which rules each proves. For holding each to that without asking for it apart.
    #[serde(default)]
    pub alone: Vec<String>,
    /// How it is found which rules nobody declared a proof leans on. Left out, the solver
    /// says with each answer which it used, and nothing is proved again unless it named
    /// one. `proved` proves everything again with them left out, whatever the solver
    /// named: for holding the first to the second.
    pub leans: Option<String>,
    /// Take whole numbers to stay ones JavaScript holds exactly where no step is shown to
    /// keep them so. Left out, a rule of an aggregate whose numbers are not shown to stay
    /// exact says so of its proof, or with `strict` is not proved.
    #[serde(default)]
    pub exact: bool,
    /// Prove nothing that leans on that: a rule that holds only of whole numbers that are
    /// exact is not proved, and is searched for with the most that is. Left out, such a rule
    /// is proved, and says so.
    #[serde(default)]
    pub strict: bool,
    /// The solver's program. Left out, it is the one this program carries, then `z3` on
    /// the path, then `fallback`.
    pub solver: Option<String>,
    /// A directory the solver's answers are kept in from one run to the next: none, left out.
    pub cache: Option<String>,
    /// What the solver's program is given before `-in`: the script, where the program runs one.
    #[serde(default, rename = "solverArgs")]
    pub solver_args: Vec<String>,
    /// A solver to ask where the request names none, this program carries none, and no
    /// `z3` is on the path: its program, and what that is given before `-in`.
    #[serde(default)]
    pub fallback: Vec<String>,
    /// The program of a checker an engine hands the model to: `warpspec` on the path, left out.
    pub checker: Option<String>,
    /// The request names no values to try: they are made from the shapes it gives.
    #[serde(default)]
    pub derive: bool,
    /// Search only for what is not known yet: stop once every rule is proved or broken,
    /// and everything the model says can happen was reached.
    #[serde(default)]
    pub open: bool,
    /// Report what the commands sent come to, in sequences of up to this many: see [`Reached`].
    #[serde(default)]
    pub reach: Option<u32>,
    /// What each request context's schema says it is, whole, by its class's name.
    #[serde(default, rename = "contextShapes")]
    pub context_shapes: BTreeMap<String, serde_json::Value>,
    /// What each operation of each external system answers with, as its schemas say.
    #[serde(default, rename = "externalShapes")]
    pub external_shapes: BTreeMap<String, BTreeMap<String, AnswerShapes>>,
    /// The sagas an operator can start, each under any key.
    #[serde(default, rename = "startSagas")]
    pub start_sagas: Vec<String>,
    /// What no value could be made for: said in the report.
    #[serde(skip)]
    pub notes: Vec<String>,
    /// What a short search saw lead to what, each by name: a reaction, and what it read
    /// and sent to.
    #[serde(skip)]
    pub leads: Option<Vec<(String, String)>>,
}

#[derive(Deserialize, Default)]
pub struct AnswerShapes {
    pub success: Option<serde_json::Value>,
    pub error: Option<serde_json::Value>,
}

/// What a schema says a value is, as far as a proof reads it.
#[derive(Deserialize, Clone, PartialEq)]
#[serde(tag = "t", rename_all = "lowercase")]
pub enum Type {
    /// A text, and how long its schema holds it to be, in the halves of sixteen bits that
    /// JavaScript counts.
    String {
        min: Option<usize>,
        max: Option<usize>,
    },
    Bool,
    Null,
    Undef,
    /// A field that may not be there at all: said only of a field, in a union with what it is
    /// where it is there. One that is there and holds `undefined` is `Undef`, and is not the
    /// same to a spread, or to `Object.keys`.
    Absent,
    Lit {
        value: serde_json::Value,
    },
    Num {
        #[serde(default)]
        int: bool,
        /// Held to be finite by its schema: neither `NaN` nor an infinity.
        #[serde(default)]
        finite: bool,
        min: Option<f64>,
        max: Option<f64>,
        xmin: Option<f64>,
        xmax: Option<f64>,
    },
    /// A `BigDecimal`: a proof reads it as the exact number it is, and its scale.
    Decimal,
    /// A `bigint`, and the bounds its schema holds it to, each a whole number written out.
    Big {
        min: Option<String>,
        max: Option<String>,
        xmin: Option<String>,
        xmax: Option<String>,
    },
    Struct {
        fields: indexmap::IndexMap<String, Type>,
        /// Each field's name as the program knows it, in order: found once, where it is
        /// first asked for.
        #[serde(skip)]
        names: std::sync::OnceLock<Vec<Option<Sym>>>,
    },
    Union {
        of: Vec<Type>,
    },
    /// A list, and what its schema says each thing in it is.
    List {
        of: Box<Type>,
    },
    /// Something a proof does not read: nothing is proved of an aggregate that holds one.
    Any,
}

impl Type {
    /// Any text at all.
    pub const TEXT: Type = Type::String { min: None, max: None };
}

/// The most things tried of one aggregate that nobody wrote: see where they are made.
const GUESSES: usize = 12;

fn two() -> u32 {
    2
}

fn many() -> usize {
    1_000_000
}

#[derive(Deserialize, Clone, Copy)]
pub struct Faults {
    /// Deliver each event to each policy twice.
    #[serde(default = "yes")]
    pub redeliver: bool,
    /// Run a saga's step again, as when the saga stops before what the step gave was kept.
    #[serde(default = "yes")]
    pub rerun: bool,
}

impl Default for Faults {
    fn default() -> Self {
        Faults {
            redeliver: true,
            rerun: true,
        }
    }
}

#[derive(Deserialize)]
pub struct DecisionRequest {
    /// The decision's class, by name.
    pub name: String,
    pub command: CommandRequest,
    /// The aggregate behind each name `decide` reads an instance by.
    pub reads: BTreeMap<String, String>,
}

#[derive(Deserialize)]
pub struct ViewRequest {
    pub name: String,
    /// The aggregates and views whose events it folds.
    pub from: Vec<String>,
    /// Those of them keyed as it is: an input from one goes to the key of its instance.
    #[serde(default)]
    pub own: Vec<String>,
    /// The aggregate its keys are instances of: none where it is keyed some other way.
    pub key: Option<String>,
    /// It keeps a state: one that does not only emits.
    #[serde(default = "yes")]
    pub stateful: bool,
    /// What its schema says a key's state is.
    #[serde(default)]
    pub state: Option<Type>,
    /// The events it declares it emits, each by its tag: none where it emits what it folds.
    pub declared: Option<Vec<String>>,
}

fn yes() -> bool {
    true
}

fn a_thousand() -> usize {
    1_000
}

/// Now, and a day from now: what a rule of a day turns on.
fn a_day() -> Vec<f64> {
    vec![0.0, 86_400_000.0]
}

#[derive(Deserialize)]
pub struct ProjectionRequest {
    pub name: String,
    pub from: Vec<String>,
    #[serde(default)]
    pub own: Vec<String>,
    /// The events it is given, each by its class's name.
    pub on: Vec<String>,
    /// The aggregate its keys are instances of.
    pub key: Option<String>,
}

#[derive(Deserialize, Serialize, Default)]
pub struct AnswersRequest {
    #[serde(default)]
    pub success: Vec<serde_json::Value>,
    #[serde(default)]
    pub errors: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
pub struct AggregateRequest {
    pub name: String,
    pub commands: Vec<CommandRequest>,
    /// What its state's schema says a state is.
    pub state: Option<Type>,
    /// A proof can speak for everything that records on it: no compaction does.
    #[serde(default)]
    pub closed: bool,
    /// Each event it records: its class, and what its schema says it is.
    #[serde(default)]
    pub events: Vec<EventRequest>,
}

#[derive(Deserialize)]
pub struct EventRequest {
    pub name: String,
    pub input: Type,
}

#[derive(Deserialize)]
pub struct CompactionRequest {
    /// The compaction's class, by name.
    pub name: String,
    /// The aggregate whose instances it rolls up.
    pub of: String,
}

#[derive(Deserialize)]
pub struct RewriteRequest {
    /// The rewrite's class, by name.
    pub name: String,
    /// The aggregate whose instances it rewrites.
    pub of: String,
    /// It removes the instance: every event, and its state.
    #[serde(default)]
    pub delete: bool,
    pub input: Option<Type>,
    /// The values to try for each field of what a run of it is given.
    #[serde(default)]
    pub fields: BTreeMap<String, Vec<serde_json::Value>>,
    /// What each field's schema says it is, whole: what its values are made from.
    pub shape: Option<BTreeMap<String, serde_json::Value>>,
}

#[derive(Deserialize)]
pub struct CommandRequest {
    /// The command's class, by name.
    pub name: String,
    /// Whether a caller can send it: one that cannot is sent only by what reacts.
    pub caller: bool,
    /// The values to try for each field of its input.
    #[serde(default)]
    pub fields: BTreeMap<String, Vec<serde_json::Value>>,
    /// What its schema says its input is.
    pub input: Option<Type>,
    /// What each field's schema says it is, whole: what its values are made from.
    pub shape: Option<BTreeMap<String, serde_json::Value>>,
    /// The rejections it declares it can be refused with, each by its class's name: none
    /// said where the request does not say.
    pub rejects: Option<Vec<String>>,
}

#[derive(Deserialize)]
pub struct PolicyRequest {
    pub name: String,
    /// The aggregates and views whose events it reacts to.
    pub from: Vec<String>,
    /// Those of them keyed as it is: an event from one goes to the key of its instance.
    #[serde(default)]
    pub own: Vec<String>,
    /// The aggregate its keys are instances of: none where a value keys it.
    pub key: Option<String>,
    /// It says what its keys are: one that does not has a key for each source instance.
    #[serde(default)]
    pub keyed: bool,
    /// The events it reacts to, each by its class's name.
    pub on: Vec<String>,
}

/// A rule an aggregate declares of itself: of each state, or of each change.
pub struct Check {
    /// `Account.NeverOverdrawn`.
    pub name: String,
    /// The aggregate that declares it, or the decision.
    pub of: Sym,
    /// It is given what the instance held before and after, and the command: not one state.
    pub transition: bool,
    pub rule: Value,
    /// It is no rule the aggregate declares: it is what one of the model's rules says of
    /// each of its instances, by that rule's place. Only a proof looks at it.
    pub lifted: Option<usize>,
    /// Nobody declared it: it is a rule tried because it would carry another, kept only
    /// where a proof shows it. Only a proof looks at it, and no report names it.
    pub helper: bool,
    /// What it is lifted from holds in the end: where nothing is left to react, and nothing
    /// is scheduled either.
    pub eventual: bool,
}

pub struct Relation {
    pub name: String,
    /// Each name it knows an instance by, and the instance's aggregate.
    pub over: Vec<(Sym, Sym)>,
    pub holds: Value,
}

pub struct Aggregate {
    pub name: Sym,
    pub initial: Value,
    pub key_of: Value,
    pub decide: Arc<Obj>,
    pub evolve: Arc<Obj>,
    pub commands: Vec<Command>,
    pub state: Option<Type>,
    pub closed: bool,
    /// Each event it records: its class, its tag, and what its schema says it is.
    pub events: Vec<(Sym, Sym, Type)>,
}

/// Something that changes what an aggregate's instances recorded.
pub struct Rewrite {
    pub name: Sym,
    pub of: Sym,
    pub delete: bool,
    pub input: Option<Type>,
    /// What it makes of each event it changes, by the event's tag.
    pub handlers: Arc<Obj>,
    /// The values a search tries for each field of what a run of it is given.
    pub fields: Vec<(Sym, Vec<Value>)>,
}

pub struct Command {
    pub class: Sym,
    pub tag: Sym,
    pub input: Option<Type>,
    /// The rejections it can be refused with: any the model declares, where it was not said.
    pub rejects: Option<Vec<Sym>>,
    pub caller: bool,
    pub fields: Vec<(Sym, Vec<Value>)>,
}

/// What a policy does about the events of one of its sources: a policy with several is here
/// once for each, all of one name.
pub struct Reaction {
    pub name: Sym,
    pub from: Sym,
    /// It is one of several of its name.
    pub split: bool,
    pub on: Vec<Sym>,
    /// It says what its keys are: one that does not has a key for each source instance.
    pub keyed: bool,
    /// The aggregate its keys are instances of: none where a value keys it.
    pub key: Option<Sym>,
    /// Its source is keyed as it is.
    pub own: bool,
    /// Which key each event goes to, where it is not its source's own.
    pub key_of: Arc<Obj>,
    /// What handles an event: the function its Layer was built with.
    pub handler: Value,
}

pub struct Saga {
    pub name: Sym,
    pub handler: Value,
    /// The keys an operator starts it under: none where something in the model starts it.
    pub starts: Vec<Arc<str>>,
}

pub struct Decision {
    pub name: Sym,
    pub command: Command,
    /// Each instance it reads: the name `decide` knows it by, and its aggregate.
    pub reads: Vec<(Sym, Sym)>,
    pub key_of: Value,
    pub decide: Value,
}

pub struct View {
    pub name: Sym,
    /// The aggregate whose instances are its keys: none where a value keys them.
    pub key: Option<Sym>,
    /// The aggregates and views it reads.
    pub from: Vec<Sym>,
    /// Those of them keyed as it is.
    pub own: Vec<Sym>,
    pub stateful: bool,
    pub state: Option<Type>,
    pub initial: Value,
    pub evolve: Arc<Obj>,
    pub emit: Arc<Obj>,
    /// Which key each input goes to, where it is not its source's own.
    pub key_of: Arc<Obj>,
    /// The tags of the events it declares it emits.
    pub declared: Option<Vec<Sym>>,
}

/// How what a view tells of an event turns on what it was given first.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Telling {
    /// It emits something else.
    Otherwise,
    /// It emits the same, holding something else.
    Holding,
}

pub struct Projection {
    pub name: Sym,
    pub from: Vec<Sym>,
    pub own: Vec<Sym>,
    pub on: Vec<Sym>,
    pub key_of: Arc<Obj>,
    /// It is given each event of the aggregate that keys it, under the instance's own id:
    /// what it was given is read off what the instances recorded, and is not kept.
    pub plain: bool,
}

pub struct Model {
    /// The rules each aggregate declares of itself: looked at wherever one records.
    pub checks: Vec<Check>,
    pub decisions: Vec<Decision>,
    pub views: Vec<View>,
    pub projections: Vec<Projection>,
    /// What each operation of each external system can answer: its successes, then its errors.
    pub externals: Vec<(Sym, Sym, Vec<Value>, Vec<Value>)>,
    /// The rules that hold once nothing is left to react and nothing is scheduled.
    pub eventually: Vec<(String, Value)>,
    /// What must be able to happen: each is looked for.
    pub sometimes: Vec<(String, Value)>,
    /// What relates a few instances, of every choice of them, at all times.
    pub relations: Vec<Relation>,
    /// The request contexts a caller's command is sent with: each class, and the values to try.
    pub contexts: Vec<(Sym, Vec<Value>)>,
    /// What was left out of the model, and why: the report carries it.
    pub unbuilt: Vec<String>,
    /// What the request chose to leave out: not a gap in what was checked, but its edge.
    pub left: Vec<String>,
    pub program: Program,
    pub aggregates: Vec<Aggregate>,
    pub policies: Vec<Reaction>,
    pub sagas: Vec<Saga>,
    pub rules: Vec<(String, Value)>,
    pub depth: u32,
    pub limit: usize,
    /// Search only for what is not known yet.
    pub open: bool,
    /// Note what each command applied comes to.
    pub reach: bool,
    /// What a proof settled, by each rule's place in a report: nothing more is looked for.
    pub settled: Vec<bool>,
    /// The aggregates, decisions and sagas that can come to something a rule still open
    /// reads: a search sends nothing to any other. Everything, left out.
    pub relevant: Option<Vec<Sym>>,
    /// The commands callers send, each by what a report shows of it: all of them, left out.
    pub sent: Option<Vec<String>>,
    /// The states a proof failed from: a search says whether each is reached, and what the
    /// fields of its aggregate held.
    pub watch: Vec<Watch>,
    pub faults: Faults,
    pub walks: usize,
    pub seed: u64,
    /// The program of the checker an engine hands the model to.
    pub checker: String,
    /// What each request context is, for a proof.
    pub context_types: Vec<(Sym, Type)>,
    /// What changes what instances recorded: a proof of an aggregate's rules runs each.
    /// One the engine did not read is kept with no handlers, and stops the proof.
    pub rewrites: Vec<Rewrite>,
    /// The rewrites the engine did not read, by the aggregate each is of.
    pub unread_rewrites: Vec<Sym>,
    /// The aggregates a search runs rewrites and compactions on.
    pub rewritten: Vec<Sym>,
    /// Whether a search runs each rewrite and compaction by itself, as an operator could.
    pub run_rewrites: bool,
    /// Those of them a view or a projection is built from: a rewrite of one is followed by
    /// building each again from what every instance recorded, and no compaction is run.
    pub replayed: Vec<Sym>,
    /// What rolls an instance's events up into fewer: the aggregate, and what makes the
    /// events from its state. One the engine did not read has nothing to run.
    pub compactions: Vec<(Sym, Option<Value>)>,
    /// The aggregates whose instances keep the events they recorded: the ones whose
    /// history some code of the model can read.
    pub histories: Vec<Sym>,
    /// Some code reads a `version` or a `seq`: each instance keeps how many events it has recorded.
    pub versioned: bool,
    /// How many calls of each handler and rule to write down: see `Request.samples`.
    pub samples: usize,
    /// The views some policy or saga reads, each with what reads it. A platform gives a view
    /// an event a moment after it is recorded, so what reads one of these can read it as it
    /// was before: a search has such a view catch up as a step of its own.
    pub lagged: Vec<(Sym, Vec<Sym>)>,
    /// The views that can hold something else where they are given what two instances
    /// recorded the other way round: see `prove::unordered`.
    pub unordered: Vec<Sym>,
    /// The views that hold the same either way, and tell a projection something else on the
    /// way there: see `prove::telling`.
    pub telling: Vec<(Sym, Telling)>,
    /// The times a command can be handled at: one where nothing in the model reads the time.
    pub times: Vec<f64>,
}

/// How one rule stands once an engine has run.
#[derive(Serialize)]
pub struct RuleReport {
    pub name: String,
    /// `invariant`, which holds wherever nothing is left to react, or `eventually`, which
    /// holds once nothing is scheduled either: both the model's. `aggregate` and
    /// `transition` are an aggregate's own, and hold wherever one of its instances records.
    /// `relation` holds of every choice of instances, in every model reached. `sometimes`
    /// is looked for, and stands `reached` or `unreached`.
    pub kind: &'static str,
    /// `broken`, with the shortest sequence that breaks it, or `checked`.
    pub standing: &'static str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub trace: Vec<String>,
    /// Why it is `checked` and not `proved`, where proofs were asked for and a reason was
    /// found: what is not shown to keep it, or what of the model the proof does not follow.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unproved: Option<String>,
    /// The same as data: what kind of reason, what was being run, the state and the input
    /// the solver gave, and what would change it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why: Option<Why>,
    /// What a search saw break it: said in `why`.
    #[serde(skip)]
    pub fault: Option<Fault>,
    /// It is `proved`, and only with these taken of the state a command finds: rules nobody
    /// declared, that the engine tried or the solver found. Each is one a proof needs.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub inferred: Vec<Suggested>,
    /// It is `proved` of whole numbers that stay ones JavaScript holds exactly, and a
    /// command can take one past them: what the proof takes for granted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub given: Option<&'static str>,
}

/// Code the engine did not run.
#[derive(Serialize, Clone)]
pub struct NotRun {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    /// What it is: `the operator **`.
    pub code: String,
    /// `throws`: the real code throws there too, so it is the model that is at fault.
    /// `unsupported`: the engine has no way to run it, and the real code may be right.
    /// `left-out`: a part of the model no search was given what it needs for.
    pub kind: &'static str,
    /// The rule that reads it, where it is a rule that did not run.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// What to do about it.
    pub instead: String,
}

/// Where in the model's files a piece of code is.
#[derive(Serialize, Clone, PartialEq)]
pub struct At {
    pub file: String,
    pub line: u32,
    /// The code, in a few words: `.length`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub code: String,
}

/// A state and an input a rule is not kept from.
#[derive(Serialize, Clone, Default)]
pub struct Example {
    /// The command, decision or rewrite that was being run.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub by: Option<String>,
    /// The way through it: `records Paid`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub way: Option<String>,
    /// Each field of the state the solver named, with its value.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<serde_json::Value>,
    /// Each field of the command it named.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input: Option<serde_json::Value>,
}

/// What broke a rule, where a search saw it break.
#[derive(Clone)]
pub enum Fault {
    /// A command one instance took: what it held before and after, and what it recorded.
    Step {
        /// The instance, or nothing for a decision, which is given several.
        id: Option<Arc<str>>,
        before: Value,
        after: Value,
        /// Nothing where what was recorded was rewritten.
        command: Option<Value>,
        events: Vec<Value>,
    },
    /// What was held once a sequence ended: each instance or view the rule was given, under
    /// what it is known by.
    Held(Vec<(String, Value)>),
}

/// Why a rule is broken, or is not proved, as data.
#[derive(Serialize, Clone, Default)]
pub struct Why {
    /// `not-inductive`, `schema-not-kept`, `starts-false`, `not-followed`,
    /// `unbounded-whole-number`, `solver-gave-up`, `unreached` for what the model says can
    /// happen, or `broken`.
    pub reason: &'static str,
    #[serde(flatten)]
    pub example: Example,
    /// For a rule that is broken, what it is false of: the state the command left, or each
    /// instance and view it was given, under what it is known by.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<serde_json::Value>,
    /// The instance that took the last command, by its id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// The rule itself: where it is written, and as what, where that is one expression.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<At>,
    /// Whether a search reached the state: `true` with the commands that get there,
    /// `false` where the search reached every model there is and it was none of them.
    /// Nothing where the search stopped before that.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reached: Option<bool>,
    /// The commands that reach the state, where a search did.
    #[serde(rename = "reachedBy", skip_serializing_if = "Vec::is_empty")]
    pub reached_by: Vec<String>,
    /// The values each field of the aggregate's state took in the search: the first few,
    /// and for a number the least and the most.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seen: Option<serde_json::Value>,
    /// How many models the search that says so reached, and whether those are all there are.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub searched: Option<Searched>,
    /// The code a proof does not follow.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<At>,
    /// The rules nobody declared that were tried of the aggregate, and whether each is kept.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tried: Vec<Tried>,
    /// What would change it, the likeliest first.
    pub fixes: Vec<Fix>,
}

#[derive(Serialize, Clone)]
pub struct Searched {
    pub states: usize,
    /// No sequence of any length leaves a model that was not reached.
    pub complete: bool,
    /// The most commands in a sequence, where the request named one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub depth: Option<u32>,
}

/// A rule nobody declared, that the engine tried.
#[derive(Serialize, Clone)]
pub struct Tried {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// Every command keeps it, together with the rest that are kept.
    pub kept: bool,
}

/// A rule to declare, as source.
#[derive(Serialize, Clone)]
pub struct Suggested {
    /// The aggregate to declare it under, in its `invariants`.
    pub aggregate: String,
    /// A name for it, made from what it says. None for one the solver found.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The rule as TypeScript: `(wallet) => wallet.held <= wallet.balance`. None where it
    /// could not be written so, or where the rule written out did not carry the proof.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    /// `guess`: a simple thing tried of whole numbers. `kind`: a declared rule said of
    /// another kind of state. `solver`: what the solver found the rule rests on.
    pub from: &'static str,
    /// What breaks the rule where this is not taken.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub without: Option<Example>,
}

/// One thing that would change how a rule stands.
#[derive(Serialize, Clone)]
#[serde(tag = "fix", rename_all = "kebab-case")]
pub enum Fix {
    /// Declare a rule of the aggregate: the one given, or one that rules out `state`.
    Declare {
        aggregate: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        rule: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        excludes: Option<serde_json::Value>,
    },
    /// Give a field of a command a most.
    Bound {
        command: String,
        field: String,
        /// `Schema.isLessThanOrEqualTo(4294967296)`.
        check: String,
    },
    /// Write the code another way.
    Rewrite {
        #[serde(skip_serializing_if = "Option::is_none")]
        at: Option<At>,
        #[serde(skip_serializing_if = "Option::is_none")]
        instead: Option<String>,
    },
    /// Search further: the option of `Verify.model` to change.
    Search { option: &'static str },
    /// Start an instance where the rule holds.
    Initial { aggregate: String },
    /// Install a solver, or give it longer.
    Solver,
    /// Have a command refused where it breaks the rule, or what it records leave another
    /// state: where the command is decided.
    Refuse {
        command: String,
        by: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        at: Option<At>,
    },
    /// Change what the last thing to happen does, or what reacts to it.
    React { step: String },
    /// Add what is missing: nothing is left to react, and what has to be so in the end is not.
    Settle,
    /// Send this from the state named, which is reached: it breaks the rule, or the code
    /// does something there the proof does not follow.
    Try {
        command: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        input: Option<serde_json::Value>,
    },
    /// Change the rule, where the business allows what breaks it.
    Relax {
        #[serde(skip_serializing_if = "Option::is_none")]
        at: Option<At>,
    },
}

/// How much a run's proofs asked.
#[derive(Serialize)]
pub struct Questions {
    /// The questions the proofs came to.
    pub asked: usize,
    /// Those of them the solver was asked.
    pub solved: usize,
}

#[derive(Serialize)]
pub struct Report {
    pub engine: String,
    pub depth: u32,
    pub millis: u64,
    /// The models reached, each counted once.
    pub states: usize,
    /// The ones with nothing left to react: where the rules were looked at.
    pub settled: usize,
    pub transitions: usize,
    /// Every model within the depth was reached: the limit was not met.
    pub complete: bool,
    pub rules: Vec<RuleReport>,
    /// Code the engine did not run: what it reports says nothing of it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unread: Vec<String>,
    /// What the request chose to leave out, such as what an operator runs.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub left: Vec<String>,
    /// The same as data: each with the file and the line it is at, and what to write
    /// instead where that is known.
    #[serde(rename = "notRun", skip_serializing_if = "Vec::is_empty")]
    pub not_run: Vec<NotRun>,
    /// How many questions the proofs came to, and how many of them the solver was asked:
    /// the rest were asked before, in this run or one whose answers were kept.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub questions: Option<Questions>,
    /// What the proofs took for granted, where one leans on it and it is not shown.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub assumed: Vec<String>,
    /// The rules a proof settled that a search then broke: each stands `broken`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub refuted: Vec<String>,
    /// The rules each way of proving the request names in `alone` proves by itself.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub alone: BTreeMap<String, Vec<String>>,
    /// What a search sends: each command a caller can send with the values tried for each
    /// of its fields, and who sends them.
    #[serde(skip_serializing_if = "serde_json::Value::is_null")]
    pub tried: serde_json::Value,
    /// Calls of the model's handlers and rules a search made, each with what it was given
    /// and what it gave, where the request asks for some.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub samples: Vec<serde_json::Value>,
    /// What the commands sent came to, where the request asks: each event a command
    /// recorded, each rejection it was refused with and each state an instance came to be
    /// in, with the shortest sequence found that gets there.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reach: Option<Reach>,
    #[serde(skip)]
    pub reached: Vec<Reached>,
    /// What the search saw of each state it was asked to watch for: see `Model::watch`.
    #[serde(skip)]
    pub watched: Vec<Watched>,
}

/// A state a proof failed from, for a search to say whether it is reached: the aggregate,
/// and each field of its state the solver named. With `exact`, every field it named is one
/// a search can hold a state against.
pub struct Watch {
    pub aggregate: Sym,
    pub state: Vec<(Sym, Value)>,
    pub exact: bool,
    /// The state as a report says it.
    pub said: serde_json::Value,
}

/// What a search saw of a state it watched for.
#[derive(Clone, Default)]
pub struct Watched {
    /// The commands that reach it, where some sequence did.
    pub met: Option<Vec<String>>,
    /// What each field of the aggregate's state held, in the models reached.
    pub seen: Vec<(Sym, Seen)>,
}

/// The values one field took: the first few, and the least and the most of its numbers.
#[derive(Clone, Default)]
pub struct Seen {
    pub values: Vec<Value>,
    pub more: bool,
    pub least: Option<f64>,
    pub most: Option<f64>,
}

/// The most values of one field that are kept to be said.
pub const SEEN: usize = 12;

impl Seen {
    pub fn note(&mut self, value: &Value) {
        if let Value::Num(number) = value
            && !number.is_nan()
        {
            self.least = Some(self.least.map_or(*number, |least| least.min(*number)));
            self.most = Some(self.most.map_or(*number, |most| most.max(*number)));
        }
        if self.values.contains(value) {
            return;
        }
        if self.values.len() < SEEN {
            self.values.push(value.clone());
        } else {
            self.more = true;
        }
    }
}

/// What a search of everything the callers can send came to.
#[derive(Serialize)]
pub struct Reach {
    pub depth: u32,
    pub states: usize,
    /// Every model within the depth was looked at.
    pub complete: bool,
    pub reached: Vec<Reached>,
}

#[derive(Serialize)]
pub struct Reached {
    /// The aggregate that handles the command: none for one a decision implements.
    pub by: Option<String>,
    /// The command, by its tag: the aggregate again where this is a state it came to.
    pub command: String,
    /// `records`, `rejects` or `state`.
    pub kind: &'static str,
    pub tag: String,
    pub trace: Vec<String>,
}

impl Model {
    /// Whether what is sent here can come to something a rule still open reads.
    pub fn matters(&self, to: Sym) -> bool {
        self.relevant
            .as_ref()
            .is_none_or(|relevant| relevant.contains(&to))
    }

    /// What can come to something these rules read, each by its place in a report, given
    /// what a search saw lead to what. `None` where a rule reads something that is not known.
    ///
    /// `tight` follows only what writes: a reaction that sends something a command, and
    /// what it reacts to. Left out, what a reaction reads leads to what it sends too.
    /// A search that sends less finds no break that is not one: it only finds fewer.
    pub fn reaching(&self, leads: &[(String, String)], rules: &[usize], tight: bool) -> Option<Vec<Sym>> {
        let names = &self.program.names;
        let module = &self.program.module;
        let reactions: Vec<Sym> = self
            .policies
            .iter()
            .map(|one| one.name)
            .chain(self.sagas.iter().map(|one| one.name))
            .collect();
        // What reads: an aggregate or a view a reaction was seen to read is no write.
        let reads = |from: Sym, to: Sym| !reactions.contains(&from) && reactions.contains(&to);
        let mut edges: Vec<(Sym, Sym)> = leads
            .iter()
            .filter_map(|(from, to)| Some((names.find(from)?, names.find(to)?)))
            .filter(|(from, to)| !(tight && reads(*from, *to)))
            .collect();
        let all: Vec<Sym> = self.aggregates.iter().map(|one| one.name).collect();
        for reaction in &reactions {
            // The code a reaction is built with, and every function of the model it names.
            let mut code: Vec<&Expr> = module
                .layers
                .get(reaction)
                .into_iter()
                .chain(
                    module
                        .classes
                        .get(reaction)
                        .and_then(|one| one.definition.as_ref()),
                )
                .collect();
            if code.is_empty() {
                // One whose code is not had could send anything a command.
                edges.extend(all.iter().map(|to| (*reaction, *to)));
                continue;
            }
            let mut taken: Vec<Sym> = Vec::new();
            let mut at = 0;
            while at < code.len() {
                for (name, expr) in &module.consts {
                    if !taken.contains(name) && crate::prove::mentions(code[at], *name) {
                        taken.push(*name);
                        code.push(expr);
                    }
                }
                at += 1;
            }
            let named = |name: Sym| code.iter().any(|expr| crate::prove::mentions(expr, name));
            for aggregate in &self.aggregates {
                let sends = aggregate.commands.iter().any(|command| named(command.class));
                if sends || named(aggregate.name) {
                    edges.push((*reaction, aggregate.name));
                }
                if !tight && named(aggregate.name) {
                    edges.push((aggregate.name, *reaction));
                }
            }
            for rewrite in &self.rewrites {
                if named(rewrite.name) {
                    edges.push((*reaction, rewrite.of));
                }
            }
            for decision in &self.decisions {
                if named(decision.name) || named(decision.command.class) {
                    edges.push((*reaction, decision.name));
                }
            }
            for saga in &self.sagas {
                if saga.name != *reaction && named(saga.name) {
                    edges.push((*reaction, saga.name));
                }
            }
            if !tight {
                for view in &self.views {
                    if named(view.name) {
                        edges.push((view.name, *reaction));
                    }
                }
            }
        }
        for policy in &self.policies {
            edges.push((policy.from, policy.name));
        }
        for view in &self.views {
            edges.extend(view.from.iter().map(|from| (*from, view.name)));
        }
        for projection in &self.projections {
            edges.extend(projection.from.iter().map(|from| (*from, projection.name)));
        }
        for decision in &self.decisions {
            for (_, aggregate) in &decision.reads {
                edges.push((decision.name, *aggregate));
                if !tight {
                    edges.push((*aggregate, decision.name));
                }
            }
        }
        // What each of the rules reads.
        let before = self.rules.len() + self.eventually.len() + self.sometimes.len();
        let open = |at: usize| rules.contains(&at);
        let mut reached: Vec<Sym> = Vec::new();
        for (at, (_, rule)) in self
            .rules
            .iter()
            .chain(&self.eventually)
            .chain(&self.sometimes)
            .enumerate()
        {
            if open(at) {
                reached.extend(crate::prove::lists_read(rule)?);
            }
        }
        for (at, relation) in self.relations.iter().enumerate() {
            if open(before + at) {
                reached.extend(relation.over.iter().map(|(_, aggregate)| *aggregate));
            }
        }
        let mut place = before + self.relations.len();
        for check in &self.checks {
            if check.lifted.is_some() || check.helper {
                continue;
            }
            if open(place) {
                reached.push(check.of);
            }
            place += 1;
        }
        let mut at = 0;
        while at < reached.len() {
            let to = reached[at];
            for (from, into) in &edges {
                if *into == to && !reached.contains(from) {
                    reached.push(*from);
                }
            }
            at += 1;
        }
        reached.sort();
        reached.dedup();
        Some(reached)
    }
}

fn field(program: &Program, obj: &Obj, name: &str) -> Value {
    program
        .names
        .find(name)
        .and_then(|key| obj.get(key).cloned())
        .unwrap_or(Value::Undef)
}

/// A command as a request describes it: its class, and the values to try for each field.
fn command_of(program: &Program, command: &CommandRequest, source: &str) -> Result<Command, String> {
    let Some(class) = program.names.find(&command.name) else {
        return Err(format!(
            "{source} declares no command {}: export its class from there, or from a file it imports",
            command.name
        ));
    };
    let Some(declared) = program
        .module
        .classes
        .get(&class)
        .filter(|one| one.kind == Kind::Command)
    else {
        return Err(format!("{} is no command in {source}", command.name));
    };
    Ok(Command {
        class,
        tag: declared.tag,
        input: command.input.clone(),
        rejects: command.rejects.as_ref().map(|rejects| {
            rejects
                .iter()
                .filter_map(|name| program.names.find(name))
                .collect()
        }),
        caller: command.caller,
        fields: command
            .fields
            .iter()
            .map(|(name, values)| {
                Ok((
                    program.names.find(name).unwrap(),
                    values
                        .iter()
                        .map(|value| value_of(value, program))
                        .collect::<Result<_, _>>()?,
                ))
            })
            .collect::<Result<_, String>>()?,
    })
}

/// Whether a handler can read the time it runs at: it takes what carries it, which is
/// its parameter at `from`. One that takes its context apart and leaves the time out cannot.
fn timed(program: &Program, handler: &Value, from: usize) -> bool {
    match handler {
        Value::Fn(closure) => match closure.function.params.get(from) {
            None => false,
            Some(Pattern::Object(fields, rest)) => {
                rest.is_some()
                    || fields.iter().any(|(key, _)| match key {
                        Key::Named(key) => matches!(program.names.text(*key), "now" | "at" | "envelope"),
                        Key::Computed(_) => true,
                    })
            }
            Some(Pattern::Ignore) => false,
            Some(_) => true,
        },
        // A handler with routes: any of them.
        Value::Obj(routes) => routes.fields.iter().any(|(_, route)| timed(program, route, from)),
        Value::Undef | Value::Null => false,
        _ => true,
    }
}

/// A state as a platform keeps it. What `evolve` gives is written down through the state's
/// schema and read back: a field the schema does not declare is gone, and the rest are in
/// the order the schema declares them. A shape the schema does not say is left as it is.
pub fn kept(ty: &Type, value: &Value, names: &Names) -> Value {
    match (ty, value) {
        (Type::Struct { fields, names: known }, Value::Obj(obj)) => {
            let known = known.get_or_init(|| fields.keys().map(|name| names.find(name)).collect());
            // A state that is already what its schema keeps is kept as it is.
            let same = obj.class.is_none()
                && obj.fields.len() == fields.len()
                && obj
                    .fields
                    .iter()
                    .zip(known)
                    .all(|((name, _), known)| Some(*name) == *known)
                && fields
                    .values()
                    .all(|inner| !matches!(inner, Type::Struct { .. } | Type::Union { .. }));
            if same {
                return value.clone();
            }
            Value::Obj(Arc::new(Obj {
                class: None,
                fields: fields
                    .values()
                    .zip(known)
                    .filter_map(|(inner, name)| {
                        let name = (*name)?;
                        obj.get(name).map(|held| (name, kept(inner, held, names)))
                    })
                    .collect(),
            }))
        }
        (Type::Union { of }, Value::Obj(obj)) => {
            // The kind it is of is the one whose tag it carries.
            let tag = names.find("_tag").and_then(|tag| obj.get(tag));
            let kind = of.iter().find(|kind| match (kind, tag) {
                (Type::Struct { fields, .. }, Some(Value::Str(tag))) => matches!(
                    fields.get("_tag"),
                    Some(Type::Lit { value: serde_json::Value::String(named) }) if **named == **tag
                ),
                _ => false,
            });
            match kind {
                Some(kind) => kept(kind, value, names),
                None => value.clone(),
            }
        }
        _ => value.clone(),
    }
}

/// A number JSON has no way to write, as a request and a report name it:
/// `{"$number": "NaN"}`, and the same of `Infinity` and `-Infinity`.
pub fn unwritable(json: &serde_json::Value) -> Option<f64> {
    let fields = json.as_object()?;
    if fields.len() != 1 {
        return None;
    }
    match fields.get("$number")?.as_str()? {
        "NaN" => Some(f64::NAN),
        "Infinity" => Some(f64::INFINITY),
        "-Infinity" => Some(f64::NEG_INFINITY),
        _ => None,
    }
}

/// A value of the request: a whole number of any size is written `{"$bigint": "12"}`, and
/// something the library makes as the call that makes it, `{"$library": ["BigDecimal",
/// "make"], "args": [...]}`, which the library's own code is run for.
fn value_of(json: &serde_json::Value, program: &Program) -> Result<Value, String> {
    let names = &program.names;
    Ok(match json {
        serde_json::Value::String(text) => Value::str(text),
        serde_json::Value::Bool(value) => Value::Bool(*value),
        serde_json::Value::Number(number) => Value::Num(number.as_f64().unwrap_or(f64::NAN)),
        serde_json::Value::Array(items) => Value::Arr(Arc::new(
            items
                .iter()
                .map(|item| value_of(item, program))
                .collect::<Result<_, _>>()?,
        )),
        serde_json::Value::Object(_) if unwritable(json).is_some() => {
            Value::Num(unwritable(json).unwrap_or(f64::NAN))
        }
        serde_json::Value::Object(fields)
            if fields.len() == 1 && fields.get("$bigint").is_some_and(|digits| digits.is_string()) =>
        {
            let digits = fields["$bigint"].as_str().unwrap_or_default();
            Value::big(
                digits
                    .parse()
                    .map_err(|_| format!("{digits} is no whole number"))?,
            )
        }
        serde_json::Value::Object(fields) if fields.contains_key("$library") => {
            let call = fields["$library"]
                .as_array()
                .and_then(|call| match call.as_slice() {
                    [module, member] => Some((module.as_str()?, member.as_str()?)),
                    _ => None,
                })
                .ok_or("a value made by the library names no module and function")?;
            let function = program
                .library_of(names.met(call.0), names.met(call.1))
                .and_then(Result::ok)
                .ok_or_else(|| format!("the engine has no {}.{}", call.0, call.1))?;
            match fields.get("args") {
                None => function,
                Some(serde_json::Value::Array(args)) => {
                    let args = args
                        .iter()
                        .map(|arg| value_of(arg, program))
                        .collect::<Result<_, _>>()?;
                    program
                        .call(&function, args, 0, &mut None)
                        .map_err(|_| format!("{}.{} of what it was given does not run", call.0, call.1))?
                }
                Some(_) => return Err(format!("{}.{} is given no list", call.0, call.1)),
            }
        }
        serde_json::Value::Object(fields) => {
            let mut made: Vec<(Sym, Value)> = Vec::with_capacity(fields.len());
            for (name, value) in fields {
                if let Some(name) = names.find(name) {
                    made.push((name, value_of(value, program)?));
                }
            }
            // In the order it was written in, as the request gives it.
            made.dedup_by_key(|(name, _)| *name);
            Value::Obj(Arc::new(Obj {
                class: None,
                fields: made,
            }))
        }
        serde_json::Value::Null => Value::Null,
    })
}

/// Every name a value of the request holds is one the program can look up.
fn intern(json: &serde_json::Value, names: &mut Names) {
    match json {
        serde_json::Value::Array(items) => items.iter().for_each(|item| intern(item, names)),
        serde_json::Value::Object(fields) => {
            for (name, value) in fields {
                names.of(name);
                intern(value, names);
            }
        }
        _ => {}
    }
}

impl Model {
    pub fn load(request: &Request) -> Result<Model, String> {
        let source = std::fs::read_to_string(&request.source)
            .map_err(|error| format!("{}: {error}", request.source))?;
        let mut names = Names::default();
        let mut module = lower::module(&source, &request.source, 0, &mut names)?;
        let name_of = |path: &std::path::Path| {
            path.file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_default()
        };
        module.files.push(name_of(std::path::Path::new(&request.source)));
        // A model is declared across files: each one it imports by a path of its own is
        // read too, and what they declare is one namespace.
        let mut read = std::collections::BTreeSet::from([std::path::PathBuf::from(&request.source)]);
        let mut waiting: Vec<(std::path::PathBuf, String)> = module
            .imports
            .iter()
            .map(|from| (std::path::PathBuf::from(&request.source), from.clone()))
            .collect();
        while let Some((by, from)) = waiting.pop() {
            let path = by.parent().unwrap_or(std::path::Path::new(".")).join(&from);
            let Ok(path) = path.canonicalize() else { continue };
            if !read.insert(path.clone()) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else {
                continue;
            };
            let other = lower::module(
                &text,
                &path.to_string_lossy(),
                module.files.len() as u32,
                &mut names,
            )?;
            module.files.push(name_of(&path));
            waiting.extend(other.imports.iter().map(|from| (path.clone(), from.clone())));
            module.absorb(other);
        }
        // Every name a request gives is one the program can look up.
        for aggregate in &request.aggregates {
            for command in &aggregate.commands {
                for (name, values) in &command.fields {
                    names.of(name);
                    values.iter().for_each(|value| intern(value, &mut names));
                }
            }
        }
        for values in request.contexts.values() {
            values.iter().for_each(|value| intern(value, &mut names));
        }
        for rewrite in &request.rewrites {
            for (name, values) in &rewrite.fields {
                names.of(name);
                values.iter().for_each(|value| intern(value, &mut names));
            }
        }
        for decision in &request.decisions {
            for (name, values) in &decision.command.fields {
                names.of(name);
                values.iter().for_each(|value| intern(value, &mut names));
            }
            decision.reads.keys().for_each(|name| {
                names.of(name);
            });
        }
        for operations in request.externals.values() {
            for (operation, answers) in operations {
                names.of(operation);
                answers
                    .success
                    .iter()
                    .chain(&answers.errors)
                    .for_each(|value| intern(value, &mut names));
            }
        }
        for view in &request.views {
            view.declared.iter().flatten().for_each(|tag| {
                names.of(tag);
            });
        }
        for name in [
            "before",
            "after",
            "cause",
            "reasons",
            "error",
            "value",
            "record",
            "envelope",
            "aggregate",
        ] {
            names.of(name);
        }
        names.of("now");
        names.of("at");
        names.of("source");
        names.of("event");
        names.of("key");
        names.of("aggregate");
        names.of("state");
        names.of("events");
        let mut program = Program::new(names, module);
        for aggregate in &request.aggregates {
            let events = aggregate.events.iter().map(|one| (&one.name, Some(&one.input)));
            let commands = aggregate
                .commands
                .iter()
                .map(|one| (&one.name, one.input.as_ref()));
            for (name, shape) in events.chain(commands) {
                if let (Some(class), Some(shape)) = (program.names.find(name), shape) {
                    program.shapes.insert(class, shape.clone());
                }
            }
        }
        let stopped = |stop: Stop, what: &str| match stop {
            Stop::Unread(unread) => program.place(&unread),
            _ => format!("{what} does not build"),
        };
        let definition = |name: &str| -> Result<Arc<Obj>, String> {
            let class = program
                .names
                .find(name)
                .and_then(|sym| program.module.classes.get(&sym));
            let Some(expr) = class.and_then(|declared| declared.definition.as_ref()) else {
                return Err(format!(
                    "{} declares no {name}: pass the file that declares it as `source`, and export it from there",
                    request.source
                ));
            };
            // Only what an engine runs is built: a schema is declared with much it never reads.
            let Expr::Object(fields) = expr else {
                return Err(format!(
                    "{name} is declared with something that is no object: write its definition where it is declared, `{{ … }}`"
                ));
            };
            let read = |key: Sym| {
                matches!(
                    program.names.text(key),
                    "decide"
                        | "evolve"
                        | "events"
                        | "rollup"
                        | "keyOf"
                        | "initial"
                        | "invariants"
                        | "transitions"
                        | "emit"
                        | "eventually"
                        | "sometimes"
                        | "relations"
                )
            };
            let mut built: Vec<(Sym, Value)> = Vec::new();
            let mut set = |key: Sym, value: Value| match built.iter_mut().find(|(name, _)| *name == key) {
                Some(slot) => slot.1 = value,
                None => built.push((key, value)),
            };
            for field in fields {
                match field {
                    Field::One(key, expr) if read(*key) => {
                        let value = program
                            .eval(expr, &Env::default(), &mut None)
                            .map_err(|stop| stopped(stop, name))?;
                        set(*key, value);
                    }
                    // A definition spread in from elsewhere: what of it an engine runs is taken.
                    // One the engine cannot read whole declares nothing it runs here.
                    Field::Spread(expr) => {
                        if let Ok(Value::Obj(spread)) = program.eval(expr, &Env::default(), &mut None) {
                            for (key, value) in &spread.fields {
                                if read(*key) {
                                    set(*key, value.clone());
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
            Ok(Arc::new(Obj {
                class: None,
                fields: built,
            }))
        };

        let mut checks: Vec<Check> = Vec::new();
        let mut aggregates = Vec::new();
        for requested in &request.aggregates {
            let defined = definition(&requested.name)?;
            let Value::Obj(evolve) = field(&program, &defined, "evolve") else {
                return Err(format!(
                    "{} has no evolve written where it is declared: write `evolve: {{ … }}` in its definition, with a function for each event",
                    requested.name
                ));
            };
            // One that decides nothing alone has no `decide`: a decision records on it.
            let decide = match field(&program, &defined, "decide") {
                Value::Obj(decide) => decide,
                _ => Arc::new(Obj {
                    class: None,
                    fields: Vec::new(),
                }),
            };
            let mut commands = Vec::new();
            for command in &requested.commands {
                commands.push(command_of(&program, command, &request.source)?);
            }
            for (key, transition) in [("invariants", false), ("transitions", true)] {
                if let Value::Obj(declared) = field(&program, &defined, key) {
                    for (name, rule) in &declared.fields {
                        checks.push(Check {
                            name: format!("{}.{}", requested.name, program.names.text(*name)),
                            of: program.names.find(&requested.name).unwrap(),
                            transition,
                            rule: rule.clone(),
                            lifted: None,
                            helper: false,
                            eventual: false,
                        });
                    }
                }
            }
            aggregates.push(Aggregate {
                name: program.names.find(&requested.name).unwrap(),
                initial: field(&program, &defined, "initial"),
                key_of: field(&program, &defined, "keyOf"),
                decide,
                evolve,
                commands,
                state: requested.state.clone(),
                closed: requested.closed,
                events: requested
                    .events
                    .iter()
                    .filter_map(|event| {
                        let class = program.names.find(&event.name)?;
                        let declared = program.module.classes.get(&class)?;
                        Some((class, declared.tag, event.input.clone()))
                    })
                    .collect(),
            });
        }

        // A Layer is built once: what it gives is the function that handles each event or run.
        let handler = |name: &str| -> Result<Value, String> {
            let Some(layer) = program
                .names
                .find(name)
                .and_then(|sym| program.module.layers.get(&sym))
            else {
                return Err(format!(
                    "{} has no {name}.toLayer(...): write its handler as one, in the file `source` names or one it imports",
                    request.source
                ));
            };
            let built = program
                .eval(layer, &Env::default(), &mut None)
                .map_err(|stop| stopped(stop, name))?;
            program
                .perform(&built, 0, &mut None)
                .map_err(|stop| stopped(stop, name))
        };
        // One whose Layer the engine does not build is left out, and the report says so:
        // what it would have done is not run.
        let mut unbuilt: Vec<String> = request.notes.clone();
        let mut handler = |name: &str| match handler(name) {
            Ok(handler) => handler,
            Err(why) => {
                unbuilt.push(format!("{name} is left out: {why}"));
                Value::Undef
            }
        };
        let mut policies = Vec::new();
        let mut astray: Vec<String> = Vec::new();
        for requested in &request.policies {
            let sym = |name: &str| {
                program
                    .names
                    .find(name)
                    .ok_or_else(|| format!(
                    "{} declares no {name}: pass the file that declares it as `source`, and export it from there",
                    request.source
                ))
            };
            let name = sym(&requested.name)?;
            let mut handler = handler(&requested.name);
            let key = requested.key.as_ref().and_then(|key| program.names.find(key));
            let mut key_of = Arc::new(Obj {
                class: None,
                fields: Vec::new(),
            });
            if requested.keyed {
                match definition(&requested.name).map(|defined| field(&program, &defined, "keyOf")) {
                    Ok(Value::Obj(routes)) => key_of = routes,
                    Ok(Value::Undef) => {}
                    // Which events it takes one at a time is not known: it is not run.
                    other => {
                        let why = other
                            .err()
                            .unwrap_or_else(|| "its keyOf is no object".to_string());
                        astray.push(format!("{} is left out: {why}", requested.name));
                        handler = Value::Undef;
                    }
                }
            }
            for from in &requested.from {
                let recorded = request.aggregates.iter().find(|one| one.name == *from);
                if recorded.is_none() && !request.views.iter().any(|one| one.name == *from) {
                    astray.push(format!(
                        "{} is left out: it reacts to {from}, which is no aggregate or view of the model",
                        requested.name
                    ));
                    continue;
                }
                let on = requested
                    .on
                    .iter()
                    // An event one source of several does not record comes from another.
                    .filter(|class| {
                        requested.from.len() == 1
                            || recorded.is_none_or(|one| one.events.iter().any(|event| event.name == **class))
                    })
                    .map(|class| sym(class))
                    .collect::<Result<_, _>>()?;
                policies.push(Reaction {
                    name,
                    from: sym(from)?,
                    split: requested.from.len() > 1,
                    on,
                    keyed: requested.keyed,
                    key,
                    own: requested.own.contains(from),
                    key_of: key_of.clone(),
                    handler: handler.clone(),
                });
            }
        }
        let mut sagas = Vec::new();
        let mut unstarted: Vec<String> = Vec::new();
        unstarted.append(&mut astray);
        let mut left: Vec<String> = Vec::new();
        for name in &request.sagas {
            let Some(sym) = program.names.find(name) else {
                return Err(format!(
                    "{} declares no {name}: pass the file that declares it as `source`, and export it from there",
                    request.source
                ));
            };
            // A saga nothing in the model starts is one an operator starts.
            let started = program
                .module
                .layers
                .iter()
                .any(|(other, layer)| *other != sym && crate::prove::mentions(layer, sym))
                || program
                    .module
                    .consts
                    .iter()
                    .any(|(_, value)| crate::prove::mentions(value, sym));
            // An operator starts it where a search runs what an operator runs.
            let starts: Vec<Arc<str>> = match request.starts.get(name) {
                Some(keys) if !started && request.run_rewrites => {
                    keys.iter().map(|key| Arc::from(key.as_str())).collect()
                }
                _ => Vec::new(),
            };
            let handler = handler(name);
            if !started && starts.is_empty() && !matches!(handler, Value::Undef) {
                if request.run_rewrites {
                    // Nothing was given to start it for: it is code that was not run.
                    unstarted.push(format!(
                        "{name} is not started: nothing in the model starts it, and no key was made to start it for"
                    ));
                } else {
                    left.push(format!(
                        "{name} is not started: nothing in the model starts it, and what an operator runs is left out"
                    ));
                }
            }
            sagas.push(Saga {
                name: sym,
                handler,
                starts,
            });
        }

        let sym = |name: &str| {
            program
                .names
                .find(name)
                .ok_or_else(|| format!(
                    "{} declares no {name}: pass the file that declares it as `source`, and export it from there",
                    request.source
                ))
        };
        let mut decisions = Vec::new();
        for requested in &request.decisions {
            let defined = definition(&requested.name)?;
            if let Value::Obj(declared) = field(&program, &defined, "transitions") {
                for (name, rule) in &declared.fields {
                    checks.push(Check {
                        name: format!("{}.{}", requested.name, program.names.text(*name)),
                        of: sym(&requested.name)?,
                        transition: true,
                        rule: rule.clone(),
                        lifted: None,
                        helper: false,
                        eventual: false,
                    });
                }
            }
            decisions.push(Decision {
                name: sym(&requested.name)?,
                command: command_of(&program, &requested.command, &request.source)?,
                reads: requested
                    .reads
                    .iter()
                    .map(|(name, aggregate)| Ok((sym(name)?, sym(aggregate)?)))
                    .collect::<Result<_, String>>()?,
                key_of: field(&program, &defined, "keyOf"),
                decide: field(&program, &defined, "decide"),
            });
        }
        // What a view or a projection reads is an aggregate of the model or one of its views.
        let known = |name: &String| {
            request.aggregates.iter().any(|one| &one.name == name)
                || request.views.iter().any(|one| &one.name == name)
        };
        let part = |defined: &Obj, name: &str| match field(&program, defined, name) {
            Value::Obj(obj) => obj,
            _ => Arc::new(Obj {
                class: None,
                fields: Vec::new(),
            }),
        };
        let mut views = Vec::new();
        for requested in &request.views {
            let Ok(defined) = definition(&requested.name) else {
                unbuilt.push(format!(
                    "{} is left out: the engine did not find what it declares",
                    requested.name
                ));
                continue;
            };
            if let Some(source) = requested.from.iter().find(|name| !known(name)) {
                unbuilt.push(format!(
                    "{} is left out: it reads {source}, which is no aggregate or view of the model",
                    requested.name
                ));
                continue;
            }
            views.push(View {
                name: sym(&requested.name)?,
                key: requested.key.as_ref().map(|key| sym(key)).transpose()?,
                from: requested
                    .from
                    .iter()
                    .map(|name| sym(name))
                    .collect::<Result<_, String>>()?,
                own: requested
                    .own
                    .iter()
                    .filter_map(|name| program.names.find(name))
                    .collect(),
                stateful: requested.stateful,
                state: requested.state.clone(),
                initial: field(&program, &defined, "initial"),
                evolve: part(&defined, "evolve"),
                emit: part(&defined, "emit"),
                key_of: part(&defined, "keyOf"),
                declared: requested
                    .declared
                    .as_ref()
                    .map(|tags| tags.iter().map(|tag| sym(tag)).collect::<Result<_, String>>())
                    .transpose()?,
            });
        }
        // A view that reads one the engine left out is left out with it.
        loop {
            let gone = views.iter().position(|view: &View| {
                view.from.iter().any(|source| {
                    request
                        .views
                        .iter()
                        .any(|one| program.names.find(&one.name) == Some(*source))
                        && !views.iter().any(|one| one.name == *source)
                })
            });
            let Some(at) = gone else { break };
            let view = views.remove(at);
            unbuilt.push(format!(
                "{} is left out: it reads a view the engine left out",
                program.names.text(view.name)
            ));
        }
        let mut projections = Vec::new();
        for requested in &request.projections {
            let from: Result<Vec<Sym>, String> = requested.from.iter().map(|name| sym(name)).collect();
            let on: Result<Vec<Sym>, String> = requested.on.iter().map(|name| sym(name)).collect();
            let reads = requested.from.iter().all(|name| {
                request.aggregates.iter().any(|one| &one.name == name)
                    || views.iter().any(|one| program.names.find(name) == Some(one.name))
            });
            match (from, on, program.names.find(&requested.name), reads) {
                (Ok(from), Ok(on), Some(name), true) => {
                    let key_of = match definition(&requested.name) {
                        Ok(defined) => part(&defined, "keyOf"),
                        Err(_) => Arc::new(Obj {
                            class: None,
                            fields: Vec::new(),
                        }),
                    };
                    let key = requested.key.as_ref().and_then(|key| program.names.find(key));
                    let own: Vec<Sym> = requested
                        .own
                        .iter()
                        .filter_map(|name| program.names.find(name))
                        .collect();
                    let plain =
                        key_of.fields.is_empty() && key.is_some() && from.iter().all(|one| Some(*one) == key);
                    projections.push(Projection {
                        name,
                        from,
                        own,
                        on,
                        key_of,
                        plain,
                    })
                }
                _ => unbuilt.push(format!(
                    "{} is left out: it reads something the engine did not find",
                    requested.name
                )),
            }
        }
        let mut externals = Vec::new();
        for (system, operations) in &request.externals {
            for (operation, answers) in operations {
                let read = |values: &[serde_json::Value]| -> Result<Vec<Value>, String> {
                    values.iter().map(|value| value_of(value, &program)).collect()
                };
                externals.push((
                    sym(system)?,
                    program.names.find(operation).unwrap(),
                    read(&answers.success)?,
                    read(&answers.errors)?,
                ));
            }
        }
        let model = definition(&request.model)?;
        let wanted = |name: &str| {
            request
                .rules
                .as_ref()
                .is_none_or(|wanted| wanted.iter().any(|one| one == name))
        };
        let sometimes: Vec<(String, Value)> = match field(&program, &model, "sometimes") {
            Value::Obj(obj) => obj
                .fields
                .iter()
                .map(|(name, rule)| (program.names.text(*name).to_string(), rule.clone()))
                .filter(|(name, _)| wanted(name))
                .collect(),
            _ => Vec::new(),
        };
        let mut relations: Vec<Relation> = Vec::new();
        if let Value::Obj(declared) = field(&program, &model, "relations") {
            for (name, relation) in &declared.fields {
                let name = program.names.text(*name).to_string();
                if !wanted(&name) {
                    continue;
                }
                let Value::Obj(relation) = relation else {
                    unbuilt.push(format!("{name} is left out: a relation the engine does not read"));
                    continue;
                };
                let over: Option<Vec<(Sym, Sym)>> = match field(&program, relation, "over") {
                    Value::Obj(over) => over
                        .fields
                        .iter()
                        .map(|(key, aggregate)| match aggregate {
                            Value::Lib(inner) => match &**inner {
                                Lib::Class(aggregate) => Some((*key, *aggregate)),
                                _ => None,
                            },
                            _ => None,
                        })
                        .collect(),
                    _ => None,
                };
                match over {
                    Some(over) => relations.push(Relation {
                        name,
                        over,
                        holds: field(&program, relation, "holds"),
                    }),
                    None => unbuilt.push(format!(
                        "{name} is left out: it is over something that is no aggregate"
                    )),
                }
            }
        }
        let eventually = match field(&program, &model, "eventually") {
            Value::Obj(obj) => obj
                .fields
                .iter()
                .map(|(name, rule)| (program.names.text(*name).to_string(), rule.clone()))
                .filter(|(name, _)| request.rules.as_ref().is_none_or(|wanted| wanted.contains(name)))
                .collect(),
            _ => Vec::new(),
        };
        let invariants = match field(&program, &model, "invariants") {
            Value::Obj(obj) => obj,
            _ => Arc::new(Obj {
                class: None,
                fields: Vec::new(),
            }),
        };
        let rules: Vec<(String, Value)> = invariants
            .fields
            .iter()
            .map(|(name, rule)| (program.names.text(*name).to_string(), rule.clone()))
            .filter(|(name, _)| request.rules.as_ref().is_none_or(|wanted| wanted.contains(name)))
            .collect();
        let contexts = request
            .contexts
            .iter()
            .filter_map(|(name, values)| {
                program.names.find(name).map(|sym| {
                    values
                        .iter()
                        .map(|value| value_of(value, &program))
                        .collect::<Result<Vec<_>, _>>()
                        .map(|values| (sym, values))
                })
            })
            .collect::<Result<_, String>>()?;
        // Time passing changes nothing where nothing reads it: it is not searched then.
        let reads = |handlers: &Obj, from: usize| {
            handlers
                .fields
                .iter()
                .any(|(_, handler)| timed(&program, handler, from))
        };
        let timed = aggregates
            .iter()
            .any(|one: &Aggregate| reads(&one.decide, 2) || reads(&one.evolve, 2))
            || decisions
                .iter()
                .any(|one: &Decision| timed(&program, &one.decide, 2))
            || views
                .iter()
                .any(|one: &View| reads(&one.evolve, 2) || reads(&one.emit, 1) || reads(&one.key_of, 0));
        let times = match (timed, request.times.is_empty()) {
            (true, false) => request.times.clone(),
            _ => vec![0.0],
        };
        // A rule of the model that says one thing of every instance's state holds wherever that
        // thing holds of each state: it is proved as what the aggregate would declare of itself.
        for (at, (name, rule)) in rules.iter().enumerate() {
            let known: Vec<Sym> = aggregates.iter().map(|one: &Aggregate| one.name).collect();
            if let Some((aggregate, of_state)) = crate::reads::of_each(&program.names, rule, &known) {
                checks.push(Check {
                    name: name.clone(),
                    of: aggregate,
                    transition: false,
                    rule: of_state,
                    lifted: Some(at),
                    helper: false,
                    eventual: false,
                });
            }
        }
        // What holds in the end, said of every instance's state, is lifted the same way: its
        // place is past the rules that hold wherever nothing is left to react.
        for (at, (name, rule)) in eventually.iter().enumerate() {
            let known: Vec<Sym> = aggregates.iter().map(|one: &Aggregate| one.name).collect();
            if let Some((aggregate, of_state)) = crate::reads::of_each(&program.names, rule, &known) {
                checks.push(Check {
                    name: name.clone(),
                    of: aggregate,
                    transition: false,
                    rule: of_state,
                    lifted: Some(rules.len() + at),
                    helper: false,
                    eventual: true,
                });
            }
        }
        // What a rule says of one kind of state often holds because an earlier kind was so
        // too: a done job asked for something because an asked one did. The same rule, said
        // of each other kind that has what the rule reads, is tried beside it.
        let tag = program.tag;
        let mut helpers = Vec::new();
        for check in checks.iter().filter(|check| !check.transition) {
            let Some(aggregate) = aggregates.iter().find(|one: &&Aggregate| one.name == check.of) else {
                continue;
            };
            let Some(Type::Union { of }) = &aggregate.state else {
                continue;
            };
            let kinds: Vec<(&str, &indexmap::IndexMap<String, Type>)> = of
                .iter()
                .filter_map(|kind| match kind {
                    Type::Struct { fields, .. } => match fields.get("_tag") {
                        Some(Type::Lit {
                            value: serde_json::Value::String(name),
                        }) => Some((name.as_str(), fields)),
                        _ => None,
                    },
                    _ => None,
                })
                .collect();
            for (said, has) in &kinds {
                for (other, holds) in &kinds {
                    let fits = said != other
                        && has.len() > 1
                        && has
                            .iter()
                            .all(|(key, ty)| key == "_tag" || holds.get(key) == Some(ty));
                    if !fits {
                        continue;
                    }
                    let state = program.names.met("a state");
                    let given = Expr::Object(vec![
                        Field::Spread(Expr::Var(state, 0)),
                        Field::One(tag, Expr::Lit(Value::str(said))),
                    ]);
                    let body = Expr::Cond(
                        Box::new(Expr::Binary(
                            Binary::Ne,
                            Box::new(Expr::Member(Box::new(Expr::Var(state, 0)), tag)),
                            Box::new(Expr::Lit(Value::str(other))),
                        )),
                        Box::new(Expr::Lit(Value::Bool(true))),
                        Box::new(Expr::Call(
                            Box::new(Expr::Lit(check.rule.clone())),
                            vec![given],
                            0,
                        )),
                    );
                    helpers.push(Check {
                        name: format!("{} of {other}", check.name),
                        of: check.of,
                        transition: false,
                        rule: Value::Fn(Arc::new(Closure {
                            function: Arc::new(Function {
                                params: vec![Pattern::Name(state)],
                                rest: None,
                                body: Body::Expr(body),
                                generator: false,
                                written: 0,
                            }),
                            env: Env::default(),
                        })),
                        lifted: None,
                        helper: true,
                        eventual: false,
                    });
                }
            }
        }
        checks.extend(helpers);
        // A rule is often kept only because of something nobody wrote down: an account is
        // never overdrawn because what is held of it is never more than it has. Simple
        // things of that kind are tried beside the rules an aggregate declares, of the whole
        // numbers each kind of its state holds: that one is not below nothing, and that one
        // is not above another. Each is kept only where every writer keeps it, as a rule
        // tried for another kind is, and none is tried of an aggregate that declares nothing.
        let mut guessed = Vec::new();
        for aggregate in &aggregates {
            if !checks.iter().any(|check| check.of == aggregate.name) {
                continue;
            }
            let kinds: Vec<(Option<&str>, &indexmap::IndexMap<String, Type>)> = match &aggregate.state {
                Some(Type::Struct { fields, .. }) => vec![(None, fields)],
                Some(Type::Union { of }) => of
                    .iter()
                    .filter_map(|kind| match kind {
                        Type::Struct { fields, .. } => match fields.get("_tag") {
                            Some(Type::Lit {
                                value: serde_json::Value::String(name),
                            }) => Some((Some(name.as_str()), fields)),
                            _ => None,
                        },
                        _ => None,
                    })
                    .collect(),
                _ => Vec::new(),
            };
            let state = program.names.met("a state");
            let field = |name: &str| Expr::Member(Box::new(Expr::Var(state, 0)), program.names.met(name));
            let mut made: Vec<(String, Expr)> = Vec::new();
            for (kind, fields) in &kinds {
                let whole: Vec<(&String, Option<f64>)> = fields
                    .iter()
                    .filter_map(|(name, ty)| match ty {
                        Type::Num {
                            int: true, min, xmin, ..
                        } => Some((name, min.or(xmin.map(|bound| bound + 1.0)))),
                        _ => None,
                    })
                    .collect();
                let mut said: Vec<(String, Expr)> = Vec::new();
                for (name, least) in &whole {
                    // What its schema says already is nothing to try.
                    if least.is_none_or(|least| least < 0.0) {
                        said.push((
                            format!("{name} is not below nothing"),
                            Expr::Binary(
                                Binary::Ge,
                                Box::new(field(name)),
                                Box::new(Expr::Lit(Value::Num(0.0))),
                            ),
                        ));
                    }
                }
                for (one, _) in &whole {
                    for (other, _) in &whole {
                        if one != other {
                            said.push((
                                format!("{one} is not above {other}"),
                                Expr::Binary(Binary::Le, Box::new(field(one)), Box::new(field(other))),
                            ));
                        }
                    }
                }
                for (what, holds) in said {
                    made.push(match kind {
                        None => (what, holds),
                        Some(kind) => (
                            format!("{what}, of {kind}"),
                            Expr::Cond(
                                Box::new(Expr::Binary(
                                    Binary::Ne,
                                    Box::new(Expr::Member(Box::new(Expr::Var(state, 0)), tag)),
                                    Box::new(Expr::Lit(Value::str(kind))),
                                )),
                                Box::new(Expr::Lit(Value::Bool(true))),
                                Box::new(holds),
                            ),
                        ),
                    });
                }
            }
            // Each one more is asked of every way through every command.
            if made.len() > GUESSES {
                continue;
            }
            for (what, body) in made {
                guessed.push(Check {
                    name: format!("{}: {what}", program.names.text(aggregate.name)),
                    of: aggregate.name,
                    transition: false,
                    rule: Value::Fn(Arc::new(Closure {
                        function: Arc::new(Function {
                            params: vec![Pattern::Name(state)],
                            rest: None,
                            body: Body::Expr(body),
                            generator: false,
                            written: 0,
                        }),
                        env: Env::default(),
                    })),
                    lifted: None,
                    helper: true,
                    eventual: false,
                });
            }
        }
        checks.extend(guessed);
        // An instance keeps what it recorded only where a rule can read it, or a projection
        // is given it: a model that keeps every history never runs out of new ones.
        let named: Vec<Sym> = aggregates.iter().map(|one: &Aggregate| one.name).collect();
        let read = crate::reads::histories(&program.module, &named, &program.names);
        let mut rewrites = Vec::new();
        let mut unread_rewrites = Vec::new();
        for requested in &request.rewrites {
            let Some(of) = program.names.find(&requested.of) else {
                continue;
            };
            let read = program
                .names
                .find(&requested.name)
                .zip(definition(&requested.name).ok());
            match read {
                Some((name, defined)) => rewrites.push(Rewrite {
                    name,
                    of,
                    delete: requested.delete,
                    input: requested.input.clone(),
                    fields: requested
                        .fields
                        .iter()
                        .filter_map(|(name, values)| {
                            let values = values
                                .iter()
                                .map(|value| value_of(value, &program))
                                .collect::<Result<Vec<_>, _>>();
                            program
                                .names
                                .find(name)
                                .map(|name| values.map(|values| (name, values)))
                        })
                        .collect::<Result<_, String>>()?,
                    handlers: match field(&program, &defined, "events") {
                        Value::Obj(handlers) => handlers,
                        _ => Arc::new(Obj {
                            class: None,
                            fields: Vec::new(),
                        }),
                    },
                }),
                None => unread_rewrites.push(of),
            }
        }
        let compactions: Vec<(Sym, Option<Value>)> = request
            .compactions
            .iter()
            .filter_map(|requested| {
                let of = program.names.find(&requested.of)?;
                let rollup = definition(&requested.name)
                    .ok()
                    .map(|defined| field(&program, &defined, "rollup"))
                    .filter(|rollup| matches!(rollup, Value::Fn(_)));
                Some((of, rollup))
            })
            .collect();
        // A search runs each rewrite and compaction. Where a view or a projection is built
        // from the events a rewrite changes, each is built again from what every instance
        // recorded, in the order it was recorded. A compaction there is not run: what was
        // built stays as it was, and is no longer what the events left would build.
        let built = |name: &Sym| {
            views.iter().any(|one: &View| one.from.contains(name))
                || projections.iter().any(|one: &Projection| one.from.contains(name))
        };
        let rewritten: Vec<Sym> = named
            .iter()
            .copied()
            .filter(|name| {
                request.run_rewrites
                    && (rewrites.iter().any(|one: &Rewrite| one.of == *name)
                        || (!built(name)
                            && compactions
                                .iter()
                                .any(|(of, rollup): &(Sym, Option<Value>)| of == name && rollup.is_some())))
            })
            .collect();
        let replayed: Vec<Sym> = rewritten.iter().copied().filter(|name| built(name)).collect();
        unbuilt.append(&mut unstarted);
        for name in &named {
            if request.run_rewrites && built(name) && compactions.iter().any(|(of, _)| of == name) {
                unbuilt.push(format!(
                    "what compacts {} is not run in a search: a view or a projection is built from its events",
                    program.names.text(*name)
                ));
            }
        }
        let histories: Vec<Sym> = named
            .iter()
            .copied()
            .filter(|name| {
                rewritten.contains(name)
                    || read.all
                    || read.read.contains(name)
                    || projections
                        .iter()
                        .any(|one: &Projection| one.plain && one.from.contains(name))
            })
            .collect();
        Ok(Model {
            run_rewrites: request.run_rewrites,
            replayed,
            unordered: Vec::new(),
            telling: Vec::new(),
            rewritten,
            checker: request.checker.clone().unwrap_or_else(|| "warpspec".to_string()),
            compactions,
            rewrites,
            unread_rewrites,
            context_types: request
                .context_types
                .iter()
                .filter_map(|(name, ty)| program.names.find(name).map(|sym| (sym, ty.clone())))
                .collect(),
            histories,
            versioned: program.module.versioned,
            samples: request.samples,
            lagged: views
                .iter()
                .map(|view| {
                    let readers: Vec<Sym> = program
                        .module
                        .layers
                        .iter()
                        .filter(|(_, built)| crate::prove::mentions(built, view.name))
                        .map(|(reaction, _)| *reaction)
                        .collect();
                    (view.name, readers)
                })
                .filter(|(_, readers)| !readers.is_empty())
                .collect(),
            times,
            walks: request.walks,
            seed: request.seed,
            faults: request.faults,
            checks,
            decisions,
            views,
            projections,
            externals,
            eventually,
            sometimes,
            relations,
            contexts,
            unbuilt,
            left,
            program,
            aggregates,
            policies,
            sagas,
            rules,
            depth: request.depth,
            limit: request.limit,
            open: request.open,
            reach: false,
            settled: Vec::new(),
            relevant: None,
            sent: None,
            watch: Vec::new(),
        })
    }
}
