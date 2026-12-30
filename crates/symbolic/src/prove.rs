//! Proofs of the rules an aggregate declares of itself.
//!
//! A search holds a rule against the models it reaches. A proof holds it
//! against every one: it takes any state the aggregate's rules allow and any
//! command, runs `decide` and `evolve` on them, and asks a solver whether the
//! rule can be false after. The state and the command are not values but
//! names for any value, so running the code builds what the solver is asked.
//!
//! Only what is certain is called proved. Code this does not run, a writer it
//! does not know of, a solver that is not there or does not answer: each
//! leaves the rule as the search left it.
//!
//! What is made of code here may allow more than JavaScript does, and never less. Read
//! `AGENTS.md` beside this crate before changing how anything is read, and add its cases to
//! `packages/domain/test/support/proofs.ts`: `ProofConformance.test.ts` holds each to
//! what JavaScript makes of it.

use crate::eval::{Program, binary};
use crate::ir::*;
use crate::lists::{self, Base, Lists, What};
use crate::lower::Kind;
use crate::model::{Aggregate, Model, Telling, Type};
use std::io::Write;
use std::process::{Command as Process, Stdio};
use std::sync::Arc;

/// Why running stopped. `Unproved` is said to nobody, since unproved is where every rule
/// starts. `Rejected` is a handler that failed with a rejection: it recorded nothing.
enum No {
    Unproved,
    Rejected,
    /// A command a reaction sent was refused, with a rejection of this class.
    Refused(Sym),
    /// This way through a step goes no further: there is nothing more to ask of it.
    Stop,
    /// A saga waits here for what it has not been given: it does no more until it is.
    Wait,
}
type P<T> = Result<T, No>;

/// A value while code is run on names for values.
#[derive(Clone)]
enum S {
    /// A value that is known whole.
    Val(Value),
    /// What the solver knows as a truth, a number or a text: its term, and for a number
    /// whether it is whole.
    Bool(String),
    Num(String, bool),
    /// A `bigint` the solver knows as a whole number of any size.
    Big(String),
    /// A `BigDecimal` the solver knows as the exact number it is, and its scale: what the
    /// contract of `effect/BigDecimal` says each function makes of the two.
    Dec(String, String),
    Str(String),
    Obj(Arc<SObj>),
    Arr(Arc<Vec<S>>),
    Fn(Arc<Function>, Scope),
    /// A generator function called and not yet run: `yield*` runs it.
    Effect(Arc<Function>, Scope, Vec<S>),
    /// `optic.modify(change)`, where `change` was written where it is used: called with a
    /// value, it changes the part the optic leads to.
    Modify(Vec<Step>, Box<S>),
    /// A list only part of which is known: the model's instances, or what one recorded.
    List(Arc<SList>),
    /// Something a reaction does, not yet done, and a step given to `pipe`.
    Eff(Arc<SEff>),
    Op(Arc<SOp>),
}

/// What a reaction does, with what it is given standing for any value.
enum SEff {
    Send(Sym, S),
    /// A saga started under a key, with what it is given.
    Start(Sym, S, S),
    Piped(S, Vec<S>),
    /// Something a saga runs when it ends, given how it ended.
    Finalizer(S),
    /// One run of a saga, by its key: something to signal.
    Handle(Sym, S),
    /// A run of a saga given what it waits for under a name.
    Signal(Sym, S, Arc<str>, S),
    /// A command sent to an aggregate some time from now.
    Schedule(Sym, S),
}

/// One key of a view a step is on: what it held before, where it held anything, and after.
#[derive(Clone)]
struct Row {
    view: usize,
    key: S,
    before: Option<S>,
    after: S,
    /// Whether the view holds the key, before and after: one it was given nothing for holds
    /// what a key starts with, and is no row of the view. Said only of a view some rule
    /// goes by that of: see `sparse`.
    was: bool,
    is: bool,
}

/// What a step comes to in the views and the projections that are built from it.
#[derive(Clone, Default)]
struct Folded {
    rows: Vec<Row>,
    /// The views the step is not followed through, by their place among the model's.
    left: Vec<usize>,
    /// Each row the step gave a projection that is not read off its instances, by the
    /// projection's place among the model's.
    given: Vec<(usize, S)>,
    /// The projections the step is not followed into.
    lost: Vec<usize>,
}

/// What the items of a list a step does not reach are.
#[derive(Clone)]
enum Other {
    Instance(Sym, Vec<S>),
    Row(usize, Vec<S>),
    /// A row a projection was given before the step: an event of one of the kinds it takes,
    /// under the id of the instance that recorded it. Many rows can be under one id.
    Given(usize),
}

/// How a view's rows are keyed, where it is one a proof follows.
enum Keyed {
    /// By the instance each event came from.
    Own,
    /// Under one key, whatever the event.
    One(Arc<str>),
    /// Under a key each event gives.
    Each,
}

/// A view a proof follows: one that keeps a state, folds aggregates only, and sends each
/// event to one key.
///
/// A step folds what it records into a view after all that was recorded before it. A platform
/// gives a view what two instances recorded in any order, so a view is followed only where
/// that comes to the same.
fn followed(model: &Model, view: &crate::model::View) -> Option<Keyed> {
    if !view.stateful || view.state.is_none() || model.unordered.contains(&view.name) {
        return None;
    }
    if view
        .from
        .iter()
        .any(|from| !model.aggregates.iter().any(|one| one.name == *from))
    {
        return None;
    }
    let plain = |handlers: &Obj| {
        handlers
            .fields
            .iter()
            .all(|(_, value)| !matches!(value, Value::Obj(_)))
    };
    if !plain(&view.evolve) || !plain(&view.key_of) {
        return None;
    }
    let routed: Vec<&Value> = view
        .key_of
        .fields
        .iter()
        .map(|(_, to)| to)
        .filter(|to| !matches!(to, Value::Undef))
        .collect();
    if routed.is_empty() {
        return view
            .from
            .iter()
            .all(|from| view.own.contains(from))
            .then_some(Keyed::Own);
    }
    if view.own.is_empty() {
        // A key that reads nothing is the same key for every event.
        let mut one: Option<Arc<str>> = None;
        let mut all = true;
        for to in &routed {
            let given = match to {
                Value::Fn(closure) if closure.function.params.is_empty() => {
                    model.program.call(to, Vec::new(), 0, &mut None).ok()
                }
                _ => None,
            };
            match given {
                Some(Value::Str(key)) if one.as_ref().is_none_or(|known| *known == key) => one = Some(key),
                _ => all = false,
            }
        }
        if let (true, Some(key)) = (all, one) {
            return Some(Keyed::One(key));
        }
    }
    Some(Keyed::Each)
}

/// Whether a key of a view can hear from more than one instance: what one recorded comes in
/// the order it did, and what two did in any.
fn hears_several(model: &Model, view: &crate::model::View) -> bool {
    let [from] = view.from.as_slice() else { return true };
    let routed = view
        .key_of
        .fields
        .iter()
        .any(|(_, to)| !matches!(to, Value::Undef));
    routed
        || !view.own.contains(from)
        || model
            .views
            .iter()
            .any(|one| one.name == *from && hears_several(model, one))
}

/// The views that can hold something else where they are given what two instances recorded
/// the other way round: each that hears from several, but for the ones that make the same
/// of any two events whichever comes first, from anything they can hold.
pub fn unordered(model: &Model, solver: &str) -> Vec<Sym> {
    model
        .views
        .iter()
        .filter(|view| view.stateful && hears_several(model, view))
        .filter(|view| followed(model, view).is_none() || !commutes(model, view, Alike::Held, solver))
        .map(|view| view.name)
        .collect()
}

/// What a view that hears of two events in either order has to make the same of.
#[derive(Clone, Copy, PartialEq)]
enum Alike {
    /// What it holds once it has heard of both.
    Held,
    /// What it emits of each.
    Told,
    /// What it holds as it emits of each: what hears of it is given that too.
    Shown,
}

/// The views a projection hears of that come to the same whichever of two instances' events
/// they are given first, and tell of them otherwise on the way. What such a view holds is
/// followed, and what it tells is not.
pub fn telling(model: &Model, solver: &str) -> Vec<(Sym, Telling)> {
    model
        .views
        .iter()
        .filter(|view| {
            model
                .projections
                .iter()
                .any(|one| !one.plain && one.from.contains(&view.name))
        })
        .filter(|view| hears_several(model, view) && followed(model, view).is_some())
        .filter_map(|view| {
            if !commutes(model, view, Alike::Told, solver) {
                return Some((view.name, Telling::Otherwise));
            }
            (!commutes(model, view, Alike::Shown, solver)).then_some((view.name, Telling::Holding))
        })
        .collect()
}

/// Whether a view that folds aggregates makes the same of any two events of two instances
/// that go to one key, whichever comes first.
fn commutes(model: &Model, view: &crate::model::View, alike: Alike, solver: &str) -> bool {
    let kinds: Vec<(Sym, &(Sym, Sym, Type))> = model
        .aggregates
        .iter()
        .filter(|one| view.from.contains(&one.name))
        .flat_map(|one| one.events.iter().map(|event| (one.name, event)))
        .filter(|(of, (_, tag, _))| {
            let folds = view.evolve.get(*tag).or_else(|| view.evolve.get(*of));
            folds.is_some_and(|evolve| !matches!(evolve, Value::Undef))
        })
        .collect();
    let mut queries = Vec::new();
    for (at, one) in kinds.iter().enumerate() {
        for two in &kinds[at..] {
            let ran = ways(model, &Given::default(), &mut queries, |run, queries| {
                run.either_way(view, *one, *two, alike, queries)
            });
            if ran.is_err() {
                return false;
            }
        }
    }
    answers(solver, &queries).is_some_and(|answered| answered.iter().all(|no| *no))
}

/// One thing a reaction did: a command sent, taken or refused with the rejection at this
/// place among those it can be refused with, or a saga started under a key.
enum Trailed {
    Send(Sym, S, u32),
    Start(Sym, S, S),
    /// A saga's run given something under a name.
    Signal(Sym, S, Arc<str>, S),
    /// A saga waited under a name, and was given this.
    Await(Arc<str>, Arc<str>),
    /// A command sent some time from now.
    Later(Sym, S),
}

/// What a saga's run registered to do when it ends.
#[derive(Clone)]
enum Final {
    /// Run however it ends, given how.
    Always(S),
    /// Run where it fails: what undoes a step, and what the step gave.
    Undo(S, S),
}

/// What a saga is given where it waits for something.
#[derive(Clone)]
enum Awaits {
    /// It is not followed past a wait.
    Never,
    /// It stops at the first wait, and says for what.
    Stops,
    /// It is given this under this name, and is not followed past a wait for anything else.
    Given(Arc<str>, S),
    /// Each way in turn: it waits for ever, or it is given some text.
    Either,
    /// Each way in turn: it is given one of these. That it was is said in what it did.
    Each(Vec<Arc<str>>),
}

/// A step an effect is piped through.
enum SOp {
    Map(S),
    FlatMap(S),
    As(S),
    CatchTag(Vec<String>, S),
    CatchAll(S),
    /// What undoes the step if the saga fails after it.
    Compensate(S),
}

/// A list a rule of the model is given. A step touches one instance: that one is known,
/// and so is what it records. Every other instance, and everything recorded before, is
/// not, and is the same after the step as before it. Each such part is named by where it
/// came from and what was done to it since, so that the same part is the same name.
struct SList {
    items: Vec<S>,
    rests: Vec<String>,
}

/// A part of a list of which only what its schema says of each item is known: any item it
/// holds is `item`, whose fields are slots, wherever `kept` is so of it.
#[derive(Clone)]
struct Part {
    /// The list the items are of. Nothing, where it is the one item, there where `kept` is so.
    base: Option<usize>,
    /// What binds the slots.
    own: usize,
    kept: String,
    item: S,
}

/// A time the solver knows as a number, as the moment the library makes of it: what a
/// handler is given as `now`, and an event as the time it was recorded at.
fn moment(program: &Program, time: String) -> S {
    let [kind, at, _] = program.moment;
    S::Obj(Arc::new(SObj {
        class: Some(kind),
        fields: vec![(program.tag, S::Val(Value::str("Utc"))), (at, S::Num(time, true))],
    }))
}

/// What a view, a route or a projection is told of an event besides the event. Not all a
/// platform tells one is here: a field of it that is not stops the proof, where a plain object
/// would read it as `undefined`.
fn enveloped(program: &Program, id: S, at: S) -> S {
    S::Obj(Arc::new(SObj {
        class: Some(program.given),
        fields: vec![(program.id, id), (program.names.met("at"), at)],
    }))
}

struct SObj {
    class: Option<Sym>,
    fields: Vec<(Sym, S)>,
}

impl SObj {
    fn get(&self, key: Sym) -> Option<&S> {
        self.fields
            .iter()
            .find(|(name, _)| *name == key)
            .map(|(_, value)| value)
    }
}

/// The variables in scope: the ones bound while running, over the ones a function closed over.
#[derive(Clone, Default)]
struct Scope {
    local: Option<Arc<Local>>,
    base: Env,
}

struct Local {
    name: Sym,
    value: S,
    parent: Option<Arc<Local>>,
}

impl Scope {
    fn with(&self, name: Sym, value: S) -> Scope {
        Scope {
            local: Some(Arc::new(Local {
                name,
                value,
                parent: self.local.clone(),
            })),
            base: self.base.clone(),
        }
    }
    fn get(&self, name: Sym) -> Option<S> {
        let mut at = &self.local;
        while let Some(local) = at {
            if local.name == name {
                return Some(local.value.clone());
            }
            at = &local.parent;
        }
        self.base.get(name).map(|value| S::Val(value.clone()))
    }
}

/// Whether a pattern takes something as this name.
fn binds(pattern: &Pattern, name: Sym) -> bool {
    match pattern {
        Pattern::Name(known) => *known == name,
        Pattern::Ignore => false,
        Pattern::Default(inner, _) => binds(inner, name),
        Pattern::Object(fields, rest) => {
            fields.iter().any(|(_, inner)| binds(inner, name))
                || rest.as_deref().is_some_and(|rest| binds(rest, name))
        }
        Pattern::Array(items, rest) => {
            items.iter().any(|inner| binds(inner, name))
                || rest.as_deref().is_some_and(|rest| binds(rest, name))
        }
    }
}

/// Whether a block declares a name itself: not in a block inside it, whose name it is then.
fn declares(statements: &[Stmt], name: Sym) -> bool {
    statements
        .iter()
        .any(|statement| matches!(statement, Stmt::Let(pattern, _) if binds(pattern, name)))
}

/// Whether a value counts as true: known, or a term the solver decides.
#[derive(Clone)]
enum Truth {
    Known(bool),
    Term(String),
}

enum Flow {
    Next,
    Break,
    /// `continue`: the rest of this turn of a loop is left out.
    Continue,
    Return(S),
}

/// The most ways through one rule that are put together as one value.
const RULE_WAYS: usize = 256;

/// The most kinds the items of a list are taken apart into.
const KINDS: usize = 8;

/// The most turns of a loop a proof follows: one that goes round more is left to a search.
const TURNS: usize = 64;

/// One thing the solver is asked: can this rule be false here?
struct Query {
    check: usize,
    text: String,
    /// What was being run when it was asked: the command, where it is one.
    by: Option<Sym>,
    /// The way through it the question is of, as a report says it: `records Paid`.
    way: Option<String>,
    /// The rules nobody declared it leans on in a way the solver is not asked to name: one
    /// said inside something else that is asserted.
    leans: Vec<usize>,
    /// What it asks of lists, until what is so of them is said in it: see `said_of_lists`.
    lists: Option<Box<Untold>>,
}

/// A question about lists that does not say yet what is so of them.
struct Untold {
    lists: Lists,
    path: Vec<String>,
    goal: String,
    /// Where in the question it is said: after what is declared, before what is asserted.
    at: usize,
}

/// Say what is so of the lists each question asks about. It is as much work as all the rest
/// of a question, and is no use to one that is not asked in the end: it is done once they
/// all are there, each beside the others.
fn said_of_lists(queries: &mut [Query]) {
    use rayon::prelude::*;
    queries.par_iter_mut().for_each(|query| {
        let Some(untold) = query.lists.take() else { return };
        let path: Vec<&str> = untold.path.iter().map(String::as_str).collect();
        let (declared, held) = untold.lists.facts(&path, &untold.goal);
        let mut said = String::new();
        for line in declared {
            said.push_str(&line);
            said.push('\n');
        }
        for fact in held {
            said.push_str(&format!("(assert {fact})\n"));
        }
        query.text.insert_str(untold.at, &said);
        // What is said of the items can round where nothing else asked does.
        if said.contains("(js") && !query.text.starts_with(ROUNDED) {
            query.text.insert_str(0, ROUNDED);
        }
    });
}

/// The most a whole number is and is still held exactly: `Number.MAX_SAFE_INTEGER`.
const SAFE: &str = "9007199254740991";

/// The most ways through one command that are followed before giving up on its aggregate.
const PATHS: usize = 4_096;
/// The deepest calls go: code that calls itself for ever is not followed for ever.
const DEPTH: u32 = 200;

struct Run<'m> {
    model: &'m Model,
    program: &'m Program,
    /// Each choice made so far on this way through, and how many there were to choose from.
    decisions: Vec<(u32, u32)>,
    at: usize,
    declared: Vec<String>,
    path: Vec<String>,
    fresh: u32,
    depth: u32,
    /// The request contexts read on this way through: each is one value however often it is read.
    contexts: Vec<(Sym, S)>,
    /// What a proof of the aggregates' rules is given: none of it, for a rule of one step.
    given: Given,
    /// There is a pair of instances past the one in focus.
    more: bool,
    /// Leave `<=` between two known numbers as a comparison, and do not work it out.
    spell: bool,
    /// Both sides of a choice are being worked out to be put together as one value: nothing
    /// may go one way or the other meanwhile.
    quiet: bool,
    /// Something went one way or the other while it was to be quiet: it is not put together.
    forked: bool,
    /// What the instance in hand recorded has been rewritten, by the rewrite at this place
    /// among the model's: it is no longer what it was.
    rewritten: Option<usize>,
    /// An instance of this aggregate was rolled up, or removed: what was built from what it
    /// recorded may not be what it was.
    rebuilt: Option<Sym>,
    /// The sagas a reaction started, each with its key and what it was given.
    started: Vec<(Sym, S, S)>,
    /// A reaction is being run: each command it sends, in order, with the aggregate it went
    /// to. `None` where nothing may send.
    sends: Option<Vec<(Sym, S)>>,
    /// A command and what reacts to it are run as one step: the instances it has reached.
    chain: Option<Chain>,
    /// The command it is asked of what had landed before each was sent, and what is asked, by
    /// its place among the rules and the facts.
    earning: Option<(Sym, usize)>,
    /// What had landed by now of what one reaction sent, each before anything sent since.
    landed: Vec<InHand>,
    /// What was asked of it, kept whatever becomes of the way it was asked on.
    earned: Vec<Query>,
    /// The event one reaction is a reaction to: the aggregate that recorded it, the id of the
    /// instance, and the event.
    cause: Option<(Sym, S, S)>,
    /// Whether what is running is the saga the event started, and it has yet to send the
    /// instance that recorded the event any of the commands only it sends.
    first: bool,
    /// Whether these commands are each to go to the instance that recorded the event, from a
    /// saga started under its id: a way where one does not is not followed.
    strict: Vec<Sym>,
    /// Nothing is taken of a part that is not known: not that a count is no fewer than none.
    loose: bool,
    /// The state being held to its schema is of an aggregate whose whole numbers are not
    /// shown to stay exact: nothing is asked of them.
    lax: bool,
    /// Each name given another value in the function being run, in order: a block that
    /// ends hands what it gave a name on to the block around it.
    writes: Vec<(Sym, S)>,
    /// How many times this way went one way on a condition, and how many times it chose
    /// among things that are no condition and its opposite: see `held`.
    forks: usize,
    chosen: usize,
    /// The way just followed stopped because the code itself does there: it read a field of
    /// nothing.
    threw: bool,
    /// An item that stands for any is in hand: nothing is done for it, since it would be
    /// done once, and not once for each.
    still: bool,
    /// The rules found to have more ways through them than are put together as one value:
    /// each is followed way by way from then on, whatever it is asked of.
    wide: Vec<usize>,
    /// The rules asked are an aggregate's own, of one state: the ways through one are put
    /// together as one value.
    fold: bool,
    /// The class of the rejection a handler last failed with.
    rejected: Option<Sym>,
    /// The rows of the views a step is on, and what the step gave each projection.
    rows: Option<Folded>,
    /// The model a rule is being given is the one after the step.
    late: bool,
    /// The views, by their place, some rule asked could be false of for want of a row.
    sparse: Vec<usize>,
    /// A rule is being given only the rows such a view holds, and not each key it could.
    held_rows: bool,
    /// Whether a rule true of a view's rows is true of fewer of them, by the rule's place and
    /// the view's: kept from one way to the next.
    fewer: Vec<((usize, usize), bool)>,
    /// What every other item of a list is, by the name of the part: an instance of an
    /// aggregate with none of these ids, or a row of a view under none of these keys.
    others: Vec<(String, Other)>,
    /// One item that stands for every other of a list: none where there can be no other.
    generic: Vec<(String, Option<S>)>,
    /// What was made of the items of a list that are known, beside each part that is not:
    /// the part's name, and what the known items came to. Kept only where asked for.
    noted: Option<Vec<(String, S)>>,
    /// A reaction may read views: each key it has read, by view. What it reads of one is a
    /// state named by its place here.
    reading: Option<Vec<(Sym, Arc<str>)>>,
    /// What a reaction did, in order: each command it sent with how that ended, and each
    /// saga it started.
    trail: Vec<Trailed>,
    /// A saga's body is being run: what it registered to do when it ends, in order.
    finals: Option<Vec<Final>>,
    /// What a saga is given where it waits.
    awaits: Awaits,
    /// What a saga that stopped at a wait was waiting for, and what each wait was given.
    waited: Option<Arc<str>>,
    given_waits: Vec<(Arc<str>, S)>,
    /// Each run a reaction signalled: the saga, its key, the name, and what was given.
    signals: Vec<(Sym, S, Arc<str>, S)>,
    /// Each command a reaction scheduled, with the aggregate it goes to.
    scheduled: Vec<(Sym, S)>,
    /// What is taken of the parts of lists that are not known: each by what it is of, and
    /// the name the solver knows it by.
    unknown: Vec<(String, String)>,
    /// What was made of each of an aggregate's other instances, by the name of the part:
    /// the aggregate, and the function each instance was given to.
    mapped: Vec<(String, Sym, S)>,
    /// What each part of a list was made of, by its name: the part it was made of, by which
    /// method, and the function that was given each item.
    origins: Vec<(String, String, String, S)>,
    /// The parts of lists that hold whole numbers and nothing else, by name, where it is a
    /// function given each item that makes them.
    wholes: Vec<String>,
    /// What each thing in a part of a list is, by the name of the part, where a schema says.
    typed: Vec<(String, Type)>,
    /// What is asked of the lists whose items a schema says enough of, and the parts of lists
    /// that are of those, by name.
    lists: Lists,
    parts: Vec<(String, Part)>,
    /// Where a step is being written out for `kept_by_what_is_found`: each way through a
    /// command that records, as what the instance held and what it was left holding.
    steps: Option<Vec<Stepped>>,
    /// How many times a rule nobody declared was said on this way: each is said under a
    /// name of its own, for the solver to say which it used.
    named: u32,
}

/// One way through a command, as a step from one state to another: what was named on the
/// way, what holds on it, and each word of the state before and after, in one order.
struct Stepped {
    declared: Vec<String>,
    path: Vec<String>,
    before: Vec<(String, &'static str)>,
    after: Vec<(String, &'static str)>,
}

/// An instance a step has reached: what it was before the step, and what it is now.
struct Met {
    aggregate: Sym,
    id: S,
    before: Option<S>,
    state: S,
    existed: bool,
    events: Vec<S>,
}

/// A caller's command with what reacts to it, as one step. The first instance is the one
/// the command landed on.
struct Chain {
    hand: Vec<Met>,
    /// Something else could change the first instance between two commands of the step.
    broke: bool,
    /// How deep in reactions to what a reaction's own commands recorded this is.
    nested: u32,
    /// Every command lands on an instance in any state, whatever landed there before: the
    /// step is what one reaction sends, and nothing is taken of when each command lands.
    apart: bool,
}

/// What is taken as holding while the rules of every aggregate are proved together.
#[derive(Clone, Default)]
struct Given {
    /// Which aggregates a proof is being had of, by their place among the model's.
    provable: Vec<bool>,
    /// The rules taken as holding of any state, by their place among the model's checks.
    assumed: Vec<usize>,
    /// The relations taken as holding of any two instances, by their place among the model's.
    related: Vec<usize>,
    /// The rules taken as holding after every event an instance ever recorded, and not only
    /// after all that one command did, by the place of the aggregate. Nothing where not even
    /// the schema is taken to hold there.
    each: Vec<Option<Vec<usize>>>,
    /// Which pair of instances a relation is asked of this time through. Each pair brings an
    /// instance of its own to choose, so all of them at once would be more ways than are followed.
    focus: usize,
    /// The solver's program, for what has to be settled while a way is followed.
    solver: String,
    /// What is asked of the model beside its rules, each a function of it as a rule is. Their
    /// places are past the rules'.
    facts: Vec<Value>,
    /// The ones taken as holding before a step, by their place.
    granted: Vec<usize>,
    /// What stays so of an instance from an event on, by the aggregate and the event's class.
    since: Vec<(Sym, Sym, Vec<Since>)>,
    /// The commands only the saga an event starts sends the instance that recorded it, and what
    /// stays so until it sends the first of them, by the aggregate and the event's class.
    until: Vec<(Sym, Sym, Vec<Sym>, Vec<Since>)>,
}

/// Something that stays so of an instance once it has recorded an event, whatever is sent it.
#[derive(Clone, PartialEq)]
enum Since {
    /// It is not of this kind.
    Left(Arc<str>),
    /// Where it is of this kind, or whatever it is where its state has none: this field of it
    /// is that field of the event.
    Holds(Option<Arc<str>>, Sym, Sym),
}

/// The place of a relation among what the solver is asked.
fn relation_of(at: usize) -> usize {
    usize::MAX / 2 + at
}

/// A text as the solver reads it: each half of sixteen bits a letter of its own, as
/// JavaScript has a text. How long it is, what is at a place in it and which of two comes
/// first are then the same to both. One the solver would read as something else than itself
/// is written by its number.
pub fn text(value: &str) -> String {
    let mut written = String::with_capacity(value.len() + 2);
    written.push('"');
    for half in value.encode_utf16() {
        match u8::try_from(half) {
            Ok(b'"') => written.push_str("\"\""),
            Ok(plain @ b' '..=b'~') if plain != b'\\' => written.push(plain as char),
            _ => written.push_str(&format!("\\u{{{half:x}}}")),
        }
    }
    written.push('"');
    written
}

/// What a text written for the solver, or by it, says: `text` read back, given what is
/// between the quotes. Half a letter alone is no text here, and is read as a mark.
pub fn untext(written: &str) -> String {
    let mut halves: Vec<u16> = Vec::with_capacity(written.len());
    let mut rest = written;
    while let Some(first) = rest.chars().next() {
        let coded = rest
            .strip_prefix("\\u")
            .and_then(|after| match after.strip_prefix('{') {
                Some(braced) => {
                    let (hex, after) = braced.split_once('}')?;
                    Some((u32::from_str_radix(hex, 16).ok()?, after))
                }
                None => Some((u32::from_str_radix(after.get(..4)?, 16).ok()?, after.get(4..)?)),
            });
        if let Some((code, after)) = coded {
            match u16::try_from(code) {
                Ok(half) => halves.push(half),
                Err(_) => {
                    let letter = char::from_u32(code).unwrap_or(char::REPLACEMENT_CHARACTER);
                    halves.extend(letter.encode_utf16(&mut [0; 2]).iter());
                }
            }
            rest = after;
            continue;
        }
        halves.extend(first.encode_utf16(&mut [0; 2]).iter());
        let doubled = first == '"' && rest.starts_with("\"\"");
        rest = &rest[first.len_utf8() + usize::from(doubled)..];
    }
    String::from_utf16_lossy(&halves)
}

/// What a schema says of how long a text is, of the term that stands for it.
fn lengths(term: &str, min: &Option<usize>, max: &Option<usize>) -> Vec<String> {
    let least = min.filter(|least| *least > 0);
    let least = least.map(|least| format!("(>= (str.len {term}) {least})"));
    least
        .into_iter()
        .chain(max.map(|most| format!("(<= (str.len {term}) {most})")))
        .collect()
}

/// What JavaScript makes of a sum, a difference or a product of whole numbers, which the
/// solver works out exactly: that very number where it is one JavaScript holds exactly, and
/// past that some whole number past that, on the same side of nothing. Which one is not
/// said, but the same exact number is always rounded to the same one. Whatever is proved of
/// `js` is so of the sum as it is rounded.
///
/// `js.real` is the same of numbers that may not be whole: what comes to a whole number held
/// exactly is that number, and anything else is some number on the same side of nothing. One
/// that is an infinity to JavaScript is, to the solver, only some number past the exact ones.
///
/// `js.text` is how a whole number is written: its digits, up to where JavaScript writes a
/// power of ten, and past that some text.
const ROUNDED: &str = "(declare-fun js.far (Int) Int)
(define-fun js ((t Int)) Int (ite (<= (- 9007199254740991) t 9007199254740991) t (ite (> t 0) (+ 9007199254740992 (abs (js.far t))) (- (- 9007199254740992) (abs (js.far t))))))
(declare-fun js.near (Real) Real)
(define-fun js.real ((t Real)) Real (ite (and (is_int t) (<= (- 9007199254740991.0) t 9007199254740991.0)) t (ite (> t 9007199254740991.0) (+ 9007199254740991.0 (abs (js.near t))) (ite (< t (- 9007199254740991.0)) (- (- 9007199254740991.0) (abs (js.near t))) (ite (> t 0.0) (abs (js.near t)) (- (abs (js.near t))))))))
(declare-fun js.long (Int) String)
(define-fun js.text ((t Int)) String (ite (<= (- 1000000000000000000000) t) (ite (< t 0) (ite (= t (- 1000000000000000000000)) (js.long t) (str.++ \"-\" (int.to.str (- t)))) (ite (< t 1000000000000000000000) (int.to.str t) (js.long t))) (js.long t)))
";

/// The most products one number can be made of and still be one JavaScript has a number for:
/// each is of numbers of 53 bits at most, and past 1,024 bits there is only an infinity.
const PRODUCTS: usize = 16;

/// The name every sum over things that are not known begins with.
const SUM: &str = "rest!sum";

/// Whether a term speaks of what is added up over a list, whatever it is known by: a sum of
/// a part that is not known, one asked of the items of a list, or one as far as it has got.
fn sums(term: &str) -> bool {
    [SUM, "sum~", "acc~"].iter().any(|known| term.contains(known))
}

/// Whether something proved leans on a sum over things that are not known staying exact.
static SUMMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Whether some sum, difference or product of whole numbers was taken as exact, being told to:
/// what was proved then is asked again with it rounded, as it is where it is too large.
static TAKEN_EXACT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The way from a function to what it is known by, for as long as the engine runs: one
/// number for each function that is not the same as another. What a function is known by may
/// be where something is kept, so what is there is kept with it.
static KNOWN: std::sync::Mutex<Option<rustc_hash::FxHashMap<String, usize>>> = std::sync::Mutex::new(None);

/// A number as the solver reads it, and whether it is whole.
fn number(value: f64) -> Option<(String, bool)> {
    if !value.is_finite() {
        return None;
    }
    let whole = value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0;
    let written = if whole {
        format!("{}", value.abs() as i64)
    } else {
        // The number JavaScript holds, which `0.1` is not: a fraction over a power of two.
        let bits = value.abs().to_bits();
        let (power, digits) = ((bits >> 52) as i32, bits & ((1 << 52) - 1));
        let (digits, power) = match power {
            0 => (digits, -1074),
            power => (digits | (1 << 52), power - 1075),
        };
        let two = |power: i32| num_traits::Pow::pow(Whole::from(2u8), power.unsigned_abs());
        if power >= 0 {
            format!("{}.0", Whole::from(digits) * two(power))
        } else {
            format!("(/ {digits}.0 {}.0)", two(power))
        }
    };
    Some((
        if value < 0.0 {
            format!("(- {written})")
        } else {
            written
        },
        whole,
    ))
}

/// A state as a platform keeps it, where it is a name for a value: see `model::kept`.
fn kept(ty: Option<&Type>, value: S, program: &Program) -> S {
    let Some(ty) = ty else { return value };
    let names = &program.names;
    match (ty, value) {
        (ty, S::Val(held)) => S::Val(crate::model::kept(ty, &held, names)),
        (Type::Struct { fields, .. }, S::Obj(obj)) => S::Obj(Arc::new(SObj {
            class: None,
            fields: fields
                .iter()
                .filter_map(|(name, inner)| {
                    let name = names.find(name)?;
                    obj.get(name)
                        .map(|held| (name, kept(Some(inner), held.clone(), program)))
                })
                .collect(),
        })),
        (Type::Union { of }, S::Obj(obj)) => {
            let tag = names.find("_tag").and_then(|tag| obj.get(tag).cloned());
            let kind = of.iter().find(|kind| match (kind, &tag) {
                (Type::Struct { fields, .. }, Some(S::Val(Value::Str(tag)))) => matches!(
                    fields.get("_tag"),
                    Some(Type::Lit { value: serde_json::Value::String(named) }) if **named == **tag
                ),
                _ => false,
            });
            match kind {
                Some(kind) => kept(Some(kind), S::Obj(obj), program),
                None => S::Obj(obj),
            }
        }
        (_, value) => value,
    }
}

/// Whether every number a schema lets through is finite: a whole one, one held to be
/// finite, or one held between a least and a most.
fn finite(ty: &Type) -> bool {
    match ty {
        Type::Num {
            int,
            finite,
            min,
            max,
            xmin,
            xmax,
        } => *int || *finite || ((min.is_some() || xmin.is_some()) && (max.is_some() || xmax.is_some())),
        Type::Struct { fields, .. } => fields.values().all(finite),
        Type::Union { of } => of.iter().all(finite),
        _ => true,
    }
}

/// A number with its sign turned round, which JavaScript does exactly.
fn negated(value: &S) -> P<S> {
    match value {
        S::Num(term, whole) => Ok(S::Num(format!("(- {term})"), *whole)),
        _ => Err(gave_up()),
    }
}

fn real(term: &str, whole: bool) -> String {
    if whole {
        format!("(to_real {term})")
    } else {
        term.to_string()
    }
}

/// Two numbers held against each other, each a term and whether it is whole: the solver has
/// whole numbers and real ones, and holds none of the one against any of the other.
fn against(operator: &str, a: (&str, bool), b: (&str, bool)) -> String {
    if a.1 == b.1 {
        format!("({operator} {} {})", a.0, b.0)
    } else {
        format!("({operator} {} {})", real(a.0, a.1), real(b.0, b.1))
    }
}

/// A number a state holds where its schema says a whole one is: to be one held exactly.
#[derive(Clone, PartialEq)]
enum Exact {
    /// Its term, and whether the solver has it as a whole number.
    One(String, bool),
    /// One in each item of a list, as what is to be so of the list.
    Each(String),
}

impl Exact {
    fn goal(&self) -> String {
        match self {
            Exact::One(term, whole) => {
                let term = (term.as_str(), *whole);
                let least = format!("(- {SAFE})");
                format!(
                    "(and {} {})",
                    against("<=", (&least, true), term),
                    against("<=", term, (SAFE, true))
                )
            }
            Exact::Each(goal) => goal.clone(),
        }
    }
}

/// The same, against a number that is known. Nothing, where that is no number to the solver.
fn bounded(operator: &str, term: (&str, bool), known: f64) -> Option<String> {
    let (written, whole) = number(known)?;
    Some(against(operator, term, (&written, whole)))
}

impl<'m> Run<'m> {
    fn choose(&mut self, of: u32) -> u32 {
        if self.quiet {
            self.forked = true;
            return 0;
        }
        // A choice that is not between a condition and its opposite: see `held`.
        self.chosen += 1;
        self.pick(of)
    }

    /// The choice made here on this way through: the next one, the next time.
    fn pick(&mut self, of: u32) -> u32 {
        if self.at == self.decisions.len() {
            self.decisions.push((0, of));
        }
        self.at += 1;
        self.decisions[self.at - 1].0
    }

    /// Go one way or the other on something the solver decides: both are followed in turn.
    fn branch(&mut self, term: String) -> bool {
        if self.quiet {
            self.forked = true;
            return true;
        }
        // Taken already on this way: it is what it was then.
        if self.path.contains(&term) {
            return true;
        }
        let not = format!("(not {term})");
        if self.path.contains(&not) {
            return false;
        }
        let taken = self.pick(2) == 0;
        self.path.push(if taken { term } else { not });
        self.forks += 1;
        taken
    }

    /// Whether working an expression out only gives a value. What it calls gives a value
    /// too: an effect is a value until a `yield*` runs it, and nothing here has one.
    fn plain(&self, expr: &Expr) -> bool {
        match expr {
            Expr::Lit(_) | Expr::Var(..) | Expr::Function(_) => true,
            Expr::Yield(_) | Expr::Unread(..) | Expr::New(..) => false,
            Expr::Member(inner, _) | Expr::Not(inner) | Expr::Neg(inner) | Expr::Spread(inner) => {
                self.plain(inner)
            }
            Expr::Binary(_, left, right)
            | Expr::And(left, right)
            | Expr::Or(left, right)
            | Expr::Coalesce(left, right)
            | Expr::Index(left, right) => self.plain(left) && self.plain(right),
            Expr::Cond(test, then, otherwise) => {
                self.plain(test) && self.plain(then) && self.plain(otherwise)
            }
            Expr::Template(_, values) => values.iter().all(|value| self.plain(value)),
            Expr::Call(callee, args, _) => self.plain(callee) && args.iter().all(|arg| self.plain(arg)),
            Expr::Array(items) => items.iter().all(|item| match item {
                Item::One(inner) | Item::Spread(inner) => self.plain(inner),
            }),
            Expr::Object(fields) => fields.iter().all(|field| match field {
                Field::One(_, inner) | Field::Spread(inner) => self.plain(inner),
                Field::Computed(key, inner) => self.plain(key) && self.plain(inner),
            }),
        }
    }

    /// Work an expression out with nothing going one way or the other: nothing, where it
    /// would have, or where it stops.
    fn quietly(&mut self, expr: &Expr, scope: &Scope) -> Option<S> {
        let (was_quiet, was_forked) = (self.quiet, self.forked);
        let (declared, path) = (self.declared.len(), self.path.len());
        let generic = self.generic.len();
        let (unknown, typed, mapped) = (self.unknown.len(), self.typed.len(), self.mapped.len());
        let (wholes, origins) = (self.wholes.len(), self.origins.len());
        let noted = self.noted.as_ref().map(Vec::len);
        let threw = self.threw;
        self.quiet = true;
        self.forked = false;
        let made = self.expr(expr, scope);
        let forked = self.forked;
        self.quiet = was_quiet;
        self.forked = was_forked;
        match made {
            Ok(value) if !forked => Some(value),
            _ => {
                self.declared.truncate(declared);
                self.path.truncate(path);
                // Any other instance met on the way is forgotten with what was said of
                // it: kept, it would be read again by names nothing declares any more.
                self.generic.truncate(generic);
                // So is each name for something taken of a part that is not known.
                self.unknown.truncate(unknown);
                self.typed.truncate(typed);
                self.mapped.truncate(mapped);
                self.wholes.truncate(wholes);
                self.origins.truncate(origins);
                if let (Some(noted), Some(had)) = (self.noted.as_mut(), noted) {
                    noted.truncate(had);
                }
                self.threw = threw;
                None
            }
        }
    }

    /// One value that is `then` where `test` holds and `otherwise` where it does not: the
    /// solver is handed the choice, in place of two ways each followed to its end. Nothing,
    /// where the two are not of one kind the solver has a choice for.
    fn either(&self, test: &str, then: &S, otherwise: &S) -> Option<S> {
        let truth = |value: &S| match value {
            S::Bool(term) => Some(term.clone()),
            S::Val(Value::Bool(known)) => Some(known.to_string()),
            _ => None,
        };
        let written = |value: &S| match value {
            S::Str(term) => Some(term.clone()),
            S::Val(Value::Str(known)) => Some(text(known)),
            _ => None,
        };
        // Two objects with the same fields are one, each field a choice of its own.
        if let (S::Obj(a), S::Obj(b)) = (then, otherwise)
            && a.class == b.class
            && a.fields.len() == b.fields.len()
        {
            let mut fields = Vec::with_capacity(a.fields.len());
            for (key, one) in &a.fields {
                let other = b.get(*key)?;
                let same = match (one, other) {
                    (S::Bool(a), S::Bool(b)) | (S::Str(a), S::Str(b)) | (S::Big(a), S::Big(b)) => a == b,
                    (S::Num(a, x), S::Num(b, y)) => a == b && x == y,
                    (S::Val(a), S::Val(b)) => a == b,
                    _ => false,
                };
                fields.push((
                    *key,
                    if same {
                        one.clone()
                    } else {
                        self.either(test, one, other)?
                    },
                ));
            }
            return Some(S::Obj(Arc::new(SObj {
                class: a.class,
                fields,
            })));
        }
        if let (Some(a), Some(b)) = (truth(then), truth(otherwise)) {
            return Some(S::Bool(format!("(ite {test} {a} {b})")));
        }
        // Two texts that are both known are followed each its own way: a text written out
        // is how a state says what kind it is, and that is read off a text that is known.
        if matches!((then, otherwise), (S::Val(_), S::Val(_))) && written(then).is_some() {
            return None;
        }
        if let (Some(a), Some(b)) = (written(then), written(otherwise)) {
            return Some(S::Str(format!("(ite {test} {a} {b})")));
        }
        if matches!(then, S::Num(..) | S::Val(Value::Num(_)))
            && matches!(otherwise, S::Num(..) | S::Val(Value::Num(_)))
        {
            let (a, b, whole) = self.numbers(then, otherwise).ok()?;
            return Some(S::Num(format!("(ite {test} {a} {b})"), whole));
        }
        if let (Some(a), Some(b)) = (self.bigint(then), self.bigint(otherwise)) {
            return Some(S::Big(format!("(ite {test} {a} {b})")));
        }
        if matches!(then, S::Dec(..)) || matches!(otherwise, S::Dec(..)) {
            let ((a, x), (b, y)) = (self.decimal_of(then)?, self.decimal_of(otherwise)?);
            return Some(S::Dec(
                format!("(ite {test} {a} {b})"),
                format!("(ite {test} {x} {y})"),
            ));
        }
        None
    }

    fn name(&mut self, hint: &str) -> String {
        self.fresh += 1;
        format!("{hint}!{}", self.fresh)
    }

    /// A name for any value of a type. A union is one of its members, each in turn.
    /// A value from outside the model: a command's input, who sends it, what an operator
    /// gives a rewrite. Its schema is all that is known of it, and a number a schema lets
    /// through is finite only where the schema says so. Any other can be `NaN` or an
    /// infinity, which the solver has no number for: `NaN < 0` is false, and a rule that takes
    /// it for true of the rest is not proved. A search tries them.
    ///
    /// What the model makes of finite numbers by adding, taking away and multiplying is
    /// finite, so a state and an event are, wherever everything from outside is.
    fn outside(&mut self, ty: &Type, hint: &str) -> P<S> {
        if !finite(ty) {
            return Err(gave_up());
        }
        self.any(ty, hint, true)
    }

    /// What `decide` is handed beside the state and the command: the time, and the id of the
    /// instance the command is for, which is what the aggregate makes of the command. A real
    /// platform hands it more: a field of it that is not here is not followed.
    fn deciding(&mut self, aggregate: &Aggregate, sent: &S, now: &str) -> S {
        let program = self.program;
        let mut fields = vec![(program.names.met("now"), moment(program, now.to_string()))];
        if let Ok(id @ (S::Str(_) | S::Val(Value::Str(_)))) =
            self.call(&S::Val(aggregate.key_of.clone()), vec![sent.clone()], 0)
        {
            fields.push((program.id, id));
        }
        S::Obj(Arc::new(SObj {
            class: Some(program.given),
            fields,
        }))
    }

    /// `checked` says the value was held against its schema, so what the schema says of a
    /// number is known of it: a state is what `evolve` gave, which nothing held against one.
    fn any(&mut self, ty: &Type, hint: &str, checked: bool) -> P<S> {
        Ok(match ty {
            Type::String { min, max } => {
                let name = self.name(hint);
                self.declared.push(format!("(declare-const {name} String)"));
                if checked {
                    self.path.extend(lengths(&name, min, max));
                }
                S::Str(name)
            }
            Type::Bool => {
                let name = self.name(hint);
                self.declared.push(format!("(declare-const {name} Bool)"));
                S::Bool(name)
            }
            Type::Null => S::Val(Value::Null),
            Type::Undef | Type::Absent => S::Val(Value::Undef),
            Type::Lit { value } => S::Val(match value {
                serde_json::Value::String(text) => Value::str(text),
                serde_json::Value::Number(number) => Value::Num(number.as_f64().ok_or_else(gave_up)?),
                serde_json::Value::Bool(value) => Value::Bool(*value),
                serde_json::Value::Null => Value::Null,
                _ => return Err(gave_up()),
            }),
            Type::Num {
                int,
                finite,
                min,
                max,
                xmin,
                xmax,
            } => {
                let _ = finite;
                let name = self.name(hint);
                let whole = *int && checked;
                self.declared.push(format!(
                    "(declare-const {name} {})",
                    if whole { "Int" } else { "Real" }
                ));
                if checked {
                    for (bound, operator) in [(min, ">="), (max, "<="), (xmin, ">"), (xmax, "<")] {
                        if let Some(held) = bound.and_then(|bound| bounded(operator, (&name, whole), bound)) {
                            self.path.push(held);
                        }
                    }
                    // A whole number a schema lets through is one held exactly.
                    if whole {
                        self.path.push(format!("(<= (- {SAFE}) {name} {SAFE})"));
                    }
                }
                S::Num(name, whole)
            }
            Type::Big { min, max, xmin, xmax } => {
                let name = self.name(hint);
                self.declared.push(format!("(declare-const {name} Int)"));
                if checked {
                    for (term, operator) in big_bounds(min, max, xmin, xmax) {
                        self.path.push(format!("({operator} {name} {term})"));
                    }
                }
                S::Big(name)
            }
            // Any number at all, held exactly: a proof of it holds of every decimal.
            Type::Decimal => {
                let (worth, scale) = (
                    self.name(&format!("{hint}.worth")),
                    self.name(&format!("{hint}.scale")),
                );
                self.declared.push(format!("(declare-const {worth} Real)"));
                self.declared.push(format!("(declare-const {scale} Int)"));
                S::Dec(worth, scale)
            }
            Type::Struct { fields, .. } => {
                let mut made = Vec::with_capacity(fields.len());
                for (key, inner) in fields {
                    // A field that may not be there is each in turn: not there, and there.
                    let inner = match inner {
                        Type::Union { of } if of.contains(&Type::Absent) => {
                            &of[self.choose(of.len() as u32) as usize]
                        }
                        inner => inner,
                    };
                    if *inner == Type::Absent {
                        continue;
                    }
                    let value = self.any(inner, &format!("{hint}.{key}"), checked)?;
                    made.push((self.program.names.met(key), value));
                }
                S::Obj(Arc::new(SObj {
                    class: None,
                    fields: made,
                }))
            }
            Type::Union { of } => {
                if of.is_empty() {
                    return Err(gave_up());
                }
                let picked = self.choose(of.len() as u32) as usize;
                self.any(&of[picked], hint, checked)?
            }
            // A list a state holds is one whose items are not known: a part by itself, the
            // same wherever it is read until something is made of it.
            Type::List { of } => {
                let name = self.name(hint);
                // Held against its schema, each thing in it is what the schema says.
                if checked {
                    self.typed.push((name.clone(), (**of).clone()));
                }
                // Items of several kinds are a part for each: every item is in one of them.
                let mut rests = vec![name.clone()];
                for (at, part) in self.kinds_of(of, checked).into_iter().enumerate() {
                    if at > 0 {
                        rests.push(format!("{name}'{at}"));
                        if checked {
                            self.typed.push((rests[at].clone(), (**of).clone()));
                        }
                    }
                    self.parts.push((rests[at].clone(), part));
                }
                S::List(Arc::new(SList {
                    items: Vec::new(),
                    rests,
                }))
            }
            Type::Any => return Err(gave_up()),
        })
    }

    /// The value whole, where nothing in it is a name for one.
    fn whole(&self, value: &S) -> Option<Value> {
        match value {
            S::Val(value) => Some(value.clone()),
            S::Obj(obj) => {
                let mut fields = Vec::with_capacity(obj.fields.len());
                for (key, inner) in &obj.fields {
                    fields.push((*key, self.whole(inner)?));
                }
                fields.sort_by_key(|(name, _)| *name);
                Some(Value::Obj(Arc::new(Obj {
                    class: obj.class,
                    fields,
                })))
            }
            S::Arr(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items.iter() {
                    out.push(self.whole(item)?);
                }
                Some(Value::Arr(Arc::new(out)))
            }
            _ => None,
        }
    }

    fn truth(&self, value: &S) -> Truth {
        match value {
            S::Val(value) => Truth::Known(value.truthy()),
            S::Bool(term) => Truth::Term(term.clone()),
            S::Num(term, whole) => {
                Truth::Term(format!("(not {})", against("=", (term, *whole), ("0", true))))
            }
            S::Big(term) => Truth::Term(format!("(not (= {term} 0))")),
            S::Str(term) => Truth::Term(format!("(not (= {term} \"\"))")),
            S::Obj(_)
            | S::Dec(..)
            | S::Arr(_)
            | S::Fn(..)
            | S::Effect(..)
            | S::Modify(..)
            | S::List(_)
            | S::Eff(_)
            | S::Op(_) => Truth::Known(true),
        }
    }

    fn test(&mut self, value: &S) -> bool {
        match self.truth(value) {
            Truth::Known(known) => known,
            Truth::Term(term) => self.branch(term),
        }
    }

    fn numeric(&self, value: &S) -> Option<(String, bool)> {
        match value {
            S::Num(term, whole) => Some((term.clone(), *whole)),
            S::Val(Value::Num(value)) => number(*value),
            _ => None,
        }
    }

    /// A decimal as the exact number it is and its scale, each a term: one the solver knows,
    /// or one made of a `bigint` the solver knows at a scale that is known.
    fn decimal_of(&self, value: &S) -> Option<(String, String)> {
        let made =
            |class: Option<Sym>| class.is_some_and(|class| self.program.names.text(class) == "#BigDecimal");
        let (digits, scale) = match value {
            S::Dec(worth, scale) => return Some((worth.clone(), scale.clone())),
            S::Val(Value::Obj(obj)) if made(obj.class) => (
                S::Val(obj.get(self.program.names.find("value")?)?.clone()),
                obj.get(self.program.names.find("scale")?)?.clone(),
            ),
            S::Obj(obj) if made(obj.class) => match obj.get(self.program.names.find("scale")?)? {
                S::Val(scale) => (obj.get(self.program.names.find("value")?)?.clone(), scale.clone()),
                _ => return None,
            },
            _ => return None,
        };
        let Value::Num(scale) = scale else { return None };
        if scale.fract() != 0.0 || scale.abs() > 400.0 {
            return None;
        }
        let digits = self.bigint(&digits)?;
        let power = whole_term(&num_traits::Pow::pow(Whole::from(10u8), scale.abs() as u32));
        let worth = if scale >= 0.0 {
            format!("(/ (to_real {digits}) {power}.0)")
        } else {
            format!("(to_real (* {digits} {power}))")
        };
        Some((worth, whole_term(&Whole::from(scale as i64))))
    }

    /// `BigDecimal.<member>(...args)` where a decimal given is one the solver knows: what the
    /// contract makes of each decimal's exact number and scale. A function the contract says
    /// nothing of this way, or one given only part of what it takes, is not followed.
    fn decimals(&mut self, member: &str, args: &[S]) -> P<S> {
        let decimal = |run: &Self, at: usize| {
            args.get(at)
                .and_then(|arg| run.decimal_of(arg))
                .ok_or_else(gave_up)
        };
        let bounds = |run: &Self| -> P<((String, String), (String, String))> {
            let options = args.get(1).ok_or_else(gave_up)?;
            let field = |name: &str| -> P<(String, String)> {
                let key = run.program.names.find(name).ok_or_else(gave_up)?;
                run.decimal_of(&run.member(options, key)?).ok_or_else(gave_up)
            };
            Ok((field("minimum")?, field("maximum")?))
        };
        let compare = |(a, _): &(String, String), (b, _): &(String, String)| {
            format!("(ite (< {a} {b}) (- 1) (ite (> {a} {b}) 1 0))")
        };
        let pick = |test: String, (a, x): &(String, String), (b, y): &(String, String)| {
            S::Dec(format!("(ite {test} {a} {b})"), format!("(ite {test} {x} {y})"))
        };
        let unary = matches!(
            member,
            "negate" | "abs" | "sign" | "isZero" | "isNegative" | "isPositive"
        );
        if !unary && args.len() < 2 {
            return Err(gave_up());
        }
        let (a, x) = decimal(self, 0)?;
        Ok(match member {
            "negate" => S::Dec(format!("(- {a})"), x),
            "abs" => S::Dec(format!("(ite (< {a} 0.0) (- {a}) {a})"), x),
            "sign" => S::Num(format!("(ite (< {a} 0.0) (- 1) (ite (> {a} 0.0) 1 0))"), true),
            "isZero" => S::Bool(format!("(= {a} 0.0)")),
            "isNegative" => S::Bool(format!("(< {a} 0.0)")),
            "isPositive" => S::Bool(format!("(> {a} 0.0)")),
            "clamp" => {
                let (least, most) = bounds(self)?;
                let low = pick(format!("(>= {a} {})", least.0), &(a.clone(), x.clone()), &least);
                let low = self.decimal_of(&low).ok_or_else(gave_up)?;
                pick(format!("(<= {} {})", low.0, most.0), &low, &most)
            }
            "between" => {
                let (least, most) = bounds(self)?;
                S::Bool(format!("(and (>= {a} {}) (<= {a} {}))", least.0, most.0))
            }
            _ => {
                let (b, y) = decimal(self, 1)?;
                let larger = format!("(ite (>= {x} {y}) {x} {y})");
                match member {
                    "sum" => S::Dec(
                        format!("(+ {a} {b})"),
                        format!("(ite (= {b} 0.0) {x} (ite (= {a} 0.0) {y} {larger}))"),
                    ),
                    "subtract" => S::Dec(
                        format!("(- {a} {b})"),
                        format!("(ite (= {b} 0.0) {x} (ite (= {a} 0.0) {y} {larger}))"),
                    ),
                    "multiply" => S::Dec(
                        format!("(* {a} {b})"),
                        format!("(ite (or (= {a} 0.0) (= {b} 0.0)) 0 (+ {x} {y}))"),
                    ),
                    "Order" => S::Num(compare(&(a, x), &(b, y)), true),
                    "Equivalence" | "equals" => S::Bool(format!("(= {a} {b})")),
                    "isLessThan" => S::Bool(format!("(< {a} {b})")),
                    "isLessThanOrEqualTo" => S::Bool(format!("(<= {a} {b})")),
                    "isGreaterThan" => S::Bool(format!("(> {a} {b})")),
                    "isGreaterThanOrEqualTo" => S::Bool(format!("(>= {a} {b})")),
                    "min" => pick(format!("(<= {a} {b})"), &(a, x), &(b, y)),
                    "max" => pick(format!("(>= {a} {b})"), &(a, x), &(b, y)),
                    _ => return Err(gave_up()),
                }
            }
        })
    }

    /// An argument of a call, and each item of a list spread into one: `f(a, ...rest)`.
    fn argument(&mut self, arg: &Expr, scope: &Scope, values: &mut Vec<S>) -> P<()> {
        let Expr::Spread(list) = arg else {
            values.push(self.expr(arg, scope)?);
            return Ok(());
        };
        match self.expr(list, scope)? {
            S::Arr(items) => values.extend(items.iter().cloned()),
            S::Val(Value::Arr(items)) => values.extend(items.iter().cloned().map(S::Val)),
            _ => return Err(gave_up()),
        }
        Ok(())
    }

    /// A `bigint` as a term, where it is one.
    fn bigint(&self, value: &S) -> Option<String> {
        match value {
            S::Big(term) => Some(term.clone()),
            S::Val(Value::Big(whole)) => Some(whole_term(whole)),
            _ => None,
        }
    }

    /// Two numbers as terms of one kind.
    fn numbers(&self, left: &S, right: &S) -> P<(String, String, bool)> {
        let (a, whole_a) = self.numeric(left).ok_or_else(gave_up)?;
        let (b, whole_b) = self.numeric(right).ok_or_else(gave_up)?;
        Ok(if whole_a && whole_b {
            (a, b, true)
        } else {
            (real(&a, whole_a), real(&b, whole_b), false)
        })
    }

    /// `left === right`, where one of them is a name for a value.
    fn equal(&self, left: &S, right: &S) -> P<S> {
        Ok(match (left, right) {
            // Something made is never nothing, a text, a number or a truth. Whether it is another
            // thing made is whether they are one and the same, which is not followed.
            (
                S::Obj(_)
                | S::Dec(..)
                | S::Arr(_)
                | S::List(_)
                | S::Fn(..)
                | S::Effect(..)
                | S::Modify(..)
                | S::Eff(_)
                | S::Op(_),
                S::Val(
                    Value::Null
                    | Value::Undef
                    | Value::Bool(_)
                    | Value::Num(_)
                    | Value::Big(_)
                    | Value::Str(_),
                )
                | S::Bool(_)
                | S::Num(..)
                | S::Big(_)
                | S::Str(_),
            )
            | (
                S::Val(
                    Value::Null
                    | Value::Undef
                    | Value::Bool(_)
                    | Value::Num(_)
                    | Value::Big(_)
                    | Value::Str(_),
                )
                | S::Bool(_)
                | S::Num(..)
                | S::Big(_)
                | S::Str(_),
                S::Obj(_)
                | S::Dec(..)
                | S::Arr(_)
                | S::List(_)
                | S::Fn(..)
                | S::Effect(..)
                | S::Modify(..)
                | S::Eff(_)
                | S::Op(_),
            ) => S::Val(Value::Bool(false)),
            (
                S::Obj(_)
                | S::Dec(..)
                | S::Arr(_)
                | S::Fn(..)
                | S::Effect(..)
                | S::Modify(..)
                | S::List(_)
                | S::Eff(_)
                | S::Op(_),
                _,
            )
            | (
                _,
                S::Obj(_)
                | S::Dec(..)
                | S::Arr(_)
                | S::Fn(..)
                | S::Effect(..)
                | S::Modify(..)
                | S::List(_)
                | S::Eff(_)
                | S::Op(_),
            ) => {
                return Err(gave_up());
            }
            (S::Num(..), S::Num(..))
            | (S::Num(..), S::Val(Value::Num(_)))
            | (S::Val(Value::Num(_)), S::Num(..)) => {
                let (a, b, _) = self.numbers(left, right)?;
                S::Bool(format!("(= {a} {b})"))
            }
            (S::Big(_), S::Big(_) | S::Val(Value::Big(_))) | (S::Val(Value::Big(_)), S::Big(_)) => {
                let (a, b) = (
                    self.bigint(left).ok_or_else(gave_up)?,
                    self.bigint(right).ok_or_else(gave_up)?,
                );
                S::Bool(format!("(= {a} {b})"))
            }
            (S::Str(a), S::Str(b)) => S::Bool(format!("(= {a} {b})")),
            (S::Str(a), S::Val(Value::Str(b))) | (S::Val(Value::Str(b)), S::Str(a)) => {
                S::Bool(format!("(= {a} {})", text(b)))
            }
            (S::Bool(a), S::Bool(b)) => S::Bool(format!("(= {a} {b})")),
            (S::Bool(a), S::Val(Value::Bool(b))) | (S::Val(Value::Bool(b)), S::Bool(a)) => {
                S::Bool(if *b { a.clone() } else { format!("(not {a})") })
            }
            // A text is never a number, and neither is ever nothing: `===` asks for the same kind.
            _ => S::Val(Value::Bool(false)),
        })
    }

    fn binary(&mut self, operator: Binary, left: S, right: S) -> P<S> {
        // Asked to spell comparisons out, `1 <= 2` is left as the comparison it is: what it
        // says with room to spare is then something that can be asked.
        let spelled = self.spell
            && operator == Binary::Le
            && matches!((&left, &right), (S::Val(Value::Num(_)), S::Val(Value::Num(_))));
        if spelled {
            let (a, b, _) = self.numbers(&left, &right)?;
            return Ok(S::Bool(format!("(<= {a} {b})")));
        }
        if let (S::Val(a), S::Val(b)) = (&left, &right) {
            return binary(operator, a, b).map(S::Val).ok_or_else(gave_up);
        }
        if matches!(left, S::Big(_)) || matches!(right, S::Big(_)) {
            return self.wholes(operator, &left, &right);
        }
        // Of a text and anything, `+` writes the other after it or before it; and which of two
        // texts comes first goes by their halves, one after the other.
        let is_text = |value: &S| matches!(value, S::Str(_) | S::Val(Value::Str(_)));
        if operator == Binary::Add && (is_text(&left) || is_text(&right)) {
            return self.joined(&[left, right]);
        }
        if is_text(&left)
            && is_text(&right)
            && let Some(written) = match operator {
                Binary::Lt | Binary::Gt => Some("str.<"),
                Binary::Le | Binary::Ge => Some("str.<="),
                _ => None,
            }
        {
            let (a, b) = match operator {
                Binary::Lt | Binary::Le => (&left, &right),
                _ => (&right, &left),
            };
            let (a, b) = (self.worded_text(a)?, self.worded_text(b)?);
            return Ok(S::Bool(format!("({written} {a} {b})")));
        }
        match operator {
            Binary::Eq => self.equal(&left, &right),
            Binary::Ne => Ok(match self.equal(&left, &right)? {
                S::Bool(term) => S::Bool(format!("(not {term})")),
                S::Val(Value::Bool(known)) => S::Val(Value::Bool(!known)),
                other => other,
            }),
            Binary::Lt | Binary::Le | Binary::Gt | Binary::Ge => {
                let (a, b, _) = self.numbers(&left, &right)?;
                let written = match operator {
                    Binary::Lt => "<",
                    Binary::Le => "<=",
                    Binary::Gt => ">",
                    _ => ">=",
                };
                Ok(S::Bool(format!("({written} {a} {b})")))
            }
            Binary::Add | Binary::Sub | Binary::Mul => {
                let (a, b, whole) = self.numbers(&left, &right)?;
                let written = match operator {
                    Binary::Add => "+",
                    Binary::Sub => "-",
                    _ => "*",
                };
                let exact = format!("({written} {a} {b})");
                if exact.matches("(* ").count() > PRODUCTS {
                    halt("a product of so many numbers that it may be an infinity".to_string());
                    return Err(gave_up());
                }
                // A sum over things that are not known is taken to stay exact, and so is
                // what is added to it: see `SUMMED`, by which the report says so.
                if whole && operator != Binary::Mul && sums(&exact) {
                    return Ok(S::Num(exact, true));
                }
                // Told to take whole numbers as exact, one is. Of a fraction nothing was told.
                if whole && LENIENT.load(std::sync::atomic::Ordering::Relaxed) {
                    TAKEN_EXACT.store(true, std::sync::atomic::Ordering::Relaxed);
                    return Ok(S::Num(exact, true));
                }
                if !whole {
                    // An infinity less an infinity, or times nothing, is `NaN`, which no
                    // number of the solver's is: what could come to that is not followed.
                    let endless = |term: &str| term.contains("(js.real");
                    let none = match operator {
                        Binary::Mul => endless(&a) || endless(&b),
                        _ => endless(&a) && endless(&b),
                    };
                    if none {
                        halt(
                            "arithmetic that could come to `NaN`, on numbers that may not be whole,"
                                .to_string(),
                        );
                        return Err(gave_up());
                    }
                    return Ok(S::Num(format!("(js.real {exact})"), false));
                }
                Ok(S::Num(format!("(js {exact})"), true))
            }
            // What is left of a whole number divided by a whole number that is known and
            // above nothing: it keeps the sign of what is divided, as JavaScript has it.
            Binary::Rem => {
                let (Some((a, true)), S::Val(Value::Num(by))) = (self.numeric(&left), &right) else {
                    return Err(gave_up());
                };
                if !(*by >= 1.0 && by.fract() == 0.0 && *by < 9e15) {
                    return Err(gave_up());
                }
                let by = *by as i64;
                Ok(S::Num(
                    format!("(ite (>= {a} 0) (mod {a} {by}) (- (mod (- {a}) {by})))"),
                    true,
                ))
            }
            // Dividing rounds, and by nothing gives a number that is none to the solver.
            Binary::Div => Err(gave_up()),
        }
    }

    /// Something JavaScript makes a text of that the solver has no word for. What it makes is
    /// not known, but it is the same each time it is made of the same: a function nothing
    /// else is said of. One said of what is known is worked out, and is not said here.
    fn made_text(&mut self, how: &str, from: &str, of: &str) -> String {
        let declared = format!("(declare-fun {how} ({from}) String)");
        if !self.declared.contains(&declared) {
            self.declared.push(declared);
        }
        format!("({how} {of})")
    }

    /// A value as the text it is where it is written into one: a text, a truth, or a whole
    /// number, which is written as its digits. How any other number is written is known only
    /// where the number is.
    fn worded_text(&mut self, value: &S) -> P<String> {
        Ok(match value {
            S::Num(term, false) => self.made_text("written!as", "Real", term),
            S::Str(term) => term.clone(),
            S::Bool(term) => format!("(ite {term} \"true\" \"false\")"),
            S::Num(term, true) if !LENIENT.load(std::sync::atomic::Ordering::Relaxed) => {
                format!("(js.text {term})")
            }
            S::Num(term, true) | S::Big(term) => {
                format!("(ite (< {term} 0) (str.++ \"-\" (int.to.str (- {term}))) (int.to.str {term}))")
            }
            value => text(
                &self
                    .whole(value)
                    .and_then(|known| known.text())
                    .ok_or_else(gave_up)?,
            ),
        })
    }

    /// Values written one after the other, as one text: what is known of them side by side
    /// is one text that is known.
    fn joined(&mut self, values: &[S]) -> P<S> {
        let mut parts: Vec<String> = Vec::new();
        let mut known = String::new();
        for value in values {
            if let Some(whole) = self.whole(value) {
                known.push_str(&whole.text().ok_or_else(gave_up)?);
                continue;
            }
            if !known.is_empty() {
                parts.push(text(&std::mem::take(&mut known)));
            }
            parts.push(self.worded_text(value)?);
        }
        if parts.is_empty() {
            return Ok(S::Val(Value::str(&known)));
        }
        if !known.is_empty() {
            parts.push(text(&known));
        }
        Ok(S::Str(if parts.len() == 1 {
            parts.remove(0)
        } else {
            format!("(str.++ {})", parts.join(" "))
        }))
    }

    /// A place in a text, where it is a whole number.
    fn place_in(&self, given: &S) -> P<String> {
        match self.numeric(given) {
            Some((term, true)) => Ok(term),
            _ => Err(gave_up()),
        }
    }

    /// A place in a text `long` halves long, held to it: none before its start, and none
    /// past its end. Below nothing it counts from the end, where `ended` says it does. Which
    /// of those a place that is known is, is not left for the solver to say.
    fn held_place(&self, given: &S, long: &str, ended: bool) -> P<String> {
        let at = self.place_in(given)?;
        let below = if ended {
            format!("(+ {long} {at})")
        } else {
            "0".to_string()
        };
        let up_to = |at: &str| format!("(ite (> {at} {long}) {long} {at})");
        let from_end = |at: &str| {
            if ended {
                format!("(ite (< {at} 0) 0 {at})")
            } else {
                at.to_string()
            }
        };
        Ok(match given {
            S::Val(Value::Num(0.0)) => "0".to_string(),
            S::Val(Value::Num(known)) if *known > 0.0 => up_to(&at),
            S::Val(Value::Num(_)) => from_end(&below),
            _ => format!("(ite (< {at} 0) {} {})", from_end(&below), up_to(&at)),
        })
    }

    /// `text[at]`: what is at a place, and nothing where the text does not reach it.
    fn letter(&mut self, held: &str, at: &S) -> P<S> {
        let Some((at, true)) = self.numeric(at) else {
            return Err(gave_up());
        };
        Ok(
            if self.branch(format!("(and (<= 0 {at}) (< {at} (str.len {held})))")) {
                S::Str(format!("(str.at {held} {at})"))
            } else {
                S::Val(Value::Undef)
            },
        )
    }

    /// What a text is asked, where it or what it is given is one the solver knows. Each says
    /// what JavaScript does of halves of sixteen bits, which is what a text is to the solver.
    /// Nothing, where it is a method that is not followed.
    fn asked_of_text(&mut self, held: &S, name: Sym, args: &[S]) -> P<Option<S>> {
        let method = self.program.names.text(name);
        // JavaScript makes a text of anything else it is asked about: that is not followed.
        let other = |run: &mut Self, at: usize| match args.get(at) {
            Some(other @ (S::Str(_) | S::Val(Value::Str(_)))) => run.worded_text(other),
            _ => Err(gave_up()),
        };
        let held = self.worded_text(held)?;
        let long = format!("(str.len {held})");
        // From one place up to another: nothing where the second is not past the first.
        let cut = |from: &str, to: &str| S::Str(format!("(str.substr {held} {from} (- {to} {from}))"));
        // The place given, or the text's start, or its end.
        let start = S::Val(Value::Num(0.0));
        let from = args.first().unwrap_or(&start);
        let to = args.get(1).filter(|to| !matches!(to, S::Val(Value::Undef)));
        Ok(Some(match (method, args.len()) {
            ("startsWith", 1) => S::Bool(format!("(str.prefixof {} {held})", other(self, 0)?)),
            ("endsWith", 1) => S::Bool(format!("(str.suffixof {} {held})", other(self, 0)?)),
            ("includes", 1) => S::Bool(format!("(str.contains {held} {})", other(self, 0)?)),
            ("indexOf", 1) => S::Num(format!("(str.indexof {held} {} 0)", other(self, 0)?), true),
            ("indexOf", 2) => {
                let from = self.held_place(&args[1], &long, false)?;
                S::Num(format!("(str.indexof {held} {} {from})", other(self, 0)?), true)
            }
            // A place below nothing counts from the end.
            ("slice", 0..=2) => {
                let to = to.map(|to| self.held_place(to, &long, true)).transpose()?;
                cut(&self.held_place(from, &long, true)?, &to.unwrap_or(long))
            }
            // A place below nothing is the start, and the two are taken in order.
            ("substring", 0..=2) => {
                let from = self.held_place(from, &long, false)?;
                match to.map(|to| self.held_place(to, &long, false)).transpose()? {
                    None => cut(&from, &long),
                    Some(to) => cut(
                        &format!("(ite (< {to} {from}) {to} {from})"),
                        &format!("(ite (< {to} {from}) {from} {to})"),
                    ),
                }
            }
            ("charAt", 0..=1) => S::Str(format!("(str.at {held} {})", self.place_in(from)?)),
            ("at", 0..=1) => {
                let at = self.place_in(from)?;
                let ended = format!("(+ {long} {at})");
                let at = match from {
                    S::Val(Value::Num(known)) if *known < 0.0 => ended,
                    S::Val(_) => at,
                    _ => format!("(ite (< {at} 0) {ended} {at})"),
                };
                return self.letter(&held, &S::Num(at, true)).map(Some);
            }
            ("concat", _) => {
                let mut parts = vec![S::Str(held.clone())];
                parts.extend(args.iter().cloned());
                self.joined(&parts)?
            }
            ("toString", 0) => S::Str(held.clone()),
            // How long it is after is not known either: a letter can have more in upper case.
            ("trim" | "trimStart" | "trimEnd" | "toLowerCase" | "toUpperCase", 0) => {
                S::Str(self.made_text(&format!("text!{method}"), "String", &held))
            }
            _ => return Ok(None),
        }))
    }

    /// `left <operator> right`, where one of them is a `bigint` the solver knows: a whole
    /// number of any size, as JavaScript has it. Arithmetic with a number is a `TypeError`
    /// there, and is not followed.
    fn wholes(&mut self, operator: Binary, left: &S, right: &S) -> P<S> {
        let comparison = match operator {
            Binary::Lt => Some("<"),
            Binary::Le => Some("<="),
            Binary::Gt => Some(">"),
            Binary::Ge => Some(">="),
            _ => None,
        };
        if matches!(operator, Binary::Eq | Binary::Ne) {
            let same = self.equal(left, right)?;
            return Ok(match (operator, same) {
                (Binary::Ne, S::Bool(term)) => S::Bool(format!("(not {term})")),
                (Binary::Ne, S::Val(Value::Bool(known))) => S::Val(Value::Bool(!known)),
                (_, same) => same,
            });
        }
        let (Some(a), Some(b)) = (self.bigint(left), self.bigint(right)) else {
            // A `bigint` is compared with a number by what each is.
            let written = comparison.ok_or_else(gave_up)?;
            let side = |run: &Self, value: &S| match run.bigint(value) {
                Some(term) => Some(format!("(to_real {term})")),
                None => run.numeric(value).map(|(term, whole)| real(&term, whole)),
            };
            let (a, b) = (
                side(self, left).ok_or_else(gave_up)?,
                side(self, right).ok_or_else(gave_up)?,
            );
            return Ok(S::Bool(format!("({written} {a} {b})")));
        };
        if let Some(written) = comparison {
            return Ok(S::Bool(format!("({written} {a} {b})")));
        }
        // Dividing by a `bigint` that is not known to be something is not followed: by
        // nothing it throws.
        let by = || match right {
            S::Val(Value::Big(by)) if **by != Whole::from(0u8) => Ok(by.clone()),
            _ => Err(gave_up()),
        };
        Ok(S::Big(match operator {
            Binary::Add => format!("(+ {a} {b})"),
            Binary::Sub => format!("(- {a} {b})"),
            Binary::Mul => format!("(* {a} {b})"),
            // Rounded toward nothing.
            Binary::Div => {
                let by = by()?;
                let size = whole_term(&by.magnitude().clone().into());
                let (up, down) = (format!("(div {a} {size})"), format!("(div (- {a}) {size})"));
                if by.sign() == num_bigint::Sign::Minus {
                    format!("(ite (>= {a} 0) (- {up}) {down})")
                } else {
                    format!("(ite (>= {a} 0) {up} (- {down}))")
                }
            }
            // With the sign of what is divided.
            Binary::Rem => {
                let by = by()?;
                let size = whole_term(&by.magnitude().clone().into());
                format!("(ite (>= {a} 0) (mod {a} {size}) (- (mod (- {a}) {size})))")
            }
            _ => return Err(gave_up()),
        }))
    }

    /// A function of the library called with values known whole: its own code, run.
    fn library(&self, module: Sym, member: Sym, args: Vec<Value>) -> P<S> {
        let Some(Ok(function)) = self.program.library_of(module, member) else {
            return Err(gave_up());
        };
        self.program
            .call(&function, args, 0, &mut None)
            .map(S::Val)
            .map_err(|_| No::Unproved)
    }

    fn member(&self, object: &S, key: Sym) -> P<S> {
        // What is asked of a time the solver knows only as a number is answered here, and
        // not by running the library's code on it.
        if let S::Val(Value::Lib(of)) = object
            && let Lib::Module(module) = &**of
            && self.program.names.text(*module) == "DateTime"
            && matches!(
                self.program.names.text(key),
                "formatIsoDate" | "formatIsoDateUtc" | "toEpochMillis"
            )
        {
            return Ok(S::Val(Value::Lib(Arc::new(Lib::Member(*module, key)))));
        }
        // And what is asked of a decimal the solver knows, by what its contract makes of the
        // number and the scale.
        if let S::Val(Value::Lib(of)) = object
            && let Lib::Module(module) = &**of
            && self.program.names.text(*module) == "BigDecimal"
            && DECIMALS.contains(&self.program.names.text(key))
        {
            return Ok(S::Val(Value::Lib(Arc::new(Lib::Member(*module, key)))));
        }
        match object {
            S::Obj(obj) => match obj.get(key) {
                Some(held) => Ok(held.clone()),
                // What a handler is given holds more on a real platform than is followed here.
                None if obj.class == Some(self.program.given) => Err(gave_up()),
                None => Ok(S::Val(Value::Undef)),
            },
            S::Val(value) => self
                .program
                .eval(
                    &Expr::Member(Box::new(Expr::Lit(value.clone())), key),
                    &Env::default(),
                    &mut None,
                )
                .map(S::Val)
                .map_err(|_| No::Unproved),
            S::Arr(items) if self.program.names.text(key) == "length" => {
                Ok(S::Val(Value::Num(items.len() as f64)))
            }
            S::Str(term) if self.program.names.text(key) == "length" => {
                Ok(S::Num(format!("(str.len {term})"), true))
            }
            _ => Err(gave_up()),
        }
    }

    fn bind(&mut self, pattern: &Pattern, value: S, scope: Scope) -> P<Scope> {
        match pattern {
            Pattern::Name(name) => Ok(scope.with(*name, value)),
            Pattern::Ignore => Ok(scope),
            // What is there is taken as it is: what is not is run, not followed.
            Pattern::Default(inner, _) => match value {
                S::Val(Value::Undef) => Err(gave_up()),
                value => self.bind(inner, value, scope),
            },
            Pattern::Object(fields, rest) => {
                if rest.is_some() {
                    return Err(gave_up());
                }
                let mut scope = scope;
                for (key, inner) in fields {
                    let Key::Named(key) = key else {
                        return Err(gave_up());
                    };
                    let field = self.member(&value, *key)?;
                    scope = self.bind(inner, field, scope)?;
                }
                Ok(scope)
            }
            Pattern::Array(patterns, rest) => {
                if rest.is_some() {
                    return Err(gave_up());
                }
                let items: Vec<S> = match &value {
                    S::Arr(items) => items.to_vec(),
                    S::Val(Value::Arr(items)) => items.iter().cloned().map(S::Val).collect(),
                    _ => return Err(gave_up()),
                };
                let mut scope = scope;
                for (at, inner) in patterns.iter().enumerate() {
                    scope = self.bind(
                        inner,
                        items.get(at).cloned().unwrap_or(S::Val(Value::Undef)),
                        scope,
                    )?;
                }
                Ok(scope)
            }
        }
    }

    fn apply(&mut self, function: &Function, scope: &Scope, args: Vec<S>) -> P<S> {
        if self.depth >= DEPTH {
            return Err(gave_up());
        }
        self.depth += 1;
        let mut scope = scope.clone();
        let mut args = args.into_iter();
        for pattern in &function.params {
            scope = self.bind(pattern, args.next().unwrap_or(S::Val(Value::Undef)), scope)?;
        }
        // The arguments past the ones named, as the list they are.
        if let Some(rest) = &function.rest {
            scope = self.bind(rest, S::Arr(Arc::new(args.collect())), scope)?;
        }
        // What a function gives its own names is its own: nothing of it is handed on to
        // whoever called it.
        let writes = std::mem::take(&mut self.writes);
        let made = match &function.body {
            Body::Expr(expr) => self.expr(expr, &scope),
            Body::Block(statements) => self.block(statements, &mut scope).map(|flow| match flow {
                Flow::Return(value) => value,
                _ => S::Val(Value::Undef),
            }),
        };
        self.writes = writes;
        self.depth -= 1;
        made
    }

    /// `new Class(fields)`: the fields, with the tag its class gives it.
    fn construct(&mut self, class: Sym, given: Option<S>) -> P<S> {
        let given = match self.program.class_schema(class) {
            Some(described) if described.fills => {
                let had = match given {
                    Some(S::Obj(had)) => had,
                    Some(S::Val(Value::Obj(had))) => Arc::new(SObj {
                        class: None,
                        fields: (had.fields.iter())
                            .map(|(key, value)| (*key, S::Val(value.clone())))
                            .collect(),
                    }),
                    None | Some(S::Val(Value::Undef)) => Arc::new(SObj {
                        class: None,
                        fields: Vec::new(),
                    }),
                    Some(_) => return Err(gave_up()),
                };
                let had = Arc::new(SObj {
                    class: None,
                    fields: had.fields.clone(),
                });
                let S::Obj(made) = self.filled(&described, S::Obj(had.clone()))? else {
                    return Err(gave_up());
                };
                let mut fields = made.fields.clone();
                let rest = had.fields.iter().filter(|(key, _)| made.get(*key).is_none());
                fields.extend(rest.cloned());
                Some(S::Obj(Arc::new(SObj { class: None, fields })))
            }
            _ => given,
        };
        let made = self.instance_of(class, given)?;
        // One without a field that has to be there is given it by its class, or throws.
        if let Some(Type::Struct { fields, .. }) = self.program.shapes.get(&class) {
            let has = |key: Sym| match &made {
                S::Obj(obj) => obj.get(key).is_some(),
                S::Val(Value::Obj(obj)) => obj.get(key).is_some(),
                _ => true,
            };
            if self.program.first_left(fields, has).is_some() {
                return Err(gave_up());
            }
        }
        Ok(made)
    }

    fn instance_of(&self, class: Sym, given: Option<S>) -> P<S> {
        let Value::Obj(base) = self.program.make(class, None) else {
            return Err(gave_up());
        };
        match given {
            None => Ok(S::Val(Value::Obj(base))),
            Some(S::Val(value)) => Ok(S::Val(self.program.make(class, Some(&value)))),
            Some(S::Obj(obj)) => {
                let mut fields: Vec<(Sym, S)> = obj
                    .fields
                    .iter()
                    .filter(|(key, _)| *key != self.program.tag)
                    .cloned()
                    .collect();
                fields.extend(
                    base.fields
                        .iter()
                        .map(|(key, value)| (*key, S::Val(value.clone()))),
                );
                Ok(S::Obj(Arc::new(SObj {
                    class: Some(class),
                    fields,
                })))
            }
            Some(_) => Err(gave_up()),
        }
    }

    fn call(&mut self, callee: &S, args: Vec<S>, line: u32) -> P<S> {
        match callee {
            S::Modify(path, change) => {
                let whole = args.into_iter().next().unwrap_or(S::Val(Value::Undef));
                let (path, change) = (path.clone(), change.clone());
                self.focus(&path, &whole, &mut |run, part| {
                    run.call(&change, vec![part], line)
                })
            }
            // A generator function called is an effect: nothing of it runs until it is yielded.
            S::Fn(function, scope) if function.generator => {
                Ok(S::Effect(function.clone(), scope.clone(), args))
            }
            S::Fn(function, scope) => self.apply(&function.clone(), &scope.clone(), args),
            S::Val(value) => {
                // Called on values known whole, it does what it does when the model runs.
                let whole: Option<Vec<Value>> = args.iter().map(|arg| self.whole(arg)).collect();
                if let Some(whole) = whole {
                    return self
                        .program
                        .call(value, whole, line, &mut None)
                        .map(S::Val)
                        .map_err(|_| No::Unproved);
                }
                match value {
                    Value::Fn(closure) => {
                        let scope = Scope {
                            local: None,
                            base: closure.env.clone(),
                        };
                        if closure.function.generator {
                            return Ok(S::Effect(closure.function.clone(), scope, args));
                        }
                        self.apply(&closure.function, &scope, args)
                    }
                    Value::Lib(inner) => match &**inner {
                        // `String(value)`: the text it is where it is written into one.
                        Lib::Module(module) if self.program.names.text(*module) == "global:String" => {
                            self.joined(args.get(..1).unwrap_or_default())
                        }
                        // `runs.start(target, input)`: keyed by the target, or by its id.
                        Lib::Start(saga) => {
                            let mut args = args.into_iter();
                            let target = args.next().ok_or_else(gave_up)?;
                            let key = match &target {
                                S::Obj(_) | S::Val(Value::Obj(_)) => self.member(&target, self.program.id)?,
                                other => other.clone(),
                            };
                            let input = args.next().unwrap_or(S::Val(Value::Undef));
                            Ok(S::Eff(Arc::new(SEff::Start(*saga, key, input))))
                        }
                        // A step of a saga is what it runs: `Activity.make({ name, execute })`.
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "Activity"
                                && self.program.names.text(*member) == "make" =>
                        {
                            let given = args.into_iter().next().ok_or_else(gave_up)?;
                            self.member(&given, self.program.names.met("execute"))
                        }
                        // `Math.max(a, b)` and `Math.min(a, b)`: one or the other, each a way.
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "Math"
                                && matches!(self.program.names.text(*member), "max" | "min")
                                && args.len() == 2 =>
                        {
                            let most = self.program.names.text(*member) == "max";
                            let mut args = args.into_iter();
                            let (Some(left), Some(right)) = (args.next(), args.next()) else {
                                return Err(gave_up());
                            };
                            let first = self.binary(Binary::Ge, left.clone(), right.clone())?;
                            if let Truth::Term(term) = self.truth(&first) {
                                let (more, less) = if most { (&left, &right) } else { (&right, &left) };
                                if let Some(made) = self.either(&term, more, less) {
                                    return Ok(made);
                                }
                            }
                            Ok(if self.test(&first) == most { left } else { right })
                        }
                        // `Math.abs(a)`: the number, or what it is taken from nothing: each a way.
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "Math"
                                && self.program.names.text(*member) == "abs"
                                && args.len() == 1
                                && matches!(args[0], S::Num(..)) =>
                        {
                            let given = args.into_iter().next().ok_or_else(gave_up)?;
                            let nothing = S::Val(Value::Num(0.0));
                            let above = self.binary(Binary::Ge, given.clone(), nothing.clone())?;
                            if let Truth::Term(term) = self.truth(&above) {
                                let below = negated(&given)?;
                                if let Some(made) = self.either(&term, &given, &below) {
                                    return Ok(made);
                                }
                            }
                            if self.test(&above) {
                                Ok(given)
                            } else {
                                negated(&given)
                            }
                        }
                        // `Workflow.addFinalizer(run)`: run when the saga ends.
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "Workflow"
                                && self.program.names.text(*member) == "addFinalizer" =>
                        {
                            let run = args.into_iter().next().ok_or_else(gave_up)?;
                            Ok(S::Eff(Arc::new(SEff::Finalizer(run))))
                        }
                        // `runs.get(target)`: one run, by the target's id or by the key itself.
                        Lib::Method(Value::Lib(of), name)
                            if self.program.names.text(*name) == "get" && matches!(&**of, Lib::Runs(_)) =>
                        {
                            let Lib::Runs(saga) = &**of else {
                                return Err(gave_up());
                            };
                            let target = args.into_iter().next().ok_or_else(gave_up)?;
                            let key = match &target {
                                S::Obj(_) | S::Val(Value::Obj(_)) => self.member(&target, self.program.id)?,
                                other => other.clone(),
                            };
                            Ok(S::Eff(Arc::new(SEff::Handle(*saga, key))))
                        }
                        // `Aggregate.ref(id)`: the instance it addresses.
                        Lib::Method(Value::Lib(of), name)
                            if self.program.names.text(*name) == "ref"
                                && matches!(&**of, Lib::Class(of) if self.program.kind(*of) == Kind::Aggregate) =>
                        {
                            let Lib::Class(aggregate) = &**of else {
                                return Err(gave_up());
                            };
                            let id = args.into_iter().next().ok_or_else(gave_up)?;
                            let names = &self.program.names;
                            Ok(S::Obj(Arc::new(SObj {
                                class: None,
                                fields: vec![
                                    (names.met("aggregate"), S::Val(Value::str(names.text(*aggregate)))),
                                    (self.program.id, id),
                                ],
                            })))
                        }
                        // `client.schedule(command, when)`: sent some time from now.
                        Lib::Method(Value::Lib(of), name)
                            if self.program.names.text(*name) == "schedule"
                                && matches!(&**of, Lib::Client(_)) =>
                        {
                            let Lib::Client(aggregate) = &**of else {
                                return Err(gave_up());
                            };
                            let command = args.into_iter().next().ok_or_else(gave_up)?;
                            Ok(S::Eff(Arc::new(SEff::Schedule(*aggregate, command))))
                        }
                        // `Saga.withCompensation(undo)`: a step an effect is piped through.
                        Lib::Method(Value::Lib(of), name)
                            if self.program.names.text(*name) == "withCompensation"
                                && matches!(&**of, Lib::Class(_)) =>
                        {
                            let undo = args.into_iter().next().ok_or_else(gave_up)?;
                            Ok(S::Op(Arc::new(SOp::Compensate(undo))))
                        }
                        // `client.send(command)`: sent where a reaction is run.
                        Lib::Send(aggregate) => {
                            let command = args.into_iter().next().ok_or_else(gave_up)?;
                            Ok(S::Eff(Arc::new(SEff::Send(*aggregate, command))))
                        }
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "Effect"
                                && matches!(
                                    self.program.names.text(*member),
                                    "map"
                                        | "flatMap"
                                        | "andThen"
                                        | "as"
                                        | "catchTag"
                                        | "catch"
                                        | "catchAll"
                                        | "orElse"
                                ) =>
                        {
                            let mut args = args.into_iter();
                            let first = args.next().ok_or_else(gave_up)?;
                            Ok(S::Op(Arc::new(match self.program.names.text(*member) {
                                "map" => SOp::Map(first),
                                "flatMap" | "andThen" => SOp::FlatMap(first),
                                "as" => SOp::As(first),
                                "catchTag" => {
                                    let tags = match &first {
                                        S::Val(Value::Str(tag)) => vec![tag.to_string()],
                                        S::Val(Value::Arr(tags)) => tags
                                            .iter()
                                            .filter_map(|tag| match tag {
                                                Value::Str(tag) => Some(tag.to_string()),
                                                _ => None,
                                            })
                                            .collect(),
                                        _ => return Err(gave_up()),
                                    };
                                    SOp::CatchTag(tags, args.next().ok_or_else(gave_up)?)
                                }
                                _ => SOp::CatchAll(first),
                            })))
                        }
                        Lib::Method(Value::Lib(of), name)
                            if self.program.names.text(*name) == "make" && matches!(&**of, Lib::Class(_)) =>
                        {
                            match &**of {
                                Lib::Class(class) => self.construct(*class, args.into_iter().next()),
                                _ => Err(gave_up()),
                            }
                        }
                        // What only tells whoever is watching does nothing to the model.
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "Effect"
                                && matches!(
                                    self.program.names.text(*member),
                                    "annotateCurrentSpan"
                                        | "log"
                                        | "logInfo"
                                        | "logDebug"
                                        | "logWarning"
                                        | "logError"
                                ) =>
                        {
                            Ok(S::Val(Value::Lib(Arc::new(Lib::Effect(Effect::Succeed(
                                Value::Undef,
                            ))))))
                        }
                        // The day a time falls on: some one text for each time, and nothing more is
                        // taken of it. Two times a day apart may fall on one day, as far as this goes.
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "DateTime"
                                && matches!(
                                    self.program.names.text(*member),
                                    "formatIsoDate" | "formatIsoDateUtc"
                                ) =>
                        {
                            let member = *member;
                            let utc = |obj: &SObj| matches!(obj.get(self.program.tag), Some(S::Val(Value::Str(tag))) if &**tag == "Utc");
                            let millis = self.program.names.met("epochMilliseconds");
                            match args.as_slice() {
                                [S::Obj(obj)] if utc(obj) => match obj.get(millis) {
                                    Some(S::Num(time, true)) => {
                                        let time = time.clone();
                                        Ok(S::Str(self.made_text("day!of", "Int", &time)))
                                    }
                                    _ => Err(gave_up()),
                                },
                                // A moment known whole: the library's own code is run on it.
                                [S::Val(moment)] => self.library(*module, member, vec![moment.clone()]),
                                _ => Err(gave_up()),
                            }
                        }
                        Lib::Method(Value::Lib(of), name) if self.program.names.text(*name) == "modify" => {
                            match (&**of, args.into_iter().next()) {
                                (Lib::Optic(path), Some(change)) => {
                                    Ok(S::Modify(path.clone(), Box::new(change)))
                                }
                                _ => Err(gave_up()),
                            }
                        }
                        // `optic.modify(change)(whole)`: the part the optic leads to, changed.
                        Lib::Modify(path, change, false) => {
                            let whole = args.into_iter().next().unwrap_or(S::Val(Value::Undef));
                            let change = S::Val(change.clone());
                            self.focus(path, &whole, &mut |run, part| run.call(&change, vec![part], line))
                        }
                        // `Optic.replace(whole, optic, with)`: the part the optic leads to, replaced.
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "Optic"
                                && self.program.names.text(*member) == "replace" =>
                        {
                            let [whole, S::Val(Value::Lib(optic)), with] = args.as_slice() else {
                                return Err(gave_up());
                            };
                            let Lib::Optic(path) = &**optic else {
                                return Err(gave_up());
                            };
                            let with = with.clone();
                            self.focus(path, whole, &mut |_, _| Ok(with.clone()))
                        }
                        // `slot.record(event)` in a decision: the event, with the instance it is recorded on.
                        Lib::Slot(slot) => Ok(S::Arr(Arc::new(vec![
                            S::Val(Value::Num(*slot as f64)),
                            args.into_iter().next().unwrap_or(S::Val(Value::Undef)),
                        ]))),
                        // `union.match(value, cases)` and `union.matchOrElse(value, cases, other)`.
                        Lib::Method(Value::Lib(of), name)
                            if matches!(&**of, Lib::Schema(described) if !described.cases.is_empty())
                                && matches!(
                                    (self.program.names.text(*name), args.len()),
                                    ("match", 2) | ("matchOrElse", 3)
                                ) =>
                        {
                            let mut args = args.into_iter();
                            let (Some(value), Some(cases)) = (args.next(), args.next()) else {
                                return Err(gave_up());
                            };
                            let by = match &**of {
                                Lib::Schema(described) => described.by.unwrap_or(self.program.tag),
                                _ => self.program.tag,
                            };
                            self.matched(value, &cases, args.next(), by, line)
                        }
                        // `union.match(cases)(value)`, with the cases known whole.
                        Lib::Match(cases, other, by) => {
                            let value = args.into_iter().next().ok_or_else(gave_up)?;
                            self.matched(
                                value,
                                &S::Val(cases.clone()),
                                other.clone().map(S::Val),
                                *by,
                                line,
                            )
                        }
                        // `schema.make(fields)`: the fields its schema declares, in that order,
                        // with the tag the schema gives.
                        Lib::Method(Value::Lib(of), name)
                            if matches!(&**of, Lib::Schema(_))
                                && matches!(self.program.names.text(*name), "make" | "makeUnsafe") =>
                        {
                            let Lib::Schema(described) = &**of else {
                                return Err(gave_up());
                            };
                            let Some(given @ S::Obj(_)) = args.into_iter().next() else {
                                return Err(gave_up());
                            };
                            if described.fields.is_empty() {
                                return Err(gave_up());
                            }
                            self.filled(described, given)
                        }
                        // `union.guards.Case(value)`: whether the value is what the case says.
                        Lib::Is(described) => {
                            let value = args.into_iter().next().ok_or_else(gave_up)?;
                            // Asked exactly: a whole number is held to its bounds here, however
                            // loosely a state is held to its schema.
                            let lax = std::mem::replace(&mut self.lax, false);
                            let fits = self.fits(&value, &described.ty);
                            self.lax = lax;
                            Ok(match fits? {
                                None => S::Val(Value::Bool(false)),
                                Some(goals) if goals.is_empty() => S::Val(Value::Bool(true)),
                                Some(goals) => S::Bool(format!("(and {})", goals.join(" "))),
                            })
                        }
                        // `union.isAnyOf(tags)(value)` and `Predicate.isTagged(tag)(value)`.
                        Lib::Tagged(tags, _, by) => {
                            let value = args.into_iter().next().ok_or_else(gave_up)?;
                            self.tagged(&value, tags, *by)
                        }
                        // A function of the library written both ways, called with all it takes.
                        Lib::Dual(Value::Num(arity), body) if args.len() as f64 >= *arity => {
                            let body = S::Val(body.clone());
                            self.call(&body, args, line)
                        }
                        Lib::Curried(body, rest) => {
                            let mut all = vec![args.into_iter().next().unwrap_or(S::Val(Value::Undef))];
                            all.extend(rest.iter().cloned().map(S::Val));
                            let body = S::Val(body.clone());
                            self.call(&body, all, line)
                        }
                        // `Object.keys(object)`: the names of the fields of something made,
                        // which are known even where what they hold is not.
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "Object"
                                && self.program.names.text(*member) == "keys"
                                && matches!(args.first(), Some(S::Obj(obj)) if obj.class.is_none()) =>
                        {
                            let Some(S::Obj(obj)) = args.first() else {
                                return Err(gave_up());
                            };
                            // A field named by a whole number comes first in JavaScript, and an
                            // option or a result holds its fields another way: neither is
                            // followed here.
                            let numbered = obj.fields.iter().any(|(key, _)| {
                                let text = self.program.names.text(*key);
                                !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
                            });
                            let optional = matches!(
                                obj.get(self.program.tag),
                                Some(S::Val(Value::Str(tag))) if matches!(&**tag, "Some" | "None" | "Success" | "Failure")
                            );
                            if numbered || optional {
                                return Err(gave_up());
                            }
                            Ok(S::Arr(Arc::new(
                                obj.fields
                                    .iter()
                                    .map(|(key, _)| S::Val(Value::str(self.program.names.text(*key))))
                                    .collect(),
                            )))
                        }
                        // `typeof value`, and the kind the library asks of a value
                        // (`Internal.kind`, which tells a list from an object): of a value the
                        // solver knows a part of.
                        Lib::Native(asked @ ("typeof" | "kind")) => {
                            let kind = match args.first() {
                                Some(S::Arr(_) | S::List(_)) if *asked == "kind" => "array",
                                Some(S::Obj(_) | S::Arr(_) | S::List(_) | S::Dec(..) | S::Effect(..)) => {
                                    "object"
                                }
                                Some(S::Num(..)) => "number",
                                Some(S::Big(_)) => "bigint",
                                Some(S::Str(_)) => "string",
                                Some(S::Bool(_)) => "boolean",
                                Some(S::Fn(..)) => "function",
                                _ => return Err(gave_up()),
                            };
                            Ok(S::Val(Value::str(kind)))
                        }
                        // A function of `effect/BigDecimal` given a decimal the solver knows:
                        // what its contract makes of the number and the scale.
                        Lib::Member(module, member)
                            if self.program.names.text(*module) == "BigDecimal"
                                && args.iter().any(|arg| {
                                    self.decimal_of(arg).is_some() && self.whole(arg).is_none()
                                }) =>
                        {
                            let member = self.program.names.text(*member).to_string();
                            self.decimals(&member, &args)
                        }
                        // What the contract of `effect/BigDecimal` makes of anything else in
                        // part known is not followed: its code aligns scales by powers of ten.
                        Lib::Member(module, _) if self.program.names.text(*module) == "BigDecimal" => {
                            Err(gave_up())
                        }
                        // Any other function a contract writes: the contract, run on what is
                        // known of what it is given, as the model's own code is. The rest of
                        // the library is run only on what is known whole.
                        Lib::Member(module, member)
                            if crate::prelude::contracted(
                                self.program.names.text(*module),
                                self.program.names.text(*member),
                            ) =>
                        {
                            match self.program.library_of(*module, *member) {
                                Some(Ok(function)) => self.call(&S::Val(function), args, line),
                                _ => Err(gave_up()),
                            }
                        }
                        _ => Err(gave_up()),
                    },
                    _ => Err(gave_up()),
                }
            }
            _ => Err(gave_up()),
        }
    }

    /// Whether something made carries one of these tags.
    fn tagged(&self, value: &S, tags: &[Arc<str>], by: Sym) -> P<S> {
        if !matches!(value, S::Obj(_) | S::Val(Value::Obj(_))) {
            return Err(gave_up());
        }
        Ok(match self.member(value, by)? {
            S::Val(Value::Str(held)) => S::Val(Value::Bool(tags.contains(&held))),
            S::Str(term) => match tags {
                [] => S::Val(Value::Bool(false)),
                tags => S::Bool(format!(
                    "(or false {})",
                    tags.iter()
                        .map(|tag| format!("(= {term} {})", text(tag)))
                        .collect::<Vec<_>>()
                        .join(" ")
                )),
            },
            S::Val(_) => S::Val(Value::Bool(false)),
            _ => return Err(gave_up()),
        })
    }

    /// Whether something has every field `make` would fill in, in every part of it, whatever
    /// kind of thing it is.
    fn nothing_left(&self, described: &Described, given: &S) -> bool {
        if !described.fills {
            return true;
        }
        if described.hides {
            return false;
        }
        if described.later.is_some() {
            let plain = matches!(
                given,
                S::Val(Value::Null | Value::Undef | Value::Bool(_) | Value::Num(_) | Value::Str(_))
            );
            return plain || (self.program.later(described)).is_some_and(|of| self.nothing_left(&of, given));
        }
        if described.class {
            return match given {
                S::Obj(given) => given.class.is_some(),
                S::Val(Value::Obj(given)) => given.class.is_some(),
                _ => true,
            };
        }
        let held = |key: Sym| match given {
            S::Obj(given) => given.get(key).cloned(),
            S::Val(Value::Obj(given)) => given.get(key).cloned().map(S::Val),
            _ => None,
        };
        match given {
            S::Obj(_) | S::Val(Value::Obj(_)) => {
                !described.lists()
                    && described
                        .members
                        .iter()
                        .all(|member| self.nothing_left(member, given))
                    && described.fields.iter().all(|(key, field)| match held(*key) {
                        None | Some(S::Val(Value::Undef)) => field.filled.is_none(),
                        Some(held) => self.nothing_left(field, &held),
                    })
            }
            S::Arr(items) if described.lists() => {
                let listed = described.listed(items.len()).into_iter().enumerate();
                listed.into_iter().all(|(at, of)| match (items.get(at), of) {
                    (None | Some(S::Val(Value::Undef)), Some(of)) => of.filled.is_none(),
                    (Some(item), Some(of)) => self.nothing_left(of, item),
                    (_, None) => true,
                })
            }
            // What a schema let through has nothing left out of it: only what the code made has.
            S::List(list) => {
                list.items.is_empty()
                    && (list.rests.iter()).all(|rest| self.typed.iter().any(|(name, _)| name == rest))
            }
            S::Val(
                Value::Null | Value::Undef | Value::Bool(_) | Value::Num(_) | Value::Str(_) | Value::Big(_),
            ) => true,
            S::Str(_) | S::Num(..) | S::Bool(_) | S::Big(_) | S::Dec(..) => true,
            _ => false,
        }
    }

    /// What `make` leaves of what it is given: the fields its schema declares, in that order,
    /// each left out given what its own schema gives it, in every part of it. A part it could
    /// fill something in and that is not known well enough to say what is not followed.
    fn filled(&mut self, described: &Described, given: S) -> P<S> {
        if described.hides {
            return Err(gave_up());
        }
        if !described.fills && described.fields.is_empty() || self.nothing_left(described, &given) {
            return Ok(given);
        }
        if described.class {
            return Err(gave_up());
        }
        if described.later.is_some() {
            let of = self.program.later(described).ok_or_else(gave_up)?;
            return self.filled(&of, given);
        }
        let given = match given {
            S::Obj(given) if given.class.is_none() => given,
            S::Val(Value::Obj(given)) if given.class.is_none() => Arc::new(SObj {
                class: None,
                fields: (given.fields.iter())
                    .map(|(key, value)| (*key, S::Val(value.clone())))
                    .collect(),
            }),
            S::Arr(items) if described.lists() => {
                let mut made = Vec::with_capacity(items.len());
                for (at, of) in described.listed(items.len()).into_iter().enumerate() {
                    let left = matches!(items.get(at), None | Some(S::Val(Value::Undef)));
                    match (items.get(at), of, of.and_then(|of| of.filled.as_ref())) {
                        (_, Some(of), Some(Filled::Tag(value) | Filled::With(value))) if left => {
                            made.push(self.filled(of, S::Val(value.clone()))?);
                        }
                        (_, _, Some(Filled::Unread)) if left => return Err(gave_up()),
                        (Some(item), Some(of), _) => made.push(self.filled(of, item.clone())?),
                        (Some(item), None, _) => made.push(item.clone()),
                        (None, ..) => {}
                    }
                }
                return Ok(S::Arr(Arc::new(made)));
            }
            // One that is not known whole, and could hold something the code made.
            S::List(_) => return Err(gave_up()),
            S::Val(Value::Arr(_)) => return Err(gave_up()),
            _ => return Err(gave_up()),
        };
        if described.fields.is_empty() {
            // One of several kinds: the one its literals say it is, where they are known.
            let mut could = Vec::new();
            for member in &described.members {
                let mut is = member.could_be(false);
                for (key, field) in &member.fields {
                    if !matches!(field.ty, Type::Lit { .. }) {
                        continue;
                    }
                    match given.get(*key) {
                        None | Some(S::Val(Value::Undef)) => {}
                        Some(S::Val(held)) => {
                            is &= crate::eval::allows(&field.ty, held, &self.program.names) != Some(false);
                        }
                        Some(_) => return Err(gave_up()),
                    }
                }
                if is {
                    could.push(member.clone());
                }
            }
            return match could.as_slice() {
                [of] => self.filled(of, S::Obj(given)),
                _ => Err(gave_up()),
            };
        }
        let mut made = Vec::with_capacity(described.fields.len());
        for (key, field) in &described.fields {
            let left = matches!(given.get(*key), None | Some(S::Val(Value::Undef)));
            let held = match (&field.filled, given.get(*key)) {
                (Some(Filled::Tag(value) | Filled::With(value)), _) if left => S::Val(value.clone()),
                (Some(Filled::Unread), _) if left => return Err(gave_up()),
                (_, Some(held)) => held.clone(),
                (_, None) => continue,
            };
            made.push((*key, self.filled(field, held)?));
        }
        Ok(S::Obj(Arc::new(SObj {
            class: None,
            fields: made,
        })))
    }

    /// The case of a tagged union a value's tag names, called with the value: the other
    /// where no case is written for it.
    fn matched(&mut self, value: S, cases: &S, other: Option<S>, by: Sym, line: u32) -> P<S> {
        if !matches!(value, S::Obj(_) | S::Val(Value::Obj(_))) {
            return Err(gave_up());
        }
        let S::Val(Value::Str(tag)) = self.member(&value, by)? else {
            return Err(gave_up());
        };
        let case = match self.member(cases, self.program.names.met(&tag))? {
            S::Val(Value::Undef | Value::Null) => other.ok_or_else(gave_up)?,
            case => case,
        };
        self.call(&case, vec![value], line)
    }

    /// Run an effect: what `yield*` gives. A rejection yielded, or an effect that fails,
    /// ends the handler with nothing recorded.
    fn perform(&mut self, effect: S) -> P<S> {
        if self.still {
            return Err(gave_up());
        }
        let program = self.program;
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        match effect {
            S::Effect(function, scope, args) => self.apply(&function, &scope, args),
            S::Eff(effect) => self.effect(&effect),
            S::Val(Value::Lib(inner))
                if matches!(&*inner, Lib::Member(module, member)
                    if program.names.text(*module) == "Effect" && program.names.text(*member) == "void") =>
            {
                Ok(S::Val(Value::Undef))
            }
            S::Obj(obj) if rejects(obj.class) => {
                self.rejected = obj.class;
                Err(No::Rejected)
            }
            S::Val(Value::Obj(obj)) if rejects(obj.class) => {
                self.rejected = obj.class;
                Err(No::Rejected)
            }
            S::Val(Value::Lib(inner)) => match &*inner {
                // Who is calling: any value its schema allows, and the same one each time it is read.
                Lib::Class(class) if program.kind(*class) == Kind::Context => {
                    if let Some((_, read)) = self.contexts.iter().find(|(of, _)| of == class) {
                        return Ok(read.clone());
                    }
                    let model = self.model;
                    let ty = model
                        .context_types
                        .iter()
                        .find(|(of, _)| of == class)
                        .map(|(_, ty)| ty)
                        .ok_or_else(gave_up)?;
                    let read = self.outside(ty, "context")?;
                    self.contexts.push((*class, read.clone()));
                    Ok(read)
                }
                Lib::Effect(Effect::Succeed(value)) => Ok(S::Val(value.clone())),
                Lib::Effect(Effect::Fail(failed)) => {
                    self.rejected = match failed {
                        Value::Obj(obj) => obj.class,
                        _ => None,
                    };
                    Err(No::Rejected)
                }
                Lib::Effect(Effect::Gen { closure, args }) => {
                    let scope = Scope {
                        local: None,
                        base: closure.env.clone(),
                    };
                    self.apply(
                        &closure.function,
                        &scope,
                        args.iter().cloned().map(S::Val).collect(),
                    )
                }
                // What a reaction does with values known whole is what it does with any.
                Lib::Effect(Effect::Send { aggregate, command }) => {
                    self.effect(&SEff::Send(*aggregate, S::Val(command.clone())))
                }
                Lib::Effect(Effect::Start { saga, key, input }) => {
                    self.effect(&SEff::Start(*saga, S::Val(key.clone()), S::Val(input.clone())))
                }
                Lib::Effect(Effect::Schedule { aggregate, command }) => {
                    self.effect(&SEff::Schedule(*aggregate, S::Val(command.clone())))
                }
                Lib::Effect(Effect::Signal {
                    saga,
                    key,
                    name,
                    value,
                }) => self.effect(&SEff::Signal(
                    *saga,
                    S::Val(key.clone()),
                    name.clone(),
                    S::Val(value.clone()),
                )),
                Lib::Effect(Effect::Finalizer(run)) => self.effect(&SEff::Finalizer(S::Val(run.clone()))),
                Lib::Effect(Effect::Activity(_, execute)) => self.perform(S::Val(execute.clone())),
                Lib::Effect(Effect::Await(name)) => self.awaited(name),
                Lib::Effect(Effect::Read(view, key)) => self.read_row(*view, key),
                // Piped through steps that change nothing here, it is what it was.
                Lib::Effect(Effect::Piped { base, ops })
                    if ops.iter().all(|op| matches!(&**op, Lib::Op(Op::Same))) =>
                {
                    self.perform(S::Val(base.clone()))
                }
                _ => Err(gave_up()),
            },
            _ => Err(gave_up()),
        }
    }

    /// What a view holds under a key, read by a reaction before it sends anything: a state
    /// that stands for any, or nothing, each a way of its own.
    fn read_row(&mut self, view: Sym, key: &Value) -> P<S> {
        let program = self.program;
        let model = self.model;
        if !self.trail.is_empty() {
            return Err(gave_up());
        }
        let Value::Str(key) = key else {
            return Err(gave_up());
        };
        let state_type = model
            .views
            .iter()
            .find(|one| one.name == view)
            .and_then(|one| one.state.as_ref())
            .ok_or_else(gave_up)?;
        let reads = self.reading.as_mut().ok_or_else(gave_up)?;
        let at = match reads.iter().position(|(of, under)| *of == view && under == key) {
            Some(at) => at,
            None => {
                reads.push((view, key.clone()));
                reads.len() - 1
            }
        };
        let st = format!("rd{at}");
        let tagged = |tag: &str, value: Option<S>| {
            let mut fields = vec![(program.tag, S::Val(Value::str(tag)))];
            if let Some(value) = value {
                fields.push((program.names.met("value"), value));
            }
            S::Obj(Arc::new(SObj { class: None, fields }))
        };
        if self.choose(2) == 0 {
            self.path.push(format!("{st}.live"));
            let (state, kinds) = self.stated_as(state_type, &st)?;
            self.path.extend(kinds);
            Ok(tagged("Some", Some(state)))
        } else {
            self.path.push(format!("(not {st}.live)"));
            Ok(tagged("None", None))
        }
    }

    /// A saga waiting for something under a name: what it is given, or that it waits.
    fn awaited(&mut self, name: &Arc<str>) -> P<S> {
        if self.finals.is_none() {
            return Err(gave_up());
        }
        // What it was given under a name it is given again: the first is the one that stands.
        if let Some((_, value)) = self.given_waits.iter().find(|(of, _)| of == name) {
            return Ok(value.clone());
        }
        let value = match self.awaits.clone() {
            Awaits::Never => return Err(gave_up()),
            Awaits::Stops => {
                self.waited = Some(name.clone());
                return Err(No::Wait);
            }
            Awaits::Given(of, value) if of == *name => value,
            Awaits::Given(..) => return Err(gave_up()),
            Awaits::Either => {
                if self.choose(2) == 1 {
                    self.waited = Some(name.clone());
                    return Err(No::Wait);
                }
                let given = self.name("given");
                self.declared.push(format!("(declare-const {given} String)"));
                S::Str(given)
            }
            Awaits::Each(values) => {
                if values.is_empty() {
                    return Err(gave_up());
                }
                let value = values[self.choose(values.len() as u32) as usize].clone();
                self.trail.push(Trailed::Await(name.clone(), value.clone()));
                S::Val(Value::Str(value))
            }
        };
        self.given_waits.push((name.clone(), value.clone()));
        Ok(value)
    }

    /// A saga's handler run from its start to its end, or to where it waits: its body, then
    /// what it registered to run at its end, last registered first, given how it ended. What
    /// undoes a step runs only where the saga failed. It gives whether the saga ended.
    fn saga(&mut self, handler: &Value, given: S) -> P<bool> {
        let program = self.program;
        let names = &program.names;
        let outer = self.finals.replace(Vec::new());
        self.given_waits.clear();
        self.waited = None;
        let ran = match self.call(&S::Val(handler.clone()), vec![given], 0) {
            Ok(made) => self.perform(made),
            Err(no) => Err(no),
        };
        let finals = std::mem::replace(&mut self.finals, outer).unwrap_or_default();
        let failed = match &ran {
            Ok(_) => None,
            Err(No::Refused(class)) => Some(*class),
            Err(No::Rejected) => Some(self.rejected.ok_or_else(gave_up)?),
            Err(No::Wait) => return Ok(false),
            Err(No::Stop) => return Err(No::Stop),
            Err(No::Unproved) => return Err(gave_up()),
        };
        let exit = match failed {
            Some(class) => program.exit(Err(("Fail", "error", program.make(class, None)))),
            None => program.exit(Ok(Value::Undef)),
        };
        let cause = match (&exit, failed) {
            (Value::Obj(held), Some(_)) => held.get(names.met("cause")).cloned().unwrap_or(Value::Undef),
            _ => Value::Undef,
        };
        // What runs at the end registers nothing more, and waits for nothing.
        let awaits = std::mem::replace(&mut self.awaits, Awaits::Never);
        let mut ended = Ok(true);
        for last in finals.iter().rev() {
            let made = match last {
                Final::Undo(undo, value) if failed.is_some() => {
                    self.call(undo, vec![value.clone(), S::Val(cause.clone())], 0)
                }
                Final::Undo(..) => continue,
                Final::Always(run) => self.call(run, vec![S::Val(exit.clone())], 0),
            };
            let done = match made {
                Ok(effect @ (S::Eff(_) | S::Effect(..) | S::Val(Value::Lib(_)))) => self.perform(effect),
                other => other,
            };
            match done {
                // What a finalizer fails with is nobody's to handle: the saga ends as it did.
                Ok(_) | Err(No::Refused(_) | No::Rejected) => {}
                Err(other) => {
                    ended = Err(other);
                    break;
                }
            }
        }
        self.awaits = awaits;
        ended
    }

    /// What a rule comes to. One written as an effect is run: it reads who is calling as a
    /// handler does. A rule that fails is no rule that holds.
    /// What a rule comes to of what it is given: one value, whichever way its own code goes.
    ///
    /// A rule that goes one way or the other on a condition is each of its ways in turn,
    /// here, and what they come to is put together: it holds where the conditions of some
    /// way hold and it holds on that way. Exactly one way's conditions hold, so that is
    /// what the rule comes to. A rule's ways are then not ways through the command it is
    /// asked of: ten rules that each go two ways are ten questions' worth, not a thousand.
    ///
    /// Only a way that did nothing but take conditions is put together so. One that made
    /// a name for a value, said something of one, or chose among things that are no
    /// condition and its opposite is a way through the command as before: what is said of
    /// a name has to be said whichever way is taken, and a choice among kinds has to hold
    /// of every one.
    fn held(&mut self, rule: &Value, args: Vec<S>) -> P<S> {
        let made = self.held_folded(rule, args)?;
        self.named_helper(rule, made)
    }

    fn named_helper(&mut self, rule: &Value, made: S) -> P<S> {
        // A rule nobody declared is said under a name: where the solver is asked whether
        // something follows, it says which names it used, and a report says which such
        // rules a proof leans on without proving anything a second time.
        let helper = self.model.checks.iter().position(|check| {
            check.helper
                && match (&check.rule, rule) {
                    (Value::Fn(one), Value::Fn(other)) => Arc::ptr_eq(one, other),
                    _ => false,
                }
        });
        let Some(at) = helper else { return Ok(made) };
        Ok(match made {
            S::Bool(term) => {
                self.named += 1;
                S::Bool(format!("(! {term} :named h{at}_{})", self.named))
            }
            // False of a state that is known: a way is left out for it, and no solver is asked.
            S::Val(Value::Bool(false)) => {
                leans_on(usize::MAX, &[at]);
                made
            }
            other => other,
        })
    }

    /// Every way through a rule that reads a list whose order is not known, where that is all
    /// that keeps the ways from being one value: which item is first is one of several.
    fn held_ways(&mut self, rule: &Value, args: &[S]) -> Option<Vec<(Vec<String>, Truth)>> {
        if self.quiet || !self.fold || self.parts.is_empty() || self.wide.contains(&place_of(rule)) {
            return None;
        }
        let named = self.named;
        let said = STOPPED
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let ways = self.folds(true, |run| run.held_once(rule, args.to_vec()));
        self.named = named;
        match ways {
            Ok(ways) => Some(
                ways.into_iter()
                    .map(|(taken, held)| {
                        let held = self.truth(&held);
                        (taken, held)
                    })
                    .collect(),
            ),
            // Run again the way any other is, it says itself what stops it.
            Err(_) => {
                *STOPPED.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = said;
                None
            }
        }
    }

    /// A rule taken to hold: on some way through it, it does.
    fn held_before(&mut self, rule: &Value, args: Vec<S>) -> P<S> {
        let Some(ways) = self.held_ways(rule, &args) else {
            return self.held(rule, args);
        };
        let mut terms = Vec::new();
        for (mut taken, held) in ways {
            match held {
                Truth::Known(false) => continue,
                Truth::Known(true) => {}
                Truth::Term(term) => taken.push(term),
            }
            terms.push(lists::all(&taken));
        }
        let held = match lists::some(&terms).as_str() {
            "true" => S::Val(Value::Bool(true)),
            "false" => S::Val(Value::Bool(false)),
            term => S::Bool(term.to_string()),
        };
        self.named_helper(rule, held)
    }

    /// Ask whether a rule holds: on every way through it, and none of them is followed on.
    fn ask_held(&mut self, at: usize, rule: &Value, args: Vec<S>, queries: &mut Vec<Query>) -> P<()> {
        let Some(ways) = self.held_ways(rule, &args) else {
            let held = self.held(rule, args)?;
            let held = self.truth(&held);
            self.ask(at, held, queries);
            return Ok(());
        };
        // Ways taken on conditions alone are one question. So are several, where every one is
        // a way it could go: it holds on each that is taken.
        let mut goals = Vec::new();
        for (taken, held) in ways {
            let held = match held {
                Truth::Known(true) => continue,
                Truth::Known(false) => "false".to_string(),
                Truth::Term(term) => term,
            };
            goals.push(if taken.is_empty() {
                held
            } else {
                format!("(=> {} {held})", lists::all(&taken))
            });
        }
        if goals.is_empty() {
            return Ok(());
        }
        self.ask(at, Truth::Term(lists::all(&goals)), queries);
        Ok(())
    }

    fn held_folded(&mut self, rule: &Value, args: Vec<S>) -> P<S> {
        // Already being put together as one value: it is run as it is. So is a rule of the
        // model, which is run for more than what it comes to: what it counts and adds up
        // is noted way by way, and each way is one of the step's.
        if self.quiet || !self.fold || self.wide.contains(&place_of(rule)) {
            return self.held_once(rule, args);
        }
        let outer = std::mem::take(&mut self.decisions);
        let outer_at = self.at;
        let base = self.path.len();
        let (declared, unknown) = (self.declared.len(), self.unknown.len());
        let (typed, mapped, began) = (self.typed.len(), self.mapped.len(), self.fresh);
        let (wholes, origins) = (self.wholes.len(), self.origins.len());
        let parts = self.parts.len();
        let noted = self.noted.as_ref().map(Vec::len);
        let generic = self.generic.len();
        let mut inner: Vec<(u32, u32)> = Vec::new();
        let mut ways: Vec<(Vec<String>, S)> = Vec::new();
        let mut plain = true;
        let made = loop {
            self.decisions = std::mem::take(&mut inner);
            self.at = 0;
            let (forks, chosen, fresh) = (self.forks, self.chosen, self.fresh);
            let held = self.held_once(rule, args.clone());
            let taken = self.path.split_off(base);
            inner = std::mem::take(&mut self.decisions);
            plain &= self.chosen == chosen
                && self.fresh == fresh
                && self.declared.len() == declared
                && self.unknown.len() == unknown
                && taken.len() == self.forks - forks;
            if !plain {
                break Ok(());
            }
            match held {
                Ok(held) => ways.push((taken, held)),
                Err(stopped) => break Err(stopped),
            }
            // The next way: the last choice with another to make takes it.
            while inner.last().is_some_and(|(taken, of)| taken + 1 == *of) {
                inner.pop();
            }
            match inner.last_mut() {
                Some(last) => last.0 += 1,
                None => break Ok(()),
            }
            if ways.len() >= RULE_WAYS {
                self.wide.push(place_of(rule));
                plain = false;
                break Ok(());
            }
        };
        self.decisions = outer;
        self.at = outer_at;
        made?;
        if !plain {
            // What the ways tried left behind is taken back: it is run again from here, as
            // one way through the command, and says of each name what it says.
            self.declared.truncate(declared);
            self.unknown.truncate(unknown);
            self.typed.truncate(typed);
            self.mapped.truncate(mapped);
            self.wholes.truncate(wholes);
            self.origins.truncate(origins);
            self.parts.truncate(parts);
            // And any other instance they met, which is named by what is taken back.
            self.generic.truncate(generic);
            self.fresh = began;
            if let (Some(noted), Some(had)) = (self.noted.as_mut(), noted) {
                noted.truncate(had);
            }
            return self.held_once(rule, args);
        }
        // One way, taken on nothing: what it came to, as it is.
        if let [(taken, held)] = ways.as_slice()
            && taken.is_empty()
        {
            return Ok(held.clone());
        }
        let mut terms: Vec<String> = Vec::new();
        for (mut taken, held) in ways {
            match self.truth(&held) {
                Truth::Known(false) => continue,
                Truth::Known(true) => {}
                Truth::Term(term) => taken.push(term),
            }
            match taken.len() {
                // A way taken whatever the values, on which it holds: it holds.
                0 => return Ok(S::Val(Value::Bool(true))),
                1 => terms.push(taken.remove(0)),
                _ => terms.push(format!("(and {})", taken.join(" "))),
            }
        }
        Ok(match terms.len() {
            0 => S::Val(Value::Bool(false)),
            1 => S::Bool(terms.remove(0)),
            _ => S::Bool(format!("(or {})", terms.join(" "))),
        })
    }

    fn held_once(&mut self, rule: &Value, args: Vec<S>) -> P<S> {
        self.threw = false;
        let made = self.call(&S::Val(rule.clone()), args, 0);
        // A rule that throws does not hold: what is asked is whether anything gets there.
        // Where a rule is written out for a search, a search says what comes of it.
        if matches!(made, Err(No::Unproved))
            && std::mem::take(&mut self.threw)
            && !self.given.solver.is_empty()
        {
            STOPPED
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take();
            return Ok(S::Val(Value::Bool(false)));
        }
        match made? {
            effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match self.perform(effect) {
                Err(No::Rejected) => Err(gave_up()),
                made => made,
            },
            value => Ok(value),
        }
    }

    /// Do what a reaction does. A command it sends is taken or refused: which is not known
    /// here, since anything can land before it does, so each is a way of its own, refused
    /// with any rejection the model declares.
    fn effect(&mut self, effect: &SEff) -> P<S> {
        let program = self.program;
        match effect {
            SEff::Start(saga, key, input) => {
                // A saga started by a reaction to what a reaction did is not followed.
                if self.chain.as_ref().is_some_and(|chain| chain.nested > 0) {
                    return Err(gave_up());
                }
                if self.sends.is_none() {
                    return Err(gave_up());
                }
                self.started.push((*saga, key.clone(), input.clone()));
                self.trail.push(Trailed::Start(*saga, key.clone(), input.clone()));
                Ok(S::Val(Value::Undef))
            }
            SEff::Finalizer(run) => {
                let Some(finals) = self.finals.as_mut() else {
                    return Err(gave_up());
                };
                finals.push(Final::Always(run.clone()));
                Ok(S::Val(Value::Undef))
            }
            // A run by itself is nothing to do.
            SEff::Handle(..) => Err(gave_up()),
            SEff::Signal(saga, key, name, value) => {
                if self.sends.is_none() {
                    return Err(gave_up());
                }
                self.signals
                    .push((*saga, key.clone(), name.clone(), value.clone()));
                self.trail
                    .push(Trailed::Signal(*saga, key.clone(), name.clone(), value.clone()));
                Ok(S::Val(Value::Undef))
            }
            // In a step whose commands land apart, one sent later lands as any other does:
            // taken, or leaving nothing.
            SEff::Schedule(aggregate, command) if self.chain.as_ref().is_some_and(|chain| chain.apart) => {
                let before = self.landed.len();
                let sent = self.chained(*aggregate, command.clone());
                // It lands some time from now: nothing sent next is known to come after it.
                self.landed.truncate(before);
                match sent {
                    Ok(_) | Err(No::Refused(_)) => Ok(S::Val(Value::Undef)),
                    Err(other) => Err(other),
                }
            }
            SEff::Schedule(aggregate, command) => {
                if self.sends.is_none() {
                    return Err(gave_up());
                }
                self.scheduled.push((*aggregate, command.clone()));
                self.trail.push(Trailed::Later(*aggregate, command.clone()));
                Ok(S::Val(Value::Undef))
            }
            // What a decision a reaction sends does is not followed: it lands on several
            // instances at once.
            SEff::Send(to, _) if self.model.decisions.iter().any(|one| one.name == *to) => {
                halt(format!(
                    "a reaction sends the command of the decision {}",
                    program.names.text(*to)
                ));
                Err(gave_up())
            }
            SEff::Send(aggregate, command) if self.chain.is_some() => {
                self.chained(*aggregate, command.clone())
            }
            SEff::Send(aggregate, command) => {
                let Some(sends) = self.sends.as_mut() else {
                    return Err(gave_up());
                };
                sends.push((*aggregate, command.clone()));
                let mut rejections: Vec<Sym> = program
                    .module
                    .classes
                    .iter()
                    .filter(|(_, declared)| declared.kind == Kind::Rejection)
                    .map(|(class, _)| *class)
                    .collect();
                rejections.sort();
                // What the command says it can be refused with, where it says.
                let class = match command {
                    S::Obj(obj) => obj.class,
                    S::Val(Value::Obj(obj)) => obj.class,
                    _ => None,
                };
                let declared = self
                    .model
                    .aggregates
                    .iter()
                    .filter(|one| one.name == *aggregate)
                    .flat_map(|one| &one.commands)
                    .find(|one| Some(one.class) == class)
                    .and_then(|one| one.rejects.clone());
                if let Some(declared) = declared {
                    rejections.retain(|one| declared.contains(one));
                }
                let picked = self.choose(rejections.len() as u32 + 1);
                self.trail
                    .push(Trailed::Send(*aggregate, command.clone(), picked));
                match picked as usize {
                    0 => Ok(S::Val(Value::Undef)),
                    refused => Err(No::Refused(rejections[refused - 1])),
                }
            }
            SEff::Piped(base, steps) => {
                let mut result = self.perform(base.clone());
                for step in steps {
                    if matches!(result, Err(No::Unproved | No::Stop | No::Wait)) {
                        return result;
                    }
                    // What undoes a step, where the step is done: kept for the saga's end.
                    let undo = match step {
                        S::Op(op) => match &**op {
                            SOp::Compensate(undo) => Some(undo.clone()),
                            _ => None,
                        },
                        S::Val(Value::Lib(inner)) => match &**inner {
                            Lib::Op(Op::Compensate(undo)) => Some(S::Val(undo.clone())),
                            _ => None,
                        },
                        _ => None,
                    };
                    if let Some(undo) = undo {
                        if let Ok(value) = &result {
                            let Some(finals) = self.finals.as_mut() else {
                                return Err(gave_up());
                            };
                            finals.push(Final::Undo(undo, value.clone()));
                        }
                        continue;
                    }
                    // A step named and not called: `Effect.asVoid`.
                    let named = match step {
                        S::Val(Value::Lib(inner)) => match &**inner {
                            Lib::Member(_, member) => Some(program.names.text(*member)),
                            _ => None,
                        },
                        _ => None,
                    };
                    let after = |run: &mut Self, made: S| match made {
                        effect @ (S::Eff(_) | S::Effect(..) | S::Val(Value::Lib(_))) => run.perform(effect),
                        value => Ok(value),
                    };
                    result = match (step, named, result) {
                        (_, Some("asVoid"), Ok(_)) => Ok(S::Val(Value::Undef)),
                        // Refused, there is nothing to make nothing of.
                        (_, Some("asVoid"), refused) => refused,
                        (_, Some("orDie"), result) => result,
                        (_, Some("ignore"), Ok(_) | Err(No::Refused(_) | No::Rejected)) => {
                            Ok(S::Val(Value::Undef))
                        }
                        (_, Some(_), _) => return Err(gave_up()),
                        (S::Op(op), _, result) => match (&**op, result) {
                            (SOp::Map(function), Ok(value)) => self.call(function, vec![value], 0),
                            (SOp::FlatMap(function), Ok(value)) => match function {
                                S::Fn(..) | S::Val(Value::Fn(_)) => {
                                    let made = self.call(function, vec![value], 0)?;
                                    after(self, made)
                                }
                                effect => after(self, effect.clone()),
                            },
                            (SOp::As(value), Ok(_)) => Ok(value.clone()),
                            (SOp::CatchTag(tags, handler), Err(No::Refused(class))) => {
                                let tag = program
                                    .module
                                    .classes
                                    .get(&class)
                                    .map(|declared| program.names.text(declared.tag));
                                if tag.is_some_and(|tag| tags.iter().any(|one| one == tag)) {
                                    let made =
                                        self.call(handler, vec![S::Val(program.make(class, None))], 0)?;
                                    after(self, made)
                                } else {
                                    Err(No::Refused(class))
                                }
                            }
                            (SOp::CatchAll(handler), Err(No::Refused(class))) => {
                                let made = self.call(handler, vec![S::Val(program.make(class, None))], 0)?;
                                after(self, made)
                            }
                            (_, other) => other,
                        },
                        _ => return Err(gave_up()),
                    };
                }
                result
            }
        }
    }

    /// One command landing on one instance: the state before, the state after and what was
    /// recorded. `None` where it was refused or recorded nothing. `existed` says whether the
    /// instance had recorded anything: one that had not starts where every instance starts.
    fn landing(&mut self, aggregate: &Aggregate, sent: &S, existed: bool) -> P<Option<(S, S, Vec<S>)>> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        let place = model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate.name)
            .ok_or_else(gave_up)?;
        let trusted = self.given.provable.get(place).copied().unwrap_or(false);
        let before = if existed {
            let state = self.any(state_type, "state", trusted)?;
            if trusted {
                for at in self.given.assumed.clone() {
                    if model.checks[at].of != aggregate.name {
                        continue;
                    }
                    let held = self.held(&model.checks[at].rule, vec![state.clone()])?;
                    match self.truth(&held) {
                        Truth::Known(true) => {}
                        Truth::Known(false) => return Ok(None),
                        Truth::Term(term) => self.path.push(term),
                    }
                }
            }
            state
        } else {
            S::Val(aggregate.initial.clone())
        };
        let tag = match self.member(sent, program.tag)? {
            S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
            _ => return Err(gave_up()),
        };
        let Some(decide) = aggregate.decide.get(tag) else {
            return Ok(None);
        };
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = |key: &str| {
            S::Obj(Arc::new(SObj {
                class: Some(program.given),
                fields: vec![(names.met(key), moment(program, now.clone()))],
            }))
        };
        // Deciding sends nothing: a reaction's sends are not what is being run here.
        let sends = self.sends.take();
        let given = self.deciding(aggregate, &sent.clone(), &now);
        let decided = self.call(
            &S::Val(decide.clone()),
            vec![before.clone(), sent.clone(), given],
            0,
        );
        let decided = match decided {
            Ok(effect @ (S::Effect(..) | S::Val(Value::Lib(_)))) => self.perform(effect),
            other => other,
        };
        self.sends = sends;
        let decided = match decided {
            Err(No::Rejected) => return Ok(None),
            made => made?,
        };
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let events: Vec<S> = match &decided {
            S::Arr(events) => events.to_vec(),
            S::Val(Value::Arr(events)) => events.iter().cloned().map(S::Val).collect(),
            S::Obj(obj) if rejects(obj.class) => return Ok(None),
            S::Val(Value::Obj(obj)) if rejects(obj.class) => return Ok(None),
            _ => return Err(gave_up()),
        };
        if events.is_empty() {
            return Ok(None);
        }
        let mut after = before.clone();
        for event in &events {
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            if let Some(evolve) = aggregate.evolve.get(tag) {
                after = self
                    .call(
                        &S::Val(evolve.clone()),
                        vec![after, event.clone(), clock("at")],
                        0,
                    )
                    .map(|after| kept(aggregate.state.as_ref(), after, program))?;
            }
        }
        Ok(Some((before, after, events)))
    }

    /// Run a block inside another, with names of its own, and hand on what it gave the
    /// names around it. A name the block itself declares is its own: what it is given
    /// ends with the block. `own` are the names the block is run with besides: what a loop
    /// takes each item as.
    fn inner(&mut self, statements: &[Stmt], inner: &mut Scope, scope: &mut Scope, own: &Pattern) -> P<Flow> {
        let mark = self.writes.len();
        let flow = self.block(statements, inner)?;
        let given: Vec<(Sym, S)> = self.writes.drain(mark..).collect();
        for (name, value) in given {
            if declares(statements, name) || binds(own, name) {
                continue;
            }
            *scope = scope.with(name, value.clone());
            // The block around that one is told in its turn.
            self.writes.push((name, value));
        }
        Ok(flow)
    }

    fn block(&mut self, statements: &[Stmt], scope: &mut Scope) -> P<Flow> {
        let mut at = 0;
        let made = self.block_to(statements, scope, &mut at);
        if matches!(made, Err(No::Unproved)) && !self.quiet {
            let mut stopped = STOPPED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            let line = statements.get(at).and_then(Stmt::line);
            // What stopped it says no line: it is this statement, or something it says of it.
            match (&*stopped, line) {
                (Some(said), _) if said.starts_with("line ") && !self.of_the_library(said) => {}
                (Some(said), Some(line)) if said.starts_with("line ") => {
                    let said = said.split_once(", ").map_or("a statement", |(_, said)| said);
                    *stopped = Some(format!("line {line}, {said}"));
                }
                (Some(said), Some(line)) => *stopped = Some(format!("line {line}, {said}")),
                (None, Some(line)) => {
                    let what = match &statements[at] {
                        Stmt::Let(Pattern::Array(..), _) => "a list taken apart",
                        Stmt::Let(Pattern::Object(..), _) => "an object taken apart",
                        Stmt::Each(..) | Stmt::Loop(..) => "a loop",
                        _ => "a statement",
                    };
                    *stopped = Some(format!("line {line}, {what}"));
                }
                (_, None) => {}
            }
        }
        made
    }

    /// Run a block, keeping which of its statements it has come to.
    fn block_to(&mut self, statements: &[Stmt], scope: &mut Scope, at: &mut usize) -> P<Flow> {
        for (place, statement) in statements.iter().enumerate() {
            *at = place;
            match statement {
                // A loop over a list every item of which is in hand is each item in turn.
                // One over a list only part of which is known has no last turn to follow.
                Stmt::Each(pattern, list, body) => {
                    let items: Vec<S> = match self.expr(list, scope)? {
                        S::Arr(items) => items.to_vec(),
                        S::Val(Value::Arr(items)) => items.iter().cloned().map(S::Val).collect(),
                        S::List(list) if self.in_parts(&list).is_some() => {
                            match self.each_of(pattern, &list, body, scope)? {
                                Flow::Next => continue,
                                flow => return Ok(flow),
                            }
                        }
                        _ => {
                            halt("a loop over a list that is not known whole".to_string());
                            return Err(gave_up());
                        }
                    };
                    if items.len() > TURNS {
                        halt(format!("a loop of more than {TURNS} turns"));
                        return Err(gave_up());
                    }
                    for item in items {
                        let mut each = self.bind(pattern, item, scope.clone())?;
                        match self.inner(body, &mut each, scope, pattern)? {
                            Flow::Next | Flow::Continue => {}
                            Flow::Break => break,
                            flow => return Ok(flow),
                        }
                    }
                }
                Stmt::Let(pattern, expr) => {
                    let value = self.expr(expr, scope)?;
                    *scope = self.bind(pattern, value, scope.clone())?;
                }
                Stmt::Expr(expr) => {
                    self.expr(expr, scope)?;
                }
                Stmt::Return(expr) => {
                    return Ok(Flow::Return(match expr {
                        Some(expr) => self.expr(expr, scope)?,
                        None => S::Val(Value::Undef),
                    }));
                }
                Stmt::If(test, then, otherwise) => {
                    let tested = self.expr(test, scope)?;
                    let taken = if self.test(&tested) { then } else { otherwise };
                    match self.inner(taken, &mut scope.clone(), scope, &Pattern::Ignore)? {
                        Flow::Next => {}
                        flow => return Ok(flow),
                    }
                }
                Stmt::Switch(on, cases) => {
                    let on = self.expr(on, scope)?;
                    let mut from = None;
                    for (at, (test, _)) in cases.iter().enumerate() {
                        let Some(test) = test else { continue };
                        let tested = self.expr(test, scope)?;
                        let same = self.binary(Binary::Eq, on.clone(), tested)?;
                        if self.test(&same) {
                            from = Some(at);
                            break;
                        }
                    }
                    let from = from.or_else(|| cases.iter().position(|(test, _)| test.is_none()));
                    if let Some(from) = from {
                        let mut inner = scope.clone();
                        for (_, body) in &cases[from..] {
                            match self.inner(body, &mut inner, scope, &Pattern::Ignore)? {
                                Flow::Next => {}
                                Flow::Break => break,
                                flow => return Ok(flow),
                            }
                        }
                    }
                }
                Stmt::Break => return Ok(Flow::Break),
                Stmt::Continue => return Ok(Flow::Continue),
                // A name is given another value: from here on, on this way through, it is
                // that one. The block around this one is told when this one ends.
                Stmt::Assign(name, expr) => {
                    let value = self.expr(expr, scope)?;
                    if scope.get(*name).is_none() {
                        return Err(gave_up());
                    }
                    *scope = scope.with(*name, value.clone());
                    self.writes.push((*name, value));
                }
                // `while`, `do while` and `for (;;)`: followed turn by turn while whether
                // it goes round again is known. One that ends on a name for a value has
                // no last turn to follow, and is left to a search.
                Stmt::Loop(test, body, step, first) => {
                    let mut turns = 0;
                    loop {
                        if turns > 0 || !*first {
                            let tested = self.expr(test, scope)?;
                            match self.truth(&tested) {
                                Truth::Known(true) => {}
                                Truth::Known(false) => break,
                                Truth::Term(_) => {
                                    halt("a loop that ends on a value that is not known".to_string());
                                    return Err(gave_up());
                                }
                            }
                        }
                        turns += 1;
                        if turns > TURNS {
                            halt(format!("a loop of more than {TURNS} turns"));
                            return Err(gave_up());
                        }
                        match self.inner(body, &mut scope.clone(), scope, &Pattern::Ignore)? {
                            Flow::Next | Flow::Continue => {}
                            Flow::Break => break,
                            flow => return Ok(flow),
                        }
                        match self.block(step, scope)? {
                            Flow::Next => {}
                            flow => return Ok(flow),
                        }
                    }
                }
            }
        }
        Ok(Flow::Next)
    }

    fn expr(&mut self, expr: &Expr, scope: &Scope) -> P<S> {
        let made = self.expr_of(expr, scope);
        // What stops a side worked out quietly stops nothing: it is followed the other way.
        if matches!(made, Err(No::Unproved)) && !self.quiet {
            let mut stopped = STOPPED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            // The innermost is the first to say so, of what the model's own files say: code
            // of the library is said by the call of it.
            if stopped.as_ref().is_none_or(|said| self.of_the_library(said)) {
                *stopped = Some(self.worded(expr));
            }
        }
        made
    }

    /// Whether what a run stopped at is on a line of the library, and not of the model.
    fn of_the_library(&self, said: &str) -> bool {
        said.strip_prefix("line ")
            .and_then(|rest| rest.split_once(','))
            .and_then(|(line, _)| line.parse::<u32>().ok())
            .and_then(|line| {
                self.program
                    .module
                    .files
                    .get((line / crate::lower::FILE) as usize)
            })
            .is_some_and(|file| file.starts_with("effect/"))
    }

    /// A few words for a piece of code, as whoever wrote it would know it.
    fn worded(&self, expr: &Expr) -> String {
        let names = &self.program.names;
        let named = |expr: &Expr| match expr {
            Expr::Var(name, _) => names.text(*name).to_string(),
            Expr::Member(of, key) => match &**of {
                Expr::Var(name, _) => format!("{}.{}", names.text(*name), names.text(*key)),
                _ => format!(".{}", names.text(*key)),
            },
            _ => "a function".to_string(),
        };
        let what = self.worded_of(expr, &named);
        match (expr, expr.line()) {
            (Expr::Call(..) | Expr::Var(..) | Expr::Unread(..), _) | (_, None) => what,
            (_, Some(line)) => format!("line {line}, {what}"),
        }
    }

    fn worded_of(&self, expr: &Expr, named: &dyn Fn(&Expr) -> String) -> String {
        let names = &self.program.names;
        match expr {
            Expr::Call(callee, _, line) => format!("line {line}, `{}(…)`", named(callee)),
            Expr::Var(name, line) => format!("line {line}, `{}`", names.text(*name)),
            Expr::Unread(line, what) => format!("line {line}, {what}"),
            Expr::Member(..) => format!("`{}`", named(expr)),
            Expr::Binary(op, ..) => format!(
                "`{}`",
                match op {
                    Binary::Eq => "===",
                    Binary::Ne => "!==",
                    Binary::Lt => "<",
                    Binary::Le => "<=",
                    Binary::Gt => ">",
                    Binary::Ge => ">=",
                    Binary::Add => "+",
                    Binary::Sub => "-",
                    Binary::Mul => "*",
                    Binary::Div => "/",
                    Binary::Rem => "%",
                }
            ),
            Expr::Index(..) => "a value read by its place, `list[i]`".to_string(),
            Expr::Template(..) => "a text written with `${…}`".to_string(),
            Expr::Array(_) => "a list written out".to_string(),
            Expr::Object(_) => "an object written out".to_string(),
            Expr::New(class, ..) => format!("`new {}(…)`", names.text(*class)),
            Expr::Cond(..) => "`a ? b : c`".to_string(),
            Expr::And(..) => "`&&`".to_string(),
            Expr::Or(..) => "`||`".to_string(),
            Expr::Coalesce(..) => "`??`".to_string(),
            Expr::Spread(_) => "`...list`".to_string(),
            Expr::Not(_) => "`!`".to_string(),
            Expr::Neg(_) => "`-`".to_string(),
            Expr::Yield(_) => "a `yield*`".to_string(),
            Expr::Lit(_) | Expr::Function(_) => "a value".to_string(),
        }
    }

    fn expr_of(&mut self, expr: &Expr, scope: &Scope) -> P<S> {
        match expr {
            Expr::Lit(value) => Ok(S::Val(value.clone())),
            Expr::Var(name, _) => match scope.get(*name) {
                Some(value) => Ok(value),
                None => self
                    .program
                    .global(*name)
                    .map(|value| S::Val(value.clone()))
                    .ok_or_else(gave_up),
            },
            Expr::Function(function) => Ok(S::Fn(function.clone(), scope.clone())),
            Expr::Member(object, key) => {
                let object = self.expr(object, scope)?;
                if let S::List(list) = &object {
                    if self.program.names.text(*key) == "length" {
                        return self.length(&list.clone());
                    }
                    return Err(gave_up());
                }
                let made = self.member(&object, *key);
                self.threw |= made.is_err() && matches!(object, S::Val(Value::Undef | Value::Null));
                made
            }
            Expr::Object(fields) => {
                let mut out: Vec<(Sym, S)> = Vec::with_capacity(fields.len());
                let set = |out: &mut Vec<(Sym, S)>, key: Sym, value: S| match out
                    .iter_mut()
                    .find(|(name, _)| *name == key)
                {
                    Some(slot) => slot.1 = value,
                    None => out.push((key, value)),
                };
                for field in fields {
                    match field {
                        Field::One(key, expr) => {
                            let value = self.expr(expr, scope)?;
                            set(&mut out, *key, value);
                        }
                        Field::Spread(expr) => match self.expr(expr, scope)? {
                            S::Obj(obj) => {
                                for (key, value) in &obj.fields {
                                    set(&mut out, *key, value.clone());
                                }
                            }
                            S::Val(Value::Obj(obj)) => {
                                for (key, value) in &obj.fields {
                                    set(&mut out, *key, S::Val(value.clone()));
                                }
                            }
                            S::Val(Value::Undef | Value::Null) => {}
                            _ => return Err(gave_up()),
                        },
                        Field::Computed(..) => return Err(gave_up()),
                    }
                }
                let made = S::Obj(Arc::new(SObj {
                    class: None,
                    fields: out,
                }));
                Ok(self.whole(&made).map(S::Val).unwrap_or(made))
            }
            Expr::Array(items) => {
                let mut out = Vec::with_capacity(items.len());
                let mut rests: Vec<String> = Vec::new();
                for item in items {
                    match item {
                        Item::One(expr) => out.push(self.expr(expr, scope)?),
                        Item::Spread(expr) => match self.expr(expr, scope)? {
                            S::Arr(items) => out.extend(items.iter().cloned()),
                            S::Val(Value::Arr(items)) => out.extend(items.iter().cloned().map(S::Val)),
                            // A list only part of which is known, with more written round it:
                            // what is known of it is what it holds, in no order.
                            S::List(list) => {
                                out.extend(list.items.iter().cloned());
                                rests.extend(list.rests.iter().cloned());
                            }
                            _ => return Err(gave_up()),
                        },
                    }
                }
                if !rests.is_empty() {
                    return Ok(S::List(Arc::new(SList { items: out, rests })));
                }
                let made = S::Arr(Arc::new(out));
                Ok(self.whole(&made).map(S::Val).unwrap_or(made))
            }
            Expr::Call(callee, args, line) => {
                // A method of a list only part of which is known.
                if let Expr::Member(object, name) = &**callee {
                    let object = self.expr(object, scope)?;
                    let mut values = Vec::with_capacity(args.len());
                    for arg in args {
                        self.argument(arg, scope, &mut values)?;
                    }
                    if let S::List(list) = &object {
                        let made = self.listed(&list.clone(), *name, values, None, *line);
                        // What throws of an item throws only where the list has such a one,
                        // and nothing before it settled what was asked.
                        self.threw = false;
                        return made;
                    }
                    // A list written out of names for values is a list all of which is known:
                    // how many there are, and each by its place.
                    // One written out of values that are known is the same, where what it is
                    // asked is not: a function that reads a name for a value, or such a value.
                    let known = match &object {
                        S::Val(Value::Arr(items))
                            if values.iter().any(|value| !matches!(value, S::Val(_))) =>
                        {
                            Some(Arc::new(items.iter().cloned().map(S::Val).collect::<Vec<_>>()))
                        }
                        S::Arr(items) => Some(items.clone()),
                        _ => None,
                    };
                    if let Some(items) = &known {
                        let method = self.program.names.text(*name);
                        if matches!(
                            method,
                            "map" | "filter" | "flatMap" | "every" | "some" | "reduce" | "concat"
                        ) {
                            let list = SList {
                                items: items.to_vec(),
                                rests: Vec::new(),
                            };
                            // Which of them are kept is not known, and nothing may go one
                            // way or the other: each is there where it is.
                            if self.quiet
                                && !self.loose
                                && self.noted.is_none()
                                && method == "filter"
                                && let [function] = values.as_slice()
                                && takes(function, 1)
                            {
                                return self.kept_where(&list, &function.clone(), *line);
                            }
                            let whole = S::Arr(items.clone());
                            let made = self.listed(&list, *name, values, Some(&whole), *line);
                            self.threw = false;
                            return Ok(match made? {
                                S::List(made) if made.rests.is_empty() => {
                                    S::Arr(Arc::new(made.items.clone()))
                                }
                                made => made,
                            });
                        }
                        // `find(so)`: each in turn, until one is.
                        if let ("find", [function]) = (method, values.as_slice()) {
                            let whole = S::Arr(items.clone());
                            for (at, item) in items.iter().enumerate() {
                                let place = S::Val(Value::Num(at as f64));
                                let given = vec![item.clone(), place, whole.clone()];
                                let so = self.call(function, given, *line)?;
                                if self.test(&so) {
                                    return Ok(item.clone());
                                }
                            }
                            return Ok(S::Val(Value::Undef));
                        }
                        // `join(between)`: each written, and nothing for one that is not there.
                        if let ("join", [] | [S::Val(Value::Str(_)) | S::Str(_)]) =
                            (method, values.as_slice())
                        {
                            let between = values.first().cloned().unwrap_or(S::Val(Value::str(",")));
                            let mut parts = Vec::with_capacity(items.len() * 2);
                            for (at, item) in items.iter().enumerate() {
                                if at > 0 {
                                    parts.push(between.clone());
                                }
                                if !matches!(item, S::Val(Value::Null | Value::Undef)) {
                                    parts.push(item.clone());
                                }
                            }
                            return self.joined(&parts);
                        }
                        // `includes(value)`: it is one of them.
                        if let ("includes", [wanted]) = (method, values.as_slice()) {
                            let mut terms = Vec::new();
                            for item in items.iter() {
                                let same = self.binary(Binary::Eq, item.clone(), wanted.clone())?;
                                match self.truth(&same) {
                                    Truth::Known(true) => return Ok(S::Val(Value::Bool(true))),
                                    Truth::Known(false) => {}
                                    Truth::Term(term) => terms.push(term),
                                }
                            }
                            return Ok(match terms.len() {
                                0 => S::Val(Value::Bool(false)),
                                1 => S::Bool(terms.remove(0)),
                                _ => S::Bool(format!("(or {})", terms.join(" "))),
                            });
                        }
                    }
                    // A text the solver knows, or one that is known asked about one it knows.
                    if matches!(object, S::Str(_) | S::Val(Value::Str(_)))
                        && (matches!(object, S::Str(_))
                            || values.iter().any(|value| self.whole(value).is_none()))
                        && let Some(made) = self.asked_of_text(&object, *name, &values)?
                    {
                        return Ok(made);
                    }
                    if let S::Eff(effect) = &object
                        && let (SEff::Handle(saga, key), "signal") =
                            (&**effect, self.program.names.text(*name))
                    {
                        let mut values = values.into_iter();
                        let Some(S::Val(Value::Lib(deferred))) = values.next() else {
                            return Err(gave_up());
                        };
                        let Lib::Deferred(deferred) = &*deferred else {
                            return Err(gave_up());
                        };
                        let value = values.next().unwrap_or(S::Val(Value::Undef));
                        return Ok(S::Eff(Arc::new(SEff::Signal(
                            *saga,
                            key.clone(),
                            deferred.clone(),
                            value,
                        ))));
                    }
                    // An effect piped through steps: one a reaction makes, or one made of values
                    // known whole.
                    let effect = match &object {
                        S::Eff(_) => true,
                        S::Val(Value::Lib(inner)) => matches!(&**inner, Lib::Effect(_)),
                        _ => false,
                    };
                    if effect && self.program.names.text(*name) == "pipe" {
                        return Ok(S::Eff(Arc::new(SEff::Piped(object, values))));
                    }
                    // Something made that has no `pipe` of its own, piped: each step is called
                    // with what the one before gave, as the library's `pipe` does.
                    let own = |run: &Self| match &object {
                        S::Obj(obj) => obj.get(*name).is_some(),
                        _ => run
                            .member(&object, *name)
                            .is_ok_and(|held| !matches!(held, S::Val(Value::Undef))),
                    };
                    if self.program.names.text(*name) == "pipe"
                        && matches!(object, S::Obj(_) | S::Val(Value::Obj(_)))
                        && !own(self)
                    {
                        let mut made = object;
                        for step in values {
                            made = self.call(&step, vec![made], *line)?;
                        }
                        return Ok(made);
                    }
                    let callee = self.member(&object, *name)?;
                    return self.call(&callee, values, *line);
                }
                let callee = self.expr(callee, scope)?;
                let mut values = Vec::with_capacity(args.len());
                for arg in args {
                    self.argument(arg, scope, &mut values)?;
                }
                self.call(&callee, values, *line)
            }
            Expr::New(class, args, _) => {
                let given = match args.first() {
                    Some(arg) => Some(self.expr(arg, scope)?),
                    None => None,
                };
                self.construct(*class, given)
            }
            Expr::Cond(test, then, otherwise) => {
                let tested = self.expr(test, scope)?;
                // Two values that only say something are one value the solver chooses
                // between: a rule with ten choices in it is one question, and not a
                // thousand ways.
                if let (Truth::Term(term), true) =
                    (self.truth(&tested), self.plain(then) && self.plain(otherwise))
                    && let (Some(a), Some(b)) = (self.quietly(then, scope), self.quietly(otherwise, scope))
                    && let Some(made) = self.either(&term, &a, &b)
                {
                    return Ok(made);
                }
                if self.test(&tested) {
                    self.expr(then, scope)
                } else {
                    self.expr(otherwise, scope)
                }
            }
            Expr::And(left, right) => {
                let left = self.expr(left, scope)?;
                if let (S::Bool(term), true) = (&left, self.plain(right)) {
                    match self.quietly(right, scope) {
                        Some(S::Bool(other)) => return Ok(S::Bool(format!("(and {term} {other})"))),
                        Some(S::Val(Value::Bool(true))) => return Ok(left),
                        Some(S::Val(Value::Bool(false))) => return Ok(S::Val(Value::Bool(false))),
                        _ => {}
                    }
                }
                if self.test(&left) {
                    self.expr(right, scope)
                } else {
                    // What is false of a truth is `false`: of anything else, the path says which.
                    Ok(match left {
                        S::Bool(_) => S::Val(Value::Bool(false)),
                        other => other,
                    })
                }
            }
            Expr::Or(left, right) => {
                let left = self.expr(left, scope)?;
                if let (S::Bool(term), true) = (&left, self.plain(right)) {
                    match self.quietly(right, scope) {
                        Some(S::Bool(other)) => return Ok(S::Bool(format!("(or {term} {other})"))),
                        Some(S::Val(Value::Bool(false))) => return Ok(left),
                        Some(S::Val(Value::Bool(true))) => return Ok(S::Val(Value::Bool(true))),
                        _ => {}
                    }
                }
                if self.test(&left) {
                    Ok(match left {
                        S::Bool(_) => S::Val(Value::Bool(true)),
                        other => other,
                    })
                } else {
                    self.expr(right, scope)
                }
            }
            Expr::Coalesce(left, right) => match self.expr(left, scope)? {
                S::Val(Value::Undef | Value::Null) => self.expr(right, scope),
                value => Ok(value),
            },
            Expr::Not(inner) => {
                let inner = self.expr(inner, scope)?;
                Ok(match self.truth(&inner) {
                    Truth::Known(known) => S::Val(Value::Bool(!known)),
                    Truth::Term(term) => S::Bool(format!("(not {term})")),
                })
            }
            Expr::Neg(inner) => match self.expr(inner, scope)? {
                S::Val(Value::Num(value)) => Ok(S::Val(Value::Num(-value))),
                S::Num(term, whole) => Ok(S::Num(format!("(- {term})"), whole)),
                S::Val(Value::Big(whole)) => Ok(S::Val(Value::big(-(*whole).clone()))),
                S::Big(term) => Ok(S::Big(format!("(- {term})"))),
                _ => Err(gave_up()),
            },
            Expr::Binary(operator, left, right) => {
                let left = self.expr(left, scope)?;
                let right = self.expr(right, scope)?;
                self.binary(*operator, left, right)
            }
            // A place in a list that is known whole, by a number that is: any other is not
            // followed.
            Expr::Index(object, index) => {
                let object = self.expr(object, scope)?;
                let index = self.expr(index, scope)?;
                let items: Vec<S> = match &object {
                    S::Arr(items) => items.to_vec(),
                    S::Val(Value::Arr(items)) => items.iter().cloned().map(S::Val).collect(),
                    S::Obj(_) | S::Val(Value::Obj(_)) => {
                        return match &index {
                            S::Val(Value::Str(key)) => match self.program.names.find(key) {
                                Some(key) => self.member(&object, key),
                                None => Ok(S::Val(Value::Undef)),
                            },
                            _ => Err(gave_up()),
                        };
                    }
                    S::List(list) => return self.placed(&list.clone(), &index),
                    S::Str(held) => return self.letter(held, &index),
                    _ => return Err(gave_up()),
                };
                match index {
                    S::Val(Value::Num(at)) => {
                        Ok(if at >= 0.0 && at.fract() == 0.0 && at < items.len() as f64 {
                            items[at as usize].clone()
                        } else {
                            S::Val(Value::Undef)
                        })
                    }
                    _ => Err(gave_up()),
                }
            }
            // A text with values written into it: each a text, a truth, or a whole number,
            // which is written as its digits. Any other number is written as JavaScript
            // writes it only where it is known.
            Expr::Template(texts, values) => {
                let mut parts = Vec::with_capacity(texts.len() + values.len());
                for (at, written) in texts.iter().enumerate() {
                    parts.push(S::Val(Value::Str(written.clone())));
                    if let Some(value) = values.get(at) {
                        parts.push(self.expr(value, scope)?);
                    }
                }
                self.joined(&parts)
            }
            Expr::Yield(inner) => {
                let effect = self.expr(inner, scope)?;
                self.perform(effect)
            }
            // The arguments a list is spread into are run, not followed.
            Expr::Spread(_) => Err(gave_up()),
            Expr::Unread(..) => Err(gave_up()),
        }
    }

    /// What the solver is asked, for a rule that came to this on the way taken so far.
    fn ask(&self, check: usize, held: Truth, queries: &mut Vec<Query>) {
        // Past the first pair in focus, only relations are asked: the rest was, the first time.
        if self.given.focus > 0
            && !(usize::MAX / 2..usize::MAX / 2 + self.model.relations.len()).contains(&check)
        {
            return;
        }
        let goal = match held {
            Truth::Known(true) => return,
            // It is false here: proved only where nothing gets here.
            Truth::Known(false) => "false".to_string(),
            // It is what this way through already takes to hold: a step that leaves alone what
            // a rule reads leaves the rule saying what it said before.
            Truth::Term(term) if self.path.contains(&term) && !term.contains(" :named h") => return,
            Truth::Term(term) => term,
        };
        let mut text = String::new();
        if [&goal]
            .into_iter()
            .chain(&self.path)
            .any(|term| term.contains("(js"))
        {
            text.push_str(ROUNDED);
        }
        for line in &self.declared {
            text.push_str(line);
            text.push('\n');
        }
        let lists = (!self.parts.is_empty()).then(|| {
            Box::new(Untold {
                lists: self.lists.clone(),
                path: self.path.clone(),
                goal: goal.clone(),
                at: text.len(),
            })
        });
        // A rule nobody declared that is asserted by itself is asserted under a name, one
        // to a question: the solver says which it used. One said inside something else is
        // said plainly, and the question is taken to lean on it.
        let mut leans = Vec::new();
        for (count, assumed) in self.path.iter().enumerate() {
            match named(assumed) {
                Some((inner, at)) => {
                    text.push_str(&format!("(assert (! {} :named h{at}_{count}))\n", unnamed(inner)));
                }
                None => {
                    names_in(assumed, &mut leans);
                    text.push_str(&format!("(assert {})\n", unnamed(assumed)));
                }
            }
        }
        // What is asked is no assumption: one inside what is asked may be.
        if named(&goal).is_none() {
            names_in(&goal, &mut leans);
        }
        text.push_str(&format!("(assert (not {}))\n", unnamed(&goal)));
        queries.push(Query {
            check,
            text,
            by: None,
            way: None,
            leans,
            lists,
        });
    }

    /// Ask whether every whole number of a state an aggregate is left in is one held
    /// exactly. A proof takes that it is: past there adding one gives the number back, and
    /// nothing said of whole numbers holds. This is how it is known where a proof leans on it.
    ///
    /// Where a step does not keep them within that, it is asked whether it takes none
    /// further than a stride past the largest the instance held before, for each of
    /// `STRIDES`: an instance that starts small is then exact for as many events as go
    /// with the stride, and the report says no instance records that many.
    fn exact(&mut self, aggregate: Sym, before: &S, state: &S, ty: &Type, queries: &mut Vec<Query>) {
        // It was asked, and they are not: what is proved of it is proved without them.
        if loosed(self.model, aggregate) {
            return;
        }
        let mut goals = Vec::new();
        self.exactly(state, ty, &mut goals);
        if goals.is_empty() {
            return;
        }
        let each: Vec<String> = goals.iter().map(Exact::goal).collect();
        let held = Truth::Term(format!("(and true {})", each.join(" ")));
        self.ask(exact_of(self.model, aggregate), held, queries);
        let mut was = Vec::new();
        whole_numbers(before, &mut was);
        let size = |term: (&str, bool)| {
            let above = against(">=", term, ("0", true));
            format!("(ite {above} {0} (- {0}))", term.0)
        };
        let starts_small = self
            .model
            .aggregates
            .iter()
            .find(|one| one.name == aggregate)
            .is_some_and(|one| small(&one.initial));
        for (tier, (stride, _)) in STRIDES.iter().enumerate() {
            // Of a number each item of a list holds, only that it is exact is asked.
            let plain = goals.iter().all(|goal| matches!(goal, Exact::One(..)));
            let grown = if starts_small && plain {
                let each: Vec<String> = goals
                    .iter()
                    .filter_map(|goal| match goal {
                        Exact::One(term, whole) if !was.contains(term) => {
                            Some((size((term, *whole)), *whole))
                        }
                        _ => None,
                    })
                    .map(|(is, whole)| {
                        let is = (is.as_str(), whole);
                        let mut ways = vec![against("<=", is, (stride, true))];
                        for one in &was {
                            let most = format!("(+ {} {stride})", size((one, true)));
                            ways.push(against("<=", is, (&most, true)));
                        }
                        format!("(or {})", ways.join(" "))
                    })
                    .collect();
                // An instance that has recorded fewer events than the report says holds none
                // within a stride of the largest that is exact: nothing is asked of others.
                let near: Vec<String> = was
                    .iter()
                    .map(|one| format!("(<= {} (- {SAFE} {stride}))", size((one, true))))
                    .collect();
                Truth::Term(format!(
                    "(=> (and true {}) (and true {}))",
                    near.join(" "),
                    each.join(" ")
                ))
            } else {
                Truth::Known(false)
            };
            self.ask(grown_of(self.model, aggregate, tier), grown, queries);
        }
    }

    /// The state a step finds an instance in. Where the aggregate's whole numbers are not
    /// shown to stay ones JavaScript holds exactly, each is any whole number at all: what a
    /// schema says of one, and that it is exact, was true only of the number before it was
    /// rounded.
    fn found(&mut self, aggregate: Sym, state: S) -> S {
        if loosed(self.model, aggregate) {
            return self.any_whole(&state, &[]);
        }
        // Where no step is shown to keep them exact outright, the report says how many events
        // no instance records, and no step takes one further than a stride: by then the
        // largest is not past half of the exact ones. That is taken here, where it is said.
        if strided(self.model, aggregate) {
            let mut held = Vec::new();
            whole_numbers(&state, &mut held);
            let (stride, _) = STRIDES[STRIDES.len() - 1];
            for term in held {
                self.path
                    .push(format!("(<= (- {stride} {SAFE}) {term} (- {SAFE} {stride}))"));
            }
        }
        state
    }

    /// The state a step leaves an instance in. Where the aggregate's whole numbers are not
    /// shown to stay exact, each one the step made is any whole number at all: what the real
    /// code leaves is the sum rounded, and not the sum. One it left alone is as it was.
    fn left(&mut self, aggregate: Sym, before: &S, after: S) -> S {
        if loosed(self.model, aggregate) {
            let mut was = Vec::new();
            whole_numbers(before, &mut was);
            self.any_whole(&after, &was)
        } else {
            after
        }
    }

    /// A value with each whole number in it that is a name for one made a name for any
    /// whole number, but for those in `kept`.
    fn any_whole(&mut self, value: &S, kept: &[String]) -> S {
        match value {
            S::Num(term, true) if !kept.contains(term) => {
                let name = self.name("rounded");
                self.declared.push(format!("(declare-const {name} Int)"));
                S::Num(name, true)
            }
            S::Obj(obj) => S::Obj(Arc::new(SObj {
                class: obj.class,
                fields: obj
                    .fields
                    .iter()
                    .map(|(key, inner)| (*key, self.any_whole(inner, kept)))
                    .collect(),
            })),
            S::Arr(items) => S::Arr(Arc::new(
                items.iter().map(|item| self.any_whole(item, kept)).collect(),
            )),
            S::List(list) if list.rests.iter().any(|rest| self.part_of(rest).is_some()) => {
                let items = list
                    .items
                    .iter()
                    .map(|item| self.any_whole_made(item, kept))
                    .collect();
                let mut rests = Vec::with_capacity(list.rests.len());
                for rest in &list.rests {
                    rests.push(self.any_whole_part(rest));
                }
                S::List(Arc::new(SList { items, rests }))
            }
            other => other.clone(),
        }
    }

    fn exactly(&mut self, value: &S, ty: &Type, goals: &mut Vec<Exact>) {
        let mut held = |term: &String, whole: bool| {
            let goal = Exact::One(term.clone(), whole);
            if !goals.contains(&goal) {
                goals.push(goal);
            }
        };
        match (ty, value) {
            (Type::Num { int: true, .. }, S::Num(term, whole)) => held(term, *whole),
            (Type::Struct { fields, .. }, _) => {
                for (key, inner) in fields {
                    if let Ok(field) = self.member(value, self.program.names.met(key)) {
                        self.exactly(&field, inner, goals);
                    }
                }
            }
            // A state of several kinds, or a list: which schema a part is held to is not
            // looked for. Every whole number the value itself holds is asked of.
            _ => match value {
                S::Num(term, true) => held(term, true),
                S::Obj(obj) => {
                    for (_, inner) in &obj.fields {
                        self.exactly(inner, &Type::Any, goals);
                    }
                }
                S::Arr(items) => {
                    for item in items.iter() {
                        self.exactly(item, &Type::Any, goals);
                    }
                }
                S::List(list) => {
                    for item in &list.items {
                        self.exactly(item, &Type::Any, goals);
                    }
                    for rest in &list.rests {
                        // One that is as its schema let it through is exact already.
                        if self.typed.iter().any(|(name, _)| name == rest) {
                            continue;
                        }
                        let Some(part) = self.part_of(rest) else { continue };
                        let mut each = Vec::new();
                        self.exactly(&part.item, &Type::Any, &mut each);
                        for goal in each {
                            goals.push(Exact::Each(self.of_each(&part, goal.goal())));
                        }
                    }
                }
                _ => {}
            },
        }
    }

    /// Whether a value is one a type allows: what the solver must agree to for it to be, or
    /// `None` where it is not, whatever the solver says.
    fn fits(&mut self, value: &S, ty: &Type) -> P<Option<Vec<String>>> {
        let no = Ok(None);
        let yes = Ok(Some(Vec::new()));
        match ty {
            Type::Any => Err(gave_up()),
            // Each thing known to be in it is what the schema says, and each part that is
            // not known is one that was: a part made some other way is not shown to be.
            Type::List { of } => {
                let (items, rests): (Vec<S>, &[String]) = match value {
                    S::List(list) => (list.items.clone(), &list.rests),
                    S::Arr(items) => (items.to_vec(), &[]),
                    S::Val(Value::Arr(items)) => (items.iter().cloned().map(S::Val).collect(), &[]),
                    _ => return no,
                };
                if matches!(**of, Type::Any) {
                    return yes;
                }
                let mut goals = Vec::new();
                for rest in rests {
                    if self.typed.iter().any(|(name, ty)| name == rest && *ty == **of) {
                        continue;
                    }
                    // One whose items were made some other way: any of them is what the schema says.
                    let Some(part) = self.part_of(rest) else { return no };
                    match self.fits(&part.item, of)? {
                        Some(each) => {
                            for goal in each {
                                goals.push(self.of_each(&part, goal));
                            }
                        }
                        None => return no,
                    }
                }
                for item in &items {
                    match self.fits(item, of)? {
                        Some(more) => goals.extend(more),
                        None => return no,
                    }
                }
                Ok(Some(goals))
            }
            Type::String { min, max } => match value {
                S::Str(term) => Ok(Some(lengths(term, min, max))),
                S::Val(known @ Value::Str(_))
                    if crate::eval::allows(ty, known, &self.program.names) == Some(true) =>
                {
                    yes
                }
                _ => no,
            },
            Type::Bool => match value {
                S::Bool(_) | S::Val(Value::Bool(_)) => yes,
                _ => no,
            },
            Type::Null => match value {
                S::Val(Value::Null) => yes,
                _ => no,
            },
            Type::Undef | Type::Absent => match value {
                S::Val(Value::Undef) => yes,
                _ => no,
            },
            Type::Lit { value: wanted } => match (value, wanted) {
                (S::Val(Value::Str(held)), serde_json::Value::String(wanted)) => {
                    if **held == **wanted {
                        yes
                    } else {
                        no
                    }
                }
                (S::Val(Value::Num(held)), serde_json::Value::Number(wanted)) => {
                    if Some(*held) == wanted.as_f64() { yes } else { no }
                }
                (S::Val(Value::Bool(held)), serde_json::Value::Bool(wanted)) => {
                    if held == wanted {
                        yes
                    } else {
                        no
                    }
                }
                (S::Val(Value::Null), serde_json::Value::Null) => yes,
                (S::Str(term), serde_json::Value::String(wanted)) => {
                    Ok(Some(vec![format!("(= {term} {})", text(wanted))]))
                }
                (S::Bool(term), serde_json::Value::Bool(wanted)) => Ok(Some(vec![if *wanted {
                    term.clone()
                } else {
                    format!("(not {term})")
                }])),
                (S::Num(..), serde_json::Value::Number(wanted)) => {
                    let wanted = S::Val(Value::Num(wanted.as_f64().ok_or_else(gave_up)?));
                    let (a, b, _) = self.numbers(value, &wanted)?;
                    Ok(Some(vec![format!("(= {a} {b})")]))
                }
                _ => no,
            },
            Type::Decimal => match self.decimal_of(value) {
                Some(_) => yes,
                None => no,
            },
            Type::Big { min, max, xmin, xmax } => {
                let Some(term) = self.bigint(value) else {
                    return no;
                };
                Ok(Some(
                    big_bounds(min, max, xmin, xmax)
                        .into_iter()
                        .map(|(bound, operator)| format!("({operator} {term} {bound})"))
                        .collect(),
                ))
            }
            Type::Num {
                int,
                min,
                max,
                xmin,
                xmax,
                ..
            } => {
                let Some((term, whole)) = self.numeric(value) else {
                    return match value {
                        // A number that is no number to the solver: not one to say anything of.
                        S::Val(Value::Num(_)) => {
                            halt("a state that holds `NaN` or an infinity".to_string());
                            Err(gave_up())
                        }
                        _ => no,
                    };
                };
                // A whole number that is not shown to stay exact is held to nothing.
                if self.lax && *int {
                    return yes;
                }
                // A number that is known is within its bounds or is not: nothing is asked.
                if let S::Val(Value::Num(known)) = value {
                    let within = (!*int || known.fract() == 0.0)
                        && min.is_none_or(|bound| *known >= bound)
                        && max.is_none_or(|bound| *known <= bound)
                        && xmin.is_none_or(|bound| *known > bound)
                        && xmax.is_none_or(|bound| *known < bound);
                    return if within { yes } else { no };
                }
                let mut goals = Vec::new();
                if *int && !whole {
                    goals.push(format!("(is_int {term})"));
                }
                // What was added up or multiplied may have come to an infinity, which a
                // state is never taken to hold: it is one JavaScript holds exactly, or it
                // is not shown to be a number at all.
                if !*int && term.contains("(js.real") {
                    goals.push(format!("(<= (- {SAFE}.0) {term} {SAFE}.0)"));
                }
                for (bound, operator) in [(min, ">="), (max, "<="), (xmin, ">"), (xmax, "<")] {
                    if let Some(bound) = bound {
                        let (a, b, _) = self.numbers(value, &S::Val(Value::Num(*bound)))?;
                        goals.push(format!("({operator} {a} {b})"));
                    }
                }
                Ok(Some(goals))
            }
            Type::Struct { fields, .. } => {
                if !matches!(value, S::Obj(_) | S::Val(Value::Obj(_))) {
                    return no;
                }
                let mut goals = Vec::new();
                for (key, inner) in fields {
                    let field = self.member(value, self.program.names.met(key))?;
                    match self.fits(&field, inner)? {
                        Some(more) => goals.extend(more),
                        None => return no,
                    }
                }
                Ok(Some(goals))
            }
            Type::Union { of } => {
                let mut ways: Vec<Vec<String>> = Vec::new();
                for inner in of {
                    match self.fits(value, inner)? {
                        // It is one of these whatever the solver says.
                        Some(goals) if goals.is_empty() => return yes,
                        Some(goals) => ways.push(goals),
                        None => {}
                    }
                }
                match ways.len() {
                    0 => no,
                    1 => Ok(Some(ways.remove(0))),
                    _ => Ok(Some(vec![format!(
                        "(or {})",
                        ways.iter()
                            .map(|goals| format!("(and {})", goals.join(" ")))
                            .collect::<Vec<_>>()
                            .join(" ")
                    )])),
                }
            }
        }
    }

    /// One way through one command: what the solver is asked of each of the aggregate's rules.
    /// `assumed` are the rules taken as holding of the state the command finds.
    fn way(
        &mut self,
        aggregate: &Aggregate,
        command: &crate::model::Command,
        assumed: &[usize],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let names = &program.names;
        let (Some(state_type), Some(input)) = (&aggregate.state, &command.input) else {
            return Err(gave_up());
        };
        // An aggregate's own rules, each of one state: the ways through one are one value.
        self.fold = true;
        // Any state its schema allows: that every command leaves one is asked below.
        let before = self.any(state_type, "state", true)?;
        let before = self.found(aggregate.name, before);
        for at in assumed {
            let check = &self.model.checks[*at];
            let held = self.held_before(&check.rule, vec![before.clone()])?;
            match self.truth(&held) {
                Truth::Known(true) => {}
                Truth::Known(false) => return Ok(()),
                Truth::Term(term) => self.path.push(term),
            }
        }
        let given = self.outside(input, "command")?;
        let sent = self.construct(command.class, Some(given))?;
        let Some(decide) = aggregate.decide.get(command.tag) else {
            return Ok(());
        };
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = |key: &str| {
            S::Obj(Arc::new(SObj {
                class: Some(program.given),
                fields: vec![(names.met(key), moment(program, now.clone()))],
            }))
        };
        let given = self.deciding(aggregate, &sent.clone(), &now);
        let decided = self.call(
            &S::Val(decide.clone()),
            vec![before.clone(), sent.clone(), given],
            0,
        )?;
        // A handler written as an effect is run: one that fails with a rejection records nothing.
        let decided = match decided {
            effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match self.perform(effect) {
                Err(No::Rejected) => return Ok(()),
                made => made?,
            },
            value => value,
        };
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let events: Vec<S> = match &decided {
            S::Arr(events) => events.to_vec(),
            S::Val(Value::Arr(events)) => events.iter().cloned().map(S::Val).collect(),
            // A rejection records nothing: the state stays as it was.
            S::Obj(obj) if rejects(obj.class) => return Ok(()),
            S::Val(Value::Obj(obj)) if rejects(obj.class) => return Ok(()),
            _ => return Err(gave_up()),
        };
        if events.is_empty() {
            return Ok(());
        }
        let mut after = before.clone();
        for (nth, event) in events.iter().enumerate() {
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            if let Some(evolve) = aggregate.evolve.get(tag) {
                after = self
                    .call(
                        &S::Val(evolve.clone()),
                        vec![after, event.clone(), clock("at")],
                        0,
                    )
                    .map(|after| kept(aggregate.state.as_ref(), after, program))?;
            }
            if nth + 1 < events.len() {
                self.between(aggregate, &before, &after, queries)?;
            }
        }
        // The state it leaves is one the schema allows: every proof here starts from one.
        let after = self.left(aggregate.name, &before, after);
        self.lax = loosed(self.model, aggregate.name);
        let fitted = self.fits(&after, state_type);
        self.lax = false;
        let fitted = match fitted? {
            Some(goals) if goals.is_empty() => Truth::Known(true),
            Some(goals) => Truth::Term(format!("(and {})", goals.join(" "))),
            None => Truth::Known(false),
        };
        self.ask(schema_of(self.model, aggregate.name), fitted, queries);
        self.exact(aggregate.name, &before, &after, state_type, queries);
        if self.steps.is_some() {
            // Written out as a step, and no rule is asked of it here.
            let (Some(from), Some(to)) = (words(&before), words(&after)) else {
                return Err(gave_up());
            };
            // What is asked of a list is not something a step written out says.
            if self.path.iter().any(|term| lists::asks(term)) {
                return Err(gave_up());
            }
            let step = Stepped {
                declared: self.declared.clone(),
                path: self.path.clone(),
                before: from,
                after: to,
            };
            if let Some(steps) = self.steps.as_mut() {
                steps.push(step);
            }
            return Ok(());
        }
        let asked: Vec<usize> = (0..self.model.checks.len())
            .filter(|at| {
                let check = &self.model.checks[*at];
                check.of == aggregate.name && (check.transition || assumed.contains(at))
            })
            .collect();
        // The way taken, as a report says it: what it records.
        let mut recorded: Vec<String> = Vec::new();
        for event in &events {
            if let Ok(S::Val(Value::Str(tag))) = self.member(event, program.tag) {
                recorded.push(tag.to_string());
            }
        }
        let first = queries.len();
        for at in asked {
            let check = &self.model.checks[at];
            let given = if check.transition {
                S::Obj(Arc::new(SObj {
                    class: None,
                    fields: vec![
                        (names.met("before"), before.clone()),
                        (names.met("after"), after.clone()),
                        (names.met("command"), sent.clone()),
                        (names.met("events"), S::Arr(Arc::new(events.clone()))),
                    ],
                }))
            } else {
                after.clone()
            };
            self.ask_held(at, &check.rule, vec![given], queries)?;
        }
        if !recorded.is_empty() {
            for query in &mut queries[first..] {
                query.way = Some(format!("records {}", recorded.join(", ")));
            }
        }
        if self.given.related.iter().any(|at| {
            self.model.relations[*at]
                .over
                .iter()
                .any(|(_, of)| *of == aggregate.name)
        }) {
            let id = self.call(&S::Val(aggregate.key_of.clone()), vec![sent.clone()], 0)?;
            self.relate(&[(aggregate.name, id, before, after)], queries)?;
        }
        Ok(())
    }

    /// What is taken as holding after every event of an aggregate, asked of a state between
    /// two that were recorded together.
    fn between(&mut self, aggregate: &Aggregate, before: &S, state: &S, queries: &mut Vec<Query>) -> P<()> {
        let model = self.model;
        let Some(rules) = self.each(aggregate.name) else {
            return Ok(());
        };
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        let state = self.left(aggregate.name, before, state.clone());
        let fitted = self.fitted(aggregate.name, &state, state_type)?;
        self.ask(each_schema(model, aggregate.name), fitted, queries);
        self.exact(aggregate.name, before, &state, state_type, queries);
        for at in rules {
            self.ask_held(
                each_rule(at),
                &model.checks[at].rule,
                vec![state.clone()],
                queries,
            )?;
        }
        Ok(())
    }

    /// The rules taken as holding after every event of an aggregate, where its schema is.
    fn each(&self, aggregate: Sym) -> Option<Vec<usize>> {
        let place = self
            .model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate)?;
        self.given.each.get(place)?.clone()
    }

    /// Whether a state an aggregate is left in is one its schema allows.
    fn fitted(&mut self, aggregate: Sym, state: &S, ty: &Type) -> P<Truth> {
        self.lax = loosed(self.model, aggregate);
        let fitted = self.fitted_to(state, ty);
        self.lax = false;
        fitted
    }

    fn fitted_to(&mut self, value: &S, ty: &Type) -> P<Truth> {
        Ok(match self.fits(value, ty)? {
            Some(goals) if goals.is_empty() => Truth::Known(true),
            Some(goals) => Truth::Term(format!("(and {})", goals.join(" "))),
            None => Truth::Known(false),
        })
    }

    /// Take of an event a rewrite made what its schema says. An event is held to it where it is
    /// made: a rewrite that makes one of anything else throws, and changes nothing. This is not
    /// taken of what a command records: a command that always throws is to be told of, and a
    /// rule proved because it does would hide it.
    fn take_made(&mut self, aggregate: &Aggregate, event: &S) {
        let class = match event {
            S::Obj(obj) => obj.class,
            S::Val(Value::Obj(obj)) => obj.class,
            _ => None,
        };
        let shape = class.and_then(|class| aggregate.events.iter().find(|(of, ..)| *of == class));
        let Some((_, _, shape)) = shape else { return };
        // A field left out may be one its class has a value of its own for.
        if let Type::Struct { fields, .. } = shape {
            let whole = fields.keys().all(|name| {
                self.member(event, self.program.names.met(name))
                    .is_ok_and(|field| !matches!(field, S::Val(Value::Undef)))
            });
            if !whole {
                return;
            }
        }
        match self.fitted_to(event, shape) {
            Ok(Truth::Term(term)) => self.path.push(term),
            Ok(Truth::Known(false)) => self.path.push("false".to_string()),
            Ok(Truth::Known(true)) | Err(_) => {}
        }
    }

    /// Take something to hold on this way: whether it can.
    fn take(&mut self, held: Truth) -> bool {
        match held {
            Truth::Known(known) => known,
            Truth::Term(term) => {
                self.path.push(term);
                true
            }
        }
    }

    /// Take these rules to hold of a state: whether they can.
    fn take_rules(&mut self, rules: &[usize], state: &S) -> P<bool> {
        for at in rules {
            let held = self.held_before(&self.model.checks[*at].rule, vec![state.clone()])?;
            let held = self.truth(&held);
            if !self.take(held) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// One instance as a relation is given it.
    fn instance(&self, id: &S, state: &S) -> S {
        S::Obj(Arc::new(SObj {
            class: None,
            fields: vec![
                (self.program.id, id.clone()),
                (self.program.names.met("state"), state.clone()),
            ],
        }))
    }

    /// Any other instance of an aggregate: one no step at hand records on. `None` where the
    /// aggregate's rules allow no such state on this way through.
    fn other(&mut self, aggregate: Sym, apart: &[S]) -> P<Option<S>> {
        let model = self.model;
        let place = model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate)
            .ok_or_else(gave_up)?;
        let defined = &model.aggregates[place];
        let trusted = self.given.provable.get(place).copied().unwrap_or(false);
        let state = self.any(defined.state.as_ref().ok_or_else(gave_up)?, "other", trusted)?;
        let state = self.found(defined.name, state);
        if trusted {
            for at in self.given.assumed.clone() {
                if model.checks[at].of != aggregate {
                    continue;
                }
                let held = self.held(&model.checks[at].rule, vec![state.clone()])?;
                match self.truth(&held) {
                    Truth::Known(true) => {}
                    Truth::Known(false) => return Ok(None),
                    Truth::Term(term) => self.path.push(term),
                }
            }
        }
        let id = self.name("other.id");
        self.declared.push(format!("(declare-const {id} String)"));
        // It is another instance: its id is none of theirs.
        for taken in apart {
            match taken {
                S::Str(term) => self.path.push(format!("(not (= {id} {term}))")),
                S::Val(Value::Str(known)) => self.path.push(format!("(not (= {id} {}))", text(known))),
                _ => return Err(gave_up()),
            }
        }
        Ok(Some(self.instance(&S::Str(id), &state)))
    }

    /// Ask of each relation taken as holding whether it still holds once these instances are
    /// as a step left them: of each pair of them, and of each with any other instance.
    /// Each is an aggregate, an id, and the state before and after.
    fn relate(&mut self, written: &[(Sym, S, S, S)], queries: &mut Vec<Query>) -> P<()> {
        let model = self.model;
        // Every relation taken as holding held, before the step, of each two of the
        // instances it wrote: what it left one may rest on what the other was.
        for assumed in self.given.related.clone() {
            let taken = &model.relations[assumed];
            let [(name_first, of_first), (name_second, of_second)] = taken.over.as_slice() else {
                continue;
            };
            for (left, one) in written.iter().enumerate() {
                for (right, two) in written.iter().enumerate() {
                    if left == right || one.0 != *of_first || two.0 != *of_second {
                        continue;
                    }
                    let before = S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![
                            (*name_first, self.instance(&one.1, &one.2)),
                            (*name_second, self.instance(&two.1, &two.2)),
                        ],
                    }));
                    let held = self.call(&S::Val(taken.holds.clone()), vec![before], 0)?;
                    match self.truth(&held) {
                        Truth::Known(true) => {}
                        // No two instances are like this: there is nothing to ask of this way.
                        Truth::Known(false) => return Ok(()),
                        Truth::Term(term) => self.path.push(term),
                    }
                }
            }
        }
        let mut pairs = 0usize;
        for at in self.given.related.clone() {
            let relation = &model.relations[at];
            let [(first, first_of), (second, second_of)] = relation.over.as_slice() else {
                return Err(gave_up());
            };
            let sides = |of: Sym| -> Vec<Option<usize>> {
                (0..written.len())
                    .filter(|at| written[*at].0 == of)
                    .map(Some)
                    .chain([None])
                    .collect()
            };
            for left in sides(*first_of) {
                for right in sides(*second_of) {
                    if (left.is_none() && right.is_none()) || (left.is_some() && left == right) {
                        continue;
                    }
                    pairs += 1;
                    if pairs - 1 != self.given.focus {
                        self.more |= pairs - 1 > self.given.focus;
                        continue;
                    }
                    // Before and after, for each side: one written, or any other, which no step changed.
                    let mut pair: Vec<(S, S)> = Vec::with_capacity(2);
                    for (side, of) in [(left, *first_of), (right, *second_of)] {
                        match side {
                            Some(at) => {
                                let (_, id, before, after) = &written[at];
                                pair.push((self.instance(id, before), self.instance(id, after)));
                            }
                            None => {
                                let apart: Vec<S> = written
                                    .iter()
                                    .filter(|one| one.0 == of)
                                    .map(|one| one.1.clone())
                                    .collect();
                                match self.other(of, &apart)? {
                                    Some(other) => pair.push((other.clone(), other)),
                                    None => break,
                                }
                            }
                        }
                    }
                    let [(before_first, after_first), (before_second, after_second)] = pair.as_slice() else {
                        continue;
                    };
                    // Every relation taken as holding held of the two before the step.
                    let mut reached = true;
                    for assumed in self.given.related.clone() {
                        let taken = &model.relations[assumed];
                        let [(name_first, of_first), (name_second, of_second)] = taken.over.as_slice() else {
                            continue;
                        };
                        if (of_first, of_second) != (first_of, second_of) {
                            continue;
                        }
                        let before = S::Obj(Arc::new(SObj {
                            class: None,
                            fields: vec![
                                (*name_first, before_first.clone()),
                                (*name_second, before_second.clone()),
                            ],
                        }));
                        let held = self.call(&S::Val(taken.holds.clone()), vec![before], 0)?;
                        match self.truth(&held) {
                            Truth::Known(true) => {}
                            Truth::Known(false) => {
                                reached = false;
                                break;
                            }
                            Truth::Term(term) => self.path.push(term),
                        }
                    }
                    if !reached {
                        continue;
                    }
                    let after = S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![(*first, after_first.clone()), (*second, after_second.clone())],
                    }));
                    let held = self.call(&S::Val(relation.holds.clone()), vec![after], 0)?;
                    let held = self.truth(&held);
                    self.ask(relation_of(at), held, queries);
                }
            }
        }
        Ok(())
    }

    /// A relation holds of two instances that have recorded nothing. What is proved is that
    /// it holds of every two ids, each as it is or as it starts: one that has recorded
    /// nothing is at its start, so the first step either takes finds the relation holding.
    fn based(&mut self, at: usize, queries: &mut Vec<Query>) -> P<()> {
        let model = self.model;
        let relation = &model.relations[at];
        let [(first, first_of), (second, second_of)] = relation.over.as_slice() else {
            return Err(gave_up());
        };
        let mut sides: Vec<S> = Vec::with_capacity(2);
        let mut taken: Option<String> = None;
        for of in [*first_of, *second_of] {
            let defined = model
                .aggregates
                .iter()
                .find(|one| one.name == of)
                .ok_or_else(gave_up)?;
            let id = self.name("new.id");
            self.declared.push(format!("(declare-const {id} String)"));
            // Two names of one aggregate stand for two instances.
            if let (Some(other), true) = (&taken, first_of == second_of) {
                self.path.push(format!("(not (= {id} {other}))"));
            }
            taken = Some(id.clone());
            sides.push(self.instance(&S::Str(id), &S::Val(defined.initial.clone())));
        }
        let pair = S::Obj(Arc::new(SObj {
            class: None,
            fields: vec![(*first, sides[0].clone()), (*second, sides[1].clone())],
        }));
        let held = self.call(&S::Val(relation.holds.clone()), vec![pair], 0)?;
        let held = self.truth(&held);
        self.ask(relation_of(at), held, queries);
        Ok(())
    }
}

/// `(sum, item) => sum + f(item)`, however it is written: what it adds for each item, as a
/// function of the item alone. It is the function itself, of nothing so far. Nothing where
/// what it gives is not what it was given with something added.
///
/// One written in the model's files is one function each time it is asked for: what it makes
/// of a part that is not known goes by which function it is.
fn each_added(function: &S) -> Option<S> {
    type Made = (Arc<Function>, Option<Arc<Function>>);
    static MADE: std::sync::Mutex<Vec<Made>> = std::sync::Mutex::new(Vec::new());
    let inner = match function {
        S::Fn(inner, _) => inner,
        S::Val(Value::Fn(closure)) => &closure.function,
        _ => return None,
    };
    if inner.written == 0 {
        return None;
    }
    let made = {
        let mut known = MADE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        match known.iter().find(|(of, _)| Arc::ptr_eq(of, inner)) {
            Some((_, made)) => made.clone(),
            None => {
                let made = adding(inner).map(Arc::new);
                known.push((inner.clone(), made.clone()));
                made
            }
        }
    }?;
    Some(match function {
        S::Fn(_, scope) => S::Fn(made, scope.clone()),
        S::Val(Value::Fn(closure)) => S::Val(Value::Fn(Arc::new(crate::ir::Closure {
            function: made,
            env: closure.env.clone(),
        }))),
        _ => return None,
    })
}

/// The function of the item alone: see `each_added`.
fn adding(function: &Function) -> Option<Function> {
    /// An expression that is the sum with something added, with nothing for the sum.
    fn expr(of: &Expr, sum: Sym) -> Option<Expr> {
        match of {
            Expr::Var(name, _) if *name == sum => Some(Expr::Lit(Value::Num(0.0))),
            Expr::Binary(Binary::Add, left, right) if !mentions(right, sum) => Some(Expr::Binary(
                Binary::Add,
                Box::new(expr(left, sum)?),
                right.clone(),
            )),
            Expr::Binary(Binary::Add, left, right) if !mentions(left, sum) => Some(Expr::Binary(
                Binary::Add,
                left.clone(),
                Box::new(expr(right, sum)?),
            )),
            Expr::Binary(Binary::Sub, left, right) if !mentions(right, sum) => Some(Expr::Binary(
                Binary::Sub,
                Box::new(expr(left, sum)?),
                right.clone(),
            )),
            Expr::Cond(test, yes, no) if !mentions(test, sum) => Some(Expr::Cond(
                test.clone(),
                Box::new(expr(yes, sum)?),
                Box::new(expr(no, sum)?),
            )),
            _ => None,
        }
    }
    fn block(of: &[Stmt], sum: Sym) -> Option<Vec<Stmt>> {
        of.iter()
            .map(|one| match one {
                Stmt::Return(Some(given)) => Some(Stmt::Return(Some(expr(given, sum)?))),
                Stmt::If(test, yes, no) if !mentions(test, sum) => {
                    Some(Stmt::If(test.clone(), block(yes, sum)?, block(no, sum)?))
                }
                _ => None,
            })
            .collect()
    }
    let ([Pattern::Name(sum), item], None) = (function.params.as_slice(), &function.rest) else {
        return None;
    };
    Some(Function {
        params: vec![item.clone()],
        rest: None,
        body: match &function.body {
            Body::Expr(given) => Body::Expr(expr(given, *sum)?),
            Body::Block(given) => Body::Block(block(given, *sum)?),
        },
        generator: function.generator,
        // Two written the same add the same, and neither is the function it was made of.
        written: (function.written ^ 0x9e37_79b9_7f4a_7c15).max(1),
    })
}

/// Whether a function makes the same of each event a rewrite changes as of the event it
/// was: asked once of each function and rewrite, of any event and any input.
fn unmoved(model: &Model, given: &Given, by: usize, method: &str, named: usize, function: &S) -> bool {
    let key = format!("unmoved {by} {method} {named} {}", granted(given));
    if let Some((_, known)) = SETTLED.lock().unwrap().iter().find(|(known, _)| *known == key) {
        return *known;
    }
    let settled = (|| {
        let rewrite = model.rewrites.get(by)?;
        if rewrite.delete {
            return None;
        }
        let aggregate = model.aggregates.iter().find(|one| one.name == rewrite.of)?;
        let mut queries = Vec::new();
        for (class, tag, ty) in &aggregate.events {
            let handler = match rewrite.handlers.get(*tag) {
                None | Some(Value::Undef) => continue,
                Some(handler) => handler,
            };
            if matches!(handler, Value::Fn(closure) if closure.function.params.len() > 2) {
                return None;
            }
            ways(model, given, &mut queries, |run, queries| {
                let was = run.any(ty, "event", true)?;
                let was = run.construct(*class, Some(was))?;
                let input = match &rewrite.input {
                    Some(input) => run.outside(input, "input")?,
                    None => S::Val(Value::Undef),
                };
                let is = run.call(&S::Val(handler.clone()), vec![was.clone(), input], 0)?;
                // An event removed is not read the same by anything that reads it at all.
                if matches!(is, S::Val(Value::Null | Value::Undef)) {
                    return Err(gave_up());
                }
                let before = run.call(function, vec![was], 0)?;
                let after = run.call(function, vec![is], 0)?;
                // To `filter`, `every` and `some` the same is counting as true alike.
                let held = if matches!(method, "filter" | "every" | "some") {
                    match (run.truth(&before), run.truth(&after)) {
                        (Truth::Known(a), Truth::Known(b)) => Truth::Known(a == b),
                        (Truth::Known(known), Truth::Term(term))
                        | (Truth::Term(term), Truth::Known(known)) => {
                            Truth::Term(if known { term } else { format!("(not {term})") })
                        }
                        (Truth::Term(a), Truth::Term(b)) => Truth::Term(format!("(= {a} {b})")),
                    }
                } else {
                    run.same(&before, &after)?
                };
                run.ask(0, held, queries);
                Ok(())
            })
            .ok()?;
        }
        answers(&given.solver, &queries)
            .filter(|answered| answered.iter().all(|no| *no))
            .map(|_| ())
    })()
    .is_some();
    SETTLED.lock().unwrap().push((key, settled));
    settled
}

/// What was settled of each function the items of a list were given to, by what was asked of
/// it. A function is the same one for as long as the engine runs, so each is settled once of
/// whatever was taken for granted then: see `granted`.
static SETTLED: std::sync::Mutex<Vec<(String, bool)>> = std::sync::Mutex::new(Vec::new());

/// What is taken for granted while something is settled, as part of what it is known by: a
/// rule taken as holding then may be given up later, and what rested on it with it.
fn granted(given: &Given) -> String {
    let exact = LENIENT.load(std::sync::atomic::Ordering::Relaxed);
    let rows = FITTING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    format!("{exact} {:?} {:?} {:?}", given.provable, given.assumed, *rows)
}

/// What is shown of the rows of a view: that each is what the view's schema says, and that
/// each whole number in one is held exactly. Neither is so because a schema says it: a view
/// holds what its code makes of what it was given. `asked` is that a step still answers for it.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
struct Fitting {
    schema: bool,
    /// Each is of the kind the schema says, within no bounds it gives a number or a text.
    kind: bool,
    exact: bool,
    asked: bool,
}

/// The same, of each view by its place among the model's. Nothing is taken of one not here.
static FITTING: std::sync::Mutex<Vec<Fitting>> = std::sync::Mutex::new(Vec::new());

fn fitting(view: usize) -> Fitting {
    let all = FITTING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    all.get(view).copied().unwrap_or_default()
}

fn set_fitting(all: Vec<Fitting>) {
    *FITTING.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = all;
}

/// The places of what is asked of a view's rows after a step.
fn fits_of(view: usize) -> usize {
    usize::MAX / 64 + view
}
fn exact_row_of(view: usize) -> usize {
    usize::MAX / 64 + GROWN + view
}
fn kind_of(view: usize) -> usize {
    usize::MAX / 64 + 2 * GROWN + view
}

/// What a schema says something is, with no bound on a number or on how long a text is.
fn unbounded(ty: &Type) -> Type {
    match ty {
        Type::Num { int, finite, .. } => Type::Num {
            int: *int,
            finite: *finite,
            min: None,
            max: None,
            xmin: None,
            xmax: None,
        },
        Type::String { .. } => Type::TEXT,
        Type::Big { .. } => Type::Big {
            min: None,
            max: None,
            xmin: None,
            xmax: None,
        },
        Type::Struct { fields, .. } => Type::Struct {
            fields: fields
                .iter()
                .map(|(key, ty)| (key.clone(), unbounded(ty)))
                .collect(),
            names: Default::default(),
        },
        Type::Union { of } => Type::Union {
            of: of.iter().map(unbounded).collect(),
        },
        Type::List { of } => Type::List {
            of: Box::new(unbounded(of)),
        },
        ty => ty.clone(),
    }
}

/// Which views' rows are shown to fit by what any event leaves of one that does, whatever
/// recorded the event and whichever instance did.
fn fed_rows(model: &Model, solver: &str) -> Vec<Fitting> {
    let all = Fitting {
        schema: true,
        kind: true,
        exact: true,
        asked: true,
    };
    // One whose rows are not followed has nothing shown of it.
    let mut shown: Vec<Fitting> = model
        .views
        .iter()
        .map(|view| followed(model, view).map_or(Fitting::default(), |_| all))
        .collect();
    set_fitting(shown.clone());
    for (at, view) in model.views.iter().enumerate() {
        if shown[at] == Fitting::default() {
            continue;
        }
        // Each is shown of a row it was so of, with whatever else still is: what is not is
        // taken back, and the rest asked again without it.
        while shown[at].schema || shown[at].kind || shown[at].exact {
            set_fitting(shown.clone());
            let mut queries = Vec::new();
            let mut sources = model
                .aggregates
                .iter()
                .filter(|one| view.from.contains(&one.name));
            let ran = sources.try_for_each(|aggregate| {
                ways(model, &Given::default(), &mut queries, |run, queries| {
                    run.fed_any(aggregate, at, queries)
                })
            });
            let answered = ran.ok().and_then(|()| answers(solver, &queries));
            let kept = |of: usize| {
                answered.as_ref().is_some_and(|answered| {
                    let mut all = queries.iter().zip(answered);
                    all.all(|(query, no)| query.check != of || *no)
                })
            };
            let was = shown[at];
            shown[at].schema &= kept(fits_of(at));
            shown[at].kind &= kept(kind_of(at));
            shown[at].exact &= kept(exact_row_of(at));
            if shown[at] == was {
                break;
            }
        }
        // One not shown to fit so may be by the steps that record events, along with the rules
        // those keep: that is left to them, where nothing else gives the view anything.
        let rewritten = model.rewrites.iter().any(|one| view.from.contains(&one.of));
        let left = !shown[at].schema && shown[at].kind && !rewritten;
        shown[at].schema |= left;
        shown[at].asked = left;
    }
    set_fitting(shown.clone());
    shown
}

/// Whether a rule of the model that is true is still true with fewer of a view's rows there:
/// it reads the view only to say something of every row, and says that only as something
/// that has to hold. Any other way of reading it is taken to want a row.
fn true_of_fewer(rule: &Value, view: Sym, words: [Sym; 2]) -> bool {
    fn reads(expr: &Expr, model: Sym, view: Sym) -> bool {
        let mut out = Vec::new();
        !read(expr, model, &mut out) || out.contains(&view)
    }
    fn said(function: &Function, model: Sym, view: Sym, words: [Sym; 2]) -> bool {
        match &function.body {
            Body::Expr(expr) => holds(expr, model, view, words),
            Body::Block(statements) => match statements.split_last() {
                Some((Stmt::Return(Some(expr)), before)) => {
                    holds(expr, model, view, words)
                        && before
                            .iter()
                            .all(|one| matches!(one, Stmt::Let(_, expr) if !reads(expr, model, view)))
                }
                _ => false,
            },
        }
    }
    fn holds(expr: &Expr, model: Sym, view: Sym, words: [Sym; 2]) -> bool {
        if !reads(expr, model, view) {
            return true;
        }
        match expr {
            Expr::And(left, right) | Expr::Or(left, right) => {
                holds(left, model, view, words) && holds(right, model, view, words)
            }
            Expr::Call(callee, args, _) => {
                let (Expr::Member(list, method), [Expr::Function(each)]) = (&**callee, args.as_slice())
                else {
                    return false;
                };
                let every = *method == words[0];
                let whole = matches!(&**list, Expr::Member(of, name)
                    if *name == view && matches!(&**of, Expr::Var(of, _) if *of == model));
                (every && whole || (every || *method == words[1]) && !reads(list, model, view))
                    && said(each, model, view, words)
            }
            _ => false,
        }
    }
    let Value::Fn(closure) = rule else { return false };
    let [Pattern::Name(model)] = closure.function.params.as_slice() else {
        return false;
    };
    said(&closure.function, *model, view, words)
}

/// Any item of a part of a list, of which nothing more is known than what the part is of: an
/// aggregate's instances, what one recorded, a view's rows, what a projection was given, or
/// what a schema says. Nothing where the part is of something else.
enum Items {
    Instance(Sym),
    Event(Vec<(Sym, Type)>),
    Row(usize),
    Given(Vec<(Sym, Type)>),
    Of(Type),
    /// What a method of lists makes of each item of another part.
    Made(Box<Items>, String, S),
}

/// Whether what a function makes of any item of a part is a whole number, or for `flatMap`
/// whole numbers and nothing else.
fn makes_whole(model: &Model, given: &Given, key: &str, items: &Items, flat: bool, function: &S) -> bool {
    let key = format!("whole {key} {}", granted(given));
    if let Some((_, known)) = SETTLED.lock().unwrap().iter().find(|(known, _)| *known == key) {
        return *known;
    }
    let mut unused = Vec::new();
    let ran = ways(model, given, &mut unused, |run, _| {
        let Some(item) = run.any_item(items)? else {
            return Ok(());
        };
        let made = run.call(function, vec![item], 0)?;
        let whole = |run: &Run, made: &S| matches!(run.numeric(made), Some((_, true)));
        let so = match (&made, flat) {
            (S::Arr(items), true) => items.iter().all(|item| whole(run, item)),
            (S::Val(Value::Arr(items)), true) => items.iter().all(|item| whole(run, &S::Val(item.clone()))),
            (S::List(list), true) => {
                list.items.iter().all(|item| whole(run, item))
                    && list.rests.iter().all(|rest| run.of_wholes(rest))
            }
            _ => whole(run, &made),
        };
        if so { Ok(()) } else { Err(gave_up()) }
    });
    SETTLED.lock().unwrap().push((key, ran.is_ok()));
    ran.is_ok()
}

/// Whether what a function makes of any instance of an aggregate is a number not below
/// nothing: of any state the aggregate's proved rules allow.
fn none_below(model: &Model, given: &Given, named: &str, aggregate: Sym, function: &S) -> bool {
    let named = format!("below {named} {}", granted(given));
    if let Some((_, known)) = SETTLED.lock().unwrap().iter().find(|(key, _)| *key == named) {
        return *known;
    }
    let mut queries = Vec::new();
    let ran = ways(model, given, &mut queries, |run, queries| {
        let Some(instance) = run.other(aggregate, &[])? else {
            return Ok(());
        };
        // What it recorded is not known: a function that reads it is not settled here.
        let mut fields = run.fields(&instance).ok_or_else(gave_up)?;
        fields.push((
            run.program.names.met("events"),
            S::List(Arc::new(SList {
                items: Vec::new(),
                rests: vec!["what another recorded".to_string()],
            })),
        ));
        let instance = S::Obj(Arc::new(SObj { class: None, fields }));
        let made = run.call(function, vec![instance], 0)?;
        let (term, whole) = run.numeric(&made).ok_or_else(gave_up)?;
        let held = against(">=", (&term, whole), ("0", true));
        run.ask(0, Truth::Term(held), queries);
        Ok(())
    });
    let settled =
        ran.is_ok() && answers(&given.solver, &queries).is_some_and(|answered| answered.iter().all(|no| *no));
    SETTLED.lock().unwrap().push((named, settled));
    settled
}

/// An instance a step is on, as a rule of the model sees it: its aggregate, its id, the state
/// it is in where it has recorded anything, whether it had before the step, and what the
/// step added.
type InHand = (Sym, S, Option<S>, bool, Vec<S>);

/// The place of a rule of the model among what the solver is asked.
fn whole_of(at: usize) -> usize {
    usize::MAX / 8 + at
}

/// Whether a function reads no more than this many of what it is given. One of the library may
/// tell how many it was given, and is taken to.
fn takes(function: &S, most: usize) -> bool {
    let of = |inner: &Function| inner.params.len() <= most && inner.rest.is_none();
    match function {
        S::Fn(inner, _) => of(inner),
        S::Val(Value::Fn(closure)) => of(&closure.function),
        _ => false,
    }
}

/// How deep what a function holds is looked into, for what it is known by.
const HELD: u32 = 8;

/// What a function is known by: the code it was written as, and all it holds that is not
/// declared once for the whole model.
fn known_by(function: &Arc<Function>, scope: &Scope, depth: u32, out: &mut String) -> P<()> {
    if depth > HELD {
        return Err(gave_up());
    }
    if function.written != 0 {
        out.push_str(&format!("f{}", function.written));
    } else {
        // Where it is kept says which it is only for as long as it is kept.
        std::mem::forget(function.clone());
        out.push_str(&format!("p{}", Arc::as_ptr(function) as usize));
    }
    out.push('[');
    for name in free(function) {
        let Some(held) = scope.get(name) else { continue };
        out.push_str(&format!("{}=", name.0));
        match &held {
            S::Fn(inner, scope) => known_by(inner, scope, depth + 1, out)?,
            S::Val(value) => known_by_value(value, depth + 1, out)?,
            _ => return Err(gave_up()),
        }
        out.push(';');
    }
    out.push(']');
    Ok(())
}

fn known_by_value(value: &Value, depth: u32, out: &mut String) -> P<()> {
    if depth > HELD {
        return Err(gave_up());
    }
    match value {
        Value::Undef => out.push('u'),
        Value::Null => out.push('n'),
        Value::Bool(value) => out.push_str(if *value { "t" } else { "f" }),
        Value::Num(value) => out.push_str(&format!("#{:x}", value.to_bits())),
        Value::Big(value) => out.push_str(&format!("{value}n")),
        Value::Str(value) => out.push_str(&format!("{value:?}")),
        Value::Arr(items) => {
            out.push('(');
            for item in items.iter() {
                known_by_value(item, depth + 1, out)?;
                out.push(',');
            }
            out.push(')');
        }
        Value::Obj(obj) => {
            out.push_str(&format!("{{{:?} ", obj.class));
            for (name, held) in &obj.fields {
                out.push_str(&format!("{}:", name.0));
                known_by_value(held, depth + 1, out)?;
                out.push(',');
            }
            out.push('}');
        }
        Value::Fn(closure) => {
            let scope = Scope {
                local: None,
                base: closure.env.clone(),
            };
            known_by(&closure.function, &scope, depth + 1, out)?;
        }
        Value::Lib(inner) => match &**inner {
            Lib::Member(module, member) => out.push_str(&format!("m{}.{}", module.0, member.0)),
            Lib::Class(class) => out.push_str(&format!("c{}", class.0)),
            Lib::Tagged(tags, reads, by) => out.push_str(&format!("g{tags:?}{reads}{}", by.0)),
            _ => {
                std::mem::forget(inner.clone());
                out.push_str(&format!("l{}", Arc::as_ptr(inner) as *const u8 as usize));
            }
        },
        #[allow(unreachable_patterns)]
        _ => return Err(gave_up()),
    }
    Ok(())
}

/// `js` said without a function, for clauses, which can have none: a name for each sum it is
/// of, and what `ROUNDED` says of that sum.
#[derive(Default)]
struct Rounded {
    known: Vec<(String, String)>,
}

impl Rounded {
    /// A term with each `(js <sum>)` in it as the name for it. Nothing where the term has a
    /// number written as text, which is a function too.
    fn of(&mut self, term: &str) -> Option<String> {
        let mut term = term.to_string();
        if term.contains("(js.") {
            return None;
        }
        // The last there is has none inside it.
        while let Some(at) = term.rfind("(js ") {
            let (mut depth, mut quoted, mut end) = (0i32, false, None);
            for (place, c) in term[at..].char_indices() {
                match c {
                    '"' => quoted = !quoted,
                    '(' if !quoted => depth += 1,
                    ')' if !quoted => {
                        depth -= 1;
                        if depth == 0 {
                            end = Some(at + place);
                            break;
                        }
                    }
                    _ => {}
                }
            }
            let end = end?;
            let sum = term[at + 4..end].to_string();
            let name = match self.known.iter().find(|(known, _)| *known == sum) {
                Some((_, name)) => name.clone(),
                None => {
                    let name = format!("js!{}", self.known.len());
                    self.known.push((sum, name.clone()));
                    name
                }
            };
            term.replace_range(at..=end, &name);
        }
        Some(term)
    }

    /// The names to say it of every value of, and what is so of each.
    fn said(&self) -> (String, String) {
        let names = self
            .known
            .iter()
            .map(|(_, name)| format!(" ({name} Int)"))
            .collect();
        let told = self
            .known
            .iter()
            .map(|(sum, name)| {
                format!(
                    "(ite (<= (- {SAFE}) {sum} {SAFE}) (= {name} {sum}) (ite (> {sum} 0) (> {name} {SAFE}) (< {name} (- {SAFE}))))"
                )
            })
            .collect::<Vec<_>>()
            .join(" ");
        (names, told)
    }
}

/// The names a function uses that it does not itself bind.
fn free(function: &Function) -> Vec<Sym> {
    struct Free {
        bound: Vec<Sym>,
        found: Vec<Sym>,
    }
    impl Free {
        fn pattern(&mut self, pattern: &Pattern) {
            match pattern {
                Pattern::Name(name) => self.bound.push(*name),
                Pattern::Ignore => {}
                Pattern::Default(inner, given) => {
                    self.expr(given);
                    self.pattern(inner);
                }
                Pattern::Object(fields, rest) => {
                    for (key, inner) in fields {
                        if let Key::Computed(expr) = key {
                            self.expr(expr);
                        }
                        self.pattern(inner);
                    }
                    if let Some(rest) = rest {
                        self.pattern(rest);
                    }
                }
                Pattern::Array(items, rest) => {
                    for inner in items {
                        self.pattern(inner);
                    }
                    if let Some(rest) = rest {
                        self.pattern(rest);
                    }
                }
            }
        }
        fn function(&mut self, function: &Function) {
            let depth = self.bound.len();
            for pattern in function.params.iter().chain(&function.rest) {
                self.pattern(pattern);
            }
            match &function.body {
                Body::Expr(expr) => self.expr(expr),
                Body::Block(statements) => self.block(statements),
            }
            self.bound.truncate(depth);
        }
        fn block(&mut self, statements: &[Stmt]) {
            let depth = self.bound.len();
            for statement in statements {
                match statement {
                    Stmt::Let(pattern, expr) => {
                        self.expr(expr);
                        self.pattern(pattern);
                    }
                    Stmt::Expr(expr) => self.expr(expr),
                    Stmt::Return(expr) => {
                        if let Some(expr) = expr {
                            self.expr(expr);
                        }
                    }
                    Stmt::If(test, then, otherwise) => {
                        self.expr(test);
                        self.block(then);
                        self.block(otherwise);
                    }
                    Stmt::Switch(on, cases) => {
                        self.expr(on);
                        for (test, body) in cases {
                            if let Some(test) = test {
                                self.expr(test);
                            }
                            self.block(body);
                        }
                    }
                    Stmt::Each(pattern, list, body) => {
                        self.expr(list);
                        let depth = self.bound.len();
                        self.pattern(pattern);
                        self.block(body);
                        self.bound.truncate(depth);
                    }
                    Stmt::Break | Stmt::Continue => {}
                    Stmt::Assign(_, expr) => self.expr(expr),
                    Stmt::Loop(test, body, step, _) => {
                        self.expr(test);
                        self.block(body);
                        self.block(step);
                    }
                }
            }
            self.bound.truncate(depth);
        }
        fn expr(&mut self, expr: &Expr) {
            match expr {
                Expr::Lit(_) | Expr::Unread(..) => {}
                Expr::Var(name, _) => {
                    if !self.bound.contains(name) && !self.found.contains(name) {
                        self.found.push(*name);
                    }
                }
                Expr::Member(object, _) => self.expr(object),
                Expr::Index(object, index) => {
                    self.expr(object);
                    self.expr(index);
                }
                Expr::Call(callee, args, _) => {
                    self.expr(callee);
                    for arg in args {
                        self.expr(arg);
                    }
                }
                Expr::Function(function) => self.function(function),
                Expr::Array(items) => {
                    for item in items {
                        match item {
                            Item::One(expr) | Item::Spread(expr) => self.expr(expr),
                        }
                    }
                }
                Expr::Object(fields) => {
                    for field in fields {
                        match field {
                            Field::One(_, expr) | Field::Spread(expr) => self.expr(expr),
                            Field::Computed(key, expr) => {
                                self.expr(key);
                                self.expr(expr);
                            }
                        }
                    }
                }
                Expr::New(_, args, _) => {
                    for arg in args {
                        self.expr(arg);
                    }
                }
                Expr::Cond(test, then, otherwise) => {
                    self.expr(test);
                    self.expr(then);
                    self.expr(otherwise);
                }
                Expr::Binary(_, left, right)
                | Expr::And(left, right)
                | Expr::Or(left, right)
                | Expr::Coalesce(left, right) => {
                    self.expr(left);
                    self.expr(right);
                }
                Expr::Not(inner) | Expr::Neg(inner) | Expr::Yield(inner) | Expr::Spread(inner) => {
                    self.expr(inner)
                }
                Expr::Template(_, values) => {
                    for value in values {
                        self.expr(value);
                    }
                }
            }
        }
    }
    let mut walk = Free {
        bound: Vec::new(),
        found: Vec::new(),
    };
    walk.function(function);
    walk.found
}

/// What tells a rule from any other: where it is held.
fn place_of(rule: &Value) -> usize {
    match rule {
        Value::Fn(closure) => Arc::as_ptr(closure) as usize,
        _ => 0,
    }
}

/// Every name a block gives another value.
fn assigned(statements: &[Stmt], out: &mut Vec<Sym>) {
    for statement in statements {
        match statement {
            Stmt::Assign(name, _) if !out.contains(name) => out.push(*name),
            Stmt::If(_, then, otherwise) => {
                assigned(then, out);
                assigned(otherwise, out);
            }
            Stmt::Switch(_, cases) => cases.iter().for_each(|(_, body)| assigned(body, out)),
            Stmt::Each(_, _, body) => assigned(body, out),
            Stmt::Loop(_, body, step, _) => {
                assigned(body, out);
                assigned(step, out);
            }
            _ => {}
        }
    }
}

/// Whether all a block does with a list by this name is put single things after it.
fn appends(statements: &[Stmt], name: Sym) -> bool {
    statements.iter().all(|statement| match statement {
        Stmt::Assign(to, value) if *to == name => match value {
            Expr::Array(items) => matches!(items.as_slice(), [Item::Spread(Expr::Var(of, _)), rest @ ..]
                if *of == name && rest.iter().all(|item| matches!(item, Item::One(_)))),
            _ => false,
        },
        Stmt::If(_, then, otherwise) => appends(then, name) && appends(otherwise, name),
        Stmt::Switch(_, cases) => cases.iter().all(|(_, body)| appends(body, name)),
        Stmt::Each(_, _, body) => appends(body, name),
        Stmt::Loop(_, body, step, _) => appends(body, name) && appends(step, name),
        _ => true,
    })
}

/// Every term in a value.
fn terms_of(value: &S, out: &mut Vec<String>) {
    match value {
        S::Bool(term) | S::Num(term, _) | S::Big(term) | S::Str(term) => out.push(term.clone()),
        S::Obj(obj) => obj.fields.iter().for_each(|(_, inner)| terms_of(inner, out)),
        _ => {}
    }
}

/// Lists whose items are known by what their schema says: see `lists`.
impl Run<'_> {
    /// The parts a whole list of these is, where an item is something the solver can be given
    /// each field of: texts, truths, whole numbers, and structs of those. One part, or where a
    /// field is of one kind or another, as `string | null` is, one for each.
    fn kinds_of(&mut self, of: &Type, checked: bool) -> Vec<Part> {
        /// What an item can be: each way, with what the schema says of it.
        type Ways = Vec<(S, Vec<String>)>;
        /// The fields of one so far, each way.
        type Fields = Vec<(Vec<(Sym, S)>, Vec<String>)>;
        struct Made<'a> {
            run: &'a Run<'a>,
            checked: bool,
            /// Each slot, by the field it is of: two kinds with a field alike share it.
            slots: Vec<(String, &'static str)>,
        }
        impl Made<'_> {
            fn slot(&mut self, at: &str, sort: &'static str) -> String {
                let known = self.slots.iter().position(|(of, one)| of == at && *one == sort);
                let place = known.unwrap_or_else(|| {
                    self.slots.push((at.to_string(), sort));
                    self.slots.len() - 1
                });
                lists::slot(0, place)
            }
            fn ways(&mut self, ty: &Type, at: &str) -> Option<Ways> {
                let one = |value: S| Some(vec![(value, Vec::new())]);
                match ty {
                    Type::String { min, max } => {
                        let name = self.slot(at, "String");
                        let facts = if self.checked {
                            lengths(&name, min, max)
                        } else {
                            Vec::new()
                        };
                        Some(vec![(S::Str(name), facts)])
                    }
                    Type::Bool => one(S::Bool(self.slot(at, "Bool"))),
                    Type::Null => one(S::Val(Value::Null)),
                    Type::Undef => one(S::Val(Value::Undef)),
                    Type::Lit { value } => one(S::Val(match value {
                        serde_json::Value::String(text) => Value::str(text),
                        serde_json::Value::Bool(known) => Value::Bool(*known),
                        serde_json::Value::Number(known) => Value::Num(known.as_f64()?),
                        serde_json::Value::Null => Value::Null,
                        _ => return None,
                    })),
                    Type::Num {
                        int: true,
                        min,
                        max,
                        xmin,
                        xmax,
                        ..
                    } if self.checked => {
                        let name = self.slot(at, "Int");
                        let mut facts = Vec::new();
                        for (bound, operator) in [(min, ">="), (max, "<="), (xmin, ">"), (xmax, "<")] {
                            facts.extend(bound.and_then(|bound| bounded(operator, (&name, true), bound)));
                        }
                        facts.push(format!("(<= (- {SAFE}) {name} {SAFE})"));
                        Some(vec![(S::Num(name, true), facts)])
                    }
                    Type::Union { of } => {
                        // One of some texts is a text that is one of them.
                        let texts: Option<Vec<String>> = of
                            .iter()
                            .map(|one| match one {
                                Type::Lit {
                                    value: serde_json::Value::String(known),
                                } => Some(text(known)),
                                _ => None,
                            })
                            .collect();
                        if let Some(texts) = texts {
                            let name = self.slot(at, "String");
                            let each: Vec<String> =
                                texts.iter().map(|known| format!("(= {name} {known})")).collect();
                            return Some(vec![(S::Str(name), vec![lists::some(&each)])]);
                        }
                        let mut all = Vec::new();
                        for kind in of {
                            all.extend(self.ways(kind, at)?);
                        }
                        Some(all)
                    }
                    Type::Struct { fields, .. } => {
                        let mut all: Fields = vec![Default::default()];
                        for (key, inner) in fields {
                            let at = format!("{at}.{key}");
                            // One that may not be there is another way for the whole to be.
                            let mut ways: Vec<(Option<S>, Vec<String>)> = Vec::new();
                            let kinds = match inner {
                                Type::Union { of } if of.contains(&Type::Absent) => {
                                    ways.push((None, Vec::new()));
                                    of.iter().filter(|kind| **kind != Type::Absent).collect()
                                }
                                inner => vec![inner],
                            };
                            for kind in kinds {
                                let there = self.ways(kind, &at)?;
                                ways.extend(there.into_iter().map(|(value, facts)| (Some(value), facts)));
                            }
                            let name = self.run.program.names.met(key);
                            all = all
                                .iter()
                                .flat_map(|(made, facts)| {
                                    ways.iter().map(move |(value, more)| {
                                        let mut made = made.clone();
                                        made.extend(value.clone().map(|value| (name, value)));
                                        (made, facts.iter().chain(more).cloned().collect())
                                    })
                                })
                                .collect();
                            if all.len() > KINDS {
                                return None;
                            }
                        }
                        Some(
                            all.into_iter()
                                .map(|(fields, facts)| {
                                    (S::Obj(Arc::new(SObj { class: None, fields })), facts)
                                })
                                .collect(),
                        )
                    }
                    _ => None,
                }
            }
        }
        let mut made = Made {
            run: self,
            checked,
            slots: Vec::new(),
        };
        let Some(ways) = made.ways(of, "").filter(|ways| (1..=KINDS).contains(&ways.len())) else {
            return Vec::new();
        };
        let mut slots: Vec<&'static str> = made.slots.iter().map(|(_, sort)| *sort).collect();
        if let [(item, facts)] = ways.as_slice() {
            let (item, facts) = (item.clone(), facts.clone());
            return vec![Part {
                base: Some(self.lists.list(Base {
                    slots,
                    facts,
                    kind: None,
                })),
                own: 0,
                kept: "true".to_string(),
                item,
            }];
        }
        // Which kind each is, is one slot more.
        let kind = lists::slot(0, slots.len());
        slots.push("Int");
        let last = Some(slots.len() - 1);
        let is = |at: usize| format!("(= {kind} {at})");
        let mut facts = vec![format!("(<= 0 {kind} {})", ways.len() - 1)];
        for (at, (_, of)) in ways.iter().enumerate() {
            for fact in of {
                facts.push(format!("(=> {} {fact})", is(at)));
            }
        }
        let base = Some(self.lists.list(Base {
            slots,
            facts,
            kind: last,
        }));
        ways.into_iter()
            .enumerate()
            .map(|(at, (item, _))| Part {
                base,
                own: 0,
                kept: is(at),
                item,
            })
            .collect()
    }

    fn part_of(&self, name: &str) -> Option<Part> {
        self.parts
            .iter()
            .find(|(known, _)| known == name)
            .map(|(_, part)| part.clone())
    }

    /// A value with the item bound by `from` made another. Nothing, where it holds more than
    /// can be read of one.
    fn given_item(&mut self, value: &S, from: usize, to: &dyn Fn(usize) -> String) -> Option<S> {
        Some(match value {
            S::Val(_) => value.clone(),
            S::Bool(term) => S::Bool(self.lists.given(term, from, to)),
            S::Num(term, whole) => S::Num(self.lists.given(term, from, to), *whole),
            S::Big(term) => S::Big(self.lists.given(term, from, to)),
            S::Str(term) => S::Str(self.lists.given(term, from, to)),
            S::Obj(obj) => {
                let mut fields = Vec::with_capacity(obj.fields.len());
                for (key, inner) in &obj.fields {
                    fields.push((*key, self.given_item(inner, from, to)?));
                }
                S::Obj(Arc::new(SObj {
                    class: obj.class,
                    fields,
                }))
            }
            _ => return None,
        })
    }

    /// A part under slots of its own: one list asked about while it is asked about already
    /// has two items in hand, and they are not the same.
    fn afresh(&mut self, part: &Part) -> Option<Part> {
        if part.base.is_none() {
            return Some(part.clone());
        }
        let own = self.lists.bind();
        let to = |at: usize| lists::slot(own, at);
        Some(Part {
            base: part.base,
            own,
            kept: self.lists.given(&part.kept, part.own, &to),
            item: self.given_item(&part.item, part.own, &to)?,
        })
    }

    /// Every part of a list, each under slots of its own: nothing, where it has none, or one
    /// is of some other kind.
    fn in_parts(&mut self, list: &SList) -> Option<Vec<Part>> {
        if list.rests.is_empty() || self.loose || self.noted.is_some() {
            return None;
        }
        let mut parts = Vec::with_capacity(list.rests.len());
        for rest in &list.rests {
            let part = self.part_of(rest)?;
            parts.push(self.afresh(&part)?);
        }
        Some(parts)
    }

    fn put(&mut self, part: Part) -> String {
        // By how many there are: what is tried and taken back takes back no part, so no two
        // are ever of one name.
        let name = format!("part!{}", self.parts.len());
        self.parts.push((name.clone(), part));
        name
    }

    /// What is asked of the items of a part.
    fn asked(&mut self, what: What, part: &Part, body: String) -> String {
        let kept = part.kept.clone();
        match (what, part.base) {
            (What::Sum, Some(base)) => {
                let body = if kept == "true" || body == "0" {
                    body
                } else {
                    format!("(ite {kept} {body} 0)")
                };
                self.lists.ask(what, base, part.own, body)
            }
            (_, Some(base)) => self.lists.ask(what, base, part.own, lists::all(&[kept, body])),
            (What::Any, None) => lists::all(&[kept, body]),
            (What::Count, None) => format!("(ite {} 1 0)", lists::all(&[kept, body])),
            (What::Sum, None) => format!("(ite {kept} {body} 0)"),
        }
    }

    /// The same of several parts at once: the parts of one list are asked about as one, and
    /// what is asked of it is then one question.
    fn asked_of_all(&mut self, what: What, each: Vec<(Part, String)>) -> Vec<String> {
        let mut terms = Vec::new();
        // For each list, what binds its items, and what is asked where: what is kept, and of it.
        type Of = (usize, usize, Vec<(String, String)>);
        let mut lists: Vec<Of> = Vec::new();
        for (part, body) in each {
            let Some(base) = part.base else {
                terms.push(self.asked(what, &part, body));
                continue;
            };
            let known = lists.iter().position(|(of, ..)| *of == base);
            let place = known.unwrap_or_else(|| {
                lists.push((base, part.own, Vec::new()));
                lists.len() - 1
            });
            let own = lists[place].1;
            let to = |at: usize| lists::slot(own, at);
            let (kept, body) = if own == part.own {
                (part.kept, body)
            } else {
                (
                    self.lists.given(&part.kept, part.own, &to),
                    self.lists.given(&body, part.own, &to),
                )
            };
            lists[place].2.push((kept, body));
        }
        for (base, own, asked) in lists {
            match what {
                What::Any => {
                    let so: Vec<String> = asked
                        .into_iter()
                        .map(|(kept, body)| lists::all(&[kept, body]))
                        .filter(|so| so != "false")
                        .collect();
                    terms.push(self.lists.ask(what, base, own, lists::some(&so)));
                }
                What::Count => {
                    let so: Vec<String> = asked
                        .into_iter()
                        .map(|(kept, body)| lists::all(&[kept, body]))
                        .collect();
                    // An item in two of them counts for two.
                    let apart = (0..so.len())
                        .all(|one| (0..one).all(|other| lists::never_both(&so[one], &so[other])));
                    if apart {
                        terms.push(self.lists.ask(what, base, own, lists::some(&so)));
                    } else {
                        for one in so {
                            terms.push(self.lists.ask(what, base, own, one));
                        }
                    }
                }
                What::Sum => {
                    let mut adds: Vec<String> = asked
                        .into_iter()
                        .filter(|(_, body)| body != "0")
                        .map(|(kept, body)| {
                            if kept == "true" {
                                body
                            } else {
                                format!("(ite {kept} {body} 0)")
                            }
                        })
                        .collect();
                    let body = match adds.len() {
                        0 => "0".to_string(),
                        1 => adds.remove(0),
                        _ => format!("(+ {})", adds.join(" ")),
                    };
                    terms.push(self.lists.ask(what, base, own, body));
                }
            }
        }
        terms
    }

    /// Something that is to be so of an item, as what is so where it is so of each.
    fn of_each(&mut self, part: &Part, goal: String) -> String {
        format!("(not {})", self.asked(What::Any, part, format!("(not {goal})")))
    }

    /// Call a function with an item that stands for any. Nothing may go one way or the other
    /// on it, since another item would go another way.
    fn of_any(&mut self, function: &S, args: Vec<S>, line: u32) -> P<S> {
        let (was_quiet, was_forked) = (self.quiet, self.forked);
        let (declared, path) = (self.declared.len(), self.path.len());
        let (unknown, generic, threw) = (self.unknown.len(), self.generic.len(), self.threw);
        self.quiet = true;
        self.forked = false;
        let was_still = std::mem::replace(&mut self.still, true);
        let made = self.call(function, args, line);
        self.still = was_still;
        let forked = self.forked;
        self.quiet = was_quiet;
        self.forked = was_forked;
        // Something named on the way would be one thing for every item.
        let named = self.declared[declared..]
            .iter()
            .any(|line| !line.starts_with("(declare-fun "));
        let said = self.path.len() != path;
        if made.is_err() || forked || named || said {
            // What was said of an item is said of nothing any more.
            self.declared.truncate(declared);
            self.path.truncate(path);
            self.unknown.truncate(unknown);
            self.generic.truncate(generic);
            self.threw = threw;
        }
        if forked || named || said {
            return Err(gave_up());
        }
        made
    }

    /// The same, where it may go one way or the other on it: each way, with what it takes of
    /// an item to go it, and what it makes of one that does.
    fn ways_of_any(&mut self, function: &S, args: Vec<S>, line: u32) -> P<Vec<(String, S)>> {
        if let Ok(made) = self.of_any(function, args.clone(), line) {
            return Ok(vec![("true".to_string(), made)]);
        }
        let was_still = std::mem::replace(&mut self.still, true);
        let ways = self.folds(false, |run| run.call(function, args.clone(), line));
        self.still = was_still;
        Ok(ways?
            .into_iter()
            .map(|(taken, made)| (lists::all(&taken), made))
            .collect())
    }

    /// The same, for whether something is so of it.
    fn so_of_any(&mut self, function: &S, item: &S, line: u32) -> P<String> {
        let mut so = Vec::new();
        for (taken, made) in self.ways_of_any(function, vec![item.clone()], line)? {
            match self.truth(&made) {
                Truth::Known(true) => so.push(taken),
                Truth::Known(false) => {}
                Truth::Term(term) => so.push(lists::all(&[taken, term])),
            }
        }
        Ok(lists::some(&so))
    }

    /// Every item of a list a function is so of, each there where it is.
    fn kept_where(&mut self, list: &SList, function: &S, line: u32) -> P<S> {
        let mut items = Vec::new();
        let mut rests = Vec::new();
        for item in &list.items {
            match self.so_of_any(function, item, line)?.as_str() {
                "true" => items.push(item.clone()),
                "false" => {}
                kept => rests.push(self.put(Part {
                    base: None,
                    own: 0,
                    kept: kept.to_string(),
                    item: item.clone(),
                })),
            }
        }
        Ok(if rests.is_empty() {
            S::Arr(Arc::new(items))
        } else {
            S::List(Arc::new(SList { items, rests }))
        })
    }

    /// Where a list holds something that is so, one that is: any of them, where which comes
    /// first is not known. Each candidate is what it takes to be it, and what it is.
    fn one_of(&mut self, mut candidates: Vec<(String, S)>) -> P<S> {
        candidates.retain(|(so, _)| so != "false");
        if candidates.iter().any(|(so, _)| so == "true") {
            let picked = self.choose(candidates.len() as u32) as usize;
            let (so, made) = candidates.swap_remove(picked);
            if so != "true" {
                self.path.push(so);
            }
            return Ok(made);
        }
        if candidates.is_empty() {
            return Ok(S::Val(Value::Undef));
        }
        if let [(so, made)] = candidates.as_slice() {
            let made = made.clone();
            return Ok(if self.branch(so.clone()) {
                made
            } else {
                S::Val(Value::Undef)
            });
        }
        let picked = self.choose(candidates.len() as u32 + 1) as usize;
        if self.quiet {
            return Ok(S::Val(Value::Undef));
        }
        if picked == candidates.len() {
            for (so, _) in candidates {
                self.path.push(format!("(not {so})"));
            }
            return Ok(S::Val(Value::Undef));
        }
        let (so, made) = candidates.swap_remove(picked);
        self.path.push(so);
        Ok(made)
    }

    /// The first item of a part that something is so of, where there is one, and what says
    /// there is. Nothing where the part is of an item that stands for any.
    fn first_of(&mut self, part: &Part, so: String) -> P<(String, S)> {
        let name = self.asked(What::Any, part, so);
        if name == "false" || part.base.is_none() {
            return Ok((name, part.item.clone()));
        }
        let first = self.lists.first(&name).ok_or_else(gave_up)?;
        let item = self
            .given_item(&part.item, part.own, &first)
            .ok_or_else(gave_up)?;
        Ok((name, item))
    }

    /// `list[at]`, and `list.at(at)`: some item of it, where it has one there. The same place
    /// of the same part is the same item.
    fn placed(&mut self, list: &SList, at: &S) -> P<S> {
        let parts = self.in_parts(list).ok_or_else(gave_up)?;
        let Some((at, true)) = self.numeric(at) else {
            return Err(gave_up());
        };
        if self.lists.open(&at) {
            return Err(gave_up());
        }
        let length = self.length(list)?;
        let (length, _) = self.numeric(&length).ok_or_else(gave_up)?;
        let within = format!("(and (<= 0 {at}) (< {at} {length}))");
        // The same place of a list that is one part whole is the same item.
        if let ([], [part]) = (list.items.as_slice(), parts.as_slice()) {
            let (so, made) = self.first_of(part, format!("(= {at} {at})"))?;
            return Ok(if so != "false" && self.branch(lists::all(&[within, so])) {
                made
            } else {
                S::Val(Value::Undef)
            });
        }
        if !self.branch(within) {
            return Ok(S::Val(Value::Undef));
        }
        let mut candidates: Vec<(String, S)> = list
            .items
            .iter()
            .map(|item| ("true".to_string(), item.clone()))
            .collect();
        // Of one put together, which items come before is not known, and each time it is
        // asked is its own.
        let own = self.lists.bind();
        for part in &parts {
            candidates.push(self.first_of(part, format!("(= {own} {own})"))?);
        }
        if candidates.is_empty() {
            return Err(gave_up());
        }
        let picked = self.choose(candidates.len() as u32) as usize;
        let (so, made) = candidates.swap_remove(picked);
        self.path.push(so);
        Ok(made)
    }

    /// A method of a list whose parts are all of these. Nothing where it is not one followed.
    fn listed_in_parts(
        &mut self,
        list: &SList,
        method: &str,
        function: &S,
        args: &[S],
        line: u32,
    ) -> P<Option<S>> {
        let Some(parts) = self.in_parts(list) else {
            return Ok(None);
        };
        // What comes after the item is its place, which is not known, and the list.
        if !matches!(method, "includes" | "at") && !takes(function, if method == "reduce" { 2 } else { 1 }) {
            return Ok(None);
        }
        let told = |term: String| match term.as_str() {
            "true" => S::Val(Value::Bool(true)),
            "false" => S::Val(Value::Bool(false)),
            _ => S::Bool(term),
        };
        Ok(Some(match method {
            "map" => {
                let mut items = Vec::with_capacity(list.items.len());
                for item in &list.items {
                    items.push(self.call(function, vec![item.clone()], line)?);
                }
                let mut rests = Vec::with_capacity(parts.len());
                for part in parts {
                    for (taken, item) in self.ways_of_any(function, vec![part.item.clone()], line)? {
                        // A thing read again has to be one that can be read of another item.
                        if self
                            .given_item(&item, part.own, &|at| lists::slot(part.own, at))
                            .is_none()
                        {
                            return Err(gave_up());
                        }
                        let kept = lists::all(&[part.kept.clone(), taken]);
                        rests.push(self.put(Part {
                            item,
                            kept,
                            ..part.clone()
                        }));
                    }
                }
                S::List(Arc::new(SList { items, rests }))
            }
            "filter" => {
                let mut items = Vec::new();
                let mut rests = Vec::new();
                for item in &list.items {
                    let kept = self.so_of_any(function, item, line)?;
                    match kept.as_str() {
                        "true" => items.push(item.clone()),
                        "false" => {}
                        _ => rests.push(self.put(Part {
                            base: None,
                            own: 0,
                            kept,
                            item: item.clone(),
                        })),
                    }
                }
                for (from, part) in list.rests.iter().zip(parts) {
                    let kept = self.so_of_any(function, &part.item, line)?;
                    let kept = lists::all(&[part.kept.clone(), kept]);
                    let name = self.put(Part { kept, ..part });
                    // What is left of a part is of the things the part was of.
                    if let Some((_, ty)) = self.typed.iter().find(|(known, _)| known == from).cloned() {
                        self.typed.push((name.clone(), ty));
                    }
                    rests.push(name);
                }
                S::List(Arc::new(SList { items, rests }))
            }
            "every" | "some" | "includes" => {
                let every = method == "every";
                let mut terms = Vec::new();
                let so = |run: &mut Self, item: &S| -> P<String> {
                    if method == "includes" {
                        let same = run.binary(Binary::Eq, item.clone(), function.clone())?;
                        return Ok(match run.truth(&same) {
                            Truth::Known(known) => known.to_string(),
                            Truth::Term(term) => term,
                        });
                    }
                    let held = run.so_of_any(function, item, line)?;
                    Ok(match (every, held.as_str()) {
                        (false, _) => held,
                        (true, "true") => "false".to_string(),
                        (true, "false") => "true".to_string(),
                        _ => format!("(not {held})"),
                    })
                };
                for item in &list.items {
                    terms.push(so(self, item)?);
                }
                let mut each = Vec::with_capacity(parts.len());
                for part in parts {
                    let body = so(self, &part.item)?;
                    each.push((part, body));
                }
                terms.extend(self.asked_of_all(What::Any, each));
                terms.retain(|term| term != "false");
                match (lists::some(&terms), every) {
                    (any, false) => told(any),
                    (any, true) if any == "false" => S::Val(Value::Bool(true)),
                    (any, true) if any == "true" => S::Val(Value::Bool(false)),
                    (any, true) => S::Bool(format!("(not {any})")),
                }
            }
            "find" => {
                let mut candidates = Vec::new();
                for item in &list.items {
                    candidates.push((self.so_of_any(function, item, line)?, item.clone()));
                }
                for part in &parts {
                    let so = self.so_of_any(function, &part.item, line)?;
                    candidates.push(self.first_of(part, so)?);
                }
                self.one_of(candidates)?
            }
            // From the end, where it is below nothing.
            "at" => {
                let Some((at, true)) = self.numeric(function) else {
                    return Ok(None);
                };
                let length = self.length(list)?;
                let Some((length, _)) = self.numeric(&length) else {
                    return Ok(None);
                };
                let at = match function {
                    S::Val(Value::Num(known)) if *known >= 0.0 => at,
                    S::Val(_) => format!("(+ {length} {at})"),
                    _ => format!("(ite (< {at} 0) (+ {length} {at}) {at})"),
                };
                self.placed(list, &S::Num(at, true))?
            }
            // `reduce((sum, item) => sum + …, start)`: what each item adds to it.
            "reduce" => {
                let [start] = args else { return Ok(None) };
                let mut sum = start.clone();
                for item in &list.items {
                    sum = self.call(function, vec![sum, item.clone()], line)?;
                }
                // A sum that is not whole goes by which is added first: see `added_up`.
                if !matches!(self.numeric(&sum), Some((_, true))) {
                    return Ok(None);
                }
                let mut each = Vec::with_capacity(parts.len());
                for part in &parts {
                    // One name for each: a sum inside a sum has another so far.
                    let so_far = format!("acc~{}", self.lists.bind());
                    let given = vec![S::Num(so_far.clone(), true), part.item.clone()];
                    let mut adds = "0".to_string();
                    for (taken, made) in self.ways_of_any(function, given, line)? {
                        let Some((made, true)) = self.numeric(&made) else {
                            return Ok(None);
                        };
                        let Some(more) = lists::added(&made, &so_far) else {
                            return Ok(None);
                        };
                        adds = match (taken.as_str(), more.as_str()) {
                            ("true", _) => more,
                            (_, "0") if adds == "0" => adds,
                            _ => format!("(ite {taken} {more} {adds})"),
                        };
                    }
                    if self.lists.speaks_of(&adds, &so_far) {
                        return Ok(None);
                    }
                    each.push((part.clone(), adds));
                }
                for more in self.asked_of_all(What::Sum, each) {
                    sum = self.binary(Binary::Add, sum, S::Num(more, true))?;
                }
                sum
            }
            _ => return Ok(None),
        }))
    }

    /// Every way through something, each on what it was taken on and none of them followed on
    /// from here: what each came to. Nothing may be named on the way, or chosen.
    /// Where `picks` is said, one may be chosen where which one it is is not known.
    fn folds<T>(&mut self, picks: bool, mut run: impl FnMut(&mut Self) -> P<T>) -> P<Vec<(Vec<String>, T)>> {
        let outer = std::mem::take(&mut self.decisions);
        let (outer_at, forks, chosen) = (self.at, self.forks, self.chosen);
        let (was_quiet, was_forked) = (self.quiet, self.forked);
        let (base, declared, writes) = (self.path.len(), self.declared.len(), self.writes.len());
        let (unknown, generic) = (self.unknown.len(), self.generic.len());
        self.quiet = false;
        let mut inner: Vec<(u32, u32)> = Vec::new();
        let mut ways = Vec::new();
        let made = loop {
            self.decisions = std::mem::take(&mut inner);
            self.at = 0;
            self.forks = 0;
            let made = run(self);
            let taken = self.path.split_off(base);
            self.writes.truncate(writes);
            inner = std::mem::take(&mut self.decisions);
            let plain = (picks || (self.chosen == chosen && taken.len() == self.forks))
                && self.declared.len() == declared
                && self.unknown.len() == unknown
                && self.generic.len() == generic
                && ways.len() < RULE_WAYS;
            match made {
                Ok(made) if plain => ways.push((taken, made)),
                Ok(_) => break Err(gave_up()),
                Err(stopped) => break Err(stopped),
            }
            while inner.last().is_some_and(|(taken, of)| taken + 1 == *of) {
                inner.pop();
            }
            match inner.last_mut() {
                Some(last) => last.0 += 1,
                None => break Ok(()),
            }
        };
        // What was named on a way that is not kept is named by nothing any more.
        self.declared.truncate(declared);
        self.unknown.truncate(unknown);
        self.generic.truncate(generic);
        self.decisions = outer;
        self.at = outer_at;
        self.forks = forks;
        self.chosen = chosen;
        self.quiet = was_quiet;
        self.forked = was_forked;
        made.map(|()| ways)
    }

    /// A loop over a list whose items are not known, where what each turn does to a name
    /// from outside it does not go by what another did: it adds to a number, puts something
    /// more in a list, or says one thing of a truth. A turn that returns gives one thing
    /// whichever turn it is.
    fn each_of(&mut self, pattern: &Pattern, list: &SList, body: &[Stmt], scope: &mut Scope) -> P<Flow> {
        let stops = || {
            halt("a loop over a list that is not known whole".to_string());
            gave_up()
        };
        let mut names: Vec<Sym> = Vec::new();
        assigned(body, &mut names);
        names.retain(|name| !binds(pattern, *name) && !declares(body, *name));
        // Each name as it is before a turn: a name for whatever it was.
        let mut outer: Vec<(Sym, S, S)> = Vec::new();
        for name in names {
            // Declared in a block inside, it is no name of this one.
            let Some(held) = scope.get(name) else { continue };
            let own = format!("acc~{}", self.lists.bind());
            let before = match &held {
                S::Num(_, true) => S::Num(own, true),
                S::Val(Value::Num(known)) if known.fract() == 0.0 => S::Num(own, true),
                S::Bool(_) | S::Val(Value::Bool(_)) => S::Bool(own),
                // Only what is put after the rest keeps the order the turns came in.
                S::Arr(_) | S::List(_) | S::Val(Value::Arr(_)) if appends(body, name) => {
                    S::List(Arc::new(SList {
                        items: Vec::new(),
                        rests: vec![own],
                    }))
                }
                _ => return Err(stops()),
            };
            outer.push((name, held, before));
        }
        let mut start = scope.clone();
        for (name, _, before) in &outer {
            start = start.with(*name, before.clone());
        }
        // One turn: what it returned, if it did, and each name after it.
        type Turn = (Option<S>, Vec<S>);
        let turn = |run: &mut Self, item: S| -> P<Turn> {
            let mut after = start.clone();
            let mut inner = run.bind(pattern, item, start.clone())?;
            let given = match run.inner(body, &mut inner, &mut after, pattern)? {
                Flow::Next | Flow::Continue => None,
                Flow::Return(value) => Some(value),
                Flow::Break => return Err(gave_up()),
            };
            let made = outer
                .iter()
                .map(|(name, ..)| after.get(*name).ok_or_else(gave_up))
                .collect::<P<Vec<S>>>()?;
            Ok((given, made))
        };
        // Every turn, known or not, as what it is a turn of and the ways through it.
        type Turns = Vec<(Vec<String>, Turn)>;
        let mut turns: Vec<(Part, Turns)> = Vec::new();
        let mut parts = self.in_parts(list).ok_or_else(stops)?;
        parts.extend(list.items.iter().map(|item| Part {
            base: None,
            own: 0,
            kept: "true".to_string(),
            item: item.clone(),
        }));
        for part in parts {
            let was_still = std::mem::replace(&mut self.still, true);
            let ways = self.folds(false, |run| turn(run, part.item.clone()));
            self.still = was_still;
            self.threw = false;
            let ways = ways.map_err(|stopped| match stopped {
                No::Unproved => stops(),
                other => other,
            })?;
            turns.push((part, ways));
        }
        let mut gives: Option<Value> = None;
        let mut returns: Vec<(Part, String)> = Vec::new();
        for (part, ways) in &turns {
            let mut so = Vec::new();
            for (taken, (given, _)) in ways {
                let Some(given) = given else { continue };
                // Which turn comes first is not known: each that returns gives the same.
                let S::Val(given) = given else { return Err(stops()) };
                if gives.as_ref().is_some_and(|known| known != given) {
                    return Err(stops());
                }
                gives = Some(given.clone());
                so.push(lists::all(taken));
            }
            if !so.is_empty() {
                let so = lists::some(&so);
                self.by_itself(&so, &outer).ok_or_else(stops)?;
                returns.push((part.clone(), so));
            }
        }
        let returns = self.asked_of_all(What::Any, returns);
        if let Some(given) = gives {
            let any = lists::some(&returns);
            if any == "true" || (any != "false" && self.branch(any)) {
                return Ok(Flow::Return(S::Val(given)));
            }
        }
        for (at, (name, held, before)) in outer.iter().enumerate() {
            let mut after = held.clone();
            match before {
                S::Num(own, _) => {
                    let mut each = Vec::with_capacity(turns.len());
                    for (part, ways) in &turns {
                        let mut body = "0".to_string();
                        for (taken, (given, made)) in ways {
                            if given.is_some() {
                                continue;
                            }
                            let (made, _) = self
                                .numeric(&made[at])
                                .filter(|(_, whole)| *whole)
                                .ok_or_else(stops)?;
                            let adds = lists::added(&made, own).ok_or_else(stops)?;
                            if adds == "0" {
                                continue;
                            }
                            let so = lists::all(taken);
                            body = if so == "true" {
                                adds
                            } else {
                                format!("(ite {so} {adds} {body})")
                            };
                        }
                        self.by_itself(&body, &outer).ok_or_else(stops)?;
                        each.push((part.clone(), body));
                    }
                    for more in self.asked_of_all(What::Sum, each) {
                        if more != "0" {
                            after = self.binary(Binary::Add, after, S::Num(more, true))?;
                        }
                    }
                }
                // Said one thing by any turn that says anything of it: that, where one did.
                S::Bool(own) => {
                    let mut says: Option<bool> = None;
                    let mut where_so = Vec::new();
                    for (part, ways) in &turns {
                        let mut so = Vec::new();
                        for (taken, (given, made)) in ways {
                            match &made[at] {
                                _ if given.is_some() => {}
                                S::Bool(same) if same == own => {}
                                S::Val(Value::Bool(known)) if says.is_none_or(|said| said == *known) => {
                                    says = Some(*known);
                                    so.push(lists::all(taken));
                                }
                                _ => return Err(stops()),
                            }
                        }
                        if !so.is_empty() {
                            let so = lists::some(&so);
                            self.by_itself(&so, &outer).ok_or_else(stops)?;
                            where_so.push((part.clone(), so));
                        }
                    }
                    if let Some(says) = says {
                        let was = match self.truth(held) {
                            Truth::Known(known) => known.to_string(),
                            Truth::Term(term) => term,
                        };
                        let any = self.asked_of_all(What::Any, where_so);
                        after = S::Bool(format!("(ite {} {says} {was})", lists::some(&any)));
                    }
                }
                S::List(own) => {
                    let (mut items, mut rests) = match held {
                        S::List(list) => (list.items.clone(), list.rests.clone()),
                        S::Arr(items) => (items.to_vec(), Vec::new()),
                        S::Val(Value::Arr(items)) => {
                            (items.iter().cloned().map(S::Val).collect(), Vec::new())
                        }
                        _ => return Err(stops()),
                    };
                    for (part, ways) in &turns {
                        for (taken, (given, made)) in ways {
                            if given.is_some() {
                                continue;
                            }
                            let S::List(made) = &made[at] else {
                                return Err(stops());
                            };
                            if made.rests != own.rests {
                                return Err(stops());
                            }
                            for item in &made.items {
                                let slots = |at: usize| lists::slot(part.own, at);
                                if self.given_item(item, part.own, &slots).is_none() {
                                    return Err(stops());
                                }
                                let kept = lists::all(&[part.kept.clone(), lists::all(taken)]);
                                self.by_itself(&kept, &outer).ok_or_else(stops)?;
                                let mut inside = Vec::new();
                                terms_of(item, &mut inside);
                                for term in &inside {
                                    self.by_itself(term, &outer).ok_or_else(stops)?;
                                }
                                if part.base.is_none() && kept == "true" {
                                    items.push(item.clone());
                                    continue;
                                }
                                rests.push(self.put(Part {
                                    kept,
                                    item: item.clone(),
                                    ..part.clone()
                                }));
                            }
                        }
                    }
                    after = S::List(Arc::new(SList { items, rests }));
                }
                _ => return Err(stops()),
            }
            *scope = scope.with(*name, after.clone());
            self.writes.push((*name, after));
        }
        Ok(Flow::Next)
    }

    /// Whether a term goes by nothing an earlier turn of a loop did.
    fn by_itself(&self, term: &str, outer: &[(Sym, S, S)]) -> Option<()> {
        outer
            .iter()
            .all(|(_, _, before)| match before {
                S::Num(own, _) | S::Bool(own) => !self.lists.speaks_of(term, own),
                _ => true,
            })
            .then_some(())
    }

    /// A part of a list where whole numbers are any at all: what its schema says of a number,
    /// and that it is exact, is no longer known of any item.
    fn any_whole_part(&mut self, rest: &str) -> String {
        let Some(part) = self.part_of(rest) else {
            return rest.to_string();
        };
        // One with a number made anew holds that number rounded: nothing is taken of it.
        let mut made = Vec::new();
        whole_numbers(&part.item, &mut made);
        if made.iter().any(|term| term.starts_with('(')) {
            return self.name("rounded");
        }
        // One a step only took things out of holds what it held.
        let Some(base) = part.base.filter(|_| part.own == 0) else {
            return rest.to_string();
        };
        let Some(base) = self.lists.unbounded(base) else {
            return rest.to_string();
        };
        let name = self.put(Part {
            base: Some(base),
            ..part
        });
        if let Some((_, ty)) = self.typed.iter().find(|(known, _)| known == rest).cloned() {
            self.typed.push((name.clone(), ty));
        }
        name
    }

    /// An item of a list where whole numbers are any at all: each it made anew is rounded.
    fn any_whole_made(&mut self, value: &S, kept: &[String]) -> S {
        let mut numbers = Vec::new();
        whole_numbers(value, &mut numbers);
        let mut kept = kept.to_vec();
        kept.extend(numbers.into_iter().filter(|term| !term.starts_with('(')));
        self.any_whole(value, &kept)
    }
}

impl Run<'_> {
    /// Whether a function makes the same of the same thing wherever it is called: it reads
    /// nothing but what it is given, what the model's file declares, and what is known whole.
    /// What it makes of a part that is not known is then the same before a step and after.
    fn settled(&self, function: &S) -> bool {
        match function {
            S::Val(Value::Fn(_) | Value::Lib(_)) => true,
            S::Fn(inner, scope) => free(inner).into_iter().all(|name| {
                let mut at = &scope.local;
                while let Some(local) = at {
                    if local.name == name {
                        return match &local.value {
                            S::Val(_) => true,
                            other @ S::Fn(..) => self.settled(other),
                            _ => false,
                        };
                    }
                    at = &local.parent;
                }
                true
            }),
            _ => false,
        }
    }

    /// A sum so far, and what each part of a list that is not known adds up to. The items that
    /// are known are in the sum.
    fn added_up(&mut self, list: &SList, mut sum: S, alone: bool) -> P<S> {
        // Numbers that may not be whole come to one number or another by which are added first,
        // and which come first is not known. Only where all of them are one part is what they
        // come to one thing, and what it began from is then part of what that thing is.
        let begins_whole = matches!(self.numeric(&sum), Some((_, true)));
        if !begins_whole || !list.rests.iter().all(|rest| self.of_wholes(rest)) {
            let (true, [rest], S::Val(Value::Num(start))) = (alone, list.rests.as_slice(), &sum) else {
                halt(
                    "a sum of numbers that may not be whole, which goes by which is added first,".to_string(),
                );
                return Err(gave_up());
            };
            if self.noted.is_some() {
                return Err(gave_up());
            }
            let from = format!("sum from {:x}", start.to_bits());
            return Ok(S::Num(self.taken(&from, rest, "Real"), false));
        }
        if self.noted.is_some() && !list.rests.is_empty() {
            let mut known = S::Val(Value::Num(0.0));
            for item in &list.items {
                known = self.binary(Binary::Add, known, item.clone())?;
            }
            for rest in &list.rests {
                if let Some(noted) = self.noted.as_mut() {
                    noted.push((format!("sum {rest}"), known.clone()));
                }
            }
        }
        for rest in &list.rests {
            let fresh = !self
                .unknown
                .iter()
                .any(|(known, _)| *known == format!("sum {rest}"));
            let name = self.taken("sum", rest, "Int");
            // Numbers none of which is below nothing come to no less than nothing.
            if fresh {
                let made = self.mapped.iter().find(|(named, ..)| named == rest).cloned();
                if let Some((_, of, function)) = made
                    && !self.loose
                    && none_below(self.model, &self.given, rest, of, &function)
                {
                    self.path.push(against(">=", (&name, true), ("0", true)));
                }
            }
            sum = self.binary(Binary::Add, sum, S::Num(name, true))?;
        }
        Ok(sum)
    }

    /// An item of a part of a list that stands for any there is. Nothing where, on this way
    /// through, there is none.
    fn any_item(&mut self, items: &Items) -> P<Option<S>> {
        let model = self.model;
        let names = &model.program.names;
        let any_event = |run: &mut Self, kinds: &[(Sym, Type)]| -> P<S> {
            if kinds.is_empty() {
                return Err(gave_up());
            }
            let (class, ty) = &kinds[run.choose(kinds.len() as u32) as usize];
            let made = run.any(ty, "event", true)?;
            run.construct(*class, Some(made))
        };
        let object = |fields: Vec<(Sym, S)>| S::Obj(Arc::new(SObj { class: None, fields }));
        let id = S::Str("\"\"".to_string());
        Ok(Some(match items {
            Items::Instance(of) => match self.other(*of, &[])? {
                Some(instance) => {
                    let mut fields = self.fields(&instance).ok_or_else(gave_up)?;
                    let events = S::List(Arc::new(SList {
                        items: Vec::new(),
                        rests: vec![format!("{} events of another", names.text(*of))],
                    }));
                    fields.retain(|(name, _)| *name != names.met("events"));
                    fields.push((names.met("events"), events));
                    object(fields)
                }
                None => return Ok(None),
            },
            Items::Event(kinds) => any_event(self, kinds)?,
            Items::Given(kinds) => {
                let event = any_event(self, kinds)?;
                object(vec![(model.program.id, id), (names.met("event"), event)])
            }
            Items::Row(view) => {
                let state = self.any_row(*view)?;
                object(vec![(model.program.id, id), (names.met("state"), state)])
            }
            Items::Of(ty) => self.any(ty, "item", true)?,
            Items::Made(from, method, function) => {
                let Some(item) = self.any_item(from)? else {
                    return Ok(None);
                };
                if method == "filter" {
                    return Ok(Some(item));
                }
                let made = self.call(function, vec![item], 0)?;
                let (items, rests) = match (&made, method.as_str()) {
                    (_, "map") => return Ok(Some(made)),
                    (S::Arr(items), _) => (items.to_vec(), Vec::new()),
                    (S::Val(Value::Arr(items)), _) => {
                        (items.iter().cloned().map(S::Val).collect(), Vec::new())
                    }
                    (S::List(list), _) => (list.items.clone(), list.rests.clone()),
                    _ => return Ok(Some(made)),
                };
                if items.is_empty() && rests.is_empty() {
                    return Ok(None);
                }
                let at = self.choose((items.len() + rests.len()) as u32) as usize;
                match items.get(at) {
                    Some(item) => item.clone(),
                    None => {
                        let of = self.items_of(&rests[at - items.len()]).ok_or_else(gave_up)?;
                        return self.any_item(&of);
                    }
                }
            }
        }))
    }

    /// Whether a part of a list is known to hold whole numbers and nothing else.
    fn of_wholes(&self, rest: &str) -> bool {
        self.wholes.iter().any(|name| name == rest)
            || self
                .typed
                .iter()
                .any(|(name, ty)| name == rest && matches!(ty, Type::Num { int: true, .. }))
    }

    /// What a part of a list is of, by the name it was given where it was made: see `world`.
    fn items_of(&self, rest: &str) -> Option<Items> {
        if let Some((_, ty)) = self.typed.iter().find(|(name, _)| name == rest) {
            return Some(Items::Of(ty.clone()));
        }
        if let Some((_, from, method, function)) = self.origins.iter().find(|(name, ..)| name == rest) {
            let from = Box::new(self.items_of(from)?);
            return Some(Items::Made(from, method.clone(), function.clone()));
        }
        // Of some of them, which `kept_each` tells apart by what is after the mark, or of all.
        let rest = rest.split('#').next().unwrap_or(rest);
        let (model, names) = (self.model, &self.program.names);
        let is = |of: Sym, kind: &str| rest.strip_prefix(names.text(of)) == Some(kind);
        for one in &model.aggregates {
            if is(one.name, "") {
                return Some(Items::Instance(one.name));
            }
            if is(one.name, " events") || is(one.name, " events of another") {
                let kinds = one.events.iter().map(|(class, _, ty)| (*class, ty.clone()));
                return Some(Items::Event(kinds.collect()));
            }
        }
        if let Some(at) = model.views.iter().position(|one| is(one.name, " rows")) {
            return Some(Items::Row(at));
        }
        let given = model
            .projections
            .iter()
            .find(|one| one.plain && is(one.name, " rows"))?;
        let from = model
            .aggregates
            .iter()
            .filter(|one| given.from.contains(&one.name));
        let kinds = from
            .flat_map(|one| &one.events)
            .filter(|(class, ..)| given.on.contains(class))
            .map(|(class, _, ty)| (*class, ty.clone()));
        Some(Items::Given(kinds.collect()))
    }

    /// What a function is, as part of the name of what it makes of a part that is not known.
    /// Two are one where they are written the same and hold the same: `over(3)` and `over(5)`
    /// are written in one place, and are two functions.
    fn named(&self, function: &S) -> P<usize> {
        let mut known = String::new();
        match function {
            S::Fn(inner, scope) => known_by(inner, scope, 0, &mut known)?,
            S::Val(value @ (Value::Fn(_) | Value::Lib(_))) => known_by_value(value, 0, &mut known)?,
            _ => return Err(gave_up()),
        }
        let mut all = KNOWN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let all = all.get_or_insert_with(Default::default);
        let next = all.len();
        Ok(*all.entry(known).or_insert(next))
    }

    /// The solver's name for something taken of a part that is not known: one name for
    /// each thing, however often it is asked for.
    fn taken(&mut self, what: &str, of: &str, sort: &str) -> String {
        let key = format!("{what} {of}");
        if let Some((_, name)) = self.unknown.iter().find(|(known, _)| *known == key) {
            return name.clone();
        }
        let name = match what {
            "sum" => format!("{SUM}{}", self.unknown.len()),
            _ => format!("rest!{}", self.unknown.len()),
        };
        self.declared.push(format!("(declare-const {name} {sort})"));
        // However many there are of something, there are not fewer than none.
        if what == "count" && !self.loose {
            self.path.push(format!("(>= {name} 0)"));
        }
        // Nor more than a list can hold.
        if what == "count" {
            self.path.push(format!("(<= {name} 4294967295)"));
        }
        self.unknown.push((key, name.clone()));
        name
    }

    fn length(&mut self, list: &SList) -> P<S> {
        if let Some(parts) = self.in_parts(list) {
            let mut terms = vec![format!("{}", list.items.len())];
            let each = parts.into_iter().map(|part| (part, "true".to_string())).collect();
            terms.extend(self.asked_of_all(What::Count, each));
            return Ok(S::Num(format!("(+ {})", terms.join(" ")), true));
        }
        let mut terms = vec![format!("{}", list.items.len())];
        for rest in &list.rests {
            if let Some(noted) = self.noted.as_mut() {
                noted.push((
                    format!("count {rest}"),
                    S::Val(Value::Num(list.items.len() as f64)),
                ));
            }
            let count = self.taken("count", rest, "Int");
            // What was picked out of a part is no more than the part. Where nothing is taken
            // of a part that is not known, the part's own count is not named either: it would
            // be one more thing counted that nothing the rule says reads.
            let mut whole = rest.as_str();
            while let Some((base, picked)) = whole.rsplit_once("|filter:") {
                if picked.contains('|') || self.loose {
                    break;
                }
                let wider = self.taken("count", base, "Int");
                self.path.push(format!("(<= {count} {wider})"));
                whole = base;
            }
            terms.push(count);
        }
        Ok(match terms.len() {
            1 => S::Val(Value::Num(list.items.len() as f64)),
            _ => S::Num(format!("(+ {})", terms.join(" ")), true),
        })
    }

    /// A method of a list only part of which is known.
    ///
    /// JavaScript gives a function called on each item the item, its place, and the list.
    /// `whole` is the list where every item is in hand and in its place: the function is
    /// given all three. Of any other list no place is known, and a function that takes more
    /// than the item is not followed.
    fn listed(&mut self, list: &SList, name: Sym, mut args: Vec<S>, whole: Option<&S>, line: u32) -> P<S> {
        let method = self.program.names.text(name).to_string();
        let function = if args.is_empty() {
            S::Val(Value::Undef)
        } else {
            args.remove(0)
        };
        // One a function goes one way or the other on is asked about the way any other is.
        match self.listed_in_parts(list, &method, &function, &args, line) {
            Ok(Some(made)) => return Ok(made),
            Ok(None) | Err(No::Unproved) => {}
            Err(stopped) => return Err(stopped),
        }
        let takes_one = |function: &S| takes(function, 1);
        if whole.is_none()
            && matches!(method.as_str(), "map" | "filter" | "flatMap" | "every" | "some")
            && !takes_one(&function)
        {
            halt("a function that reads the place of an item of a list that is not known whole".to_string());
            return Err(gave_up());
        }
        let given = |at: usize, item: &S| match whole {
            Some(whole) => vec![item.clone(), S::Val(Value::Num(at as f64)), whole.clone()],
            None => vec![item.clone()],
        };
        if matches!(method.as_str(), "every" | "some")
            && !list.rests.is_empty()
            && let Some(made) = self.keyed(list, &function, method == "every", line)?
        {
            return Ok(made);
        }
        match method.as_str() {
            "map" | "filter" | "flatMap" | "every" | "some" => {
                // What it makes of the parts that are not known is taken as one thing: it has
                // to be the same thing after the step, and to be made of each item alone.
                // What holds of every other item is shown of one that stands for any of them,
                // where the function reads what the step changed and so is not the same thing
                // before and after: the same one is taken before the step and asked of after.
                let general = method == "every"
                    && !list.rests.is_empty()
                    && takes_one(&function)
                    && !self.settled(&function)
                    && list
                        .rests
                        .iter()
                        .all(|rest| self.others.iter().any(|(name, _)| name == rest));
                if !list.rests.is_empty() && !general && !(self.settled(&function) && takes_one(&function)) {
                    return Err(gave_up());
                }
                let mut named_as = 0usize;
                let rests: Vec<String> = match list.rests.is_empty() || general {
                    true => Vec::new(),
                    false => {
                        let named = self.named(&function)?;
                        named_as = named;
                        // A number made of each of an aggregate's other instances: what they
                        // add up to can be said something of, from what is proved of each.
                        if method == "map" {
                            for rest in &list.rests {
                                let of = self
                                    .model
                                    .aggregates
                                    .iter()
                                    .find(|one| self.program.names.text(one.name) == rest);
                                if let Some(of) = of {
                                    self.mapped.push((
                                        format!("{rest}|{method}:{named}"),
                                        of.name,
                                        function.clone(),
                                    ));
                                }
                            }
                        }
                        let mut made = Vec::with_capacity(list.rests.len());
                        for rest in &list.rests {
                            // What a rewrite left of what was recorded is what was recorded, to a
                            // function that makes the same of each event before and after.
                            let same = match rest
                                .rsplit_once('⟲')
                                .and_then(|(base, by)| Some((base, by.parse::<usize>().ok()?)))
                            {
                                Some((base, by))
                                    if unmoved(self.model, &self.given, by, &method, named, &function) =>
                                {
                                    Some(base.to_string())
                                }
                                _ => None,
                            };
                            let name = format!("{}|{method}:{named}", same.as_deref().unwrap_or(rest));
                            // What is made of each may be a whole number whatever the item is,
                            // and what is picked out of whole numbers is whole numbers.
                            let whole = match method.as_str() {
                                "filter" => self.wholes.contains(rest),
                                "map" | "flatMap" => self.items_of(rest).is_some_and(|items| {
                                    let flat = method == "flatMap";
                                    makes_whole(self.model, &self.given, &name, &items, flat, &function)
                                }),
                                _ => false,
                            };
                            if whole && !self.wholes.contains(&name) {
                                self.wholes.push(name.clone());
                            }
                            if !matches!(method.as_str(), "every" | "some")
                                && !self.origins.iter().any(|(known, ..)| *known == name)
                            {
                                let from = (rest.clone(), method.clone(), function.clone());
                                self.origins.push((name.clone(), from.0, from.1, from.2));
                            }
                            made.push(name);
                        }
                        made
                    }
                };
                match method.as_str() {
                    "map" => {
                        let mut items = Vec::with_capacity(list.items.len());
                        for (at, item) in list.items.iter().enumerate() {
                            items.push(self.call(&function, given(at, item), line)?);
                        }
                        Ok(S::List(Arc::new(SList { items, rests })))
                    }
                    "filter" => {
                        let mut items = Vec::new();
                        for (at, item) in list.items.iter().enumerate() {
                            let kept = self.call(&function, given(at, item), line)?;
                            if self.test(&kept) {
                                items.push(item.clone());
                            }
                        }
                        // What is left of a part is of the things the part was of.
                        for (from, to) in list.rests.iter().zip(&rests) {
                            let known = self.typed.iter().find(|(name, _)| name == from).cloned();
                            if let Some((_, ty)) = known
                                && !self.typed.iter().any(|(name, _)| name == to)
                            {
                                self.typed.push((to.clone(), ty));
                            }
                        }
                        Ok(S::List(Arc::new(SList { items, rests })))
                    }
                    "flatMap" => {
                        let mut items = Vec::new();
                        let mut rests = rests;
                        for (at, item) in list.items.iter().enumerate() {
                            match self.call(&function, given(at, item), line)? {
                                S::Arr(made) => items.extend(made.iter().cloned()),
                                S::Val(Value::Arr(made)) => items.extend(made.iter().cloned().map(S::Val)),
                                S::List(made) => {
                                    items.extend(made.items.iter().cloned());
                                    rests.extend(made.rests.iter().cloned());
                                }
                                other => items.push(other),
                            }
                        }
                        Ok(S::List(Arc::new(SList { items, rests })))
                    }
                    _ => {
                        let every = method == "every";
                        let mut terms = Vec::new();
                        let mut settled = None;
                        for (at, item) in list.items.iter().enumerate() {
                            let held = self.call(&function, given(at, item), line)?;
                            match self.truth(&held) {
                                Truth::Known(known) if known == every => {}
                                // One that settles it: false of one is false of every, and
                                // true of one is true of some.
                                Truth::Known(known) => {
                                    settled = Some(known);
                                    break;
                                }
                                Truth::Term(term) => terms.push(term),
                            }
                        }
                        if let Some(noted) = self.noted.as_mut() {
                            let known = match (settled, terms.len()) {
                                (Some(known), _) => S::Val(Value::Bool(known)),
                                (None, 0) => S::Val(Value::Bool(every)),
                                (None, 1) => S::Bool(terms[0].clone()),
                                (None, _) => S::Bool(format!(
                                    "({} {})",
                                    if every { "and" } else { "or" },
                                    terms.join(" ")
                                )),
                            };
                            for rest in &rests {
                                noted.push((format!("holds {rest}"), known.clone()));
                            }
                        }
                        if let Some(known) = settled {
                            return Ok(S::Val(Value::Bool(known)));
                        }
                        for (from, rest) in list.rests.iter().zip(&rests) {
                            let held = self.taken("holds", rest, "Bool");
                            // What was picked out of a part is some of the part: what holds
                            // of every one of the part holds of every one picked, and what
                            // holds of some one picked holds of some one of the part.
                            let mut whole = from.as_str();
                            while let Some((base, picked)) = whole.rsplit_once("|filter:") {
                                if picked.contains('|') {
                                    break;
                                }
                                let wider =
                                    self.taken("holds", &format!("{base}|{method}:{named_as}"), "Bool");
                                self.path.push(if every {
                                    format!("(=> {wider} {held})")
                                } else {
                                    format!("(=> {held} {wider})")
                                });
                                whole = base;
                            }
                            terms.push(held);
                        }
                        if general {
                            for rest in &list.rests {
                                let Some(item) = self.another(rest)? else {
                                    continue;
                                };
                                let held = self.call(&function, vec![item], line)?;
                                match self.truth(&held) {
                                    Truth::Known(true) => {}
                                    Truth::Known(false) => return Ok(S::Val(Value::Bool(false))),
                                    Truth::Term(term) => terms.push(term),
                                }
                            }
                        }
                        Ok(match terms.len() {
                            0 => S::Val(Value::Bool(every)),
                            1 => S::Bool(terms.remove(0)),
                            _ => S::Bool(format!(
                                "({} {})",
                                if every { "and" } else { "or" },
                                terms.join(" ")
                            )),
                        })
                    }
                }
            }
            // `reduce((sum, one) => sum + one, start)`: what the items add up to. Any other
            // way of putting them together is not followed.
            "reduce" => {
                let adds = |inner: &Function| match (inner.params.as_slice(), &inner.body) {
                    (
                        [Pattern::Name(sum), Pattern::Name(one)],
                        Body::Expr(Expr::Binary(Binary::Add, left, right)),
                    ) => {
                        matches!((&**left, &**right), (Expr::Var(a, _), Expr::Var(b, _))
                            if (a == sum && b == one) || (a == one && b == sum))
                    }
                    _ => false,
                };
                let added = match &function {
                    S::Fn(inner, _) => adds(inner),
                    S::Val(Value::Fn(closure)) => adds(&closure.function),
                    _ => false,
                };
                // Every item known, it is the function called on each in turn.
                if list.rests.is_empty() && !added && !args.is_empty() {
                    if whole.is_none() && !takes(&function, 2) {
                        return Err(gave_up());
                    }
                    let mut made = args.remove(0);
                    for (at, item) in list.items.iter().enumerate() {
                        let mut all = vec![made];
                        all.extend(given(at, item));
                        made = self.call(&function, all, line)?;
                    }
                    return Ok(made);
                }
                // One that adds something made of each item: what it makes of each, added up.
                if !added
                    && let [start] = args.as_slice()
                    && self.numeric(start).is_some()
                    && let Some(each) = each_added(&function)
                {
                    let map = self.program.names.met("map");
                    let made = self.listed(list, map, vec![each], None, line)?;
                    let S::List(made) = made else {
                        return Err(gave_up());
                    };
                    let mut sum = args.remove(0);
                    for item in &made.items {
                        sum = self.binary(Binary::Add, sum, item.clone())?;
                    }
                    let others = SList {
                        items: Vec::new(),
                        rests: made.rests.clone(),
                    };
                    return self.added_up(&others, sum, made.items.is_empty());
                }
                if !added || args.is_empty() {
                    return Err(gave_up());
                }
                let mut sum = args.remove(0);
                for item in &list.items {
                    sum = self.binary(Binary::Add, sum, item.clone())?;
                }
                self.added_up(list, sum, list.items.is_empty())
            }
            "concat" => {
                let mut items = list.items.clone();
                let mut rests = list.rests.clone();
                match function {
                    S::List(other) => {
                        items.extend(other.items.iter().cloned());
                        rests.extend(other.rests.iter().cloned());
                    }
                    S::Arr(other) => items.extend(other.iter().cloned()),
                    S::Val(Value::Arr(other)) => items.extend(other.iter().cloned().map(S::Val)),
                    _ => return Err(gave_up()),
                }
                Ok(S::List(Arc::new(SList { items, rests })))
            }
            _ => Err(gave_up()),
        }
    }

    /// The model as a rule is given it, around the instances a step is on: every other
    /// instance of each aggregate is a part that is not known. Each one in hand is an
    /// aggregate, an id, the state it is in, whether it had recorded anything before the
    /// step, and what the step added. One with no state is left out: it has recorded nothing.
    fn world(&mut self, hand: &[InHand], parts: &[&str]) -> S {
        let model = self.model;
        let names = &self.program.names;
        let mut fields = Vec::with_capacity(model.aggregates.len());
        for aggregate in &model.aggregates {
            let name = names.text(aggregate.name).to_string();
            let mut items = Vec::new();
            for (of, id, state, existed, recorded) in hand {
                let (true, Some(state)) = (*of == aggregate.name, state) else {
                    continue;
                };
                let events = S::List(Arc::new(SList {
                    items: recorded.clone(),
                    rests: match (*existed, self.rewritten) {
                        (false, _) => Vec::new(),
                        (true, None) => vec![format!("{name} events")],
                        // Rewritten, it is something else, until a rule is shown to read it the same.
                        (true, Some(by)) => vec![format!("{name} events⟲{by}")],
                    },
                }));
                items.push(S::Obj(Arc::new(SObj {
                    class: None,
                    fields: vec![
                        (self.program.id, id.clone()),
                        (names.met("state"), state.clone()),
                        (names.met("events"), events),
                    ],
                })));
            }
            if parts == [""] && !self.others.iter().any(|(known, _)| *known == name) {
                let ids = hand
                    .iter()
                    .filter(|(of, ..)| *of == aggregate.name)
                    .map(|(_, id, ..)| id.clone())
                    .collect();
                self.others
                    .push((name.clone(), Other::Instance(aggregate.name, ids)));
            }
            fields.push((
                aggregate.name,
                S::List(Arc::new(SList {
                    items,
                    rests: parts.iter().map(|part| format!("{name}{part}")).collect(),
                })),
            ));
        }
        // What each view holds: a row for each key the step is on, as it was before or as
        // it is after, and every other row a part that is not known. A view the step is not
        // followed through is left out, and a rule that reads it is not proved.
        if let Some(Folded {
            rows,
            left,
            given,
            lost,
        }) = self.rows.clone()
        {
            // What a projection that is not read off its instances was given: a row for
            // each event the step sent it, and every row given before a part that is not known.
            for (place, projection) in model.projections.iter().enumerate() {
                if projection.plain || lost.contains(&place) {
                    continue;
                }
                let name = names.text(projection.name).to_string();
                let items = match self.late {
                    true => given
                        .iter()
                        .filter(|(of, _)| *of == place)
                        .map(|(_, row)| row.clone())
                        .collect(),
                    false => Vec::new(),
                };
                fields.push((
                    projection.name,
                    S::List(Arc::new(SList {
                        items,
                        rests: parts.iter().map(|part| format!("{name} rows{part}")).collect(),
                    })),
                ));
            }
            for (place, view) in model.views.iter().enumerate() {
                if left.contains(&place) {
                    continue;
                }
                let Some(keyed) = followed(model, view) else {
                    continue;
                };
                let name = names.text(view.name).to_string();
                let mut items = Vec::new();
                let mut keys = Vec::new();
                let held = self.held_rows && self.sparse.contains(&place);
                for row in rows.iter().filter(|row| row.view == place) {
                    keys.push(row.key.clone());
                    if held && !(if self.late { row.is } else { row.was }) {
                        continue;
                    }
                    let state = if self.late {
                        Some(row.after.clone())
                    } else {
                        row.before.clone()
                    };
                    if let Some(state) = state {
                        items.push(S::Obj(Arc::new(SObj {
                            class: None,
                            fields: vec![(self.program.id, row.key.clone()), (names.met("state"), state)],
                        })));
                    }
                }
                let rests: Vec<String> = match keyed {
                    Keyed::One(_) => Vec::new(),
                    // The rows it holds are not every key it could: each is a part of its own.
                    _ if held => parts
                        .iter()
                        .map(|part| format!("{name} rows#held{part}"))
                        .collect(),
                    _ => parts.iter().map(|part| format!("{name} rows{part}")).collect(),
                };
                if let ([rest], [""]) = (rests.as_slice(), parts)
                    && !self.others.iter().any(|(known, _)| known == rest)
                {
                    self.others.push((rest.clone(), Other::Row(place, keys)));
                }
                fields.push((view.name, S::List(Arc::new(SList { items, rests }))));
            }
        }
        // What each projection was given: a row for each event it takes, under the id of the
        // instance that recorded it. Every row given before is a part that is not known.
        for (place, projection) in model.projections.iter().enumerate().filter(|(_, one)| one.plain) {
            let name = names.text(projection.name).to_string();
            let mut items = Vec::new();
            for (of, id, state, _, recorded) in hand {
                if state.is_none() || !projection.from.contains(of) {
                    continue;
                }
                for event in recorded {
                    let class = match event {
                        S::Obj(obj) => obj.class,
                        S::Val(Value::Obj(obj)) => obj.class,
                        _ => None,
                    };
                    if class.is_some_and(|class| projection.on.contains(&class)) {
                        items.push(S::Obj(Arc::new(SObj {
                            class: None,
                            fields: vec![(self.program.id, id.clone()), (names.met("event"), event.clone())],
                        })));
                    }
                }
            }
            // A rewrite of an event it takes, and an instance removed or rolled up, leave what
            // it was given something else.
            let moved = match (
                self.rewritten
                    .and_then(|by| model.rewrites.get(by).map(|one| (by, one))),
                self.rebuilt,
            ) {
                (Some((by, rewrite)), _) if projection.from.contains(&rewrite.of) => {
                    let takes = model
                        .aggregates
                        .iter()
                        .filter(|one| one.name == rewrite.of)
                        .flat_map(|one| &one.events)
                        .any(|(class, tag, _)| {
                            projection.on.contains(class) && rewrite.handlers.get(*tag).is_some()
                        });
                    if rewrite.delete || takes {
                        format!("⟲{by}")
                    } else {
                        String::new()
                    }
                }
                (_, Some(of)) if projection.from.contains(&of) => "⟲rolled".to_string(),
                _ => String::new(),
            };
            let rests: Vec<String> = parts
                .iter()
                .map(|part| format!("{name} rows{part}{moved}"))
                .collect();
            if let ([rest], [""], true) = (rests.as_slice(), parts, moved.is_empty())
                && !self.others.iter().any(|(known, _)| known == rest)
            {
                self.others.push((rest.clone(), Other::Given(place)));
            }
            fields.push((projection.name, S::List(Arc::new(SList { items, rests }))));
        }
        S::Obj(Arc::new(SObj { class: None, fields }))
    }

    /// One item that stands for every other item of a list: an instance with none of the
    /// ids a step is on, in any state its proved rules allow, or a row under none of the
    /// keys, holding anything. Nothing where there can be no other.
    fn another(&mut self, rest: &str) -> P<Option<S>> {
        self.another_under(rest, None)
    }

    /// The same, under a key that is given: the one other item, if there is one, whose id
    /// is that key. It is the same item before the step and after it.
    fn another_under(&mut self, rest: &str, key: Option<&str>) -> P<Option<S>> {
        let memo = match key {
            Some(key) => format!("{rest}@{key}"),
            None => rest.to_string(),
        };
        if let Some((_, item)) = self.generic.iter().find(|(name, _)| *name == memo) {
            return Ok(item.clone());
        }
        let model = self.model;
        let names = &self.program.names;
        let spec = self
            .others
            .iter()
            .find(|(name, _)| name == rest)
            .map(|(_, other)| other.clone())
            .ok_or_else(gave_up)?;
        // There may be no other at all. What a rule held of every other before the step says
        // something only where there is one: taken of one that is not there, it would be
        // taken of the instances in hand too, which it says nothing of.
        if self.choose(2) == 1 {
            self.generic.push((memo, None));
            return Ok(None);
        }
        let id = match key {
            Some(key) => key.to_string(),
            None => {
                let id = self.name("other.id");
                self.declared.push(format!("(declare-const {id} String)"));
                id
            }
        };
        let (apart, item) = match spec {
            Other::Instance(of, ids) => {
                let aggregate = model
                    .aggregates
                    .iter()
                    .find(|one| one.name == of)
                    .ok_or_else(gave_up)?;
                let Some(state) = self.allowed(aggregate)? else {
                    self.generic.push((memo, None));
                    return Ok(None);
                };
                let events = S::List(Arc::new(SList {
                    items: Vec::new(),
                    rests: vec![format!("{} events of another", names.text(of))],
                }));
                (
                    ids,
                    S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![
                            (self.program.id, S::Str(id.clone())),
                            (names.met("state"), state),
                            (names.met("events"), events),
                        ],
                    })),
                )
            }
            Other::Given(place) => {
                let projection = model.projections.get(place).ok_or_else(gave_up)?;
                let kinds: Vec<(Sym, Sym, Type)> = model
                    .aggregates
                    .iter()
                    .filter(|one| projection.from.contains(&one.name))
                    .flat_map(|one| one.events.iter().cloned())
                    .filter(|(class, ..)| projection.on.contains(class))
                    .collect();
                if kinds.is_empty() {
                    return Err(gave_up());
                }
                let (class, tag, ty) = kinds[self.choose(kinds.len() as u32) as usize].clone();
                let S::Obj(made) = self.any(&ty, "given", true)? else {
                    return Err(gave_up());
                };
                let mut fields: Vec<(Sym, S)> = made
                    .fields
                    .iter()
                    .filter(|(key, _)| *key != self.program.tag)
                    .cloned()
                    .collect();
                fields.push((self.program.tag, S::Val(Value::Str(names.text(tag).into()))));
                let event = S::Obj(Arc::new(SObj {
                    class: Some(class),
                    fields,
                }));
                (
                    Vec::new(),
                    S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![(self.program.id, S::Str(id.clone())), (names.met("event"), event)],
                    })),
                )
            }
            Other::Row(place, keys) => {
                let state = self.any_row(place)?;
                (
                    keys,
                    S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![(self.program.id, S::Str(id.clone())), (names.met("state"), state)],
                    })),
                )
            }
        };
        for known in &apart {
            let term = match known {
                S::Str(term) => term.clone(),
                S::Val(Value::Str(known)) => text(known),
                _ => return Err(gave_up()),
            };
            self.path.push(format!("(not (= {id} {term}))"));
        }
        self.generic.push((memo, Some(item.clone())));
        Ok(Some(item))
    }

    /// `list.some((item) => item.id === key && …)`, and `list.every((item) => item.id !==
    /// key || …)`, of a list only part of which is known: of the part that is not, only the
    /// one item under that key can make it so, and that one, if it is there, is the same
    /// before a step and after. Nothing where the function is not of that shape.
    fn keyed(&mut self, list: &SList, function: &S, every: bool, line: u32) -> P<Option<S>> {
        let S::Fn(inner, scope) = function else {
            return Ok(None);
        };
        let ([Pattern::Name(item)], Body::Expr(body)) = (inner.params.as_slice(), &inner.body) else {
            return Ok(None);
        };
        if inner.rest.is_some() {
            return Ok(None);
        }
        // The first of what is joined: `a && b && c` is `(a && b) && c`.
        let mut first = body;
        while let (Expr::And(left, _), false) | (Expr::Or(left, _), true) = (first, every) {
            first = left;
        }
        let wanted = if every { Binary::Ne } else { Binary::Eq };
        let Expr::Binary(operator, left, right) = first else {
            return Ok(None);
        };
        let is_id = |expr: &Expr| matches!(expr, Expr::Member(of, key) if matches!(&**of, Expr::Var(name, _) if name == item) && *key == self.program.id);
        let key = match (is_id(left), is_id(right)) {
            (true, false) => right,
            (false, true) => left,
            _ => return Ok(None),
        };
        if *operator != wanted || mentions(key, *item) {
            return Ok(None);
        }
        if !list
            .rests
            .iter()
            .all(|rest| self.others.iter().any(|(name, _)| name == rest))
        {
            return Ok(None);
        }
        let key = match self.expr(key, scope)? {
            S::Str(term) => term,
            S::Val(Value::Str(known)) => text(&known),
            _ => return Ok(None),
        };
        let mut terms = Vec::new();
        for known in list.items.iter().cloned() {
            let held = self.call(function, vec![known], line)?;
            match self.truth(&held) {
                Truth::Known(known) if known == every => {}
                Truth::Known(known) => return Ok(Some(S::Val(Value::Bool(known)))),
                Truth::Term(term) => terms.push(term),
            }
        }
        for rest in &list.rests {
            let Some(partner) = self.another_under(rest, Some(&key))? else {
                continue;
            };
            let held = self.call(function, vec![partner], line)?;
            match self.truth(&held) {
                Truth::Known(known) if known == every => {}
                Truth::Known(known) => return Ok(Some(S::Val(Value::Bool(known)))),
                Truth::Term(term) => terms.push(term),
            }
        }
        Ok(Some(match terms.len() {
            0 => S::Val(Value::Bool(every)),
            1 => S::Bool(terms.remove(0)),
            _ => S::Bool(format!(
                "({} {})",
                if every { "and" } else { "or" },
                terms.join(" ")
            )),
        }))
    }

    /// What a view makes of two events two instances recorded, folded one way and the other:
    /// whether it comes to the same.
    fn either_way(
        &mut self,
        view: &crate::model::View,
        one: (Sym, &(Sym, Sym, Type)),
        two: (Sym, &(Sym, Sym, Type)),
        alike: Alike,
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let names = &program.names;
        let record = |fields: Vec<(Sym, S)>| S::Obj(Arc::new(SObj { class: None, fields }));
        let instance = |of: Sym, id: S| {
            record(vec![
                (names.met("aggregate"), S::Val(Value::str(names.text(of)))),
                (program.id, id),
            ])
        };
        let mut ids = Vec::new();
        let mut keys = Vec::new();
        let mut given = Vec::new();
        for (of, (class, tag, ty)) in [one, two] {
            let id = self.name("source.id");
            self.declared.push(format!("(declare-const {id} String)"));
            let event = self.any(ty, "event", true)?;
            let event = self.construct(*class, Some(event))?;
            let at = self.name("at");
            self.declared.push(format!("(declare-const {at} Int)"));
            let at = moment(program, at);
            let id = S::Str(id);
            let source = instance(of, id.clone());
            let envelope = enveloped(program, id.clone(), at.clone());
            let pick = |handlers: &Obj| {
                handlers
                    .get(*tag)
                    .or_else(|| handlers.get(of))
                    .filter(|handler| !matches!(handler, Value::Undef))
                    .cloned()
            };
            let key = match pick(&view.key_of) {
                Some(to) => {
                    let routing = record(vec![
                        (names.met("event"), event.clone()),
                        (names.met("source"), source.clone()),
                        (names.met("state"), S::Val(Value::Undef)),
                        (names.met("envelope"), envelope.clone()),
                    ]);
                    match self.call(&S::Val(to), vec![routing], 0)? {
                        made @ (S::Str(_) | S::Val(Value::Str(_))) => made,
                        made @ (S::Obj(_) | S::Val(Value::Obj(_))) => self.member(&made, program.id)?,
                        _ => return Err(gave_up()),
                    }
                }
                None if view.own.contains(&of) => id.clone(),
                // It goes to no key.
                None => return Ok(()),
            };
            let evolve = pick(&view.evolve).ok_or_else(gave_up)?;
            let keyed = match view.key {
                Some(of) => instance(of, key.clone()),
                None => key.clone(),
            };
            let around = vec![
                (names.met("key"), keyed),
                (names.met("source"), source),
                (names.met("state"), S::Val(Value::Undef)),
                (names.met("envelope"), envelope),
                (names.met("at"), at),
            ];
            ids.push(id);
            keys.push(key);
            given.push((*tag, evolve, pick(&view.emit), event, around));
        }
        // The two go to one key, and are from two instances.
        match self.same(&keys[0], &keys[1])? {
            Truth::Known(true) => {}
            Truth::Known(false) => return Ok(()),
            Truth::Term(term) => self.path.push(term),
        }
        if one.0 == two.0 {
            match self.same(&ids[0], &ids[1])? {
                Truth::Known(true) => return Ok(()),
                Truth::Known(false) => {}
                Truth::Term(term) => self.path.push(format!("(not {term})")),
            }
        }
        // Of any row of its kind: that each is within what its schema says is not shown here.
        let held = self.any(&unbounded(view.state.as_ref().ok_or_else(gave_up)?), "row", true)?;
        let mut left = Vec::with_capacity(2);
        // What it told of each event, and held then, one way and the other.
        let mut told: [Vec<(Vec<S>, S)>; 2] = [Vec::new(), Vec::new()];
        for order in [[0, 1], [1, 0]] {
            let mut state = held.clone();
            for at in order {
                let (tag, evolve, emit, event, around) = &given[at];
                let before = state.clone();
                state = self.call(
                    &S::Val(evolve.clone()),
                    vec![state, event.clone(), record(around.clone())],
                    0,
                )?;
                // A key given nothing back is no longer held: that is not followed.
                if matches!(state, S::Val(Value::Null | Value::Undef)) {
                    return Err(gave_up());
                }
                if alike != Alike::Held {
                    let out = self
                        .sends(
                            view,
                            *tag,
                            emit.as_ref(),
                            event,
                            around.clone(),
                            before,
                            state.clone(),
                        )?
                        .ok_or_else(gave_up)?;
                    told[at].push((out, state.clone()));
                }
            }
            left.push(state);
        }
        if alike == Alike::Held {
            let same = self.same(&left[0], &left[1])?;
            self.ask(0, same, queries);
            return Ok(());
        }
        for ways in &told {
            let [(one, held), (two, holding)] = ways.as_slice() else {
                return Err(gave_up());
            };
            if one.len() != two.len() {
                self.ask(0, Truth::Known(false), queries);
                continue;
            }
            if alike == Alike::Shown {
                if !one.is_empty() {
                    let same = self.same(held, holding)?;
                    self.ask(0, same, queries);
                }
                continue;
            }
            for (one, two) in one.iter().zip(two) {
                let same = self.same(one, two)?;
                self.ask(0, same, queries);
            }
        }
        Ok(())
    }

    /// What a view emits of an event it folds, given what the key held before and holds now:
    /// the event itself, where it declares none of its own. Nothing where that is not followed.
    #[allow(clippy::too_many_arguments)]
    fn sends(
        &mut self,
        view: &crate::model::View,
        tag: Sym,
        emit: Option<&Value>,
        event: &S,
        around: Vec<(Sym, S)>,
        before: S,
        now: S,
    ) -> P<Option<Vec<S>>> {
        let names = &self.program.names;
        let out: Vec<S> = match (&view.declared, emit) {
            (None, _) => vec![event.clone()],
            (Some(_), Some(emit)) => {
                let mut fields = around;
                fields.push((names.met("before"), before));
                fields.push((names.met("after"), now));
                let given = S::Obj(Arc::new(SObj { class: None, fields }));
                match self.call(&S::Val(emit.clone()), vec![event.clone(), given], 0)? {
                    S::Arr(several) => several.to_vec(),
                    S::Val(Value::Arr(several)) => several.iter().cloned().map(S::Val).collect(),
                    one => vec![one],
                }
            }
            (Some(tags), None) if tags.contains(&tag) => vec![event.clone()],
            (Some(_), None) => Vec::new(),
        };
        let mut sent = Vec::with_capacity(out.len());
        for out in out {
            match out {
                S::Val(Value::Undef) => {}
                out @ (S::Obj(_) | S::Val(Value::Obj(_))) => sent.push(out),
                _ => return Ok(None),
            }
        }
        Ok(Some(sent))
    }

    /// Any row of a view, by its place among the model's: what its schema says of one is taken
    /// only where every event is shown to leave one it allows. See `FITTING`.
    fn any_row(&mut self, view: usize) -> P<S> {
        let model = self.model;
        let ty = model.views[view].state.as_ref().ok_or_else(gave_up)?;
        let fits = fitting(view);
        let row = if fits.schema {
            self.any(ty, "row", true)?
        } else {
            self.any(&unbounded(ty), "row", fits.kind)?
        };
        let exact = fits.exact || LENIENT.load(std::sync::atomic::Ordering::Relaxed);
        Ok(if exact { row } else { self.any_whole(&row, &[]) })
    }

    /// What a step finds under a key of a view, and whether the view holds it. One it does not
    /// hold is what a key starts with to what is folded into it.
    fn found_row(&mut self, view: usize) -> P<(S, bool)> {
        if self.sparse.contains(&view) && self.choose(2) == 1 {
            return Ok((S::Val(self.model.views[view].initial.clone()), false));
        }
        Ok((self.any_row(view)?, true))
    }

    /// Whether a rule could be false of some view for want of a row: which views those are is
    /// kept for `rowed` and `world`.
    fn wants_rows(&mut self, at: usize) -> bool {
        let mut wants = false;
        let words = ["every", "some"].map(|word| self.program.names.met(word));
        for (place, view) in self.model.views.iter().enumerate() {
            let known = self.fewer.iter().find(|(of, _)| *of == (at, place));
            let fewer = match known {
                Some((_, fewer)) => *fewer,
                None => {
                    let fewer = true_of_fewer(&self.rule(at), view.name, words);
                    self.fewer.push(((at, place), fewer));
                    fewer
                }
            };
            if !fewer {
                wants = true;
                if !self.sparse.contains(&place) {
                    self.sparse.push(place);
                }
            }
        }
        wants
    }

    /// Ask of each view a step folded into whether what it left is what the view's schema says.
    fn ask_rows(&mut self, only: Option<usize>, queries: &mut Vec<Query>) -> P<()> {
        let model = self.model;
        let Some(folded) = self.rows.clone() else {
            return Ok(());
        };
        for place in &folded.left {
            if only.map_or(fitting(*place).asked, |only| only == *place) {
                for of in [fits_of(*place), kind_of(*place), exact_row_of(*place)] {
                    self.ask(of, Truth::Known(false), queries);
                }
            }
        }
        for row in &folded.rows {
            if only.is_some_and(|only| only != row.view) || !fitting(row.view).asked {
                continue;
            }
            let ty = model.views[row.view].state.as_ref().ok_or_else(gave_up)?;
            let fitted = self.fitted_to(&row.after, ty)?;
            self.ask(fits_of(row.view), fitted, queries);
            if only.is_none() {
                continue;
            }
            let fitted = self.fitted_to(&row.after, &unbounded(ty))?;
            self.ask(kind_of(row.view), fitted, queries);
            let mut goals = Vec::new();
            self.exactly(&row.after, ty, &mut goals);
            let each: Vec<String> = goals.iter().map(Exact::goal).collect();
            let held = match each.is_empty() {
                true => Truth::Known(true),
                false => Truth::Term(lists::all(&each)),
            };
            self.ask(exact_row_of(row.view), held, queries);
        }
        Ok(())
    }

    /// Any event of an aggregate folded into the views, whatever recorded it.
    fn fed_any(&mut self, aggregate: &Aggregate, view: usize, queries: &mut Vec<Query>) -> P<()> {
        if aggregate.events.is_empty() {
            return Ok(());
        }
        let event = &aggregate.events[self.choose(aggregate.events.len() as u32) as usize];
        let event = self.recorded(event)?;
        let id = self.name("id");
        self.declared.push(format!("(declare-const {id} String)"));
        let hand = [(
            aggregate.name,
            S::Str(id),
            Some(S::Val(aggregate.initial.clone())),
            true,
            vec![event],
        )];
        self.rows = Some(self.rowed(&hand, None)?);
        self.ask_rows(Some(view), queries)?;
        self.rows = None;
        Ok(())
    }

    /// The model a rule is given: every key a view could have a row under, where a rule true of
    /// those is true of fewer, and only the rows there are where it could want one.
    fn given_to(&mut self, at: usize, hand: &[InHand], made: &mut [Option<S>; 2]) -> S {
        let held = self.wants_rows(at);
        if let Some(world) = &made[usize::from(held)] {
            return world.clone();
        }
        self.held_rows = held;
        let world = self.world(hand, &[""]);
        self.held_rows = false;
        made[usize::from(held)] = Some(world.clone());
        world
    }

    /// Take of the model before a step each rule taken as holding: whether they can hold.
    fn take_before(&mut self, rules: &[usize], hand: &[InHand]) -> P<bool> {
        let mut made = [None, None];
        for at in rules {
            let was = self.given_to(*at, hand, &mut made);
            let held = self.held(&self.rule(*at), vec![was])?;
            let held = self.truth(&held);
            if !self.take(held) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Ask of the model after a step each rule.
    fn ask_after(&mut self, rules: &[usize], hand: &[InHand], queries: &mut Vec<Query>) -> P<()> {
        let mut made = [None, None];
        for at in rules {
            self.late = true;
            let is = self.given_to(*at, hand, &mut made);
            self.late = false;
            let held = self.held(&self.rule(*at), vec![is])?;
            let held = self.truth(&held);
            self.ask(whole_of(*at), held, queries);
        }
        Ok(())
    }

    /// The rows of each view a step is on: what each key held before, and holds once every
    /// event the step recorded is folded in. A view keyed by its source has a row for each
    /// instance in hand, which holds anything before the step where the instance had
    /// recorded: a key nothing was folded into holds what a key starts with. `spared` is an
    /// aggregate whose events were changed: a view that folds it is left out.
    fn rowed(&mut self, hand: &[InHand], spared: Option<Sym>) -> P<Folded> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let mut rows = Vec::new();
        let mut left = Vec::new();
        // What each view emitted: the view, its key, the event, and what the key held then.
        let mut emitted: Vec<(usize, S, S, S)> = Vec::new();
        for (place, view) in model.views.iter().enumerate() {
            let Some(keyed) = followed(model, view) else {
                left.push(place);
                continue;
            };
            if spared.is_some_and(|of| view.from.contains(&of)) {
                left.push(place);
                continue;
            }
            let start = S::Val(view.initial.clone());
            let mut mine: Vec<Row> = Vec::new();
            let mut sent: Vec<(usize, S, S, S)> = Vec::new();
            if let Keyed::One(key) = &keyed {
                let (held, there) = self.found_row(place)?;
                mine.push(Row {
                    view: place,
                    key: S::Val(Value::Str(key.clone())),
                    before: Some(held.clone()),
                    after: held,
                    was: there,
                    is: there,
                });
            }
            let mut lost = false;
            'hand: for (of, id, state, existed, recorded) in hand {
                if state.is_none() || !view.from.contains(of) {
                    continue;
                }
                if matches!(keyed, Keyed::Own) {
                    let (before, there) = match existed {
                        true => {
                            let (held, there) = self.found_row(place)?;
                            (Some(held), there)
                        }
                        false => (None, false),
                    };
                    mine.push(Row {
                        view: place,
                        key: id.clone(),
                        after: before.clone().unwrap_or_else(|| start.clone()),
                        before,
                        was: there,
                        is: there,
                    });
                }
                let source = S::Obj(Arc::new(SObj {
                    class: None,
                    fields: vec![
                        (names.met("aggregate"), S::Val(Value::str(names.text(*of)))),
                        (program.id, id.clone()),
                    ],
                }));
                for event in recorded {
                    let tag = match self.member(event, program.tag)? {
                        S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                        _ => return Err(gave_up()),
                    };
                    let pick = |handlers: &Obj| {
                        handlers
                            .get(tag)
                            .or_else(|| handlers.get(*of))
                            .filter(|handler| !matches!(handler, Value::Undef))
                            .cloned()
                    };
                    let Some(evolve) = pick(&view.evolve) else {
                        // What it emits of an event it does not fold is not followed.
                        if pick(&view.emit).is_some()
                            || view.declared.as_ref().is_some_and(|tags| tags.contains(&tag))
                        {
                            lost = true;
                            break 'hand;
                        }
                        continue;
                    };
                    let at = self.name("at");
                    self.declared.push(format!("(declare-const {at} Int)"));
                    let at = moment(program, at);
                    let envelope = enveloped(program, id.clone(), at.clone());
                    let key = match pick(&view.key_of) {
                        Some(to) => {
                            let routing = S::Obj(Arc::new(SObj {
                                class: None,
                                fields: vec![
                                    (names.met("event"), event.clone()),
                                    (names.met("source"), source.clone()),
                                    (names.met("state"), S::Val(Value::Undef)),
                                    (names.met("envelope"), envelope.clone()),
                                ],
                            }));
                            match self.call(&S::Val(to), vec![routing], 0)? {
                                made @ (S::Str(_) | S::Val(Value::Str(_))) => made,
                                made @ (S::Obj(_) | S::Val(Value::Obj(_))) => {
                                    self.member(&made, program.id)?
                                }
                                _ => {
                                    lost = true;
                                    break 'hand;
                                }
                            }
                        }
                        None if view.own.contains(of) => id.clone(),
                        None => continue,
                    };
                    // Two keys are one row or two only where that is known.
                    let apart = |left: &S, right: &S| matches!((left, right), (S::Val(Value::Str(left)), S::Val(Value::Str(right))) if left != right);
                    let row = match mine.iter().position(|row| same_text(&row.key, &key)) {
                        Some(row) => row,
                        None if mine.iter().all(|row| apart(&row.key, &key)) => {
                            let (held, there) = self.found_row(place)?;
                            mine.push(Row {
                                view: place,
                                key: key.clone(),
                                before: Some(held.clone()),
                                after: held,
                                was: there,
                                is: there,
                            });
                            mine.len() - 1
                        }
                        None => {
                            lost = true;
                            break 'hand;
                        }
                    };
                    let keyed = match view.key {
                        Some(of) => S::Obj(Arc::new(SObj {
                            class: None,
                            fields: vec![
                                (names.met("aggregate"), S::Val(Value::str(names.text(of)))),
                                (program.id, key.clone()),
                            ],
                        })),
                        None => key.clone(),
                    };
                    let around = vec![
                        (names.met("key"), keyed),
                        (names.met("source"), source.clone()),
                        (names.met("state"), S::Val(Value::Undef)),
                        (names.met("envelope"), envelope),
                        (names.met("at"), at),
                    ];
                    let context = S::Obj(Arc::new(SObj {
                        class: None,
                        fields: around.clone(),
                    }));
                    let held = mine[row].after.clone();
                    let made = self.call(&S::Val(evolve), vec![held.clone(), event.clone(), context], 0)?;
                    // A key given nothing back is no longer held: it holds what one starts with.
                    let (after, now) = match made {
                        S::Val(Value::Null | Value::Undef) => (start.clone(), S::Val(Value::Null)),
                        made => (made.clone(), made),
                    };
                    mine[row].after = after;
                    mine[row].is = !matches!(now, S::Val(Value::Null));
                    let Some(out) = self.sends(
                        view,
                        tag,
                        pick(&view.emit).as_ref(),
                        event,
                        around,
                        held,
                        now.clone(),
                    )?
                    else {
                        lost = true;
                        break 'hand;
                    };
                    // What is told with it turns on what was heard first: it can be anything.
                    let shown = match model.telling.iter().find(|(of, _)| *of == view.name) {
                        Some(_) if !out.is_empty() => self.any_row(place)?,
                        _ => now,
                    };
                    sent.extend(
                        out.into_iter()
                            .map(|out| (place, key.clone(), out, shown.clone())),
                    );
                }
            }
            if lost {
                left.push(place);
            } else {
                rows.extend(mine);
                emitted.extend(sent);
            }
        }
        // What each projection that is not read off its instances is given: each event of an
        // aggregate it reads, and each a view it reads emits, under the key it sends it to.
        let mut given: Vec<(usize, S)> = Vec::new();
        let mut lost: Vec<usize> = Vec::new();
        for (place, projection) in model.projections.iter().enumerate() {
            if projection.plain {
                continue;
            }
            let reads_left = projection.from.iter().any(|from| {
                model
                    .views
                    .iter()
                    .position(|view| view.name == *from)
                    .is_some_and(|view| left.contains(&view))
            });
            let routes = projection
                .key_of
                .fields
                .iter()
                .any(|(_, to)| matches!(to, Value::Obj(_)));
            // Told otherwise where the events come the other way round: one step's order says
            // nothing of what a platform gives it.
            let turned = model
                .telling
                .iter()
                .any(|(of, how)| *how == Telling::Otherwise && projection.from.contains(of));
            if reads_left || turned || routes || spared.is_some_and(|of| projection.from.contains(&of)) {
                lost.push(place);
                continue;
            }
            // Each thing it could be given: where it came from, the instance or key it came
            // from, the event, and what was held.
            let mut inputs: Vec<(Sym, S, S, S)> = Vec::new();
            for (of, id, state, _, recorded) in hand {
                if state.is_none() || !projection.from.contains(of) {
                    continue;
                }
                let source = S::Obj(Arc::new(SObj {
                    class: None,
                    fields: vec![
                        (names.met("aggregate"), S::Val(Value::str(names.text(*of)))),
                        (program.id, id.clone()),
                    ],
                }));
                for event in recorded {
                    inputs.push((*of, source.clone(), event.clone(), S::Val(Value::Undef)));
                }
            }
            for (view, key, event, held) in &emitted {
                let view = &model.views[*view];
                if !projection.from.contains(&view.name) {
                    continue;
                }
                let source = match view.key {
                    Some(of) => S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![
                            (names.met("aggregate"), S::Val(Value::str(names.text(of)))),
                            (program.id, key.clone()),
                        ],
                    })),
                    None => key.clone(),
                };
                inputs.push((view.name, source, event.clone(), held.clone()));
            }
            let mut mine: Vec<(usize, S)> = Vec::new();
            let mut followed = true;
            for (origin, source, event, held) in inputs {
                let class = match &event {
                    S::Obj(obj) => obj.class,
                    S::Val(Value::Obj(obj)) => obj.class,
                    _ => None,
                };
                if !class.is_some_and(|class| projection.on.contains(&class)) {
                    continue;
                }
                let tag = match self.member(&event, program.tag)? {
                    S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                    _ => return Err(gave_up()),
                };
                let own = match &source {
                    S::Obj(_) => self.member(&source, program.id)?,
                    other => other.clone(),
                };
                let to = projection
                    .key_of
                    .get(tag)
                    .or_else(|| projection.key_of.get(origin))
                    .filter(|to| !matches!(to, Value::Undef))
                    .cloned();
                let key = match to {
                    Some(to) => {
                        let at = self.name("at");
                        self.declared.push(format!("(declare-const {at} Int)"));
                        let routing = S::Obj(Arc::new(SObj {
                            class: None,
                            fields: vec![
                                (names.met("event"), event.clone()),
                                (names.met("source"), source.clone()),
                                (names.met("state"), held.clone()),
                                (
                                    names.met("envelope"),
                                    enveloped(program, own.clone(), moment(program, at)),
                                ),
                            ],
                        }));
                        match self.call(&S::Val(to), vec![routing], 0)? {
                            made @ (S::Str(_) | S::Val(Value::Str(_))) => made,
                            made @ (S::Obj(_) | S::Val(Value::Obj(_))) => self.member(&made, program.id)?,
                            _ => {
                                followed = false;
                                break;
                            }
                        }
                    }
                    None if projection.own.contains(&origin) => own,
                    None => continue,
                };
                mine.push((
                    place,
                    S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![
                            (program.id, key),
                            (names.met("event"), event),
                            (names.met("state"), held),
                        ],
                    })),
                ));
            }
            if followed {
                given.extend(mine);
            } else {
                lost.push(place);
            }
        }
        Ok(Folded {
            rows,
            left,
            given,
            lost,
        })
    }

    /// A rule asked of a model nothing has recorded in, with a key of each view that is not
    /// keyed by its source holding what a key starts with: what is taken of such a key
    /// before anything was folded into it has to be so from the start.
    fn grounded(&mut self, rules: &[usize], queries: &mut Vec<Query>) -> P<()> {
        let model = self.model;
        let names = &self.program.names;
        if !model
            .views
            .iter()
            .any(|view| matches!(followed(model, view), Some(Keyed::One(_) | Keyed::Each)))
        {
            return Ok(());
        }
        let empty = || {
            S::List(Arc::new(SList {
                items: Vec::new(),
                rests: Vec::new(),
            }))
        };
        let mut fields: Vec<(Sym, S)> = model.aggregates.iter().map(|one| (one.name, empty())).collect();
        fields.extend(model.projections.iter().map(|one| (one.name, empty())));
        let mut apart: Vec<String> = Vec::new();
        for view in &model.views {
            let row = |key: S| {
                S::Obj(Arc::new(SObj {
                    class: None,
                    fields: vec![
                        (self.program.id, key),
                        (names.met("state"), S::Val(view.initial.clone())),
                    ],
                }))
            };
            let items = match followed(model, view) {
                None => continue,
                Some(Keyed::Own) => Vec::new(),
                Some(Keyed::One(key)) => vec![row(S::Val(Value::Str(key)))],
                Some(Keyed::Each) => {
                    let (first, second) = (self.name("key"), self.name("key"));
                    self.declared.push(format!("(declare-const {first} String)"));
                    self.declared.push(format!("(declare-const {second} String)"));
                    apart.push(format!("(not (= {first} {second}))"));
                    vec![row(S::Str(first)), row(S::Str(second))]
                }
            };
            fields.push((
                view.name,
                S::List(Arc::new(SList {
                    items,
                    rests: Vec::new(),
                })),
            ));
        }
        let base = S::Obj(Arc::new(SObj { class: None, fields }));
        // Nothing of the step is taken here.
        let path = std::mem::replace(&mut self.path, apart);
        let mut asked = Ok(());
        for at in rules {
            // One given only the rows there are is given none here.
            if self.wants_rows(*at) {
                continue;
            }
            match self.held(&self.rule(*at), vec![base.clone()]) {
                Ok(held) => {
                    let held = self.truth(&held);
                    self.ask(whole_of(*at), held, queries);
                }
                Err(no) => {
                    asked = Err(no);
                    break;
                }
            }
        }
        self.path = path;
        asked
    }

    /// A rewrite or a compaction of one instance, as a rule of the model sees it: the rules
    /// taken as holding held before, and each is asked about after.
    fn stepped_over(
        &mut self,
        aggregate: &Aggregate,
        rewrite: Option<(usize, bool, &Vec<Sym>)>,
        rollup: Option<&Value>,
        rules: &[usize],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        let place = model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate.name)
            .ok_or_else(gave_up)?;
        let trusted = self.given.provable.get(place).copied().unwrap_or(false);
        let before = self.any(state_type, "state", trusted)?;
        if trusted {
            for at in self.given.assumed.clone() {
                if model.checks[at].of != aggregate.name {
                    continue;
                }
                let held = self.held(&model.checks[at].rule, vec![before.clone()])?;
                match self.truth(&held) {
                    Truth::Known(true) => {}
                    Truth::Known(false) => return Ok(()),
                    Truth::Term(term) => self.path.push(term),
                }
            }
        }
        let id = self.name("id");
        self.declared.push(format!("(declare-const {id} String)"));
        let id = S::Str(id);
        let was = self.world(
            &[(aggregate.name, id.clone(), Some(before.clone()), true, Vec::new())],
            &[""],
        );
        for at in rules {
            let held = self.held(&model.rules[*at].1, vec![was.clone()])?;
            match self.truth(&held) {
                Truth::Known(true) => {}
                Truth::Known(false) => return Ok(()),
                Truth::Term(term) => self.path.push(term),
            }
        }
        let is = match (rewrite, rollup) {
            // Removed, the instance is no longer one of the model's.
            (Some((by, true, _)), _) => {
                self.rewritten = Some(by);
                let world = self.world(&[(aggregate.name, id, None, true, Vec::new())], &[""]);
                self.rewritten = None;
                world
            }
            (Some((by, false, fields)), _) => {
                // Whatever wrote it, a state is one the rules proved of the aggregate allow.
                let trusted = trusted && !loosed(model, aggregate.name);
                let after = self.replaced(&before, state_type, fields, trusted)?;
                if trusted {
                    let proved = self.given.assumed.clone();
                    if !self.assumed_of(aggregate.name, &after, &proved)? {
                        return Ok(());
                    }
                }
                self.rewritten = Some(by);
                let world = self.world(&[(aggregate.name, id, Some(after), true, Vec::new())], &[""]);
                self.rewritten = None;
                world
            }
            // Rolled up, it holds what its roll-up comes to, and recorded only that.
            (None, Some(rollup)) => {
                if matches!(rollup, Value::Fn(closure) if closure.function.params.len() > 1) {
                    return Err(gave_up());
                }
                let events: Vec<S> = match self.call(&S::Val(rollup.clone()), vec![before], 0)? {
                    S::Arr(events) => events.to_vec(),
                    S::Val(Value::Arr(events)) => events.iter().cloned().map(S::Val).collect(),
                    _ => return Err(gave_up()),
                };
                let now = self.name("at");
                self.declared.push(format!("(declare-const {now} Int)"));
                let mut after = S::Val(aggregate.initial.clone());
                for event in &events {
                    let tag = match self.member(event, program.tag)? {
                        S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                        _ => return Err(gave_up()),
                    };
                    if let Some(evolve) = aggregate.evolve.get(tag) {
                        let clock = S::Obj(Arc::new(SObj {
                            class: Some(program.given),
                            fields: vec![(names.met("at"), moment(program, now.clone()))],
                        }));
                        after = self
                            .call(&S::Val(evolve.clone()), vec![after, event.clone(), clock], 0)
                            .map(|after| kept(aggregate.state.as_ref(), after, program))?;
                    }
                }
                self.rebuilt = Some(aggregate.name);
                // What it rolled up to is not something a projection is given again.
                let world = self.world(&[(aggregate.name, id, Some(after), false, events)], &[""]);
                self.rebuilt = None;
                world
            }
            (None, None) => return Ok(()),
        };
        // What every other instance comes to is what it was: the same parts, by the same names.
        for at in rules {
            let held = self.held(&model.rules[*at].1, vec![is.clone()])?;
            let held = self.truth(&held);
            self.ask(whole_of(*at), held, queries);
        }
        Ok(())
    }

    /// One way through a decision, as a rule of the model sees it. `existed` says of each
    /// instance it reads whether that one had recorded anything, a bit for each.
    fn stepped_by(
        &mut self,
        decision: &crate::model::Decision,
        existed: u32,
        rules: &[usize],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let input = decision.command.input.as_ref().ok_or_else(gave_up)?;
        let given = self.outside(input, "command")?;
        let sent = self.construct(decision.command.class, Some(given))?;
        let keys = self.call(&S::Val(decision.key_of.clone()), vec![sent.clone()], 0)?;
        let assumed = self.given.assumed.clone();
        let held = self.holding(
            decision,
            &keys,
            |run, slot, defined| {
                if existed & (1 << slot) == 0 {
                    return Ok(Some(S::Val(defined.initial.clone())));
                }
                let place = model
                    .aggregates
                    .iter()
                    .position(|one| one.name == defined.name)
                    .ok_or_else(gave_up)?;
                let trusted = run.given.provable.get(place).copied().unwrap_or(false);
                let state = run.any(defined.state.as_ref().ok_or_else(gave_up)?, "state", trusted)?;
                let state = run.found(defined.name, state);
                let can = !trusted || run.assumed_of(defined.name, &state, &assumed)?;
                Ok(can.then_some(state))
            },
            // One instance had recorded something or had not, under both its names.
            |first, slot| (existed >> first) & 1 == (existed >> slot) & 1,
        )?;
        let Some(Held { each, of, read }) = held else {
            return Ok(());
        };
        // Whether each had recorded anything, by the first name that stands for it.
        let had: Vec<bool> = (0..each.len())
            .map(|place| {
                of.iter()
                    .position(|one| *one == place)
                    .is_some_and(|slot| existed & (1 << slot) != 0)
            })
            .collect();
        let before: Vec<S> = each.iter().map(|(_, _, state)| state.clone()).collect();
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = |key: &str| {
            S::Obj(Arc::new(SObj {
                class: Some(program.given),
                fields: vec![(names.met(key), moment(program, now.clone()))],
            }))
        };
        let made = self.call(
            &S::Val(decision.decide.clone()),
            vec![read, sent, clock("now")],
            0,
        )?;
        let made = match made {
            effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match self.perform(effect) {
                Err(No::Rejected) => return Ok(()),
                made => made?,
            },
            value => value,
        };
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let recorded: Vec<S> = match &made {
            S::Arr(recorded) => recorded.to_vec(),
            S::Val(Value::Arr(recorded)) => recorded.iter().cloned().map(S::Val).collect(),
            S::Obj(obj) if rejects(obj.class) => return Ok(()),
            S::Val(Value::Obj(obj)) if rejects(obj.class) => return Ok(()),
            _ => return Err(gave_up()),
        };
        if recorded.is_empty() {
            return Ok(());
        }
        let mut after = before.clone();
        let mut added: Vec<Vec<S>> = vec![Vec::new(); before.len()];
        for one in &recorded {
            let pair: Vec<S> = match one {
                S::Arr(pair) => pair.to_vec(),
                S::Val(Value::Arr(pair)) => pair.iter().cloned().map(S::Val).collect(),
                _ => return Err(gave_up()),
            };
            let (Some(S::Val(Value::Num(slot))), Some(event)) = (pair.first(), pair.get(1)) else {
                return Err(gave_up());
            };
            let slot = *slot as usize;
            let defined = each.get(slot).ok_or_else(gave_up)?.0;
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            if let Some(evolve) = defined.evolve.get(tag) {
                let held = after[slot].clone();
                after[slot] = self
                    .call(&S::Val(evolve.clone()), vec![held, event.clone(), clock("at")], 0)
                    .map(|after| kept(defined.state.as_ref(), after, program))?;
            }
            added[slot].push(event.clone());
        }
        // Before the step each instance is there if it had recorded anything. After it, one
        // is there if it had, or the step recorded on it.
        let mut was = Vec::new();
        let mut is = Vec::new();
        for (slot, (defined, id, _)) in each.iter().enumerate() {
            let had = had[slot];
            let name = defined.name;
            was.push((
                name,
                id.clone(),
                had.then(|| before[slot].clone()),
                had,
                Vec::new(),
            ));
            let there = had || !added[slot].is_empty();
            is.push((
                name,
                id.clone(),
                there.then(|| after[slot].clone()),
                had,
                added[slot].clone(),
            ));
        }
        for at in rules {
            self.wants_rows(*at);
        }
        if !self.loose {
            self.rows = Some(self.rowed(&is, None)?);
        }
        if !self.take_before(rules, &was)? {
            return Ok(());
        }
        self.ask_rows(None, queries)?;
        self.ask_after(rules, &is, queries)?;
        self.rows = None;
        Ok(())
    }

    /// One way through one command, as a rule of the model sees it: the rules taken as
    /// holding held before, and each is asked about after. `existed` is whether the instance
    /// had recorded anything: one that had not starts where every instance starts.
    fn stepped(
        &mut self,
        aggregate: &Aggregate,
        command: &crate::model::Command,
        existed: bool,
        rules: &[usize],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let (Some(state_type), Some(input)) = (&aggregate.state, &command.input) else {
            return Err(gave_up());
        };
        let place = model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate.name)
            .ok_or_else(gave_up)?;
        let trusted = self.given.provable.get(place).copied().unwrap_or(false);
        let before = if existed {
            let state = self.any(state_type, "state", trusted)?;
            if trusted {
                for at in self.given.assumed.clone() {
                    if model.checks[at].of != aggregate.name {
                        continue;
                    }
                    let held = self.held(&model.checks[at].rule, vec![state.clone()])?;
                    match self.truth(&held) {
                        Truth::Known(true) => {}
                        Truth::Known(false) => return Ok(()),
                        Truth::Term(term) => self.path.push(term),
                    }
                }
            }
            state
        } else {
            S::Val(aggregate.initial.clone())
        };
        let given = self.outside(input, "command")?;
        let sent = self.construct(command.class, Some(given))?;
        let Some(decide) = aggregate.decide.get(command.tag) else {
            return Ok(());
        };
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = |key: &str| {
            S::Obj(Arc::new(SObj {
                class: Some(program.given),
                fields: vec![(names.met(key), moment(program, now.clone()))],
            }))
        };
        let given = self.deciding(aggregate, &sent.clone(), &now);
        let decided = self.call(
            &S::Val(decide.clone()),
            vec![before.clone(), sent.clone(), given],
            0,
        )?;
        let decided = match decided {
            effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match self.perform(effect) {
                Err(No::Rejected) => return Ok(()),
                made => made?,
            },
            value => value,
        };
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let events: Vec<S> = match &decided {
            S::Arr(events) => events.to_vec(),
            S::Val(Value::Arr(events)) => events.iter().cloned().map(S::Val).collect(),
            S::Obj(obj) if rejects(obj.class) => return Ok(()),
            S::Val(Value::Obj(obj)) if rejects(obj.class) => return Ok(()),
            _ => return Err(gave_up()),
        };
        if events.is_empty() {
            return Ok(());
        }
        let mut after = before.clone();
        for event in &events {
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            if let Some(evolve) = aggregate.evolve.get(tag) {
                after = self
                    .call(
                        &S::Val(evolve.clone()),
                        vec![after, event.clone(), clock("at")],
                        0,
                    )
                    .map(|after| kept(aggregate.state.as_ref(), after, program))?;
            }
        }
        let id = self.call(&S::Val(aggregate.key_of.clone()), vec![sent], 0)?;
        let is = [(aggregate.name, id.clone(), Some(after), existed, events)];
        let taken: Vec<usize> = rules.iter().chain(&self.given.granted).copied().collect();
        for at in &taken {
            self.wants_rows(*at);
        }
        self.rows = Some(self.rowed(&is, None)?);
        // Before the step: every rule taken as holding held of the model as it was.
        let was = [(
            aggregate.name,
            id.clone(),
            existed.then(|| before.clone()),
            existed,
            Vec::new(),
        )];
        if !self.take_before(&taken, &was)? {
            return Ok(());
        }
        self.ask_rows(None, queries)?;
        self.ask_after(rules, &is, queries)?;
        self.rows = None;
        Ok(())
    }
}

/// The place of what a step of a command and its reactions has to have, whatever the rule.
const CHAINED: usize = usize::MAX / 8 + 7;

/// Whether what a Layer does is a reaction to an aggregate's own events: a policy that reacts
/// to them, or a saga only such policies start.
fn owned(model: &Model, name: Sym, aggregate: Sym) -> bool {
    let module = &model.program.module;
    // One with several sources is there once for each: it reacts to more than this one.
    if let Some(policy) = model.policies.iter().find(|policy| policy.name == name) {
        return policy.from == aggregate && !policy.split;
    }
    let mut starters = module
        .layers
        .iter()
        .filter(|(other, starter)| **other != name && mentions(starter, name))
        .map(|(other, _)| model.policies.iter().find(|policy| policy.name == *other));
    let mut any = false;
    let all = starters.all(|policy| {
        any = true;
        policy.is_some_and(|policy| policy.from == aggregate && !policy.split)
    });
    any && all
}

/// The commands something other than a reaction to an aggregate's own events could send:
/// each one written where a policy reacts to another aggregate, in a saga such a policy
/// starts, or outside any reaction.
fn foreign(model: &Model, aggregate: Sym) -> Vec<Sym> {
    let module = &model.program.module;
    let own = |name: Sym, _: &Expr| owned(model, name, aggregate);
    let mut classes = Vec::new();
    for one in model.aggregates.iter().filter(|one| one.name == aggregate) {
        for command in &one.commands {
            let elsewhere = module
                .layers
                .iter()
                .any(|(name, layer)| mentions(layer, command.class) && !own(*name, layer))
                || module
                    .consts
                    .iter()
                    .any(|(_, value)| mentions(value, command.class));
            if elsewhere {
                classes.push(command.class);
            }
        }
    }
    classes
}

/// Whether what a rule comes to is one comparison of what is added up, and nothing else.
fn adds(term: &str) -> bool {
    ["(= ", "(<= ", "(>= ", "(< ", "(> "]
        .iter()
        .any(|start| term.starts_with(start))
        && !["(and ", "(or ", "(not ", "(ite ", "(=> ", "(distinct "]
            .iter()
            .any(|inner| term.contains(inner))
}

/// The state after a command and what it recorded, or the rejection it was refused with.
type Landed = Result<(S, Vec<S>), Option<Sym>>;

impl Run<'_> {
    /// A command landing on an instance in a state: the state after and what was recorded,
    /// or the class of the rejection it was refused with, none where it recorded nothing.
    fn lands(&mut self, aggregate: &Aggregate, before: &S, sent: &S) -> P<Landed> {
        let program = self.program;
        let names = &program.names;
        let tag = match self.member(sent, program.tag)? {
            S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
            _ => return Err(gave_up()),
        };
        let Some(decide) = aggregate.decide.get(tag) else {
            return Err(gave_up());
        };
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = |key: &str| {
            S::Obj(Arc::new(SObj {
                class: Some(program.given),
                fields: vec![(names.met(key), moment(program, now.clone()))],
            }))
        };
        // Deciding sends nothing, and is no part of what reacts.
        let sends = self.sends.take();
        let chain = self.chain.take();
        self.rejected = None;
        let given = self.deciding(aggregate, &sent.clone(), &now);
        let decided = self.call(
            &S::Val(decide.clone()),
            vec![before.clone(), sent.clone(), given],
            0,
        );
        let decided = match decided {
            Ok(effect @ (S::Effect(..) | S::Val(Value::Lib(_)))) => self.perform(effect),
            other => other,
        };
        self.sends = sends;
        self.chain = chain;
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let events: Vec<S> = match decided {
            Err(No::Rejected) => return Ok(Err(Some(self.rejected.ok_or_else(gave_up)?))),
            Err(other) => return Err(other),
            Ok(S::Arr(events)) => events.to_vec(),
            Ok(S::Val(Value::Arr(events))) => events.iter().cloned().map(S::Val).collect(),
            Ok(S::Obj(obj)) if rejects(obj.class) => return Ok(Err(obj.class)),
            Ok(S::Val(Value::Obj(obj))) if rejects(obj.class) => return Ok(Err(obj.class)),
            Ok(_) => return Err(gave_up()),
        };
        if events.is_empty() {
            return Ok(Err(None));
        }
        let mut after = before.clone();
        for event in &events {
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            if let Some(evolve) = aggregate.evolve.get(tag) {
                after = self
                    .call(
                        &S::Val(evolve.clone()),
                        vec![after, event.clone(), clock("at")],
                        0,
                    )
                    .map(|after| kept(aggregate.state.as_ref(), after, program))?;
            }
        }
        Ok(Ok((after, events)))
    }

    /// Any state of an aggregate its proved rules allow. `None` where no state is one.
    fn allowed(&mut self, aggregate: &Aggregate) -> P<Option<S>> {
        let model = self.model;
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        let place = model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate.name)
            .ok_or_else(gave_up)?;
        let trusted = self.given.provable.get(place).copied().unwrap_or(false);
        let state = self.any(state_type, "state", trusted)?;
        if trusted {
            for at in self.given.assumed.clone() {
                if model.checks[at].of != aggregate.name {
                    continue;
                }
                let held = self.held(&model.checks[at].rule, vec![state.clone()])?;
                match self.truth(&held) {
                    Truth::Known(true) => {}
                    Truth::Known(false) => return Ok(None),
                    Truth::Term(term) => self.path.push(term),
                }
            }
        }
        Ok(Some(state))
    }

    /// Whether any of what was recorded is something a policy reacts to.
    fn reacts(&self, aggregate: Sym, events: &[S]) -> bool {
        events.iter().any(|event| {
            let class = match event {
                S::Obj(obj) => obj.class,
                S::Val(Value::Obj(obj)) => obj.class,
                _ => None,
            };
            class.is_some_and(|class| {
                self.model
                    .policies
                    .iter()
                    .any(|policy| policy.from == aggregate && policy.on.contains(&class))
            })
        })
    }

    /// A command a reaction sends, in a step that is a caller's command and what reacts to
    /// it. One sent back to the instance the step began on finds it as the step left it,
    /// where nothing else can change it meanwhile: each command anything else could send it
    /// is tried on the state it was left in, and has to record nothing. One sent anywhere
    /// else finds an instance in any state, whatever was sent there before.
    fn chained(&mut self, to: Sym, command: S) -> P<S> {
        let model = self.model;
        let apart = self.chain.as_ref().is_some_and(|chain| chain.apart);
        // A saga goes on by itself once it is started: what the policy sends after is not
        // known to land before or after what the saga sends.
        if !apart && !self.started.is_empty() {
            return Err(gave_up());
        }
        let aggregate = model
            .aggregates
            .iter()
            .find(|one| one.name == to)
            .ok_or_else(gave_up)?;
        if !self.strict.is_empty() {
            let sent = match &command {
                S::Obj(obj) => obj.class,
                S::Val(Value::Obj(obj)) => obj.class,
                _ => None,
            };
            let own = sent.is_none_or(|sent| self.strict.contains(&sent));
            let aggregate = model
                .aggregates
                .iter()
                .find(|one| one.name == to)
                .ok_or_else(gave_up)?;
            if own {
                let key = self.call(&S::Val(aggregate.key_of.clone()), vec![command.clone()], 0)?;
                let back = matches!(&self.cause, Some((of, id, _)) if *of == to && same_text(&key, id));
                if !back {
                    return Err(gave_up());
                }
            }
        }
        if apart && let Some((class, fact)) = self.earning {
            let sent = match &command {
                S::Obj(obj) => obj.class,
                S::Val(Value::Obj(obj)) => obj.class,
                _ => None,
            };
            match sent {
                Some(sent) if sent != class => {}
                // One that is not known could be it.
                None => return Err(gave_up()),
                Some(_) => self.earns(fact)?,
            }
        }
        let key = self.call(&S::Val(aggregate.key_of.clone()), vec![command.clone()], 0)?;
        let (root, id, state) = match self.chain.as_ref().ok_or_else(gave_up)?.hand.first() {
            Some(first) if !apart => (Some(first.aggregate), first.id.clone(), first.state.clone()),
            _ => (None, S::Val(Value::Undef), S::Val(Value::Undef)),
        };
        let nested = self.chain.as_ref().map_or(0, |chain| chain.nested);
        let landed = if Some(to) == root {
            // A reaction to what the step's own commands recorded runs beside the rest of the
            // step: what it sends the first instance lands in no order that is known.
            if nested > 0 || !matches!((&key, &id), (S::Str(sent), S::Str(began)) if sent == began) {
                return Err(gave_up());
            }
            // What a caller can send, and what a reaction to some other aggregate could.
            let foreign = foreign(model, to);
            let others: Vec<&crate::model::Command> = aggregate
                .commands
                .iter()
                .filter(|other| other.caller || foreign.contains(&other.class))
                .collect();
            let pick = self.choose(others.len() as u32 + 1) as usize;
            if pick > 0 {
                let other = others[pick - 1];
                let input = other.input.as_ref().ok_or_else(gave_up)?;
                let given = self.outside(input, "other")?;
                let sent = self.construct(other.class, Some(given))?;
                if self.lands(aggregate, &state, &sent)?.is_ok()
                    && let Some(chain) = self.chain.as_mut()
                {
                    chain.broke = true;
                }
                return Err(No::Stop);
            }
            let landed = self.lands(aggregate, &state, &command)?;
            if let Ok((after, events)) = &landed
                && let Some(chain) = self.chain.as_mut()
            {
                chain.hand[0].state = after.clone();
                chain.hand[0].events.extend(events.iter().cloned());
            }
            landed
        } else {
            // The instance that recorded what is reacted to has recorded something, and what
            // stays so of it since then is so.
            let since = match &self.cause {
                Some((of, id, event)) if apart && *of == to && same_text(&key, id) => Some(event.clone()),
                _ => None,
            };
            let existed = since.is_some() || self.choose(2) == 0;
            let before = if existed {
                match self.allowed(aggregate)? {
                    Some(state) => state,
                    None => return Err(No::Stop),
                }
            } else {
                S::Val(aggregate.initial.clone())
            };
            if let Some(event) = since {
                let class = match &event {
                    S::Obj(obj) => obj.class,
                    _ => None,
                };
                let mut kept: Vec<Since> = self
                    .given
                    .since
                    .iter()
                    .filter(|(of, on, _)| *of == to && Some(*on) == class)
                    .flat_map(|(.., kept)| kept.iter().cloned())
                    .collect();
                if self.first {
                    let until = self
                        .given
                        .until
                        .iter()
                        .filter(|(of, on, ..)| *of == to && Some(*on) == class);
                    kept.extend(until.flat_map(|(.., kept)| kept.iter().cloned()));
                    // Whatever it comes to, what is sent next comes after it.
                    self.first = false;
                }
                if !self.take_since(&kept, &before, &event)? {
                    return Err(No::Stop);
                }
            }
            let landed = self.lands(aggregate, &before, &command)?;
            if apart
                && self.earning.is_some()
                && let Ok((after, events)) = &landed
            {
                self.landed
                    .push((to, key.clone(), Some(after.clone()), existed, events.clone()));
            }
            if let Ok((after, events)) = &landed
                && let Some(chain) = self.chain.as_mut()
            {
                chain.hand.push(Met {
                    aggregate: to,
                    id: key.clone(),
                    before: existed.then_some(before),
                    state: after.clone(),
                    existed,
                    events: events.clone(),
                });
            }
            landed
        };
        match landed {
            // What the first instance records again is reacted to in turn, which is not followed.
            Ok((_, events)) if Some(to) == root && self.reacts(to, &events) => Err(gave_up()),
            // What lands apart is reacted to in a step of its own.
            Ok(_) if apart => Ok(S::Val(Value::Undef)),
            // What another instance records is reacted to beside the rest of the step. Each
            // command of that reaction lands on an instance in any state, so when it lands
            // is nothing to the step.
            Ok((_, events)) => {
                if self.reacts(to, &events) {
                    if nested >= 3 {
                        return Err(gave_up());
                    }
                    self.react(aggregate, &key, &events, nested)?;
                }
                Ok(S::Val(Value::Undef))
            }
            Err(None) => Ok(S::Val(Value::Undef)),
            Err(Some(class)) => Err(No::Refused(class)),
        }
    }

    /// Whether something said of an instance since an event is so of a state of it.
    fn since(&mut self, one: &Since, state: &S, event: &S) -> P<Truth> {
        match one {
            Since::Left(kind) => Ok(Truth::Known(self.kind(state)? != *kind)),
            Since::Holds(kind, field, from) => {
                if let Some(kind) = kind
                    && self.kind(state)? != *kind
                {
                    return Ok(Truth::Known(true));
                }
                let (held, given) = (self.member(state, *field)?, self.member(event, *from)?);
                self.same(&held, &given)
            }
        }
    }

    /// Take each of these to be so of a state: whether any state is one where they all are.
    fn take_since(&mut self, kept: &[Since], state: &S, event: &S) -> P<bool> {
        for one in kept {
            match self.since(one, state, event)? {
                Truth::Known(true) => {}
                Truth::Known(false) => return Ok(false),
                Truth::Term(term) => self.path.push(term),
            }
        }
        Ok(true)
    }

    /// A rule of the model by its place, or past them one of the facts asked beside them.
    fn rule(&self, at: usize) -> Value {
        match self.model.rules.get(at) {
            Some((_, rule)) => rule.clone(),
            None => self.given.facts[at - self.model.rules.len()].clone(),
        }
    }

    /// Ask whether a fact held once some command had landed, of the ones sent before this: of
    /// the model as it was when that one did, around the instance it landed on.
    fn earns(&mut self, fact: usize) -> P<()> {
        let rule = self.rule(fact);
        let mut any = Vec::new();
        for one in self.landed.clone() {
            let world = self.world(&[one], &[""]);
            let held = self.held(&rule, vec![world])?;
            match self.truth(&held) {
                Truth::Known(true) => return Ok(()),
                Truth::Known(false) => {}
                Truth::Term(term) => any.push(term),
            }
        }
        let held = match any.len() {
            0 => Truth::Known(false),
            1 => Truth::Term(any.remove(0)),
            _ => Truth::Term(format!("(or {})", any.join(" "))),
        };
        let mut asked = std::mem::take(&mut self.earned);
        self.ask(whole_of(fact), held, &mut asked);
        self.earned = asked;
        Ok(())
    }

    /// Each policy that reacts to what a command of a step recorded on another instance, run
    /// where the command landed.
    fn react(&mut self, aggregate: &Aggregate, id: &S, events: &[S], nested: u32) -> P<()> {
        let model = self.model;
        for event in events {
            let class = match event {
                S::Obj(obj) => obj.class,
                S::Val(Value::Obj(obj)) => obj.class,
                _ => None,
            };
            for policy in &model.policies {
                if policy.from != aggregate.name || !class.is_some_and(|class| policy.on.contains(&class)) {
                    continue;
                }
                if matches!(policy.handler, Value::Undef) {
                    return Err(gave_up());
                }
                let trigger = self.trigger(policy, &id.clone(), event.clone())?;
                if let Some(chain) = self.chain.as_mut() {
                    chain.nested = nested + 1;
                }
                let ended = match self.call(&S::Val(policy.handler.clone()), vec![trigger], 0) {
                    Ok(made) => self.perform(made),
                    Err(no) => Err(no),
                };
                if let Some(chain) = self.chain.as_mut() {
                    chain.nested = nested;
                }
                match ended {
                    Ok(_) => {}
                    Err(No::Stop) => return Err(No::Stop),
                    Err(_) => return Err(gave_up()),
                }
            }
        }
        Ok(())
    }

    /// A caller's command with the policy that reacts to it and the saga that policy starts,
    /// as one step: each rule taken as holding held before it, and is asked about after it.
    /// `sagas` is given each saga a step started.
    #[allow(clippy::too_many_arguments)]
    fn stepped_chain(
        &mut self,
        aggregate: &Aggregate,
        command: &crate::model::Command,
        existed: bool,
        alone: bool,
        rules: &[usize],
        sagas: &mut Vec<Sym>,
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        self.loose = true;
        let input = command.input.as_ref().ok_or_else(gave_up)?;
        let start = S::Val(aggregate.initial.clone());
        let before = if existed {
            match self.allowed(aggregate)? {
                Some(state) => state,
                None => return Ok(()),
            }
        } else {
            start.clone()
        };
        let given = self.outside(input, "command")?;
        let sent = self.construct(command.class, Some(given))?;
        if aggregate.decide.get(command.tag).is_none() {
            return Ok(());
        }
        let id = self.call(&S::Val(aggregate.key_of.clone()), vec![sent.clone()], 0)?;
        let Ok((after, events)) = self.lands(aggregate, &before, &sent)? else {
            return Ok(());
        };
        // A saga runs once for a key: an instance that is no longer as it began has had its run.
        let moved = match self.same(&before, &start)? {
            Truth::Known(began) => !began,
            Truth::Term(began) => !self.branch(began),
        };
        let mut triggers = Vec::new();
        for event in &events {
            let class = match event {
                S::Obj(obj) => obj.class,
                S::Val(Value::Obj(obj)) => obj.class,
                _ => None,
            };
            for policy in &model.policies {
                if policy.from == aggregate.name && class.is_some_and(|class| policy.on.contains(&class)) {
                    triggers.push((policy, event.clone()));
                }
            }
        }
        self.chain = Some(Chain {
            hand: vec![Met {
                aggregate: aggregate.name,
                id: id.clone(),
                before: existed.then(|| before.clone()),
                state: after,
                existed,
                events,
            }],
            broke: false,
            nested: 0,
            apart: false,
        });
        // Where something else can change the instance between the command and what reacts to
        // it, each command of the reaction is a step of its own, on any state.
        if alone {
            triggers.clear();
        }
        // Two reactions to one command land in no order that is known.
        if triggers.len() > 1 {
            return Err(gave_up());
        }
        if let Some((policy, event)) = triggers.pop() {
            if matches!(policy.handler, Value::Undef) {
                return Err(gave_up());
            }
            let trigger = self.trigger(policy, &id.clone(), event)?;
            self.sends = Some(Vec::new());
            self.started.clear();
            let ended = match self.call(&S::Val(policy.handler.clone()), vec![trigger], 0) {
                Ok(made) => self.perform(made),
                Err(no) => Err(no),
            };
            match ended {
                Ok(_) => {}
                Err(No::Stop) => return self.stopped(queries),
                // A reaction that fails is run again, which is not followed.
                Err(_) => return Err(gave_up()),
            }
            let started = std::mem::take(&mut self.started);
            match started.as_slice() {
                [] => {}
                [(saga, key, input)] => {
                    if !matches!((key, &id), (S::Str(under), S::Str(began)) if under == began) {
                        return Err(gave_up());
                    }
                    if !sagas.contains(saga) {
                        sagas.push(*saga);
                    }
                    if !moved {
                        let defined = model
                            .sagas
                            .iter()
                            .find(|one| one.name == *saga)
                            .ok_or_else(gave_up)?;
                        if matches!(defined.handler, Value::Undef) {
                            return Err(gave_up());
                        }
                        let mut fields = self.fields(input).unwrap_or_default();
                        fields.push((names.met("key"), key.clone()));
                        let given = S::Obj(Arc::new(SObj { class: None, fields }));
                        match self.saga(&defined.handler, given) {
                            Ok(_) => {}
                            Err(No::Stop) => return self.stopped(queries),
                            Err(_) => return Err(gave_up()),
                        }
                        if !self.started.is_empty() {
                            return Err(gave_up());
                        }
                    }
                }
                _ => return Err(gave_up()),
            }
            self.sends = None;
        }
        let chain = self.chain.take().ok_or_else(gave_up)?;
        self.tallied(chain, rules, queries)
    }

    /// What a step of several commands comes to: each rule taken as holding of the model
    /// before every one of them, and asked of the model after them all.
    fn tallied(&mut self, chain: Chain, rules: &[usize], queries: &mut Vec<Query>) -> P<()> {
        let model = self.model;
        let was: Vec<InHand> = chain
            .hand
            .iter()
            .map(|met| {
                (
                    met.aggregate,
                    met.id.clone(),
                    met.before.clone(),
                    met.existed,
                    Vec::new(),
                )
            })
            .collect();
        let is: Vec<InHand> = chain
            .hand
            .iter()
            .map(|met| {
                (
                    met.aggregate,
                    met.id.clone(),
                    Some(met.state.clone()),
                    met.existed,
                    met.events.clone(),
                )
            })
            .collect();
        let was = self.world(&was, &[""]);
        let is = self.world(&is, &[""]);
        // The step's commands land some time apart, with anything between them. A rule that
        // only compares what is added up is kept all the same: each command adds what it adds
        // wherever it lands. Any other rule is not one this proves.
        let mut dropped = Vec::new();
        for at in rules {
            let held = self.held(&model.rules[*at].1, vec![was.clone()])?;
            match self.truth(&held) {
                Truth::Known(true) => {}
                Truth::Known(false) => return Ok(()),
                Truth::Term(term) if adds(&term) => self.path.push(term),
                Truth::Term(_) => dropped.push(*at),
            }
        }
        let mut asked = Vec::new();
        for at in rules {
            let held = self.held(&model.rules[*at].1, vec![is.clone()])?;
            let held = match self.truth(&held) {
                Truth::Term(term) if !adds(&term) || dropped.contains(at) => Truth::Known(false),
                held if dropped.contains(at) => {
                    let _ = held;
                    Truth::Known(false)
                }
                held => held,
            };
            asked.push((*at, held));
        }
        // What a rule takes of the parts it does not know is a number added up, and nothing else.
        let counted = self
            .declared
            .iter()
            .filter(|line| line.starts_with("(declare-const rest!"))
            .all(|line| line.ends_with(" Int)") || line.ends_with(" Real)"));
        for (at, held) in asked {
            let held = if counted { held } else { Truth::Known(false) };
            self.ask(whole_of(at), held, queries);
        }
        Ok(())
    }

    /// What a policy's handler is given of an event an instance recorded.
    fn trigger(&mut self, policy: &crate::model::Reaction, id: &S, event: S) -> P<S> {
        let program = self.program;
        let names = &program.names;
        let record = |fields: Vec<(Sym, S)>| S::Obj(Arc::new(SObj { class: None, fields }));
        let instance = |of: Sym, id: S| {
            record(vec![
                (names.met("aggregate"), S::Val(Value::str(names.text(of)))),
                (program.id, id),
            ])
        };
        let source = instance(policy.from, id.clone());
        let routed = if policy.keyed {
            let tag = match self.member(&event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            match policy.key_of.get(tag).or_else(|| policy.key_of.get(policy.from)) {
                None | Some(Value::Undef) if policy.own => None,
                // Sent to several keys, it is run once for each: that is not followed.
                None | Some(Value::Undef | Value::Obj(_)) => return Err(gave_up()),
                Some(to) => Some(to.clone()),
            }
        } else {
            None
        };
        let key = match routed {
            None => source.clone(),
            Some(to) => {
                let at = self.name("at");
                self.declared.push(format!("(declare-const {at} Int)"));
                let routing = record(vec![
                    (names.met("event"), event.clone()),
                    (names.met("source"), source.clone()),
                    (names.met("state"), S::Val(Value::Undef)),
                    (
                        names.met("envelope"),
                        enveloped(program, id.clone(), moment(program, at)),
                    ),
                ]);
                let key = match self.call(&S::Val(to), vec![routing], 0)? {
                    made @ (S::Str(_) | S::Val(Value::Str(_))) => made,
                    made @ (S::Obj(_) | S::Val(Value::Obj(_))) => self.member(&made, program.id)?,
                    _ => return Err(gave_up()),
                };
                match policy.key {
                    Some(of) => instance(of, key),
                    None => key,
                }
            }
        };
        let mut fields = vec![
            (names.met("source"), source),
            (names.met("key"), key),
            (names.met("event"), event),
        ];
        if policy.keyed {
            fields.push((names.met("route"), S::Val(Value::Undef)));
        }
        Ok(record(fields))
    }

    /// What one policy does about one event, with the saga it starts, as one step: every
    /// command lands on an instance in any state, and each rule is asked of what they add.
    /// A saga that waits has done what it did by then, and that is asked too.
    fn stepped_unit(
        &mut self,
        aggregate: &Aggregate,
        policy: &crate::model::Reaction,
        class: Sym,
        event: &Type,
        rules: &[usize],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        self.loose = true;
        let id = self.name("source.id");
        self.declared.push(format!("(declare-const {id} String)"));
        let recorded = self.any(event, "event", true)?;
        let recorded = self.construct(class, Some(recorded))?;
        self.cause = Some((aggregate.name, S::Str(id.clone()), recorded.clone()));
        let trigger = self.trigger(policy, &S::Str(id.clone()), recorded)?;
        self.chain = Some(Chain {
            hand: Vec::new(),
            broke: false,
            nested: 0,
            apart: true,
        });
        self.sends = Some(Vec::new());
        self.started.clear();
        self.awaits = Awaits::Either;
        let ended = match self.call(&S::Val(policy.handler.clone()), vec![trigger], 0) {
            Ok(made) => self.perform(made),
            Err(no) => Err(no),
        };
        match ended {
            Ok(_) => {}
            Err(No::Stop) => return Ok(()),
            // A reaction that fails is run again, which is not followed.
            Err(_) => return Err(gave_up()),
        }
        for (saga, key, input) in std::mem::take(&mut self.started) {
            let own = matches!(&self.cause, Some((_, id, _)) if same_text(&key, id));
            if !own && !self.strict.is_empty() {
                return Err(gave_up());
            }
            // A run starts once under a key: started again, nothing more is done.
            if self.choose(2) == 1 {
                continue;
            }
            let defined = model
                .sagas
                .iter()
                .find(|one| one.name == saga)
                .ok_or_else(gave_up)?;
            if matches!(defined.handler, Value::Undef) {
                return Err(gave_up());
            }
            let mut fields = self.fields(&input).unwrap_or_default();
            fields.push((names.met("key"), key));
            let given = S::Obj(Arc::new(SObj { class: None, fields }));
            // The saga goes on beside the policy that started it: what the policy sent is not
            // known to have landed by the time the saga sends anything.
            self.landed.clear();
            self.first = own;
            match self.saga(&defined.handler, given) {
                Ok(_) => {}
                Err(No::Stop) => return Ok(()),
                Err(_) => return Err(gave_up()),
            }
            // A saga that starts another is not followed further.
            if !self.started.is_empty() {
                return Err(gave_up());
            }
        }
        self.sends = None;
        let chain = self.chain.take().ok_or_else(gave_up)?;
        self.tallied(chain, rules, queries)
    }

    /// A way that stopped where something else was tried on the instance a step began on.
    fn stopped(&mut self, queries: &mut Vec<Query>) -> P<()> {
        let broke = self.chain.take().is_some_and(|chain| chain.broke);
        if broke {
            self.ask(CHAINED, Truth::Known(false), queries);
        }
        Ok(())
    }

    /// What lets a saga's one run answer for an instance: an instance that reacts is never
    /// again as it began, so one that is as it began has had no run.
    fn once(
        &mut self,
        aggregate: &Aggregate,
        command: &crate::model::Command,
        existed: bool,
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let input = command.input.as_ref().ok_or_else(gave_up)?;
        let start = S::Val(aggregate.initial.clone());
        let before = if existed {
            match self.allowed(aggregate)? {
                Some(state) => state,
                None => return Ok(()),
            }
        } else {
            start.clone()
        };
        let given = self.outside(input, "command")?;
        let sent = self.construct(command.class, Some(given))?;
        if aggregate.decide.get(command.tag).is_none() {
            return Ok(());
        }
        let Ok((after, events)) = self.lands(aggregate, &before, &sent)? else {
            return Ok(());
        };
        let moved = match self.same(&before, &start)? {
            Truth::Known(began) => !began,
            Truth::Term(began) => !self.branch(began),
        };
        if moved || self.reacts(aggregate.name, &events) {
            let held = match self.same(&after, &start)? {
                Truth::Known(began) => Truth::Known(!began),
                Truth::Term(began) => Truth::Term(format!("(not {began})")),
            };
            self.ask(CHAINED, held, queries);
        }
        Ok(())
    }
}

/// The rules of the model that only compare what is added up, and that a caller's command
/// keeps together with what reacts to it, though no one command does: each by its place
/// among the model's rules. `skip` is what is proved already.
///
/// A step is a caller's command, the policy that reacts to it and the saga that policy
/// starts. Its commands land some time apart. One sent back to the instance the step began
/// on finds it as the step left it, because every command anything else could send that
/// instance is shown to record nothing in that state. One sent anywhere else finds any
/// state. So what each command adds to each sum in a real run is what it adds in some step
/// taken at once, and what all the commands have added once nothing is left to react is
/// what the steps add, one after another. Nothing is taken of the parts a rule adds up
/// that the step does not reach, since between two steps taken so they are not what a run
/// was ever in.
fn kept_across(
    model: &Model,
    provable: &[bool],
    assumed: &[usize],
    solver: &str,
    skip: &[usize],
) -> Vec<usize> {
    let program = &model.program;
    if model.policies.is_empty()
        || !model.decisions.is_empty()
        || !model.rewrites.is_empty()
        || !model.unread_rewrites.is_empty()
        || !model.compactions.is_empty()
        || model.aggregates.iter().any(|aggregate| !aggregate.closed)
    {
        return Vec::new();
    }
    let empty = {
        let mut fields: Vec<(Sym, Value)> = model
            .aggregates
            .iter()
            .map(|one| (one.name, Value::Arr(Arc::new(Vec::new()))))
            .collect();
        fields.extend(
            model
                .views
                .iter()
                .map(|one| (one.name, Value::Arr(Arc::new(Vec::new())))),
        );
        fields.extend(
            model
                .projections
                .iter()
                .map(|one| (one.name, Value::Arr(Arc::new(Vec::new())))),
        );
        fields.sort_by_key(|(name, _)| *name);
        Value::Obj(Arc::new(Obj { class: None, fields }))
    };
    let given = Given {
        provable: provable.to_vec(),
        assumed: assumed.to_vec(),
        related: Vec::new(),
        focus: 0,
        solver: solver.to_string(),
        ..Given::default()
    };
    let mut sagas: Vec<Sym> = Vec::new();
    // An aggregate whose instances something else can change between a command and what
    // reacts to it: its reactions are not one step with the command.
    let mut open: Vec<Sym> = Vec::new();
    let mut steps: Vec<(&Aggregate, &crate::model::Command, bool, bool)>;
    loop {
        steps = Vec::new();
        for aggregate in &model.aggregates {
            for command in &aggregate.commands {
                // What a reaction that is no one step with its command sends, or anything
                // that is no reaction, is a step by itself wherever it is written.
                let sent = program
                    .module
                    .consts
                    .iter()
                    .any(|(_, value)| mentions(value, command.class))
                    || program.module.layers.iter().any(|(name, layer)| {
                        mentions(layer, command.class) && open.iter().any(|of| owned(model, *name, *of))
                    });
                if command.caller || sent {
                    let alone = open.contains(&aggregate.name);
                    steps.push((aggregate, command, true, alone));
                    steps.push((aggregate, command, false, alone));
                }
            }
        }
        let mut opened = false;
        for aggregate in &model.aggregates {
            if open.contains(&aggregate.name) {
                continue;
            }
            let mut queries = Vec::new();
            for (of, command, existed, _) in steps.iter().filter(|(of, ..)| of.name == aggregate.name) {
                let ran = ways(model, &given, &mut queries, |run, queries| {
                    run.stepped_chain(of, command, *existed, false, &[], &mut sagas, queries)
                });
                if ran.is_err() {
                    note(&format!(
                        "{} and what reacts to it are not run as one step",
                        program.names.text(command.class)
                    ));
                    return Vec::new();
                }
            }
            match answers(solver, &queries) {
                Some(answered) if answered.iter().all(|no| *no) => {}
                Some(_) => {
                    open.push(aggregate.name);
                    opened = true;
                }
                None => return Vec::new(),
            }
        }
        if !opened {
            break;
        }
    }
    // Each rule alone first: one the steps are not run for, or that is more than a
    // comparison of what is added up, is left out.
    let mut rules: Vec<usize> = (0..model.rules.len())
        .filter(|at| !skip.contains(at))
        .filter(|at| matches!(program.call(&model.rules[*at].1, vec![empty.clone()], 0, &mut None), Ok(held) if held.truthy()))
        .collect();
    rules.retain(|at| {
        let mut queries = Vec::new();
        let ran = steps.iter().all(|(aggregate, command, existed, alone)| {
            ways(model, &given, &mut queries, |run, queries| {
                run.stepped_chain(aggregate, command, *existed, *alone, &[*at], &mut sagas, queries)
            })
            .is_ok()
        });
        if !ran {
            note(&format!(
                "{}: a command and what reacts to it are not run as one step",
                model.rules[*at].0
            ));
            return false;
        }
        let kept = answers(solver, &queries).is_some_and(|answered| answered.iter().all(|no| *no));
        if !kept {
            note(&format!(
                "{}: not kept by a command and what reacts to it",
                model.rules[*at].0
            ));
        }
        kept
    });
    if rules.is_empty() {
        return rules;
    }
    // A saga runs once for a key. Its run answers for an instance only where one policy
    // starts it, and an instance that has reacted is never again as it began.
    let mut owed = Vec::new();
    for saga in &sagas {
        let starts = program
            .module
            .layers
            .iter()
            .filter(|(_, layer)| mentions(layer, *saga))
            .count();
        if starts != 1
            || program
                .module
                .consts
                .iter()
                .any(|(_, value)| mentions(value, *saga))
        {
            note("a saga is started from more than one place");
            return Vec::new();
        }
    }
    if !sagas.is_empty() {
        for policy in &model.policies {
            let Some(aggregate) = model.aggregates.iter().find(|one| one.name == policy.from) else {
                return Vec::new();
            };
            for command in &aggregate.commands {
                for existed in [true, false] {
                    let ran = ways(model, &given, &mut owed, |run, queries| {
                        run.once(aggregate, command, existed, queries)
                    });
                    if ran.is_err() {
                        return Vec::new();
                    }
                }
            }
        }
    }
    loop {
        let mut queries = Vec::new();
        for (aggregate, command, existed, alone) in &steps {
            let ran = ways(model, &given, &mut queries, |run, queries| {
                run.stepped_chain(aggregate, command, *existed, *alone, &rules, &mut sagas, queries)
            });
            if ran.is_err() {
                return Vec::new();
            }
        }
        queries.append(&mut owed);
        let Some(answered) = answers(solver, &queries) else {
            return Vec::new();
        };
        let kept = |at: usize| {
            queries
                .iter()
                .zip(&answered)
                .all(|(query, no)| query.check != at || *no)
        };
        if !kept(CHAINED) {
            note("something else can change an instance between a command and what reacts to it");
            return Vec::new();
        }
        let before = rules.len();
        rules.retain(|at| kept(whole_of(*at)));
        if rules.len() == before || rules.is_empty() {
            return rules;
        }
    }
}

/// The rules of the model that hold because of what a reaction had already done, each by its
/// place among the model's. `skip` is what is proved already.
///
/// A saga draws from a store and then records that a job is done. That a job is done only
/// where a store was opened is kept by no step alone: the step that records it is one no
/// caller can send, and only the saga knows that the draw was accepted. So what a rule says
/// of the model as a whole, `m.Store.some((store) => store.state._tag !== "New")`, is taken by
/// itself as a fact, and three things are shown of it. Once it holds every step keeps it.
/// Wherever a reaction sends the command, an earlier command of the same reaction had landed
/// and left it holding. And with it holding before that command, and nothing more taken of
/// any other step, every step keeps the rule.
///
/// Time passes between two commands of a reaction, and anything can land there: that is why
/// the fact has to be one that every step keeps. What a policy sends beside the saga it
/// starts, and what is scheduled for later, has not landed for all the saga knows, and
/// nothing is taken of it.
fn kept_earned(
    model: &Model,
    provable: &[bool],
    assumed: &[usize],
    solver: &str,
    skip: &[usize],
) -> Vec<usize> {
    let program = &model.program;
    if model.policies.is_empty()
        || !model.decisions.is_empty()
        || !model.rewrites.is_empty()
        || !model.unread_rewrites.is_empty()
        || !model.compactions.is_empty()
        || model.aggregates.iter().any(|aggregate| !aggregate.closed)
    {
        return Vec::new();
    }
    let layers = &program.module.layers;
    let loose = |class: Sym| {
        program
            .module
            .consts
            .iter()
            .any(|(_, value)| mentions(value, class))
    };
    let policy = |name: Sym| model.policies.iter().any(|one| one.name == name);
    // The commands only a reaction sends: a policy, or a saga only policies start.
    let reacted = |command: &crate::model::Command| {
        !command.caller
            && !loose(command.class)
            && layers
                .iter()
                .filter(|(_, layer)| mentions(layer, command.class))
                .all(|(name, _)| {
                    policy(*name)
                        || model.sagas.iter().any(|saga| saga.name == *name)
                            && model
                                .sagas
                                .iter()
                                .filter(|saga| saga.name == *name)
                                .all(|saga| saga.starts.is_empty())
                            && !loose(*name)
                            && layers
                                .iter()
                                .filter(|(other, layer)| **other != *name && mentions(layer, *name))
                                .all(|(other, _)| policy(*other))
                })
    };
    let commands: Vec<(&Aggregate, &crate::model::Command)> = model
        .aggregates
        .iter()
        .flat_map(|aggregate| aggregate.commands.iter().map(move |command| (aggregate, command)))
        .collect();
    let late: Vec<Sym> = commands
        .iter()
        .filter(|(_, command)| reacted(command))
        .map(|(_, command)| command.class)
        .collect();
    if late.is_empty() {
        return Vec::new();
    }
    let empty = {
        let none = || Value::Arr(Arc::new(Vec::new()));
        let mut fields: Vec<(Sym, Value)> = model
            .aggregates
            .iter()
            .map(|one| (one.name, none()))
            .chain(model.views.iter().map(|one| (one.name, none())))
            .chain(model.projections.iter().map(|one| (one.name, none())))
            .collect();
        fields.sort_by_key(|(name, _)| *name);
        Value::Obj(Arc::new(Obj { class: None, fields }))
    };
    let mut proved = Vec::new();
    for (at, (name, rule)) in model.rules.iter().enumerate() {
        if skip.contains(&at) {
            continue;
        }
        let facts = said_of_all(program, rule);
        if facts.is_empty()
            || !matches!(program.call(rule, vec![empty.clone()], 0, &mut None), Ok(held) if held.truthy())
        {
            continue;
        }
        let first = model.rules.len();
        let given = |granted: Vec<usize>| Given {
            provable: provable.to_vec(),
            assumed: assumed.to_vec(),
            solver: solver.to_string(),
            facts: facts.clone(),
            granted,
            ..Given::default()
        };
        // Whether every question is answered as a proof has it, of one that ran.
        let no = |ran: P<()>, queries: &[Query]| {
            ran.is_ok() && answers(solver, queries).is_some_and(|answered| answered.iter().all(|no| *no))
        };
        // Once it holds, every step keeps it.
        let lasting: Vec<usize> = (first..first + facts.len())
            .filter(|fact| {
                let mut queries = Vec::new();
                let ran = commands.iter().try_for_each(|(aggregate, command)| {
                    [true, false].into_iter().try_for_each(|existed| {
                        ways(model, &given(Vec::new()), &mut queries, |run, queries| {
                            run.stepped(aggregate, command, existed, &[*fact], queries)?;
                            run.grounded(&[*fact], queries)
                        })
                    })
                });
                no(ran, &queries)
            })
            .collect();
        if lasting.is_empty() {
            note(&format!("{name}: nothing it says of the model lasts"));
            continue;
        }
        // Which of them had come to hold wherever each command is sent.
        let earned = |class: Sym| -> Vec<usize> {
            lasting
                .iter()
                .copied()
                .filter(|fact| {
                    let mut queries = Vec::new();
                    let ran = model.policies.iter().try_for_each(|policy| {
                        let aggregate = model
                            .aggregates
                            .iter()
                            .find(|one| one.name == policy.from)
                            .ok_or_else(gave_up)?;
                        if matches!(policy.handler, Value::Undef) {
                            return Err(gave_up());
                        }
                        policy.on.iter().try_for_each(|on| {
                            let (_, _, event) = aggregate
                                .events
                                .iter()
                                .find(|(of, ..)| of == on)
                                .ok_or_else(gave_up)?;
                            ways(model, &given(Vec::new()), &mut queries, |run, queries| {
                                run.earning = Some((class, *fact));
                                let ran =
                                    run.stepped_unit(aggregate, policy, *on, event, &[], &mut Vec::new());
                                queries.append(&mut run.earned);
                                ran
                            })
                        })
                    });
                    no(ran, &queries)
                })
                .collect()
        };
        let mut queries = Vec::new();
        let ran = commands.iter().try_for_each(|(aggregate, command)| {
            let granted = if late.contains(&command.class) {
                earned(command.class)
            } else {
                Vec::new()
            };
            [true, false].into_iter().try_for_each(|existed| {
                ways(model, &given(granted.clone()), &mut queries, |run, queries| {
                    run.stepped(aggregate, command, existed, &[at], queries)?;
                    run.grounded(&[at], queries)
                })
            })
        });
        if no(ran, &queries) {
            proved.push(at);
        } else {
            note(&format!("{name}: not kept with what its reactions had done"));
        }
    }
    proved
}

/// What a rule of the model says of it as a whole: each `m.Store.some(…)` in it that asks of
/// nothing but the model, as a function of the model by itself.
fn said_of_all(program: &Program, rule: &Value) -> Vec<Value> {
    struct Find {
        model: Sym,
        some: Sym,
        bound: Vec<Sym>,
        found: Vec<Expr>,
    }
    impl Find {
        fn expr(&mut self, expr: &Expr) {
            match expr {
                Expr::Call(callee, args, _) => {
                    if let (Expr::Member(list, method), [Expr::Function(asked)]) =
                        (&**callee, args.as_slice())
                        && *method == self.some
                        && matches!(&**list, Expr::Member(of, _) if matches!(&**of, Expr::Var(name, _) if *name == self.model))
                        && !free(asked).iter().any(|name| self.bound.contains(name))
                    {
                        self.found.push(expr.clone());
                    }
                    self.expr(callee);
                    args.iter().for_each(|arg| self.expr(arg));
                }
                Expr::Member(inner, _) | Expr::Not(inner) => self.expr(inner),
                Expr::And(left, right) | Expr::Or(left, right) | Expr::Binary(_, left, right) => {
                    self.expr(left);
                    self.expr(right);
                }
                Expr::Cond(test, then, otherwise) => {
                    self.expr(test);
                    self.expr(then);
                    self.expr(otherwise);
                }
                Expr::Function(function) => {
                    let depth = self.bound.len();
                    for param in &function.params {
                        match param {
                            Pattern::Name(name) => self.bound.push(*name),
                            // Names taken apart are not followed.
                            _ => return self.bound.truncate(depth),
                        }
                    }
                    // One that takes the model's name for its own says nothing of the model.
                    if !self.bound.contains(&self.model)
                        && let Body::Expr(body) = &function.body
                    {
                        self.expr(body);
                    }
                    self.bound.truncate(depth);
                }
                _ => {}
            }
        }
    }
    let Value::Fn(closure) = rule else {
        return Vec::new();
    };
    let ([Pattern::Name(name)], Body::Expr(body)) =
        (closure.function.params.as_slice(), &closure.function.body)
    else {
        return Vec::new();
    };
    let Some(some) = program.names.find("some") else {
        return Vec::new();
    };
    let mut find = Find {
        model: *name,
        some,
        bound: Vec::new(),
        found: Vec::new(),
    };
    find.expr(body);
    find.found
        .into_iter()
        .map(|said| {
            Value::Fn(Arc::new(Closure {
                function: Arc::new(Function {
                    params: closure.function.params.clone(),
                    rest: None,
                    body: Body::Expr(said),
                    generator: false,
                    written: 0,
                }),
                env: closure.env.clone(),
            }))
        })
        .collect()
}

/// The fields a state has where it is of a kind, by the kind's tag: none where it has no kinds.
type OfKind<'a> = (Option<Arc<str>>, &'a indexmap::IndexMap<String, Type>);

/// What stays so of an instance from the moment it recorded an event of this class, whatever
/// is sent it: what a reaction to the event can take of the instance when it gets to it.
///
/// Each thing tried is that it is no longer of some kind, or that a field of its state is one
/// of the event. Kept are the ones that are so of every state the event leaves it in, and
/// that every command leaves so where all of them were. An instance that can record the
/// event again, with something else in it, keeps nothing of the first. The commands of
/// `without` are ones known not to be sent it for as long as this is taken to be so.
fn stays_since(
    model: &Model,
    aggregate: &Aggregate,
    class: Sym,
    event: &Type,
    given: &Given,
    without: &[Sym],
) -> Vec<Since> {
    let names = &model.program.names;
    let (Some(state), Type::Struct { fields: recorded, .. }) = (&aggregate.state, event) else {
        return Vec::new();
    };
    let kinds: Vec<OfKind> = match state {
        Type::Struct { fields, .. } => vec![(None, fields)],
        Type::Union { of } => {
            let all: Option<Vec<_>> = of
                .iter()
                .map(|kind| match kind {
                    Type::Struct { fields, .. } => match fields.get("_tag") {
                        Some(Type::Lit {
                            value: serde_json::Value::String(tag),
                        }) => Some((Some(Arc::from(tag.as_str())), fields)),
                        _ => None,
                    },
                    _ => None,
                })
                .collect();
            let Some(all) = all else { return Vec::new() };
            all
        }
        _ => return Vec::new(),
    };
    // Only what is a text, a truth or a number is compared: each to one of its own sort.
    let sort = |ty: &Type| match ty {
        Type::String { .. } => Some(0),
        Type::Bool => Some(1),
        Type::Num { .. } => Some(2),
        _ => None,
    };
    let mut kept: Vec<Since> = Vec::new();
    for (kind, fields) in &kinds {
        if let Some(kind) = kind {
            kept.push(Since::Left(kind.clone()));
        }
        for (field, ty) in fields.iter().filter(|(field, _)| *field != "_tag") {
            for (from, given) in recorded.iter().filter(|(from, _)| *from != "_tag") {
                if sort(ty).is_some() && sort(ty) == sort(given) {
                    kept.push(Since::Holds(kind.clone(), names.met(field), names.met(from)));
                }
            }
        }
    }
    let of = |event: &S| match event {
        S::Obj(obj) => obj.class,
        S::Val(Value::Obj(obj)) => obj.class,
        _ => None,
    };
    loop {
        if kept.is_empty() {
            return kept;
        }
        let mut queries = Vec::new();
        let mut ran = Ok(());
        for command in &aggregate.commands {
            let Some(input) = &command.input else {
                return Vec::new();
            };
            if aggregate.decide.get(command.tag).is_none() {
                continue;
            }
            // Where the event is recorded: of the event, and what it leaves.
            for existed in [true, false] {
                ran = ran.and(ways(model, given, &mut queries, |run, queries| {
                    let before = if existed {
                        match run.allowed(aggregate)? {
                            Some(state) => state,
                            None => return Ok(()),
                        }
                    } else {
                        S::Val(aggregate.initial.clone())
                    };
                    let sent = run.outside(input, "command")?;
                    let sent = run.construct(command.class, Some(sent))?;
                    let Ok((after, events)) = run.lands(aggregate, &before, &sent)? else {
                        return Ok(());
                    };
                    for event in events.iter().filter(|event| of(event) == Some(class)) {
                        for (at, one) in kept.iter().enumerate() {
                            let held = run.since(one, &after, event)?;
                            run.ask(at, held, queries);
                        }
                    }
                    Ok(())
                }));
            }
            // Nor is one that nothing sends: no caller, no Layer and nothing outside one.
            let module = &model.program.module;
            let sent = command.caller
                || module
                    .consts
                    .iter()
                    .any(|(_, value)| mentions(value, command.class))
                || module
                    .layers
                    .iter()
                    .any(|(_, layer)| mentions(layer, command.class));
            if !sent || without.contains(&command.class) {
                continue;
            }
            // Any time later: of an event it recorded once, and whatever it is sent next.
            ran = ran.and(ways(model, given, &mut queries, |run, queries| {
                let Some(before) = run.allowed(aggregate)? else {
                    return Ok(());
                };
                let recorded = run.any(event, "event", true)?;
                let recorded = run.construct(class, Some(recorded))?;
                if !run.take_since(&kept, &before, &recorded)? {
                    return Ok(());
                }
                let sent = run.outside(input, "command")?;
                let sent = run.construct(command.class, Some(sent))?;
                let Ok((after, _)) = run.lands(aggregate, &before, &sent)? else {
                    return Ok(());
                };
                for (at, one) in kept.iter().enumerate() {
                    let held = run.since(one, &after, &recorded)?;
                    run.ask(at, held, queries);
                }
                Ok(())
            }));
        }
        let (Ok(()), Some(answered)) = (ran, answers(&given.solver, &queries)) else {
            return Vec::new();
        };
        let before = kept.len();
        let mut at = 0;
        kept.retain(|_| {
            at += 1;
            queries
                .iter()
                .zip(&answered)
                .all(|(query, no)| query.check != at - 1 || *no)
        });
        if kept.len() == before {
            return kept;
        }
    }
}

/// The commands of an aggregate that an instance is sent by its own saga alone: the one a
/// policy starts, under the instance's id, about an event the instance recorded.
///
/// Such a command is written in one saga and nowhere else, no caller can send it, and one
/// policy alone starts the saga. Every way through the policy and the saga is followed, to see
/// that the saga is started under the id of the instance the event came from, and that each
/// of these commands goes to that instance. A saga runs once under a key, so until the one
/// started for an instance sends it one of these, nothing has.
fn sent_by_its_own(
    model: &Model,
    aggregate: &Aggregate,
    policy: &crate::model::Reaction,
    given: &Given,
) -> Vec<Sym> {
    let module = &model.program.module;
    let loose = |name: Sym| module.consts.iter().any(|(_, value)| mentions(value, name));
    let written = |name: Sym| -> Vec<Sym> {
        module
            .layers
            .iter()
            .filter(|(of, layer)| **of != name && mentions(layer, name))
            .map(|(of, _)| *of)
            .collect()
    };
    let own: Vec<Sym> = aggregate
        .commands
        .iter()
        .filter(|command| !command.caller && !loose(command.class))
        .filter(|command| match written(command.class).as_slice() {
            [saga] => {
                !loose(*saga)
                    && written(*saga) == [policy.name]
                    && model
                        .sagas
                        .iter()
                        .any(|one| one.name == *saga && one.starts.is_empty())
            }
            _ => false,
        })
        .map(|command| command.class)
        .collect();
    if own.is_empty() || matches!(policy.handler, Value::Undef) {
        return Vec::new();
    }
    let followed = policy.on.iter().all(|class| {
        let Some((_, _, event)) = aggregate.events.iter().find(|(of, ..)| of == class) else {
            return false;
        };
        ways(model, given, &mut Vec::new(), |run, queries| {
            run.strict = own.clone();
            run.stepped_unit(aggregate, policy, *class, event, &[], queries)
        })
        .is_ok()
    });
    if followed { own } else { Vec::new() }
}

/// The rules of the model that only compare what is added up, and that everything one
/// reaction sends keeps together, though no one command does: each by its place among the
/// model's rules. `skip` is what is proved already.
///
/// What a rule adds up is added to by each command wherever it lands, so what a model has
/// added up once nothing is left to react is what each thing that happened added, in any
/// order. The things that happen are taken one at a time: a command anything but a
/// reaction can send, a decision, a rewrite, and all that one policy sends about one event
/// together with the saga it starts. Each command of a reaction lands on an instance in any
/// state its proved rules allow, since anything can land before it, and a saga is followed
/// through what undoes its steps and what it runs at its end. A saga that waits may wait
/// for ever, so what it has sent by then has to keep the rule too. Nothing is taken of the
/// parts a rule adds up that a step does not reach.
fn kept_tally(
    model: &Model,
    provable: &[bool],
    assumed: &[usize],
    solver: &str,
    skip: &[usize],
) -> Vec<usize> {
    let program = &model.program;
    if model.policies.is_empty()
        || !model.unread_rewrites.is_empty()
        || model.compactions.iter().any(|(_, rollup)| rollup.is_none())
        || model.aggregates.iter().any(|aggregate| !aggregate.closed)
    {
        return Vec::new();
    }
    let mut touched: Vec<Vec<Sym>> = Vec::with_capacity(model.rewrites.len());
    for rewrite in &model.rewrites {
        let Some(aggregate) = model.aggregates.iter().find(|one| one.name == rewrite.of) else {
            return Vec::new();
        };
        if rewrite.delete {
            touched.push(Vec::new());
            continue;
        }
        match changed(model, aggregate, rewrite, solver) {
            Ok(fields) => touched.push(fields),
            Err(_) => return Vec::new(),
        }
    }
    let empty = {
        let mut fields: Vec<(Sym, Value)> = model
            .aggregates
            .iter()
            .map(|one| (one.name, Value::Arr(Arc::new(Vec::new()))))
            .collect();
        fields.extend(
            model
                .views
                .iter()
                .map(|one| (one.name, Value::Arr(Arc::new(Vec::new())))),
        );
        fields.extend(
            model
                .projections
                .iter()
                .map(|one| (one.name, Value::Arr(Arc::new(Vec::new())))),
        );
        fields.sort_by_key(|(name, _)| *name);
        Value::Obj(Arc::new(Obj { class: None, fields }))
    };
    let given = Given {
        provable: provable.to_vec(),
        assumed: assumed.to_vec(),
        related: Vec::new(),
        focus: 0,
        solver: solver.to_string(),
        ..Given::default()
    };
    // What a reaction can take of the instance it is a reaction to. Something else than a
    // command that writes one, a decision or an operator, is not followed for it.
    let mut given = given;
    if model.decisions.is_empty() && model.rewrites.is_empty() && model.compactions.is_empty() {
        for policy in &model.policies {
            let Some(aggregate) = model.aggregates.iter().find(|one| one.name == policy.from) else {
                continue;
            };
            for class in &policy.on {
                let Some((_, _, event)) = aggregate.events.iter().find(|(of, ..)| of == class) else {
                    continue;
                };
                if given
                    .since
                    .iter()
                    .any(|(of, on, _)| *of == aggregate.name && on == class)
                {
                    continue;
                }
                let stays = stays_since(model, aggregate, *class, event, &given, &[]);
                given.since.push((aggregate.name, *class, stays));
                let own = sent_by_its_own(model, aggregate, policy, &given);
                if !own.is_empty() {
                    let until = stays_since(model, aggregate, *class, event, &given, &own);
                    given.until.push((aggregate.name, *class, own, until));
                }
            }
        }
    }
    let given = given;
    // The policies run as one step with what they send: each that reacts to an aggregate,
    // and is run on names for values whatever the event.
    let mut units: Vec<(&crate::model::Reaction, &Aggregate)> = Vec::new();
    for policy in &model.policies {
        let Some(aggregate) = model.aggregates.iter().find(|one| one.name == policy.from) else {
            continue;
        };
        if matches!(policy.handler, Value::Undef) {
            continue;
        }
        let ran = policy.on.iter().all(|class| {
            let Some((_, _, event)) = aggregate.events.iter().find(|(of, ..)| of == class) else {
                return false;
            };
            let mut queries = Vec::new();
            ways(model, &given, &mut queries, |run, queries| {
                run.stepped_unit(aggregate, policy, *class, event, &[], queries)
            })
            .is_ok()
        });
        if ran {
            units.push((policy, aggregate));
        } else {
            note(&format!(
                "{} is not run as one step: each command it sends is a step of its own",
                program.names.text(policy.name)
            ));
        }
    }
    // A saga only such policies start is run with them. Any other Layer could send each
    // command it names at any time, and so could whatever is no Layer at all.
    let unit = |name: Sym| {
        let of = |policy: &crate::model::Reaction| policy.name == name;
        // One with several sources is one step for each, or is not run as one.
        units.iter().filter(|(policy, _)| of(policy)).count()
            == model.policies.iter().filter(|one| of(one)).count()
            && units.iter().any(|(policy, _)| of(policy))
    };
    let with_unit = |saga: &crate::model::Saga| {
        saga.starts.is_empty()
            && !program
                .module
                .consts
                .iter()
                .any(|(_, value)| mentions(value, saga.name))
            && program
                .module
                .layers
                .iter()
                .filter(|(other, layer)| {
                    **other != saga.name
                        && mentions(layer, saga.name)
                        && (model.policies.iter().any(|policy| policy.name == **other)
                            || model.sagas.iter().any(|one| one.name == **other))
                })
                .all(|(other, _)| unit(*other))
    };
    let lone = |command: &crate::model::Command| {
        command.caller
            || program
                .module
                .consts
                .iter()
                .any(|(_, value)| mentions(value, command.class))
            || program.module.layers.iter().any(|(name, layer)| {
                // A Layer of something the model does not have is never run.
                let runs = model.policies.iter().any(|policy| policy.name == *name)
                    || model.sagas.iter().any(|saga| saga.name == *name);
                runs && mentions(layer, command.class)
                    && !unit(*name)
                    && !model
                        .sagas
                        .iter()
                        .any(|saga| saga.name == *name && with_unit(saga))
            })
    };
    let mut steps: Vec<(&Aggregate, &crate::model::Command, bool)> = Vec::new();
    for aggregate in &model.aggregates {
        for command in aggregate.commands.iter().filter(|command| lone(command)) {
            steps.push((aggregate, command, true));
            steps.push((aggregate, command, false));
        }
    }
    let mut sagas: Vec<Sym> = Vec::new();
    // Every step, with these rules taken as holding before it: none where one is not run.
    let mut all = |rules: &[usize]| -> Option<Vec<Query>> {
        let mut queries = Vec::new();
        for (aggregate, command, existed) in &steps {
            ways(model, &given, &mut queries, |run, queries| {
                run.stepped_chain(aggregate, command, *existed, true, rules, &mut sagas, queries)
            })
            .ok()?;
        }
        for (policy, aggregate) in &units {
            for class in &policy.on {
                let (_, _, event) = aggregate.events.iter().find(|(of, ..)| of == class)?;
                ways(model, &given, &mut queries, |run, queries| {
                    run.stepped_unit(aggregate, policy, *class, event, rules, queries)
                })
                .ok()?;
            }
        }
        for (by, rewrite) in model.rewrites.iter().enumerate() {
            let aggregate = model.aggregates.iter().find(|one| one.name == rewrite.of)?;
            ways(model, &given, &mut queries, |run, queries| {
                run.loose = true;
                run.stepped_over(
                    aggregate,
                    Some((by, rewrite.delete, &touched[by])),
                    None,
                    rules,
                    queries,
                )
            })
            .ok()?;
        }
        for (of, rollup) in &model.compactions {
            let (Some(aggregate), Some(rollup)) =
                (model.aggregates.iter().find(|one| one.name == *of), rollup)
            else {
                continue;
            };
            ways(model, &given, &mut queries, |run, queries| {
                run.loose = true;
                run.stepped_over(aggregate, None, Some(rollup), rules, queries)
            })
            .ok()?;
        }
        for decision in &model.decisions {
            for existed in 0..1u32 << decision.reads.len() {
                ways(model, &given, &mut queries, |run, queries| {
                    run.loose = true;
                    run.stepped_by(decision, existed, rules, queries)
                })
                .ok()?;
            }
        }
        Some(queries)
    };
    // Each rule alone first: one a step is not run for, or that is more than a comparison
    // of what is added up, is left out.
    let mut rules: Vec<usize> = (0..model.rules.len())
        .filter(|at| !skip.contains(at))
        .filter(|at| matches!(program.call(&model.rules[*at].1, vec![empty.clone()], 0, &mut None), Ok(held) if held.truthy()))
        .collect();
    rules.retain(|at| {
        let Some(queries) = all(&[*at]) else {
            note(&format!("{}: a step is not run for it", model.rules[*at].0));
            return false;
        };
        let Some(answered) = answers(solver, &queries) else {
            return false;
        };
        for (query, no) in queries.iter().zip(&answered) {
            if !*no {
                note(&format!(
                    "{}: not kept by everything one reaction sends:\n{}",
                    model.rules[*at].0, query.text
                ));
                return false;
            }
        }
        true
    });
    loop {
        if rules.is_empty() {
            return rules;
        }
        let Some(queries) = all(&rules) else {
            return Vec::new();
        };
        let Some(answered) = answers(solver, &queries) else {
            return Vec::new();
        };
        let kept = |at: usize| {
            queries
                .iter()
                .zip(&answered)
                .all(|(query, no)| query.check != at || *no)
        };
        let before = rules.len();
        rules.retain(|at| kept(whole_of(*at)));
        if rules.len() == before {
            return rules;
        }
    }
}

/// The rules of one state that hold wherever nothing is left to react, though a command can
/// leave an instance without them: each by its place among the model's checks.
///
/// Such a rule holds once a policy has had its say. It is shown in two parts. Every command
/// that takes an instance from where the rule holds to where it does not records an event
/// the policy reacts to, so a reaction is waiting for as long as the rule is broken. And on
/// every way through the policy's handler, whatever was taken and whatever was refused, the
/// last command it sends that instance leaves the rule holding, of any state the instance is
/// in by then: anything can land before it. A rule broken has a reaction waiting, and where
/// none waits, the rule holds.
fn settled(model: &Model, provable: &[bool], assumed: &[usize], solver: &str, skip: &[bool]) -> Vec<usize> {
    let program = &model.program;
    let given = Given {
        provable: provable.to_vec(),
        assumed: assumed.to_vec(),
        related: Vec::new(),
        focus: 0,
        solver: solver.to_string(),
        ..Given::default()
    };
    let mut proved = Vec::new();
    for (at, check) in model.checks.iter().enumerate() {
        if skip[at] || check.lifted.is_none() || check.transition || check.helper {
            continue;
        }
        let Some(aggregate) = model.aggregates.iter().find(|one| one.name == check.of) else {
            continue;
        };
        // Something else that changes its instances is not a command, and is not followed here.
        let other = model
            .decisions
            .iter()
            .any(|one| one.reads.iter().any(|(_, of)| *of == check.of))
            || model.rewrites.iter().any(|one| one.of == check.of)
            || model.unread_rewrites.contains(&check.of)
            || model.compactions.iter().any(|(of, _)| *of == check.of);
        if other {
            continue;
        }
        for policy in &model.policies {
            // One with several sources has its say of more than this aggregate.
            if policy.from != check.of || policy.split || matches!(policy.handler, Value::Undef) {
                continue;
            }
            let mut queries = Vec::new();
            let mut ran = true;
            // The last command the policy sends the instance leaves the rule holding. A policy
            // that starts a saga for the instance is followed into the saga.
            let mut sagas: Vec<Sym> = Vec::new();
            for class in &policy.on {
                let Some((_, _, event)) = aggregate.events.iter().find(|(of, ..)| of == class) else {
                    ran = false;
                    continue;
                };
                for refused in [false, true] {
                    ran &= ways(model, &given, &mut queries, |run, queries| {
                        let (last, saga) = run.reacted(aggregate, policy, *class, event)?;
                        if let Some(saga) = saga
                            && !sagas.contains(&saga)
                        {
                            sagas.push(saga);
                        }
                        let Some(command) = last else {
                            // It ends without a word to the instance: the rule is left as it was.
                            if !refused {
                                run.ask(0, Truth::Known(false), queries);
                            }
                            return Ok(());
                        };
                        // Whatever state the instance is in when it lands: taken, the state after
                        // keeps the rule, and refused or changing nothing, the state it found does.
                        if refused {
                            return run.refused(aggregate, &command, &check.rule, queries);
                        }
                        let tag = match run.member(&command, program.tag)? {
                            S::Val(Value::Str(tag)) => program.names.find(&tag).ok_or_else(gave_up)?,
                            _ => return Err(gave_up()),
                        };
                        if !aggregate.decide.fields.iter().any(|(name, _)| *name == tag) {
                            return Err(gave_up());
                        }
                        if let Some((_, after, _)) = run.landing(aggregate, &command, true)? {
                            let held = run.held(&check.rule, vec![after])?;
                            let held = run.truth(&held);
                            run.ask(0, held, queries);
                        }
                        Ok(())
                    })
                    .is_ok();
                }
            }
            // A saga runs once for each key. It answers for an instance only where nothing else
            // starts it, and the instance comes to break the rule once: as it is made.
            let once = !sagas.is_empty();
            if sagas.iter().any(|saga| {
                program
                    .module
                    .layers
                    .iter()
                    .any(|(of, layer)| *of != policy.name && mentions(layer, *saga))
                    || program
                        .module
                        .consts
                        .iter()
                        .any(|(_, value)| mentions(value, *saga))
            }) {
                note(&format!(
                    "{}: something else can start the saga {} starts",
                    check.name,
                    program.names.text(policy.name)
                ));
                continue;
            }
            // A command that leaves the rule broken records something the policy reacts to.
            for command in &aggregate.commands {
                for existed in [true, false] {
                    ran &= ways(model, &given, &mut queries, |run, queries| {
                        let Some(input) = &command.input else {
                            return Err(gave_up());
                        };
                        let sent = run.outside(input, "command")?;
                        let sent = run.construct(command.class, Some(sent))?;
                        let Some((before, after, events)) = run.landing(aggregate, &sent, existed)? else {
                            return Ok(());
                        };
                        let start = S::Val(aggregate.initial.clone());
                        // A saga runs once for a key. An instance it has run for is told from one
                        // it has not by its state: once it reacts, it never again is as it began.
                        let mut moved = false;
                        if once {
                            match run.same(&before, &start)? {
                                Truth::Known(began) => moved = !began,
                                Truth::Term(began) => moved = !run.branch(began),
                            }
                        }
                        // It is a command that finds the rule holding that has to answer for it.
                        if existed {
                            let held = run.held(&check.rule, vec![before])?;
                            match run.truth(&held) {
                                Truth::Known(true) => {}
                                Truth::Known(false) => return Ok(()),
                                Truth::Term(term) => run.path.push(term),
                            }
                        }
                        let reacted = events.iter().any(|event| {
                            let class = match event {
                                S::Obj(obj) => obj.class,
                                S::Val(Value::Obj(obj)) => obj.class,
                                _ => None,
                            };
                            class.is_some_and(|class| policy.on.contains(&class))
                        });
                        if once && (reacted || moved) {
                            let began = match run.same(&after, &start)? {
                                Truth::Known(began) => Truth::Known(!began),
                                Truth::Term(began) => Truth::Term(format!("(not {began})")),
                            };
                            run.ask(0, began, queries);
                        }
                        // Answered for by a saga, an instance it has run for cannot come to break
                        // the rule again.
                        if !reacted || moved {
                            let held = run.held(&check.rule, vec![after])?;
                            let held = run.truth(&held);
                            run.ask(0, held, queries);
                        }
                        Ok(())
                    })
                    .is_ok();
                }
            }
            if !ran {
                note(&format!(
                    "{}: {} is not run on names for values",
                    check.name,
                    program.names.text(policy.name)
                ));
                continue;
            }
            let answered = answers(solver, &queries);
            if let Some(answered) = &answered {
                for (query, no) in queries.iter().zip(answered) {
                    if !*no {
                        note(&format!(
                            "{} is not settled by {}:\n{}",
                            check.name,
                            program.names.text(policy.name),
                            query.text
                        ));
                    }
                }
            }
            if answered.is_some_and(|answered| answered.iter().all(|no| *no)) {
                proved.push(at);
                break;
            }
        }
    }
    proved
}

/// What is asked where the last word of a reaction to an instance lands.
#[derive(Clone)]
enum Ends {
    /// It is taken: the kind of state it leaves, and the question whether the rule holds there.
    Taken(Arc<str>, Option<usize>),
    /// It records nothing: the kind of state it found, and whether the rule holds of that.
    Found(Arc<str>, Option<usize>),
    /// Nothing is sent to the instance: the question whether this way can be at all.
    Bare(usize),
}

/// What a policy does about what one way through a command recorded.
enum Wakes {
    /// Nothing the instance hears of.
    Plain,
    /// It sends the instance a last word, with no saga.
    Direct(Ends),
    /// It starts the instance's saga, which runs to its end, or waits under a name.
    Start(Result<Ends, Arc<str>>),
    /// It gives the instance's saga what it waits for under a name.
    Signal(Arc<str>, Arc<str>),
}

/// One way through one command, as the kinds of state it goes between.
struct Edge {
    pre: Arc<str>,
    post: Arc<str>,
    /// Whether this way can be at all: answered no where it can.
    feasible: usize,
    /// Whether the rule holds after, and the same where it held before.
    keep: Option<usize>,
    keep_given: Option<usize>,
    wakes: Wakes,
}

fn same_text(left: &S, right: &S) -> bool {
    match (left, right) {
        (S::Str(left), S::Str(right)) => left == right,
        (S::Val(Value::Str(left)), S::Val(Value::Str(right))) => left == right,
        _ => false,
    }
}

impl Run<'_> {
    /// The kind of a state: its tag.
    fn kind(&self, state: &S) -> P<Arc<str>> {
        match self.member(state, self.program.tag)? {
            S::Val(Value::Str(tag)) => Ok(tag),
            _ => Err(gave_up()),
        }
    }

    /// Ask something, and say where among the questions it is: nowhere, where it holds
    /// whatever the solver says. Asked only where no relation is in hand, so always asked.
    fn asks(&self, held: Truth, queries: &mut Vec<Query>) -> Option<usize> {
        if matches!(held, Truth::Known(true)) {
            return None;
        }
        let at = queries.len();
        self.ask(at, held, queries);
        // What this way already takes to hold is not asked: the next question is another's.
        (queries.len() > at).then_some(at)
    }

    /// Where the last command sent or scheduled to an instance lands: taken on some state it
    /// may be in by then, or finding one it records nothing in. Each is a way of its own.
    fn ends(
        &mut self,
        aggregate: &Aggregate,
        id: &S,
        sends: &[(Sym, S)],
        rule: &Value,
        queries: &mut Vec<Query>,
    ) -> P<Ends> {
        let mut last = None;
        for (to, command) in sends.iter().rev() {
            if *to != aggregate.name {
                continue;
            }
            let key = self.call(&S::Val(aggregate.key_of.clone()), vec![command.clone()], 0)?;
            if same_text(&key, id) {
                last = Some(command.clone());
                break;
            }
        }
        let Some(command) = last else {
            let at = queries.len();
            self.ask(at, Truth::Known(false), queries);
            return Ok(Ends::Bare(at));
        };
        let sends = self.sends.take();
        let ended = (|| {
            if self.choose(2) == 0 {
                let Some((_, after, _)) = self.landing(aggregate, &command, true)? else {
                    return Err(No::Stop);
                };
                let held = self.held(rule, vec![after.clone()])?;
                let held = self.truth(&held);
                Ok(Ends::Taken(self.kind(&after)?, self.asks(held, queries)))
            } else {
                let Some(found) = self.allowed(aggregate)? else {
                    return Err(No::Stop);
                };
                if self.lands(aggregate, &found, &command)?.is_ok() {
                    return Err(No::Stop);
                }
                let held = self.held(rule, vec![found.clone()])?;
                let held = self.truth(&held);
                Ok(Ends::Found(self.kind(&found)?, self.asks(held, queries)))
            }
        })();
        self.sends = sends;
        ended
    }

    /// What a policy does about one event of an instance, on one way through its handler.
    #[allow(clippy::too_many_arguments)]
    fn wakes(
        &mut self,
        aggregate: &Aggregate,
        policy: &crate::model::Reaction,
        id: &S,
        event: S,
        rule: &Value,
        eventual: bool,
        sagas: &mut Vec<Sym>,
        queries: &mut Vec<Query>,
    ) -> P<Wakes> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let trigger = self.trigger(policy, &id.clone(), event)?;
        self.sends = Some(Vec::new());
        self.started.clear();
        self.signals.clear();
        self.scheduled.clear();
        let made = self.call(&S::Val(policy.handler.clone()), vec![trigger], 0)?;
        // A reaction that fails is run again, which is not followed.
        if self.perform(made).is_err() {
            return Err(gave_up());
        }
        let started = std::mem::take(&mut self.started);
        let signals = std::mem::take(&mut self.signals);
        let scheduled = std::mem::take(&mut self.scheduled);
        let mut sends = self.sends.take().unwrap_or_default();
        match (started.as_slice(), signals.as_slice()) {
            ([(saga, key, input)], []) if sends.is_empty() && scheduled.is_empty() => {
                if !same_text(key, id) {
                    return Err(gave_up());
                }
                let defined = model
                    .sagas
                    .iter()
                    .find(|one| one.name == *saga)
                    .ok_or_else(gave_up)?;
                if matches!(defined.handler, Value::Undef) {
                    return Err(gave_up());
                }
                if !sagas.contains(saga) {
                    sagas.push(*saga);
                }
                let mut fields = self.fields(input).unwrap_or_default();
                fields.push((names.met("key"), key.clone()));
                let given = S::Obj(Arc::new(SObj { class: None, fields }));
                self.sends = Some(Vec::new());
                self.awaits = Awaits::Stops;
                let ended = self.saga(&defined.handler, given);
                self.awaits = Awaits::Never;
                let sends = self.sends.take().unwrap_or_default();
                let ended = match ended {
                    Ok(ended) => ended,
                    Err(_) => return Err(gave_up()),
                };
                // What a saga starts, signals or schedules itself is not followed.
                if !self.started.is_empty() || !self.signals.is_empty() || !self.scheduled.is_empty() {
                    return Err(gave_up());
                }
                if !ended {
                    return Ok(Wakes::Start(Err(self.waited.clone().ok_or_else(gave_up)?)));
                }
                Ok(Wakes::Start(Ok(self.ends(aggregate, id, &sends, rule, queries)?)))
            }
            ([], [(saga, key, name, value)]) if sends.is_empty() && scheduled.is_empty() => {
                if !same_text(key, id) {
                    return Err(gave_up());
                }
                if !sagas.contains(saga) {
                    sagas.push(*saga);
                }
                match value {
                    S::Val(Value::Str(value)) => Ok(Wakes::Signal(name.clone(), value.clone())),
                    _ => Err(gave_up()),
                }
            }
            ([], []) => {
                // What is scheduled lands in the end: it is a last word only for a rule that
                // is asked where nothing is scheduled.
                if eventual {
                    sends.extend(scheduled);
                }
                Ok(match self.ends(aggregate, id, &sends, rule, queries)? {
                    Ends::Bare(_) => Wakes::Plain,
                    ends => Wakes::Direct(ends),
                })
            }
            _ => Err(gave_up()),
        }
    }

    /// One way through one command and what the policy does about it, as the kinds of state
    /// it goes between.
    #[allow(clippy::too_many_arguments)]
    fn edged(
        &mut self,
        aggregate: &Aggregate,
        policy: &crate::model::Reaction,
        command: &crate::model::Command,
        existed: bool,
        rule: &Value,
        eventual: bool,
        sagas: &mut Vec<Sym>,
        edges: &mut Vec<Edge>,
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let input = command.input.as_ref().ok_or_else(gave_up)?;
        let sent = self.outside(input, "command")?;
        let sent = self.construct(command.class, Some(sent))?;
        let Some((before, after, events)) = self.landing(aggregate, &sent, existed)? else {
            return Ok(());
        };
        let pre = self.kind(&before)?;
        let post = self.kind(&after)?;
        let id = self.call(&S::Val(aggregate.key_of.clone()), vec![sent], 0)?;
        let held = self.held(rule, vec![after])?;
        let held = self.truth(&held);
        let keep = self.asks(held.clone(), queries);
        // The same, of an instance the rule held of before.
        let keep_given = if existed {
            let was = self.held(rule, vec![before])?;
            match self.truth(&was) {
                Truth::Known(true) => keep,
                Truth::Known(false) => None,
                Truth::Term(term) => {
                    self.path.push(term);
                    let asked = self.asks(held, queries);
                    self.path.pop();
                    asked
                }
            }
        } else {
            keep
        };
        let mut reacting = events.into_iter().filter(|event| {
            let class = match event {
                S::Obj(obj) => obj.class,
                S::Val(Value::Obj(obj)) => obj.class,
                _ => None,
            };
            class.is_some_and(|class| policy.on.contains(&class))
        });
        let wakes = match (reacting.next(), reacting.next()) {
            (None, _) => Wakes::Plain,
            (Some(event), None) => {
                self.wakes(aggregate, policy, &id, event, rule, eventual, sagas, queries)?
            }
            // Two reactions to one command land in no order that is known.
            _ => return Err(gave_up()),
        };
        let feasible = queries.len();
        self.ask(feasible, Truth::Known(false), queries);
        edges.push(Edge {
            pre,
            post,
            feasible,
            keep,
            keep_given,
            wakes,
        });
        Ok(())
    }

    /// A saga going on from where it waited under a name, given a value: where its last word
    /// to the instance lands. Nothing where this is no way it waits on.
    #[allow(clippy::too_many_arguments)]
    fn resumed(
        &mut self,
        aggregate: &Aggregate,
        policy: &crate::model::Reaction,
        class: Sym,
        event: &Type,
        name: &Arc<str>,
        value: &Arc<str>,
        rule: &Value,
        ends: &mut Vec<(Ends, usize)>,
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let id = self.name("source.id");
        self.declared.push(format!("(declare-const {id} String)"));
        let id = S::Str(id);
        let recorded = self.any(event, "event", true)?;
        let recorded = self.construct(class, Some(recorded))?;
        let trigger = self.trigger(policy, &id.clone(), recorded)?;
        self.sends = Some(Vec::new());
        self.started.clear();
        let made = self.call(&S::Val(policy.handler.clone()), vec![trigger], 0)?;
        if self.perform(made).is_err() {
            return Err(gave_up());
        }
        let started = std::mem::take(&mut self.started);
        let [(saga, key, input)] = started.as_slice() else {
            return Ok(());
        };
        if !same_text(key, &id) {
            return Err(gave_up());
        }
        let defined = model
            .sagas
            .iter()
            .find(|one| one.name == *saga)
            .ok_or_else(gave_up)?;
        let mut fields = self.fields(input).unwrap_or_default();
        fields.push((names.met("key"), key.clone()));
        let given = S::Obj(Arc::new(SObj { class: None, fields }));
        self.sends = Some(Vec::new());
        self.awaits = Awaits::Given(name.clone(), S::Val(Value::Str(value.clone())));
        let ended = self.saga(&defined.handler, given);
        self.awaits = Awaits::Never;
        let sends = self.sends.take().unwrap_or_default();
        // Given what it waits for, it runs to its end: one that waits again is not followed.
        if !matches!(ended, Ok(true)) {
            return Err(gave_up());
        }
        if !self.started.is_empty() || !self.signals.is_empty() || !self.scheduled.is_empty() {
            return Err(gave_up());
        }
        // A way that never waited is not one a signal wakes.
        if self.given_waits.is_empty() {
            return Ok(());
        }
        let ended = self.ends(aggregate, &id, &sends, rule, queries)?;
        let feasible = queries.len();
        self.ask(feasible, Truth::Known(false), queries);
        ends.push((ended, feasible));
        Ok(())
    }
}

/// The rules of one state that hold wherever nothing is left to react, of an aggregate
/// whose states are of several kinds, where a saga that waits answers for the instance:
/// each by its place among the model's checks. `skip` is what is proved already.
///
/// A rule is taken one kind of state at a time: that no instance is left in that kind
/// without the rule. For each kind some policy has to answer. The commands are followed
/// as steps between kinds of state, and an instance is in one of three places. Before its
/// saga is started, a command that leaves the rule broken has to start it. While the saga
/// waits, or will, such a command has to give the saga what it waits for, and a state the
/// saga can wait in has to keep the rule. Once the saga goes on to its end, the last
/// command it sends the instance has to leave the rule holding on whatever state it finds,
/// and no command breaks the rule again: a signal that comes then wakes nothing. Where a
/// way through the saga sends the instance nothing, no state the instance can be in by
/// then may be of the kind. A policy with no saga answers by the last command it sends,
/// and for a rule that holds in the end, by one it schedules.
fn settled_by_kind(
    model: &Model,
    provable: &[bool],
    assumed: &[usize],
    solver: &str,
    skip: &[bool],
) -> Vec<usize> {
    let program = &model.program;
    let given = Given {
        provable: provable.to_vec(),
        assumed: assumed.to_vec(),
        related: Vec::new(),
        focus: 0,
        solver: solver.to_string(),
        ..Given::default()
    };
    let mut proved = Vec::new();
    for (at, check) in model.checks.iter().enumerate() {
        if skip[at] || check.lifted.is_none() || check.transition || check.helper {
            continue;
        }
        let Some(aggregate) = model.aggregates.iter().find(|one| one.name == check.of) else {
            continue;
        };
        // Something else that changes its instances is not a command, and is not followed here.
        let other = model
            .decisions
            .iter()
            .any(|one| one.reads.iter().any(|(_, of)| *of == check.of))
            || model.rewrites.iter().any(|one| one.of == check.of)
            || model.unread_rewrites.contains(&check.of)
            || model.compactions.iter().any(|(of, _)| *of == check.of);
        if other {
            continue;
        }
        // The kinds of state, by tag.
        let Some(Type::Union { of }) = &aggregate.state else {
            continue;
        };
        let kinds: Option<Vec<Arc<str>>> = of
            .iter()
            .map(|kind| match kind {
                Type::Struct { fields, .. } => match fields.get("_tag") {
                    Some(Type::Lit {
                        value: serde_json::Value::String(tag),
                    }) => Some(Arc::from(tag.as_str())),
                    _ => None,
                },
                _ => None,
            })
            .collect();
        let Some(kinds) = kinds else { continue };
        let Ok(start) = (match &aggregate.initial {
            Value::Obj(obj) => match obj.get(program.tag) {
                Some(Value::Str(tag)) => Ok(tag.clone()),
                _ => Err(()),
            },
            _ => Err(()),
        }) else {
            continue;
        };
        // The kinds the rule holds of whatever the state: nothing has to answer for those.
        let mut whole: Vec<Arc<str>> = Vec::new();
        {
            let mut queries = Vec::new();
            let mut asked: Vec<(Arc<str>, Option<usize>)> = Vec::new();
            let ran = ways(model, &given, &mut queries, |run, queries| {
                let Some(state) = run.allowed(aggregate)? else {
                    return Ok(());
                };
                let kind = run.kind(&state)?;
                let held = run.held(&check.rule, vec![state])?;
                let held = run.truth(&held);
                asked.push((kind, run.asks(held, queries)));
                Ok(())
            });
            let Some(answered) = answers(solver, &queries) else {
                continue;
            };
            if ran.is_err() {
                continue;
            }
            for kind in &kinds {
                if asked
                    .iter()
                    .filter(|(of, _)| of == kind)
                    .all(|(_, at)| at.is_none_or(|at| answered[at]))
                {
                    whole.push(kind.clone());
                }
            }
        }
        let mut left: Vec<Arc<str>> = kinds
            .iter()
            .filter(|kind| !whole.contains(kind))
            .cloned()
            .collect();
        for policy in &model.policies {
            if left.is_empty() {
                break;
            }
            // One with several sources has its say of more than this aggregate.
            if policy.from != check.of || policy.split || matches!(policy.handler, Value::Undef) {
                continue;
            }
            let mut queries: Vec<Query> = Vec::new();
            let mut edges: Vec<Edge> = Vec::new();
            let mut sagas: Vec<Sym> = Vec::new();
            let mut ran = true;
            // Only what something can send is a step: a caller, a Layer of the model, or
            // what is no Layer at all.
            let sent = |command: &crate::model::Command| {
                command.caller
                    || program
                        .module
                        .consts
                        .iter()
                        .any(|(_, value)| mentions(value, command.class))
                    || program.module.layers.iter().any(|(name, layer)| {
                        mentions(layer, command.class)
                            && (model.policies.iter().any(|one| one.name == *name)
                                || model.sagas.iter().any(|one| one.name == *name))
                    })
            };
            for command in aggregate.commands.iter().filter(|command| sent(command)) {
                for existed in [true, false] {
                    ran &= ways(model, &given, &mut queries, |run, queries| {
                        match run.edged(
                            aggregate,
                            policy,
                            command,
                            existed,
                            &check.rule,
                            check.eventual,
                            &mut sagas,
                            &mut edges,
                            queries,
                        ) {
                            Err(No::Stop) => Ok(()),
                            other => other,
                        }
                    })
                    .is_ok();
                }
            }
            if !ran {
                note(&format!(
                    "{}: {} is not followed between kinds of state",
                    check.name,
                    program.names.text(policy.name)
                ));
                continue;
            }
            // A saga answers for an instance only where nothing else starts or signals it.
            if sagas.len() > 1
                || sagas.iter().any(|saga| {
                    program
                        .module
                        .layers
                        .iter()
                        .any(|(of, layer)| *of != policy.name && *of != *saga && mentions(layer, *saga))
                        || program
                            .module
                            .consts
                            .iter()
                            .any(|(_, value)| mentions(value, *saga))
                        || model
                            .sagas
                            .iter()
                            .any(|one| one.name == *saga && !one.starts.is_empty())
                })
            {
                note(&format!(
                    "{}: something else can start the saga {} starts",
                    check.name,
                    program.names.text(policy.name)
                ));
                continue;
            }
            // Each value the saga is given, with where it goes on to from its wait.
            let mut given_values: Vec<(Arc<str>, Arc<str>)> = Vec::new();
            for edge in &edges {
                if let Wakes::Signal(name, value) = &edge.wakes
                    && !given_values
                        .iter()
                        .any(|(of, known)| of == name && known == value)
                {
                    given_values.push((name.clone(), value.clone()));
                }
            }
            let mut resumed: Vec<Vec<(Ends, usize)>> = Vec::new();
            for (name, value) in &given_values {
                let mut ends = Vec::new();
                for class in &policy.on {
                    let Some((_, _, event)) = aggregate.events.iter().find(|(of, ..)| of == class) else {
                        ran = false;
                        continue;
                    };
                    ran &= ways(model, &given, &mut queries, |run, queries| {
                        match run.resumed(
                            aggregate,
                            policy,
                            *class,
                            event,
                            name,
                            value,
                            &check.rule,
                            &mut ends,
                            queries,
                        ) {
                            Err(No::Stop) => Ok(()),
                            other => other,
                        }
                    })
                    .is_ok();
                }
                resumed.push(ends);
            }
            if !ran {
                note(&format!(
                    "{}: the saga {} starts is not followed on from its wait",
                    check.name,
                    program.names.text(policy.name)
                ));
                continue;
            }
            let Some(answered) = answers(solver, &queries) else {
                continue;
            };
            let holds = |asked: Option<usize>| asked.is_none_or(|at| answered[at]);
            // Only a way that can be at all is a step between kinds.
            let edges: Vec<&Edge> = edges.iter().filter(|edge| !answered[edge.feasible]).collect();
            let closure = |from: Vec<Arc<str>>, takes: &dyn Fn(&Edge) -> bool| {
                let mut reached = from;
                loop {
                    let more: Vec<Arc<str>> = edges
                        .iter()
                        .filter(|edge| {
                            reached.contains(&edge.pre) && takes(edge) && !reached.contains(&edge.post)
                        })
                        .map(|edge| edge.post.clone())
                        .collect();
                    if more.is_empty() {
                        return reached;
                    }
                    for kind in more {
                        if !reached.contains(&kind) {
                            reached.push(kind);
                        }
                    }
                }
            };
            // Before the saga is started: from where an instance begins, by what starts nothing.
            let before = closure(vec![start.clone()], &|edge| {
                !matches!(edge.wakes, Wakes::Start(_))
            });
            // The one thing the saga waits for.
            let mut waited: Vec<Arc<str>> = Vec::new();
            for edge in &edges {
                if let (true, Wakes::Start(Err(name))) = (before.contains(&edge.pre), &edge.wakes)
                    && !waited.contains(name)
                {
                    waited.push(name.clone());
                }
            }
            if waited.len() > 1 {
                continue;
            }
            let wakes = |edge: &Edge| matches!(&edge.wakes, Wakes::Signal(name, _) if waited.contains(name));
            // While the saga waits, or will: from where a start that waits leaves the instance,
            // by what gives the saga nothing.
            let waiting = closure(
                edges
                    .iter()
                    .filter(|edge| before.contains(&edge.pre) && matches!(edge.wakes, Wakes::Start(Err(_))))
                    .map(|edge| edge.post.clone())
                    .collect(),
                &|edge| !wakes(edge),
            );
            // Each thing that sets the saga going to its end, with every kind of state the
            // instance can be in from then on, and where the saga's last word lands.
            let mut going: Vec<(Vec<Arc<str>>, Vec<&Ends>)> = Vec::new();
            for edge in &edges {
                match &edge.wakes {
                    Wakes::Start(Ok(ends)) if before.contains(&edge.pre) => {
                        going.push((closure(vec![edge.post.clone()], &|_| true), vec![ends]));
                    }
                    Wakes::Signal(name, value) if waiting.contains(&edge.pre) && waited.contains(name) => {
                        let Some(place) = given_values
                            .iter()
                            .position(|(of, known)| of == name && known == value)
                        else {
                            continue;
                        };
                        going.push((
                            closure(vec![edge.post.clone()], &|_| true),
                            resumed[place]
                                .iter()
                                .filter(|(_, feasible)| !answered[*feasible])
                                .map(|(ends, _)| ends)
                                .collect(),
                        ));
                    }
                    _ => {}
                }
            }
            let gone: Vec<Arc<str>> = going
                .iter()
                .flat_map(|(kinds, _)| kinds.iter().cloned())
                .collect();
            left.retain(|bad| {
                // The rule, said of this kind alone, after a way through a command.
                let keeps = |edge: &Edge| {
                    edge.post != *bad
                        || holds(if edge.pre == *bad {
                            edge.keep_given
                        } else {
                            edge.keep
                        })
                };
                let lands = |ends: &Ends, within: Option<&Vec<Arc<str>>>| match ends {
                    Ends::Taken(kind, asked) => kind != bad || holds(*asked),
                    Ends::Found(kind, asked) => {
                        within.is_some_and(|within| !within.contains(kind)) || kind != bad || holds(*asked)
                    }
                    // Nothing is sent: the instance must not be able to be of this kind.
                    Ends::Bare(feasible) => {
                        answered[*feasible] || within.is_some_and(|within| !within.contains(bad))
                    }
                };
                let fixed = |edge: &Edge| matches!(&edge.wakes, Wakes::Direct(ends) if lands(ends, None));
                let settled = edges.iter().all(|edge| {
                    let kept = keeps(edge) || fixed(edge);
                    (!before.contains(&edge.pre) || kept || matches!(edge.wakes, Wakes::Start(_)))
                        && (!before.contains(&edge.pre)
                            || !matches!(edge.wakes, Wakes::Start(Err(_)))
                            || keeps(edge))
                        && (!waiting.contains(&edge.pre) || kept || wakes(edge))
                        && (!gone.contains(&edge.pre) || kept)
                }) && going
                    .iter()
                    .all(|(within, ends)| ends.iter().all(|ends| lands(ends, Some(within))));
                if !settled {
                    note(&format!(
                        "{}: {} does not answer for an instance left {}",
                        check.name,
                        program.names.text(policy.name),
                        bad
                    ));
                }
                !settled
            });
        }
        if left.is_empty() {
            proved.push(at);
        }
    }
    proved
}

/// Whether code names something: by the name it was declared with.
pub(crate) fn mentions(expr: &Expr, name: Sym) -> bool {
    fn block(statements: &[Stmt], name: Sym) -> bool {
        statements.iter().any(|statement| match statement {
            Stmt::Let(_, expr) | Stmt::Expr(expr) => mentions(expr, name),
            Stmt::Return(expr) => expr.as_ref().is_some_and(|expr| mentions(expr, name)),
            Stmt::If(test, then, otherwise) => {
                mentions(test, name) || block(then, name) || block(otherwise, name)
            }
            Stmt::Switch(on, cases) => {
                mentions(on, name)
                    || cases.iter().any(|(test, body)| {
                        test.as_ref().is_some_and(|test| mentions(test, name)) || block(body, name)
                    })
            }
            Stmt::Each(_, list, body) => mentions(list, name) || block(body, name),
            Stmt::Break | Stmt::Continue => false,
            Stmt::Assign(_, expr) => mentions(expr, name),
            Stmt::Loop(test, body, step, _) => mentions(test, name) || block(body, name) || block(step, name),
        })
    }
    match expr {
        Expr::Lit(_) | Expr::Unread(..) => false,
        Expr::Var(named, _) => *named == name,
        Expr::New(class, args, _) => *class == name || args.iter().any(|arg| mentions(arg, name)),
        Expr::Member(object, _) => mentions(object, name),
        Expr::Index(object, index) => mentions(object, name) || mentions(index, name),
        Expr::Call(callee, args, _) => mentions(callee, name) || args.iter().any(|arg| mentions(arg, name)),
        Expr::Function(function) => match &function.body {
            Body::Expr(expr) => mentions(expr, name),
            Body::Block(statements) => block(statements, name),
        },
        Expr::Array(items) => items.iter().any(|item| match item {
            Item::One(expr) | Item::Spread(expr) => mentions(expr, name),
        }),
        Expr::Object(fields) => fields.iter().any(|field| match field {
            Field::One(_, expr) | Field::Spread(expr) => mentions(expr, name),
            Field::Computed(key, expr) => mentions(key, name) || mentions(expr, name),
        }),
        Expr::Cond(test, then, otherwise) => {
            mentions(test, name) || mentions(then, name) || mentions(otherwise, name)
        }
        Expr::Binary(_, left, right)
        | Expr::And(left, right)
        | Expr::Or(left, right)
        | Expr::Coalesce(left, right) => mentions(left, name) || mentions(right, name),
        Expr::Not(inner) | Expr::Neg(inner) | Expr::Yield(inner) | Expr::Spread(inner) => {
            mentions(inner, name)
        }
        Expr::Template(_, values) => values.iter().any(|value| mentions(value, name)),
    }
}

impl Run<'_> {
    /// One way through what reacts to an event of an instance: the policy's handler, and the
    /// saga it starts for the instance where it starts one. It gives the last command sent
    /// to the instance, and the saga that was followed.
    fn reacted(
        &mut self,
        aggregate: &Aggregate,
        policy: &crate::model::Reaction,
        class: Sym,
        event: &Type,
    ) -> P<(Option<S>, Option<Sym>)> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let id = self.name("source.id");
        self.declared.push(format!("(declare-const {id} String)"));
        let recorded = self.any(event, "event", true)?;
        let recorded = self.construct(class, Some(recorded))?;
        let trigger = self.trigger(policy, &S::Str(id.clone()), recorded)?;
        self.sends = Some(Vec::new());
        self.started.clear();
        let made = self.call(&S::Val(policy.handler.clone()), vec![trigger], 0)?;
        let ended = self.perform(made);
        // However it ended, it has ended: what it sent last is what stands.
        if matches!(ended, Err(No::Unproved)) {
            note("a policy's handler is not run on names for values");
            return Err(gave_up());
        }
        // A saga it started under the instance's id goes on from where the policy left off: it
        // is waiting from the moment the policy starts it.
        let mut followed = None;
        let started = std::mem::take(&mut self.started);
        if ended.is_ok() {
            if let [(saga, key, input)] = started.as_slice() {
                if !matches!(key, S::Str(term) if *term == id) {
                    note("a saga is started under a key that is not the instance's id");
                    return Err(gave_up());
                }
                let defined = model
                    .sagas
                    .iter()
                    .find(|one| one.name == *saga)
                    .ok_or_else(gave_up)?;
                if matches!(defined.handler, Value::Undef) {
                    return Err(gave_up());
                }
                let mut fields = self.fields(input).unwrap_or_default();
                fields.push((names.met("key"), key.clone()));
                let given = S::Obj(Arc::new(SObj { class: None, fields }));
                if matches!(self.saga(&defined.handler, given), Err(No::Unproved)) {
                    note("a saga's handler is not run on names for values");
                    return Err(gave_up());
                }
                // A saga that starts another is not followed further.
                if !self.started.is_empty() {
                    return Err(gave_up());
                }
                followed = Some(*saga);
            } else if !started.is_empty() {
                return Err(gave_up());
            }
        } else if !started.is_empty() {
            return Err(gave_up());
        }
        let sends = self.sends.take().unwrap_or_default();
        for (to, command) in sends.iter().rev() {
            if *to != aggregate.name {
                continue;
            }
            let key = self.call(&S::Val(aggregate.key_of.clone()), vec![command.clone()], 0)?;
            if matches!(&key, S::Str(term) if *term == id) {
                return Ok((Some(command.clone()), followed));
            }
        }
        Ok((None, followed))
    }

    /// A command landing on any state it is refused in, or records nothing in: the state is
    /// left as it was, and a rule is asked of it.
    fn refused(&mut self, aggregate: &Aggregate, sent: &S, rule: &Value, queries: &mut Vec<Query>) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        let place = model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate.name)
            .ok_or_else(gave_up)?;
        let trusted = self.given.provable.get(place).copied().unwrap_or(false);
        let before = self.any(state_type, "state", trusted)?;
        if trusted {
            for at in self.given.assumed.clone() {
                if model.checks[at].of != aggregate.name {
                    continue;
                }
                let held = self.held(&model.checks[at].rule, vec![before.clone()])?;
                match self.truth(&held) {
                    Truth::Known(true) => {}
                    Truth::Known(false) => return Ok(()),
                    Truth::Term(term) => self.path.push(term),
                }
            }
        }
        let tag = match self.member(sent, program.tag)? {
            S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
            _ => return Err(gave_up()),
        };
        let Some(decide) = aggregate.decide.get(tag) else {
            return Err(gave_up());
        };
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = S::Obj(Arc::new(SObj {
            class: Some(program.given),
            fields: vec![(names.met("now"), moment(program, now))],
        }));
        let sends = self.sends.take();
        let decided = self.call(
            &S::Val(decide.clone()),
            vec![before.clone(), sent.clone(), clock],
            0,
        );
        let decided = match decided {
            Ok(effect @ (S::Effect(..) | S::Val(Value::Lib(_)))) => self.perform(effect),
            other => other,
        };
        self.sends = sends;
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let nothing = match decided {
            Err(No::Rejected) => true,
            Err(other) => return Err(other),
            Ok(S::Arr(events)) => events.is_empty(),
            Ok(S::Val(Value::Arr(events))) => events.is_empty(),
            Ok(S::Obj(obj)) if rejects(obj.class) => true,
            Ok(S::Val(Value::Obj(obj))) if rejects(obj.class) => true,
            Ok(_) => return Err(gave_up()),
        };
        if nothing {
            let held = self.held(rule, vec![before])?;
            let held = self.truth(&held);
            self.ask(0, held, queries);
        }
        Ok(())
    }
}

/// The place of something tried of each instance alone, among what the solver is asked.
fn alone_of(at: usize) -> usize {
    usize::MAX / 16 + at
}

/// `(<= a b)` as `(< a b)`: what a rule says with room to spare. Nothing where the term is
/// no such comparison.
fn strictly(term: &str) -> Option<String> {
    let inner = term.strip_prefix("(<= ")?.strip_suffix(')')?;
    let mut depth = 0i32;
    for (at, next) in inner.char_indices() {
        match next {
            '(' => depth += 1,
            ')' => depth -= 1,
            ' ' if depth == 0 => return Some(format!("(< {} {})", &inner[..at], &inner[at + 1..])),
            _ => {}
        }
    }
    None
}

/// Something tried of each instance of an aggregate alone: the rule itself, or the rule
/// with room to spare while the instance is of one kind.
#[derive(Clone, PartialEq)]
struct Alone {
    aggregate: usize,
    strict: Option<String>,
}

impl Run<'_> {
    /// What a rule comes to of one instance alone, as something tried of it.
    fn alone(&mut self, rule: &Value, tried: &Alone, hand: InHand) -> P<Truth> {
        if let Some(kind) = &tried.strict {
            let state = hand.2.as_ref().ok_or_else(gave_up)?;
            match self.member(state, self.program.tag)? {
                S::Val(Value::Str(tag)) if *tag == **kind => {}
                S::Val(_) => return Ok(Truth::Known(true)),
                _ => return Err(gave_up()),
            }
        }
        let world = self.world(&[hand], &[]);
        self.spell = tried.strict.is_some();
        let held = self.held(rule, vec![world]);
        self.spell = false;
        let held = held?;
        Ok(match (self.truth(&held), &tried.strict) {
            (truth, None) => truth,
            (Truth::Term(term), Some(_)) => Truth::Term(strictly(&term).ok_or_else(gave_up)?),
            // With nothing to compare there is no room to speak of.
            (Truth::Known(_), Some(_)) => return Err(gave_up()),
        })
    }

    /// One way through one command, as a rule sees the one instance alone: what is tried of
    /// it held before, and each is asked about after.
    fn stepped_alone(
        &mut self,
        aggregate: &Aggregate,
        command: &crate::model::Command,
        existed: bool,
        rule: &Value,
        tried: &[(usize, Alone)],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let (Some(state_type), Some(input)) = (&aggregate.state, &command.input) else {
            return Err(gave_up());
        };
        let place = model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate.name)
            .ok_or_else(gave_up)?;
        let trusted = self.given.provable.get(place).copied().unwrap_or(false);
        let before = if existed {
            let state = self.any(state_type, "state", trusted)?;
            if trusted {
                for at in self.given.assumed.clone() {
                    if model.checks[at].of != aggregate.name {
                        continue;
                    }
                    let held = self.held(&model.checks[at].rule, vec![state.clone()])?;
                    match self.truth(&held) {
                        Truth::Known(true) => {}
                        Truth::Known(false) => return Ok(()),
                        Truth::Term(term) => self.path.push(term),
                    }
                }
            }
            state
        } else {
            S::Val(aggregate.initial.clone())
        };
        let given = self.outside(input, "command")?;
        let sent = self.construct(command.class, Some(given))?;
        let Some(decide) = aggregate.decide.get(command.tag) else {
            return Ok(());
        };
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = |key: &str| {
            S::Obj(Arc::new(SObj {
                class: Some(program.given),
                fields: vec![(names.met(key), moment(program, now.clone()))],
            }))
        };
        let given = self.deciding(aggregate, &sent.clone(), &now);
        let decided = self.call(
            &S::Val(decide.clone()),
            vec![before.clone(), sent.clone(), given],
            0,
        )?;
        let decided = match decided {
            effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match self.perform(effect) {
                Err(No::Rejected) => return Ok(()),
                made => made?,
            },
            value => value,
        };
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let events: Vec<S> = match &decided {
            S::Arr(events) => events.to_vec(),
            S::Val(Value::Arr(events)) => events.iter().cloned().map(S::Val).collect(),
            S::Obj(obj) if rejects(obj.class) => return Ok(()),
            S::Val(Value::Obj(obj)) if rejects(obj.class) => return Ok(()),
            _ => return Err(gave_up()),
        };
        if events.is_empty() {
            return Ok(());
        }
        let mut after = before.clone();
        for event in &events {
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            if let Some(evolve) = aggregate.evolve.get(tag) {
                after = self
                    .call(
                        &S::Val(evolve.clone()),
                        vec![after, event.clone(), clock("at")],
                        0,
                    )
                    .map(|after| kept(aggregate.state.as_ref(), after, program))?;
            }
        }
        let id = self.call(&S::Val(aggregate.key_of.clone()), vec![sent], 0)?;
        if existed {
            for (_, one) in tried {
                let was = (aggregate.name, id.clone(), Some(before.clone()), true, Vec::new());
                match self.alone(rule, one, was)? {
                    Truth::Known(true) => {}
                    Truth::Known(false) => return Ok(()),
                    Truth::Term(term) => self.path.push(term),
                }
            }
        }
        for (at, one) in tried {
            let is = (
                aggregate.name,
                id.clone(),
                Some(after.clone()),
                existed,
                events.clone(),
            );
            let held = self.alone(rule, one, is)?;
            self.ask(alone_of(*at), held, queries);
        }
        Ok(())
    }
}

/// The rules of the model that hold of every instance alone, and so of them all.
///
/// A rule that adds up what each instance comes to holds of any model where it holds of
/// each instance alone, given that it holds of two groups together wherever it holds of
/// each: the solver is asked that of the rule, with each group a part that is not known.
/// That it holds of one instance alone is shown as any rule is, from where the instance
/// starts and through each of its commands. It often needs room to spare while the
/// instance is of some kind, as a job that is asked has not ended yet: the rule with room
/// to spare is tried of each kind, and kept only where every command keeps it.
fn kept_each(
    model: &Model,
    provable: &[bool],
    assumed: &[usize],
    solver: &str,
    skip: &[usize],
) -> Vec<usize> {
    // Each of these changes instances in ways that are not run here.
    if !model.decisions.is_empty()
        || !model.rewrites.is_empty()
        || !model.unread_rewrites.is_empty()
        || !model.compactions.is_empty()
    {
        return Vec::new();
    }
    let given = Given {
        provable: provable.to_vec(),
        assumed: assumed.to_vec(),
        related: Vec::new(),
        focus: 0,
        solver: solver.to_string(),
        ..Given::default()
    };
    let mut proved = Vec::new();
    'rules: for (at, (_, rule)) in model.rules.iter().enumerate() {
        if skip.contains(&at) {
            continue;
        }
        // It holds of two groups together wherever it holds of each, and of none.
        let mut queries = Vec::new();
        let together = ways(model, &given, &mut queries, |run, queries| {
            for part in ["#one", "#other"] {
                let world = run.world(&[], &[part]);
                let held = run.held(rule, vec![world])?;
                match run.truth(&held) {
                    Truth::Known(true) => {}
                    Truth::Known(false) => return Ok(()),
                    Truth::Term(term) => run.path.push(term),
                }
            }
            let world = run.world(&[], &["#one", "#other"]);
            let held = run.held(rule, vec![world])?;
            let held = run.truth(&held);
            run.ask(alone_of(0), held, queries);
            let none = run.world(&[], &[]);
            let held = run.held(rule, vec![none])?;
            let held = run.truth(&held);
            run.ask(alone_of(0), held, queries);
            Ok(())
        });
        if together.is_err() {
            note(&format!("{} is not run of two groups", model.rules[at].0));
            continue;
        }
        if !answers(solver, &queries).is_some_and(|answered| answered.iter().all(|no| *no)) {
            note(&format!(
                "{} does not hold of two groups together where it holds of each",
                model.rules[at].0
            ));
            continue;
        }
        // What is tried of each instance: the rule, and the rule with room to spare of each kind.
        let mut tried: Vec<(usize, Alone)> = Vec::new();
        for (place, aggregate) in model.aggregates.iter().enumerate() {
            tried.push((
                tried.len(),
                Alone {
                    aggregate: place,
                    strict: None,
                },
            ));
            if let Some(Type::Union { of }) = &aggregate.state {
                for kind in of {
                    if let Type::Struct { fields, .. } = kind
                        && let Some(Type::Lit {
                            value: serde_json::Value::String(tag),
                        }) = fields.get("_tag")
                    {
                        tried.push((
                            tried.len(),
                            Alone {
                                aggregate: place,
                                strict: Some(tag.clone()),
                            },
                        ));
                    }
                }
            }
        }
        let run_all = |tried: &[(usize, Alone)], queries: &mut Vec<Query>| -> P<()> {
            for (place, aggregate) in model.aggregates.iter().enumerate() {
                let mine: Vec<(usize, Alone)> = tried
                    .iter()
                    .filter(|(_, one)| one.aggregate == place)
                    .cloned()
                    .collect();
                for command in &aggregate.commands {
                    for existed in [true, false] {
                        ways(model, &given, queries, |run, queries| {
                            run.stepped_alone(aggregate, command, existed, rule, &mine, queries)
                        })?;
                    }
                }
            }
            Ok(())
        };
        // One that is not run is not tried: the rule itself has to be, of every aggregate.
        tried.retain(|one| run_all(std::slice::from_ref(one), &mut Vec::new()).is_ok());
        note(&format!(
            "{}: {} things tried of each instance alone",
            model.rules[at].0,
            tried.len()
        ));
        loop {
            if (0..model.aggregates.len()).any(|place| {
                !tried
                    .iter()
                    .any(|(_, one)| one.aggregate == place && one.strict.is_none())
            }) {
                continue 'rules;
            }
            let mut queries = Vec::new();
            if run_all(&tried, &mut queries).is_err() {
                continue 'rules;
            }
            let Some(answered) = answers(solver, &queries) else {
                continue 'rules;
            };
            let kept = |at: usize| {
                queries
                    .iter()
                    .zip(&answered)
                    .all(|(query, no)| query.check != alone_of(at) || *no)
            };
            for (query, no) in queries.iter().zip(&answered) {
                if !*no {
                    note(&format!(
                        "alone, not kept: {}\n{}",
                        query.check - alone_of(0),
                        query.text
                    ));
                }
            }
            let before = tried.len();
            tried.retain(|(at, _)| kept(*at));
            if tried.len() == before {
                break;
            }
        }
        proved.push(at);
    }
    proved
}

/// The rules of the model that every command keeps, each by its place among the model's.
///
/// A rule holds of a model nothing has recorded in, and every command keeps it from any
/// model it holds of: it then holds of every model, between any two things that happen.
/// A command changes one instance. What a rule makes of every other instance, and of what
/// was recorded before, is taken as one thing that is the same before the step and after,
/// so a rule that adds up or counts is kept where what the step adds comes to the same on
/// both sides. The rules assumed are the ones that are all kept together.
/// What is said of a rule of the model where a step is not run on names for values.
fn unstepped(step: &str) -> String {
    format!("the proof stops in {step}{}", stopped())
}

fn kept_whole(model: &Model, provable: &[bool], assumed: &[usize], solver: &str) -> Vec<usize> {
    let program = &model.program;
    // What a step has to answer for is not shown until every step has: a proof that stops
    // short of that takes nothing of it.
    let mut rows = fed_rows(model, solver);
    let unshown = || {
        let sure = |one: Fitting| Fitting {
            schema: one.schema && !one.asked,
            asked: false,
            ..one
        };
        set_fitting((0..model.views.len()).map(|at| sure(fitting(at))).collect());
    };
    // Why none of the rules still tried is proved: said of each.
    let none = |rules: &[usize], said: String| {
        for at in rules {
            why(Whom::Rule(*at), Reason::Said(Code::NotFollowed, said.clone()));
        }
        unshown();
        Vec::new()
    };
    let every: Vec<usize> = (0..model.rules.len()).collect();
    // A rewrite that is not read could leave anything.
    if !model.unread_rewrites.is_empty()
        || model.compactions.iter().any(|(_, rollup)| rollup.is_none())
        || model.aggregates.iter().any(|aggregate| !aggregate.closed)
    {
        return none(
            &every,
            "a rewrite or a compaction of the model is not read, so no proof speaks for what it leaves"
                .to_string(),
        );
    }
    // What each rewrite can change of a state: one that is not followed could change anything.
    let mut touched: Vec<Vec<Sym>> = Vec::with_capacity(model.rewrites.len());
    for rewrite in &model.rewrites {
        let Some(aggregate) = model.aggregates.iter().find(|one| one.name == rewrite.of) else {
            unshown();
            return Vec::new();
        };
        let unfollowed = || {
            format!(
                "the proof does not follow the rewrite {}",
                program.names.text(rewrite.name)
            )
        };
        if rewrite.delete {
            touched.push(Vec::new());
            continue;
        }
        match changed(model, aggregate, rewrite, solver) {
            Ok(fields) => touched.push(fields),
            Err(_) => return none(&every, unfollowed()),
        }
    }
    let empty = {
        let mut fields: Vec<(Sym, Value)> = model
            .aggregates
            .iter()
            .map(|one| (one.name, Value::Arr(Arc::new(Vec::new()))))
            .collect();
        fields.extend(
            model
                .views
                .iter()
                .map(|one| (one.name, Value::Arr(Arc::new(Vec::new())))),
        );
        fields.extend(
            model
                .projections
                .iter()
                .map(|one| (one.name, Value::Arr(Arc::new(Vec::new())))),
        );
        fields.sort_by_key(|(name, _)| *name);
        Value::Obj(Arc::new(Obj { class: None, fields }))
    };
    let mut rules: Vec<usize> = (0..model.rules.len())
        .filter(|at| {
            let held = matches!(program.call(&model.rules[*at].1, vec![empty.clone()], 0, &mut None), Ok(held) if held.truthy());
            if !held {
                why(
                    Whom::Rule(*at),
                    Reason::Said(Code::StartsFalse, "it does not hold of a model nothing has recorded in".to_string()),
                );
            }
            held
        })
        .collect();
    let given = Given {
        provable: provable.to_vec(),
        assumed: assumed.to_vec(),
        related: Vec::new(),
        focus: 0,
        solver: solver.to_string(),
        ..Given::default()
    };
    // A rule that reads a view that what comes first makes a difference to is not proved of the
    // one order a step folds in.
    rules.retain(|at| {
        let read = lists_read(&model.rules[*at].1).unwrap_or_default();
        let Some(view) = model.unordered.iter().find(|view| read.contains(view)) else {
            // Nor is one that reads what such a view tells a projection.
            let told = model
                .projections
                .iter()
                .filter(|one| !one.plain && read.contains(&one.name))
                .find_map(|one| {
                    let view = model.telling.iter().find(|(view, how)| {
                        *how == Telling::Otherwise && one.from.contains(view)
                    })?;
                    Some((view.0, one.name))
                });
            let Some((view, projection)) = told else {
                return true;
            };
            why(
                Whom::Rule(*at),
                Reason::Said(
                    Code::OrderMatters,
                    format!(
                        "what {} tells {} is not shown to be the same whichever of two instances' events it is given first, and a platform keeps the order of each instance alone",
                        program.names.text(view),
                        program.names.text(projection)
                    ),
                ),
            );
            return false;
        };
        why(
            Whom::Rule(*at),
            Reason::Said(
                Code::OrderMatters,
                format!(
                    "what {} holds is not shown to be the same whichever of two instances' events it is given first, and a platform keeps the order of each instance alone",
                    program.names.text(*view)
                ),
            ),
        );
        false
    });
    // That what comes first makes no difference to a view is shown of rows of its kind.
    for (at, view) in model.views.iter().enumerate() {
        if rows[at].kind || !hears_several(model, view) {
            continue;
        }
        rules.retain(|rule| {
            let reads = lists_read(&model.rules[*rule].1).is_none_or(|read| read.contains(&view.name));
            if reads {
                let name = program.names.text(view.name);
                let said = format!("what {name} holds is not shown to be what its schema says");
                why(Whom::Rule(*rule), Reason::Said(Code::NotFollowed, said));
            }
            !reads
        });
    }
    // A rule the engine does not run is no rule to take as holding: each is tried alone
    // first, and one that stops the run is left out.
    rules.retain(|at| {
        model.aggregates.iter().all(|aggregate| {
            aggregate.commands.iter().all(|command| {
                [true, false].into_iter().all(|existed| {
                    let mut queries = Vec::new();
                    let ran = ways(model, &given, &mut queries, |run, queries| {
                        run.stepped(aggregate, command, existed, &[*at], queries)
                    })
                    .is_ok();
                    if !ran {
                        note(&format!(
                            "{}: {} is not run for it",
                            model.rules[*at].0,
                            program.names.text(command.class)
                        ));
                        why(
                            Whom::Rule(*at),
                            Reason::Said(Code::NotFollowed, unstepped(program.names.text(command.class))),
                        );
                    }
                    ran
                })
            })
        }) && model.decisions.iter().all(|decision| {
            (0..1u32 << decision.reads.len()).all(|existed| {
                let mut queries = Vec::new();
                let ran = ways(model, &given, &mut queries, |run, queries| {
                    run.stepped_by(decision, existed, &[*at], queries)
                })
                .is_ok();
                if !ran {
                    why(
                        Whom::Rule(*at),
                        Reason::Said(Code::NotFollowed, unstepped(program.names.text(decision.name))),
                    );
                }
                ran
            })
        })
    });
    // A key of a view is there before anything it is given is folded in: a step finds it as it
    // starts, or as steps left it. Each rule has to hold of one as it starts, asked by itself:
    // rules that cannot hold together leave no way through a step, and nothing asked there.
    let mut queries = Vec::new();
    rules.retain(|at| {
        ways(model, &given, &mut queries, |run, queries| {
            run.grounded(&[*at], queries)
        })
        .is_ok()
    });
    let Some(answered) = answers(solver, &queries) else {
        return none(&rules, "the solver gave no answer: is z3 installed?".to_string());
    };
    for (query, held) in queries.iter().zip(&answered) {
        if *held {
            continue;
        }
        rules.retain(|at| {
            let of = query.check == whole_of(*at);
            if of {
                why(
                    Whom::Rule(*at),
                    Reason::Open {
                        by: query.by,
                        way: query.way.clone(),
                        text: query.text.clone(),
                        schema: false,
                    },
                );
            }
            !of
        });
    }
    loop {
        if rules.is_empty() && !rows.iter().any(|one| one.asked) {
            return rules;
        }
        let mut queries = Vec::new();
        for aggregate in &model.aggregates {
            for command in &aggregate.commands {
                for existed in [true, false] {
                    let asked = queries.len();
                    let ran = ways(model, &given, &mut queries, |run, queries| {
                        run.stepped(aggregate, command, existed, &rules, queries)
                    });
                    for query in &mut queries[asked..] {
                        query.by = Some(command.class);
                    }
                    if ran.is_err() {
                        note(&format!(
                            "{} is not run for the model's rules",
                            program.names.text(command.class)
                        ));
                        return none(&rules, unstepped(program.names.text(command.class)));
                    }
                }
            }
        }
        // A rewrite and a compaction are steps too, on any instance at any time.
        for (by, rewrite) in model.rewrites.iter().enumerate() {
            let Some(aggregate) = model.aggregates.iter().find(|one| one.name == rewrite.of) else {
                continue;
            };
            let asked = queries.len();
            let ran = ways(model, &given, &mut queries, |run, queries| {
                run.stepped_over(
                    aggregate,
                    Some((by, rewrite.delete, &touched[by])),
                    None,
                    &rules,
                    queries,
                )
            });
            for query in &mut queries[asked..] {
                query.by = Some(rewrite.name);
            }
            if ran.is_err() {
                note(&format!(
                    "{} is not run for the model's rules",
                    program.names.text(rewrite.name)
                ));
                return none(&rules, unstepped(program.names.text(rewrite.name)));
            }
        }
        for (of, rollup) in &model.compactions {
            let (Some(aggregate), Some(rollup)) =
                (model.aggregates.iter().find(|one| one.name == *of), rollup)
            else {
                continue;
            };
            let ran = ways(model, &given, &mut queries, |run, queries| {
                run.stepped_over(aggregate, None, Some(rollup), &rules, queries)
            });
            if ran.is_err() {
                return none(
                    &rules,
                    format!(
                        "the proof does not follow the compaction of {}",
                        program.names.text(*of)
                    ),
                );
            }
        }
        for decision in &model.decisions {
            for existed in 0..1u32 << decision.reads.len() {
                let asked = queries.len();
                let ran = ways(model, &given, &mut queries, |run, queries| {
                    run.stepped_by(decision, existed, &rules, queries)
                });
                for query in &mut queries[asked..] {
                    query.by = Some(decision.name);
                }
                if ran.is_err() {
                    note(&format!(
                        "{} is not run for the model's rules",
                        program.names.text(decision.name)
                    ));
                    return none(&rules, unstepped(program.names.text(decision.name)));
                }
            }
        }
        let Some(answered) = answers(solver, &queries) else {
            if std::env::var_os("SYMBOLIC_PROOFS").is_some() {
                for query in &queries {
                    eprintln!(
                        "; the solver did not answer one of:\n(push)\n{}(check-sat)\n(pop)",
                        query.text
                    );
                }
            }
            return none(&rules, "the solver gave no answer: is z3 installed?".to_string());
        };
        let kept = |at: usize| {
            queries
                .iter()
                .zip(&answered)
                .all(|(query, no)| query.check != at || *no)
        };
        let before = rules.len();
        for at in &rules {
            if let Some((query, _)) = queries
                .iter()
                .zip(&answered)
                .find(|(query, no)| query.check == whole_of(*at) && !**no)
            {
                note(&format!(
                    "{}: not kept by a step:\n{}",
                    model.rules[*at].0, query.text
                ));
                why(
                    Whom::Rule(*at),
                    Reason::Open {
                        by: query.by,
                        way: query.way.clone(),
                        text: query.text.clone(),
                        schema: false,
                    },
                );
            }
        }
        rules.retain(|at| kept(whole_of(*at)));
        let mut lost = false;
        for (at, one) in rows.iter_mut().enumerate().filter(|(_, one)| one.asked) {
            if kept(fits_of(at)) {
                continue;
            }
            lost = true;
            one.schema = false;
            one.asked = false;
        }
        set_fitting(rows.clone());
        if rules.len() == before && !lost {
            return rules;
        }
    }
}

/// The places of what is asked while finding which fields of a state a rewrite changes:
/// that it leaves the state the same kind, and each field in turn.
const KIND: usize = usize::MAX / 4;
fn field_of(at: usize) -> usize {
    usize::MAX / 4 + 1 + at
}

/// The fields a state of this kind has, where its schema says: for a union, the member the
/// state's tag names.
fn shape<'a>(program: &Program, ty: &'a Type, state: &S) -> Option<&'a indexmap::IndexMap<String, Type>> {
    match ty {
        Type::Struct { fields, .. } => Some(fields),
        Type::Union { of } => {
            let tag = match state {
                S::Obj(obj) => match obj.get(program.tag) {
                    Some(S::Val(Value::Str(tag))) => tag.clone(),
                    _ => return None,
                },
                S::Val(Value::Obj(obj)) => match obj.get(program.tag) {
                    Some(Value::Str(tag)) => tag.clone(),
                    _ => return None,
                },
                _ => return None,
            };
            of.iter().find_map(|inner| match inner {
                Type::Struct { fields, .. } => match fields.get("_tag") {
                    Some(Type::Lit {
                        value: serde_json::Value::String(named),
                    }) if **named == *tag => Some(fields),
                    _ => None,
                },
                _ => None,
            })
        }
        _ => None,
    }
}

/// One step into a value a proof follows: its variant by tag, or a field.
enum Focus {
    Tag(Arc<str>),
    Key(Sym),
}

impl Run<'_> {
    /// Change the part of a value an optic leads to. A value the optic does not lead into is
    /// left as it is: one of another kind, or without the field.
    fn focus(&mut self, path: &[Step], whole: &S, change: &mut dyn FnMut(&mut Self, S) -> P<S>) -> P<S> {
        // The fields on the way in and the kinds by tag are followed: any other step of an
        // optic is only run.
        let mut flat = Vec::with_capacity(path.len());
        for step in path {
            match step {
                Step::Path(keys) => flat.extend(keys.iter().map(|key| Focus::Key(*key))),
                Step::Tag(tag) => flat.push(Focus::Tag(tag.clone())),
                _ => return Err(gave_up()),
            }
        }
        self.focused(&flat, whole, change)
    }

    fn focused(&mut self, path: &[Focus], whole: &S, change: &mut dyn FnMut(&mut Self, S) -> P<S>) -> P<S> {
        let Some((step, rest)) = path.split_first() else {
            return change(self, whole.clone());
        };
        let Some(fields) = self.fields(whole) else {
            return Ok(whole.clone());
        };
        match step {
            Focus::Tag(tag) => match self.member(whole, self.program.tag)? {
                S::Val(Value::Str(own)) if own == *tag => self.focused(rest, whole, change),
                S::Val(_) => Ok(whole.clone()),
                // Which kind it is, is the solver's to say: that is not followed.
                _ => Err(gave_up()),
            },
            Focus::Key(key) => {
                let Some((_, part)) = fields.iter().find(|(name, _)| name == key) else {
                    return Ok(whole.clone());
                };
                let class = match whole {
                    S::Obj(obj) => obj.class,
                    S::Val(Value::Obj(obj)) => obj.class,
                    _ => None,
                };
                // A write into an instance of a class throws when it runs.
                if class.is_some() {
                    return Err(gave_up());
                }
                let changed = self.focused(rest, part, change)?;
                Ok(S::Obj(Arc::new(SObj {
                    class,
                    fields: fields
                        .into_iter()
                        .map(|(name, value)| {
                            if name == *key {
                                (name, changed.clone())
                            } else {
                                (name, value)
                            }
                        })
                        .collect(),
                })))
            }
        }
    }

    /// The fields of something made, whichever way it is held.
    fn fields(&self, value: &S) -> Option<Vec<(Sym, S)>> {
        match value {
            S::Obj(obj) => Some(obj.fields.clone()),
            S::Val(Value::Obj(obj)) => Some(
                obj.fields
                    .iter()
                    .map(|(key, value)| (*key, S::Val(value.clone())))
                    .collect(),
            ),
            _ => None,
        }
    }

    /// Whether two values are the same, part by part.
    fn same(&self, left: &S, right: &S) -> P<Truth> {
        let all = |parts: Vec<Truth>| {
            let mut terms = Vec::new();
            for part in parts {
                match part {
                    Truth::Known(true) => {}
                    Truth::Known(false) => return Truth::Known(false),
                    Truth::Term(term) => terms.push(term),
                }
            }
            match terms.len() {
                0 => Truth::Known(true),
                1 => Truth::Term(terms.remove(0)),
                _ => Truth::Term(format!("(and {})", terms.join(" "))),
            }
        };
        if let (Some(a), Some(b)) = (self.fields(left), self.fields(right)) {
            let mut keys: Vec<Sym> = a.iter().chain(&b).map(|(key, _)| *key).collect();
            keys.sort();
            keys.dedup();
            let mut parts = Vec::with_capacity(keys.len());
            for key in keys {
                parts.push(self.same(&self.member(left, key)?, &self.member(right, key)?)?);
            }
            return Ok(all(parts));
        }
        let items = |value: &S| -> Option<Vec<S>> {
            match value {
                S::Arr(items) => Some(items.to_vec()),
                S::Val(Value::Arr(items)) => Some(items.iter().cloned().map(S::Val).collect()),
                _ => None,
            }
        };
        if let (Some(a), Some(b)) = (items(left), items(right)) {
            if a.len() != b.len() {
                return Ok(Truth::Known(false));
            }
            let mut parts = Vec::with_capacity(a.len());
            for (one, two) in a.iter().zip(&b) {
                parts.push(self.same(one, two)?);
            }
            return Ok(all(parts));
        }
        Ok(match (left, right) {
            (S::Val(a), S::Val(b)) => Truth::Known(a == b),
            _ => match self.equal(left, right)? {
                S::Bool(term) => Truth::Term(term),
                S::Val(value) => Truth::Known(value.truthy()),
                _ => return Err(gave_up()),
            },
        })
    }

    /// A state with these of its fields made anything: anything their schema allows where
    /// what is left is known to be held to it, and anything of their kind where it is not.
    fn replaced(&mut self, state: &S, state_type: &Type, changed: &[Sym], checked: bool) -> P<S> {
        let program = self.program;
        let known = shape(program, state_type, state).ok_or_else(gave_up)?;
        let mut fields = self.fields(state).ok_or_else(gave_up)?;
        for (key, value) in &mut fields {
            if !changed.contains(key) {
                continue;
            }
            let ty = known.get(program.names.text(*key)).ok_or_else(gave_up)?;
            *value = self.any(ty, "rewritten", checked)?;
        }
        Ok(S::Obj(Arc::new(SObj { class: None, fields })))
    }

    /// Any event of this class an instance could have recorded.
    fn recorded(&mut self, event: &(Sym, Sym, Type)) -> P<S> {
        let (class, _, ty) = event;
        let given = self.any(ty, "event", true)?;
        self.construct(*class, Some(given))
    }

    /// The time an event was recorded at: a rewrite leaves it as it was.
    fn recorded_at(&mut self) -> S {
        let now = self.name("at");
        self.declared.push(format!("(declare-const {now} Int)"));
        S::Obj(Arc::new(SObj {
            class: Some(self.program.given),
            fields: vec![(self.program.names.met("at"), moment(self.program, now))],
        }))
    }

    /// What a rewrite makes of an event: nothing where it is removed.
    fn recast(&mut self, rewrite: &crate::model::Rewrite, tag: Sym, was: &S) -> P<Option<S>> {
        let handler = match rewrite.handlers.get(tag) {
            None | Some(Value::Undef) => return Ok(Some(was.clone())),
            Some(handler) => handler,
        };
        // The envelope is not something a proof has: a handler that takes it is not run.
        if matches!(handler, Value::Fn(closure) if closure.function.params.len() > 2) {
            return Err(gave_up());
        }
        let input = match &rewrite.input {
            Some(input) => self.outside(input, "input")?,
            None => S::Val(Value::Undef),
        };
        match self.call(&S::Val(handler.clone()), vec![was.clone(), input], 0)? {
            S::Val(Value::Null) => Ok(None),
            S::Val(Value::Undef) => Err(gave_up()),
            event => Ok(Some(event)),
        }
    }

    /// The state one event leaves of another.
    fn evolved(&mut self, aggregate: &Aggregate, state: S, event: &S, clock: &S) -> P<S> {
        let program = self.program;
        let tag = match self.member(event, program.tag)? {
            S::Val(Value::Str(tag)) => program.names.find(&tag).ok_or_else(gave_up)?,
            _ => return Err(gave_up()),
        };
        match aggregate.evolve.get(tag) {
            Some(evolve) => self
                .call(
                    &S::Val(evolve.clone()),
                    vec![state, event.clone(), clock.clone()],
                    0,
                )
                .map(|after| kept(aggregate.state.as_ref(), after, program)),
            None => Ok(state),
        }
    }

    /// The state a rewrite left where another was, as far as `beside` is known to hold of the
    /// two. Nothing where there can be no such state.
    fn left_beside(&mut self, aggregate: &Aggregate, was: &S, beside: &Beside) -> P<Option<S>> {
        let rules = self.each(aggregate.name);
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        let is = self.replaced(was, state_type, &beside.fields, rules.is_some())?;
        let Some(rules) = rules else {
            return Ok(Some(is));
        };
        let is = self.left(aggregate.name, was, is);
        for (path, least) in &beside.measures {
            let held = self.measured(path, *least, was, &is);
            if !self.take(held) {
                return Ok(None);
            }
        }
        Ok(self.take_rules(&rules, &is)?.then_some(is))
    }

    /// Whether what is at this place of one state is at least, or at most, what is there in
    /// another. Where neither holds anything to measure there, it is.
    fn measured(&self, path: &[Sym], least: bool, was: &S, is: &S) -> Truth {
        let at = |state: &S| {
            path.iter()
                .try_fold(state.clone(), |inner, key| self.member(&inner, *key))
                .unwrap_or(S::Val(Value::Undef))
        };
        let (was, is) = (at(was), at(is));
        let operator = if least { ">=" } else { "<=" };
        match (self.numeric(&was), self.numeric(&is)) {
            (Some((was, whole)), Some((is, other))) => {
                return Truth::Term(against(operator, (&is, other), (&was, whole)));
            }
            (None, None) => {}
            _ => return Truth::Known(false),
        }
        match (self.bigint(&was), self.bigint(&is)) {
            (Some(was), Some(is)) => return Truth::Term(format!("({operator} {is} {was})")),
            (None, None) => {}
            _ => return Truth::Known(false),
        }
        let truth = |value: &S| match value {
            S::Bool(term) => Some(term.clone()),
            S::Val(Value::Bool(known)) => Some(known.to_string()),
            _ => None,
        };
        match (truth(&was), truth(&is)) {
            (Some(was), Some(is)) if least => Truth::Term(format!("(=> {was} {is})")),
            (Some(was), Some(is)) => Truth::Term(format!("(=> {is} {was})")),
            (None, None) => Truth::Known(true),
            _ => Truth::Known(false),
        }
    }

    /// One way through one event of anything an instance ever recorded, beside what a rewrite
    /// makes of it: asks whether what holds of the two states before does after.
    ///
    /// Nothing is taken of the event but what its schema says, and that the state it left was
    /// one the rules allow. Which command recorded it, and what it found, is not: a rewrite of
    /// what another rewrite left is of events no command decided on.
    fn replayed(
        &mut self,
        aggregate: &Aggregate,
        rewrite: &crate::model::Rewrite,
        event: &(Sym, Sym, Type),
        nth: usize,
        beside: &Beside,
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let model = self.model;
        let program = self.program;
        let rules = self.each(aggregate.name).ok_or_else(gave_up)?;
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        self.fold = true;
        let was = self.any(state_type, "state", true)?;
        let was = self.found(aggregate.name, was);
        if !self.take_rules(&rules, &was)? {
            return Ok(());
        }
        let Some(is) = self.left_beside(aggregate, &was, beside)? else {
            return Ok(());
        };
        let recorded = self.recorded(event)?;
        let recast = self.recast(rewrite, event.1, &recorded)?;
        // One made some other way than by its class was held against no schema.
        let made = match &recast {
            None => true,
            Some(S::Obj(obj)) => obj.class.is_some_and(|class| program.kind(class) == Kind::Event),
            Some(S::Val(Value::Obj(obj))) => {
                obj.class.is_some_and(|class| program.kind(class) == Kind::Event)
            }
            Some(_) => false,
        };
        if !made {
            return Err(gave_up());
        }
        if let Some(event) = &recast {
            self.take_made(aggregate, event);
        }
        let clock = self.recorded_at();
        let then = self.evolved(aggregate, was.clone(), &recorded, &clock)?;
        let then = self.left(aggregate.name, &was, then);
        // What was recorded left a state that was allowed.
        let fitted = self.fitted(aggregate.name, &then, state_type)?;
        if !self.take(fitted) || !self.take_rules(&rules, &then)? {
            return Ok(());
        }
        let now = match &recast {
            None => is.clone(),
            Some(event) => {
                let now = self.evolved(aggregate, is.clone(), event, &clock)?;
                self.left(aggregate.name, &is, now)
            }
        };
        let fitted = self.fitted(aggregate.name, &now, state_type)?;
        self.ask(each_schema(model, aggregate.name), fitted, queries);
        // A field the rewrite leaves as it was holds what was recorded, which was asked about
        // where it was recorded.
        let touched = S::Obj(Arc::new(SObj {
            class: None,
            fields: (self.fields(&now).ok_or_else(gave_up)?.into_iter())
                .filter(|(key, _)| beside.fields.contains(key))
                .collect(),
        }));
        self.exact(aggregate.name, &is, &touched, state_type, queries);
        for (at, (path, least)) in beside.measures.iter().enumerate() {
            let held = self.measured(path, *least, &then, &now);
            self.ask(beside_of(nth, at), held, queries);
        }
        for at in rules {
            self.ask_held(each_rule(at), &model.checks[at].rule, vec![now.clone()], queries)?;
        }
        Ok(())
    }

    /// One way through one event with a rewrite applied to it, beside the same event as it
    /// was recorded: asks whether a state that differs only in `changed` still does after.
    fn rewriting(
        &mut self,
        aggregate: &Aggregate,
        rewrite: &crate::model::Rewrite,
        event: &(Sym, Sym, Type),
        changed: &[Sym],
        all: &[Sym],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        let (_, tag, _) = event;
        let recorded = self.any(state_type, "state", false)?;
        let rewritten = self.replaced(&recorded, state_type, changed, false)?;
        let was = self.recorded(event)?;
        let is = self.recast(rewrite, *tag, &was)?;
        let clock = self.recorded_at();
        let before = self.evolved(aggregate, recorded, &was, &clock)?;
        let after = match &is {
            // The event is removed: the state is as if it never was.
            None => rewritten,
            Some(event) => self.evolved(aggregate, rewritten, event, &clock)?,
        };
        let kind = self.same(
            &self.member(&before, program.tag)?,
            &self.member(&after, program.tag)?,
        )?;
        self.ask(KIND, kind, queries);
        for (at, field) in all.iter().enumerate() {
            if changed.contains(field) {
                continue;
            }
            let held = self.same(&self.member(&before, *field)?, &self.member(&after, *field)?)?;
            self.ask(field_of(at), held, queries);
        }
        Ok(())
    }

    /// A compaction as a writer: any state the rules allow is rolled up into events, and
    /// what an instance holds after is what those come to from where an instance starts.
    fn compacted(
        &mut self,
        aggregate: &Aggregate,
        rollup: &Value,
        assumed: &[usize],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        // What else it is given is not something a proof has.
        if matches!(rollup, Value::Fn(closure) if closure.function.params.len() > 1) {
            return Err(gave_up());
        }
        let before = self.any(state_type, "state", true)?;
        let before = self.found(aggregate.name, before);
        for at in assumed {
            let held = self.held(&model.checks[*at].rule, vec![before.clone()])?;
            match self.truth(&held) {
                Truth::Known(true) => {}
                Truth::Known(false) => return Ok(()),
                Truth::Term(term) => self.path.push(term),
            }
        }
        let events: Vec<S> = match self.call(&S::Val(rollup.clone()), vec![before.clone()], 0)? {
            S::Arr(events) => events.to_vec(),
            S::Val(Value::Arr(events)) => events.iter().cloned().map(S::Val).collect(),
            _ => return Err(gave_up()),
        };
        let now = self.name("at");
        self.declared.push(format!("(declare-const {now} Int)"));
        let mut after = S::Val(aggregate.initial.clone());
        for (nth, event) in events.iter().enumerate() {
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            if let Some(evolve) = aggregate.evolve.get(tag) {
                let clock = S::Obj(Arc::new(SObj {
                    class: Some(program.given),
                    fields: vec![(names.met("at"), moment(program, now.clone()))],
                }));
                after = self
                    .call(&S::Val(evolve.clone()), vec![after, event.clone(), clock], 0)
                    .map(|after| kept(aggregate.state.as_ref(), after, program))?;
            }
            if nth + 1 < events.len() {
                self.between(aggregate, &before, &after, queries)?;
            }
        }
        let after = self.left(aggregate.name, &before, after);
        self.lax = loosed(self.model, aggregate.name);
        let fitted = self.fits(&after, state_type);
        self.lax = false;
        let fitted = match fitted? {
            Some(goals) if goals.is_empty() => Truth::Known(true),
            Some(goals) => Truth::Term(format!("(and {})", goals.join(" "))),
            None => Truth::Known(false),
        };
        self.ask(schema_of(model, aggregate.name), fitted, queries);
        self.exact(aggregate.name, &before, &after, state_type, queries);
        for at in assumed {
            let held = self.held(&model.checks[*at].rule, vec![after.clone()])?;
            let held = self.truth(&held);
            self.ask(*at, held, queries);
        }
        self.written(aggregate, before, after, queries)
    }

    /// What a rewrite or a compaction left of any instance is asked of each relation over
    /// its aggregate, as what a command leaves is: the instance is under any id. Where the
    /// request says no operator runs one by itself, a relation is proved of the rest.
    fn written(&mut self, aggregate: &Aggregate, before: S, after: S, queries: &mut Vec<Query>) -> P<()> {
        let over = self.model.run_rewrites
            && self.given.related.iter().any(|at| {
                self.model.relations[*at]
                    .over
                    .iter()
                    .any(|(_, of)| *of == aggregate.name)
            });
        if !over {
            return Ok(());
        }
        let id = self.name("written.id");
        self.declared.push(format!("(declare-const {id} String)"));
        self.relate(&[(aggregate.name, S::Str(id), before, after)], queries)
    }

    /// A rewrite as a writer: any state the rules allow, and what the rewrite leaves of it.
    fn rewritten(
        &mut self,
        aggregate: &Aggregate,
        beside: Option<&Beside>,
        assumed: &[usize],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let model = self.model;
        let state_type = aggregate.state.as_ref().ok_or_else(gave_up)?;
        let before = self.any(state_type, "state", true)?;
        let before = self.found(aggregate.name, before);
        for at in assumed {
            let held = self.held(&model.checks[*at].rule, vec![before.clone()])?;
            match self.truth(&held) {
                Truth::Known(true) => {}
                Truth::Known(false) => return Ok(()),
                Truth::Term(term) => self.path.push(term),
            }
        }
        // Removed, an instance is where every instance starts.
        let after = match beside {
            None => S::Val(aggregate.initial.clone()),
            Some(beside) => match self.left_beside(aggregate, &before, beside)? {
                Some(after) => after,
                None => return Ok(()),
            },
        };
        let after = self.left(aggregate.name, &before, after);
        let fitted = self.fitted(aggregate.name, &after, state_type)?;
        self.ask(schema_of(model, aggregate.name), fitted, queries);
        // Followed event by event, how far each takes a whole number was asked there.
        if beside.is_none() || self.each(aggregate.name).is_none() {
            self.exact(aggregate.name, &before, &after, state_type, queries);
        }
        for at in assumed {
            let held = self.held(&model.checks[*at].rule, vec![after.clone()])?;
            let held = self.truth(&held);
            self.ask(*at, held, queries);
        }
        self.written(aggregate, before, after, queries)
    }
}

/// What a rewrite leaves of a state, beside the state it was: the fields it can leave other
/// than they were, and of what can be measured in those, what is at least what it was
/// (`true`) or at most that.
struct Beside {
    /// The aggregate, and the rewrite, by their places among the model's.
    of: usize,
    rewrite: usize,
    fields: Vec<Sym>,
    measures: Vec<(Vec<Sym>, bool)>,
}

/// Everything in these fields of a state that can be measured against what it was, by the
/// path to it, each both ways: which of them hold is found out by asking.
fn measures(names: &Names, state: &Type, fields: &[Sym]) -> Vec<(Vec<Sym>, bool)> {
    fn gather(
        names: &Names,
        ty: &Type,
        only: Option<&[Sym]>,
        at: &mut Vec<Sym>,
        out: &mut Vec<(Vec<Sym>, bool)>,
    ) {
        match ty {
            Type::Num { .. } | Type::Big { .. } | Type::Bool => {
                for least in [true, false] {
                    if !out.contains(&(at.clone(), least)) {
                        out.push((at.clone(), least));
                    }
                }
            }
            Type::Struct { fields, .. } => {
                for (key, inner) in fields {
                    let key = names.met(key);
                    if only.is_none_or(|only| only.contains(&key)) {
                        at.push(key);
                        gather(names, inner, None, at, out);
                        at.pop();
                    }
                }
            }
            Type::Union { of } => {
                for inner in of {
                    gather(names, inner, only, at, out);
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    gather(names, state, Some(fields), &mut Vec::new(), &mut out);
    out
}

/// The places of what is asked of every event: that a rule holds after it, that the state is
/// one the schema allows, and that a measure of what a rewrite leaves holds.
fn each_rule(at: usize) -> usize {
    usize::MAX / 32 + at
}
fn each_schema(model: &Model, aggregate: Sym) -> usize {
    let place = model.aggregates.iter().position(|one| one.name == aggregate);
    usize::MAX / 32 + GROWN + place.unwrap_or(0)
}
fn beside_of(nth: usize, at: usize) -> usize {
    usize::MAX / 32 + (2 + nth) * GROWN + at
}

/// The fields of an aggregate's state a rewrite can leave other than they were.
///
/// A rewrite changes what was recorded, and the state is what recording it again gives.
/// Recorded one event at a time beside the events as they were, the two states differ in
/// no field but these: shown of any state and any event, a field at a time, with a field
/// added whenever the solver finds an event that makes it differ.
fn changed(
    model: &Model,
    aggregate: &Aggregate,
    rewrite: &crate::model::Rewrite,
    solver: &str,
) -> P<Vec<Sym>> {
    let names = &model.program.names;
    let mut all: Vec<Sym> = Vec::new();
    let mut add = |fields: &indexmap::IndexMap<String, Type>| {
        for key in fields.keys().filter(|key| *key != "_tag") {
            let sym = names.met(key);
            if !all.contains(&sym) {
                all.push(sym);
            }
        }
    };
    match aggregate.state.as_ref().ok_or_else(gave_up)? {
        Type::Struct { fields, .. } => add(fields),
        Type::Union { of } => {
            for inner in of {
                match inner {
                    Type::Struct { fields, .. } => add(fields),
                    _ => return Err(gave_up()),
                }
            }
        }
        _ => return Err(gave_up()),
    }
    let mut found: Vec<Sym> = Vec::new();
    loop {
        let mut queries = Vec::new();
        for event in &aggregate.events {
            let ran = ways(model, &Given::default(), &mut queries, |run, queries| {
                run.rewriting(aggregate, rewrite, event, &found, &all, queries)
            });
            if ran.is_err() {
                note(&format!("{} is not run beside a rewrite", names.text(event.0)));
            }
            ran?;
        }
        let answered = answers(solver, &queries).ok_or_else(gave_up)?;
        let kept = |at: usize| {
            queries
                .iter()
                .zip(&answered)
                .all(|(query, no)| query.check != at || *no)
        };
        // A rewrite that can leave another kind of state is not followed.
        if !kept(KIND) {
            note("a rewrite can leave another kind of state");
            return Err(gave_up());
        }
        let more: Vec<Sym> = all
            .iter()
            .enumerate()
            .filter(|(at, _)| !kept(field_of(*at)))
            .map(|(_, field)| *field)
            .collect();
        if more.is_empty() {
            return Ok(found);
        }
        found.extend(more);
    }
}

/// The instances a decision is on: each once, however many of the names it reads by stand
/// for it.
struct Held<'m> {
    /// Each instance: its aggregate, its id, and the state it is in.
    each: Vec<(&'m Aggregate, S, S)>,
    /// Which of them each name stands for.
    of: Vec<usize>,
    /// What `decide` is given of each name.
    read: S,
}

impl<'m> Run<'m> {
    /// The instances a decision reads. Two names of one aggregate stand for two instances, or
    /// for one and the same where they are given one id: both are followed, each a way of its
    /// own. As the kernel does, one instance is read once, and is in one state under both.
    /// `state` gives the state each instance is in: nothing where there is no such way.
    fn holding(
        &mut self,
        decision: &crate::model::Decision,
        keys: &S,
        mut state: impl FnMut(&mut Self, usize, &'m Aggregate) -> P<Option<S>>,
        mut again: impl FnMut(usize, usize) -> bool,
    ) -> P<Option<Held<'m>>> {
        let (program, model) = (self.program, self.model);
        let names = &program.names;
        let mut each: Vec<(&'m Aggregate, S, S)> = Vec::new();
        let mut firsts: Vec<usize> = Vec::new();
        let mut of = Vec::new();
        let mut read: Vec<(Sym, S)> = Vec::new();
        for (slot, (name, aggregate)) in decision.reads.iter().enumerate() {
            let defined = model
                .aggregates
                .iter()
                .find(|one| one.name == *aggregate)
                .ok_or_else(gave_up)?;
            let id = self.member(keys, *name)?;
            if !matches!(id, S::Str(_) | S::Val(Value::Str(_))) {
                halt(format!(
                    "it reads several instances of {} by one name",
                    names.text(defined.name)
                ));
                return Err(gave_up());
            }
            let mut place = None;
            for (at, known) in each.iter().enumerate() {
                if known.0.name != defined.name {
                    continue;
                }
                let one = match self.same(&known.1, &id)? {
                    Truth::Known(one) => one,
                    Truth::Term(term) => self.branch(term),
                };
                if one {
                    place = Some(at);
                    break;
                }
            }
            let place = match place {
                Some(place) => {
                    if !again(firsts[place], slot) {
                        return Ok(None);
                    }
                    place
                }
                None => {
                    let Some(state) = state(self, slot, defined)? else {
                        return Ok(None);
                    };
                    each.push((defined, id, state));
                    firsts.push(slot);
                    each.len() - 1
                }
            };
            read.push((
                *name,
                S::Obj(Arc::new(SObj {
                    class: None,
                    fields: vec![
                        (program.id, each[place].1.clone()),
                        (names.met("state"), each[place].2.clone()),
                        (
                            names.met("record"),
                            S::Val(Value::Lib(Arc::new(Lib::Slot(place as u32)))),
                        ),
                    ],
                })),
            ));
            of.push(place);
        }
        Ok(Some(Held {
            each,
            of,
            read: S::Obj(Arc::new(SObj {
                class: None,
                fields: read,
            })),
        }))
    }

    /// Take of a state each of these rules its aggregate declares, as holding: whether it can.
    fn assumed_of(&mut self, of: Sym, state: &S, rules: &[usize]) -> P<bool> {
        let model = self.model;
        for at in rules.iter().filter(|at| model.checks[**at].of == of) {
            let held = self.held(&model.checks[*at].rule, vec![state.clone()])?;
            match self.truth(&held) {
                Truth::Known(true) => {}
                Truth::Known(false) => return Ok(false),
                Truth::Term(term) => self.path.push(term),
            }
        }
        Ok(true)
    }
}

impl Run<'_> {
    /// One way through a decision: what the solver is asked of each rule it declares.
    fn decided(
        &mut self,
        decision: &crate::model::Decision,
        asked: &[usize],
        // As a writer: which aggregates a proof is being had of, and the rules taken of
        // the states it finds. What it leaves each of them is then asked about.
        writer: Option<(&[bool], &[usize])>,
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let input = decision.command.input.as_ref().ok_or_else(gave_up)?;
        let given = self.outside(input, "command")?;
        let sent = self.construct(decision.command.class, Some(given))?;
        let keys = self.call(&S::Val(decision.key_of.clone()), vec![sent.clone()], 0)?;
        let held = self.holding(
            decision,
            &keys,
            |run, _, defined| {
                let place = model.aggregates.iter().position(|one| one.name == defined.name);
                // What every writer of an aggregate is shown to keep is so of a state found here
                // too, whether or not this is asked as a writer.
                let provable = writer.map_or(run.given.provable.as_slice(), |(provable, _)| provable);
                let trusted = place.is_some_and(|place| provable.get(place).copied().unwrap_or(false));
                let state = run.any(defined.state.as_ref().ok_or_else(gave_up)?, "state", trusted)?;
                let state = run.found(defined.name, state);
                let can = match writer {
                    Some((_, assumed)) if trusted => run.assumed_of(defined.name, &state, assumed)?,
                    _ => true,
                };
                Ok(can.then_some(state))
            },
            |_, _| true,
        )?;
        let Some(Held { each, of, read }) = held else {
            return Ok(());
        };
        let before: Vec<S> = each.iter().map(|(_, _, state)| state.clone()).collect();
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = |key: &str| {
            S::Obj(Arc::new(SObj {
                class: Some(program.given),
                fields: vec![(names.met(key), moment(program, now.clone()))],
            }))
        };
        let made = self.call(
            &S::Val(decision.decide.clone()),
            vec![read, sent.clone(), clock("now")],
            0,
        )?;
        let made = match made {
            effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match self.perform(effect) {
                Err(No::Rejected) => return Ok(()),
                made => made?,
            },
            value => value,
        };
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let recorded: Vec<S> = match &made {
            S::Arr(recorded) => recorded.to_vec(),
            S::Val(Value::Arr(recorded)) => recorded.iter().cloned().map(S::Val).collect(),
            S::Obj(obj) if rejects(obj.class) => return Ok(()),
            S::Val(Value::Obj(obj)) if rejects(obj.class) => return Ok(()),
            _ => return Err(gave_up()),
        };
        if recorded.is_empty() {
            return Ok(());
        }
        let mut after = before.clone();
        let mut wrote = vec![false; before.len()];
        // What it recorded on each instance, and on any of them, in the order it did.
        let mut on: Vec<Vec<S>> = vec![Vec::new(); before.len()];
        let mut all: Vec<S> = Vec::new();
        for one in &recorded {
            let pair: Vec<S> = match one {
                S::Arr(pair) => pair.to_vec(),
                S::Val(Value::Arr(pair)) => pair.iter().cloned().map(S::Val).collect(),
                _ => return Err(gave_up()),
            };
            let (Some(S::Val(Value::Num(slot))), Some(event)) = (pair.first(), pair.get(1)) else {
                return Err(gave_up());
            };
            let slot = *slot as usize;
            if let Some(mark) = wrote.get_mut(slot) {
                *mark = true;
            }
            if let Some(known) = on.get_mut(slot) {
                known.push(event.clone());
            }
            all.push(event.clone());
            let defined = each.get(slot).ok_or_else(gave_up)?.0;
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            if let Some(evolve) = defined.evolve.get(tag) {
                let held = after[slot].clone();
                after[slot] = self
                    .call(&S::Val(evolve.clone()), vec![held, event.clone(), clock("at")], 0)
                    .map(|after| kept(defined.state.as_ref(), after, program))?;
            }
            if writer.is_some() {
                self.between(defined, &before[slot], &after[slot].clone(), queries)?;
            }
        }
        if let Some((provable, assumed)) = writer {
            for (slot, (defined, ..)) in each.iter().enumerate() {
                let place = model
                    .aggregates
                    .iter()
                    .position(|one| one.name == defined.name)
                    .ok_or_else(gave_up)?;
                if !provable[place] {
                    continue;
                }
                let state_type = defined.state.as_ref().ok_or_else(gave_up)?;
                after[slot] = self.left(defined.name, &before[slot], after[slot].clone());
                self.lax = loosed(model, defined.name);
                let fitted = self.fits(&after[slot], state_type);
                self.lax = false;
                let fitted = match fitted? {
                    Some(goals) if goals.is_empty() => Truth::Known(true),
                    Some(goals) => Truth::Term(format!("(and {})", goals.join(" "))),
                    None => Truth::Known(false),
                };
                self.ask(schema_of(model, defined.name), fitted, queries);
                self.exact(defined.name, &before[slot], &after[slot], state_type, queries);
                for at in assumed.iter().filter(|at| model.checks[**at].of == defined.name) {
                    let held = self.held(&model.checks[*at].rule, vec![after[slot].clone()])?;
                    let held = self.truth(&held);
                    self.ask(*at, held, queries);
                }
                // What the aggregate says of each change holds of what a decision records on it.
                if !wrote[slot] {
                    continue;
                }
                for (at, check) in model.checks.iter().enumerate() {
                    if check.of != defined.name || !check.transition {
                        continue;
                    }
                    let given = S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![
                            (names.met("before"), before[slot].clone()),
                            (names.met("after"), after[slot].clone()),
                            (names.met("command"), sent.clone()),
                            (names.met("events"), S::Arr(Arc::new(on[slot].clone()))),
                        ],
                    }));
                    let held = self.held(&check.rule, vec![given])?;
                    let held = self.truth(&held);
                    self.ask(at, held, queries);
                }
            }
        }
        if writer.is_some() && !self.given.related.is_empty() {
            let mut written = Vec::new();
            for (slot, (defined, id, _)) in each.iter().enumerate() {
                if wrote[slot] {
                    written.push((
                        defined.name,
                        id.clone(),
                        before[slot].clone(),
                        after[slot].clone(),
                    ));
                }
            }
            self.relate(&written, queries)?;
        }
        // Each name with what the instance it stands for holds.
        let record = |states: &[S]| {
            S::Obj(Arc::new(SObj {
                class: None,
                fields: decision
                    .reads
                    .iter()
                    .zip(&of)
                    .map(|((name, _), place)| (*name, states[*place].clone()))
                    .collect(),
            }))
        };
        for at in asked {
            let given = S::Obj(Arc::new(SObj {
                class: None,
                fields: vec![
                    (names.met("before"), record(&before)),
                    (names.met("after"), record(&after)),
                    (names.met("command"), sent.clone()),
                    (names.met("events"), S::Arr(Arc::new(all.clone()))),
                ],
            }));
            let held = self.held(&model.checks[*at].rule, vec![given])?;
            let held = self.truth(&held);
            self.ask(*at, held, queries);
        }
        Ok(())
    }
}

/// Every way through something, each in turn: what the solver is asked on all of them.
fn ways(
    model: &Model,
    given: &Given,
    queries: &mut Vec<Query>,
    mut way: impl FnMut(&mut Run, &mut Vec<Query>) -> P<()>,
) -> P<()> {
    STOPPED
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take();
    // Once for each pair of instances a relation is asked of: the first time asks the rest too.
    let had = queries.len();
    let mut focus = 0;
    loop {
        let given = Given {
            focus,
            ..given.clone()
        };
        if !every(model, &given, queries, &mut way)? {
            said_of_lists(&mut queries[had..]);
            return Ok(());
        }
        focus += 1;
    }
}

/// Every way through something with one pair in focus: whether there is a pair past it.
fn every(
    model: &Model,
    given: &Given,
    queries: &mut Vec<Query>,
    way: &mut impl FnMut(&mut Run, &mut Vec<Query>) -> P<()>,
) -> P<bool> {
    let mut run = Run {
        model,
        program: &model.program,
        decisions: Vec::new(),
        at: 0,
        declared: Vec::new(),
        path: Vec::new(),
        fresh: 0,
        depth: 0,
        contexts: Vec::new(),
        given: given.clone(),
        more: false,
        spell: false,
        quiet: false,
        forked: false,
        sends: None,
        started: Vec::new(),
        rewritten: None,
        rebuilt: None,
        chain: None,
        earning: None,
        landed: Vec::new(),
        earned: Vec::new(),
        cause: None,
        first: false,
        strict: Vec::new(),
        loose: false,
        lax: false,
        writes: Vec::new(),
        forks: 0,
        chosen: 0,
        fold: false,
        threw: false,
        still: false,
        wide: Vec::new(),
        rejected: None,
        noted: None,
        reading: None,
        trail: Vec::new(),
        rows: None,
        late: false,
        sparse: Vec::new(),
        held_rows: false,
        fewer: Vec::new(),
        others: Vec::new(),
        generic: Vec::new(),
        finals: None,
        awaits: Awaits::Never,
        waited: None,
        given_waits: Vec::new(),
        signals: Vec::new(),
        scheduled: Vec::new(),
        unknown: Vec::new(),
        mapped: Vec::new(),
        wholes: Vec::new(),
        origins: Vec::new(),
        typed: Vec::new(),
        lists: Lists::default(),
        parts: Vec::new(),
        steps: None,
        named: 0,
    };
    let mut taken = 0usize;
    loop {
        run.at = 0;
        run.declared.clear();
        run.path.clear();
        run.fresh = 0;
        run.depth = 0;
        run.contexts.clear();
        run.unknown.clear();
        run.mapped.clear();
        run.wholes.clear();
        run.origins.clear();
        run.typed.clear();
        run.lists.clear();
        run.parts.clear();
        run.sends = None;
        run.started.clear();
        run.rewritten = None;
        run.rebuilt = None;
        run.chain = None;
        run.loose = false;
        run.fold = false;
        run.rejected = None;
        run.noted = None;
        run.reading = None;
        run.trail.clear();
        run.rows = None;
        run.late = false;
        run.sparse.clear();
        run.held_rows = false;
        run.others.clear();
        run.generic.clear();
        run.finals = None;
        run.awaits = Awaits::Never;
        run.waited = None;
        run.given_waits.clear();
        run.signals.clear();
        run.scheduled.clear();
        way(&mut run, queries)?;
        taken += 1;
        // The next way: the last choice with another to make takes it.
        while run.decisions.last().is_some_and(|(taken, of)| taken + 1 == *of) {
            run.decisions.pop();
        }
        match run.decisions.last_mut() {
            Some(last) => last.0 += 1,
            None => return Ok(run.more),
        }
        if taken >= PATHS {
            STOPPED
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take();
            halt(format!("more than {PATHS} ways through it"));
            return Err(gave_up());
        }
    }
}

/// Every way through every command of an aggregate: what the solver is asked.
fn questions(model: &Model, aggregate: &Aggregate, given: &Given, assumed: &[usize]) -> P<Vec<Query>> {
    let mut queries = Vec::new();
    for command in &aggregate.commands {
        let before = queries.len();
        let ran = ways(model, given, &mut queries, |run, queries| {
            run.way(aggregate, command, assumed, queries)
        });
        if ran.is_err() {
            note(&format!("{} is not run", model.program.names.text(command.class)));
            *UNRUN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(command.class);
        }
        ran?;
        for query in &mut queries[before..] {
            query.by = Some(command.class);
        }
    }
    Ok(queries)
}

/// The code a run on names for values last stopped at: the innermost that was not followed.
static STOPPED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// A run stops here, unproved. For whoever is finding out why, it says where in the engine.
#[track_caller]
fn gave_up() -> No {
    static SAID: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    if *SAID.get_or_init(|| std::env::var_os("SYMBOLIC_LOST").is_some()) {
        eprintln!("; lost at {}", std::panic::Location::caller());
    }
    No::Unproved
}

/// Say what a run is about to stop at, where that is no one piece of code.
fn halt(what: String) {
    let mut stopped = STOPPED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if stopped.is_none() {
        *stopped = Some(what);
    }
}

/// What a run stopped at, said after what it was a run of: `: line 4, …`, or that it has
/// code a proof does not follow where the place is not known.
fn stopped() -> String {
    match STOPPED
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take()
    {
        Some(at) if at.starts_with("more than ") => format!(": there are {at}"),
        Some(at) => format!(": {at}"),
        None => ": it has code a proof does not follow".to_string(),
    }
}

/// The command `questions` last stopped at: the one a proof does not follow.
static UNRUN: std::sync::Mutex<Option<Sym>> = std::sync::Mutex::new(None);

/// Whose proof a reason is of: one rule's, by its place among the model's checks, or
/// everything an aggregate declares, by the aggregate's place.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Whom {
    Check(usize),
    Aggregate(usize),
    /// One of the model's own rules, by its place among them.
    Rule(usize),
    /// One of the model's relations, by its place among them.
    Relation(usize),
}

/// Why a proof was not had.
#[derive(Clone)]
enum Reason {
    /// Something of the model the proof does not follow, said as it is reported, with what
    /// kind of reason it is.
    Said(Code, String),
    /// The solver did not say the rule is kept here: what was being run, and what it was
    /// asked. `schema` where what is not kept is what the state's schema says.
    Open {
        by: Option<Sym>,
        text: String,
        schema: bool,
        way: Option<String>,
    },
}

/// What kind of reason a proof was not had for: what a report's `why.reason` says.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Code {
    /// One step does not keep the rule, from a state the rules proved allow.
    NotInductive,
    /// A step is not shown to leave a state the schema allows.
    SchemaNotKept,
    /// It is false of where an instance starts.
    StartsFalse,
    /// Code a proof does not follow: only a search runs it.
    NotFollowed,
    /// What a view holds goes by which of two instances' events it is given first, and a
    /// platform says nothing of that order.
    OrderMatters,
    /// A whole number a step can take past the ones JavaScript holds exactly.
    UnboundedWholeNumber,
    /// The solver gave no answer.
    SolverGaveUp,
}

impl Code {
    pub fn text(self) -> &'static str {
        match self {
            Code::NotInductive => "not-inductive",
            Code::SchemaNotKept => "schema-not-kept",
            Code::StartsFalse => "starts-false",
            Code::NotFollowed => "not-followed",
            Code::OrderMatters => "order-matters",
            Code::UnboundedWholeNumber => "unbounded-whole-number",
            Code::SolverGaveUp => "solver-gave-up",
        }
    }
}

/// Whether a proof may take whole numbers to stay ones held exactly where no step is shown
/// to keep them so. It may not, unless the request says so: such a proof is of numbers the
/// real code does not have.
pub static LENIENT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The rules that are left untried, each by its place among the model's checks: ones nobody
/// declared, to find out which of them a proof needs, and ones that are known not to be had.
static WITHOUT: std::sync::Mutex<Vec<usize>> = std::sync::Mutex::new(Vec::new());

/// Leave these rules untried, in every proof from here on: the ones left until now.
pub fn without(rules: Vec<usize>) -> Vec<usize> {
    std::mem::replace(
        &mut *WITHOUT.lock().unwrap_or_else(|poisoned| poisoned.into_inner()),
        rules,
    )
}

/// The rules the last proofs took of the state a command finds, each by its place.
static TAKEN: std::sync::Mutex<Vec<usize>> = std::sync::Mutex::new(Vec::new());

pub fn taken() -> Vec<usize> {
    TAKEN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// What the solver found a rule rests on: the rule's place among the model's checks, the
/// solver's own words for it, and each word of the state it is said of, as the fields that
/// lead to it.
type Found = (usize, String, Vec<Vec<Sym>>);
static FOUND: std::sync::Mutex<Vec<Found>> = std::sync::Mutex::new(Vec::new());

pub fn found() -> Vec<Found> {
    FOUND
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// What the proofs have said so far of why, and of whole numbers: kept to be given back
/// once proofs tried only to learn something have been.
pub struct Kept {
    why: Vec<(Whom, Reason)>,
    loose: Vec<(usize, Option<Sym>, String)>,
    grows: Vec<(usize, usize)>,
    found: Vec<Found>,
}

pub fn hold() -> Kept {
    Kept {
        why: WHY
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone(),
        loose: LOOSE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone(),
        grows: GROWS
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone(),
        found: found(),
    }
}

pub fn give_back(kept: &Kept) {
    *WHY.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = kept.why.clone();
    *LOOSE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = kept.loose.clone();
    *GROWS.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = kept.grows.clone();
    *FOUND.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = kept.found.clone();
}

/// Forget why: the next proofs say it anew.
pub fn forget() {
    WHY.lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clear();
}

/// Why the last proofs did not prove one rule, where they said.
pub fn told(model: &Model, solver: &str, whom: Whom) -> Option<Told> {
    let all = WHY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let reason = all
        .iter()
        .find(|(known, _)| *known == whom)
        .map(|(_, reason)| reason)?;
    let of = match whom {
        Whom::Check(at) => Some(model.checks[at].of),
        _ => None,
    };
    reported(model, solver, vec![Some((reason, of))]).pop().flatten()
}

/// The first reason found for each: what comes later was found with less assumed.
static WHY: std::sync::Mutex<Vec<(Whom, Reason)>> = std::sync::Mutex::new(Vec::new());

fn why(whom: Whom, reason: Reason) {
    let mut all = WHY.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if !all.iter().any(|(known, _)| *known == whom) {
        all.push((whom, reason));
    }
}

/// The reason a question the solver did not say no to is one for, where it is of a rule
/// or of what a schema says.
fn open(model: &Model, query: &Query) {
    let reason = |schema| Reason::Open {
        by: query.by,
        text: query.text.clone(),
        schema,
        way: query.way.clone(),
    };
    if query.check < model.checks.len() {
        why(Whom::Check(query.check), reason(false));
    } else if usize::MAX - query.check < model.aggregates.len() {
        why(Whom::Aggregate(usize::MAX - query.check), reason(true));
    } else if query
        .check
        .checked_sub(relation_of(0))
        .is_some_and(|at| at < model.relations.len())
    {
        why(Whom::Relation(query.check - relation_of(0)), reason(false));
    }
}

/// A value the solver gave, as it is written in a program.
fn written(value: &str) -> String {
    let value = value.trim();
    let inner = |text: &str, operator: &str| {
        text.strip_prefix(operator)
            .and_then(|rest| rest.strip_suffix(')'))
            .map(|rest| rest.trim().to_string())
    };
    if let Some(rest) = inner(value, "(- ") {
        return format!("-{}", written(&rest));
    }
    if let Some(rest) = inner(value, "(/ ") {
        let parts: Vec<f64> = rest
            .split_whitespace()
            .filter_map(|part| part.parse().ok())
            .collect();
        if let [over, under] = parts[..]
            && under != 0.0
        {
            return format!("{}", over / under);
        }
        return value.to_string();
    }
    match value.strip_suffix(".0") {
        Some(whole) if whole.parse::<f64>().is_ok() => whole.to_string(),
        _ => value.to_string(),
    }
}

/// What a model the solver gave says of the state and the command: `held = 3` for each
/// field it names, in the order the question declared them.
fn example(question: &str, model: &str) -> (Vec<String>, Vec<String>) {
    let mut values: Vec<(String, String)> = Vec::new();
    let mut rest = model;
    while let Some(at) = rest.find("(define-fun ") {
        rest = &rest[at + "(define-fun ".len()..];
        let Some(end) = rest.find(' ') else { break };
        let name = rest[..end].trim_matches('|').to_string();
        // Past `() Sort`: the value, to the bracket that closes the definition.
        let Some(sort) = rest.find("() ") else { break };
        let after = &rest[sort + 3..];
        let Some(space) = after.find(|c: char| c.is_whitespace()) else {
            break;
        };
        let body = &after[space..];
        let (mut depth, mut quoted, mut close) = (0i32, false, body.len());
        for (at, c) in body.char_indices() {
            match c {
                '"' => quoted = !quoted,
                '(' if !quoted => depth += 1,
                ')' if !quoted => {
                    depth -= 1;
                    if depth < 0 {
                        close = at;
                        break;
                    }
                }
                _ => {}
            }
        }
        values.push((name, written(&body[..close])));
        rest = &body[close..];
    }
    let (mut state, mut command) = (Vec::new(), Vec::new());
    for line in question.lines() {
        let Some(name) = line
            .strip_prefix("(declare-const ")
            .and_then(|rest| rest.split(' ').next())
        else {
            continue;
        };
        let name = name.trim_matches('|');
        let Some((_, value)) = values.iter().find(|(known, _)| known == name) else {
            continue;
        };
        let plain = name.split('!').next().unwrap_or(name);
        if let Some(field) = plain.strip_prefix("state.") {
            state.push(format!("{field} = {value}"));
        } else if let Some(field) = plain.strip_prefix("command.") {
            command.push(format!("{field} = {value}"));
        }
    }
    (state, command)
}

/// The fields of a command that what is asked last looks into the text of, where it asks
/// more of a text than whether it is another.
fn looked_in(question: &str) -> Vec<String> {
    let asked = question.rsplit("(assert (not ").next().unwrap_or_default();
    let looks = asked
        .match_indices("(str.")
        .any(|(at, _)| !asked[at..].starts_with("(str.++ "));
    if !looks {
        return Vec::new();
    }
    question
        .lines()
        .filter_map(|line| line.strip_prefix("(declare-const ")?.strip_suffix(" String)"))
        .filter(|name| lists::speaks(asked, name))
        .filter_map(|name| {
            let plain = name.trim_matches('|');
            let field = plain.split('!').next()?.strip_prefix("command.")?;
            Some(field.to_string())
        })
        .collect()
}

/// What a search should try, from where the proofs failed. Each proof the solver did not
/// agree to is asked for a state and a command that would break the rule. The state need
/// not be one that is reached, and only a search says whether it is: so the numbers of the
/// example are handed to it. For the command the proof was of: each number of its input,
/// under the field it was in. And each number of the state, for any field of any command
/// of the same aggregate that could have put it there.
///
/// A text of the command's input is handed on too, where what is asked is something of the
/// text itself: how long it is, or what it holds. Whether it is the same as another is what
/// the texts a search makes already tell.
///
/// Each is the command's class, the field where one is meant (any field, where none is),
/// and the value.
pub fn tried_by_proofs(model: &Model, solver: &str) -> Vec<(Sym, Option<String>, Value)> {
    let all = WHY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let open: Vec<(Sym, &str)> = all
        .iter()
        .filter_map(|(_, reason)| match reason {
            Reason::Open {
                by: Some(by), text, ..
            } => Some((*by, text.as_str())),
            _ => None,
        })
        .collect();
    let texts: Vec<&str> = open.iter().map(|(_, text)| *text).collect();
    let number = |said: &str| {
        said.rsplit_once(" = ")
            .and_then(|(_, value)| value.parse::<f64>().ok())
    };
    let mut found: Vec<(Sym, Option<String>, Value)> = Vec::new();
    let mut add = |one: (Sym, Option<String>, Value)| {
        if !found.contains(&one) {
            found.push(one);
        }
    };
    for ((by, text), given) in open.iter().zip(examples(solver, &texts)) {
        let Some(given) = given else { continue };
        let (state, command) = example(text, &given);
        let looked_in = looked_in(text);
        for said in &command {
            let Some((field, written)) = said.split_once(" = ") else {
                continue;
            };
            if let Some(value) = number(said) {
                add((*by, Some(field.to_string()), Value::Num(value)));
            } else if let Some(written) = written.strip_prefix('"').and_then(|rest| rest.strip_suffix('"'))
                && looked_in.iter().any(|known| known == field)
            {
                add((*by, Some(field.to_string()), Value::str(&untext(written))));
            }
        }
        // The commands that record on what `by` records on.
        let beside: Vec<Sym> = model
            .aggregates
            .iter()
            .filter(|aggregate| aggregate.commands.iter().any(|command| command.class == *by))
            .flat_map(|aggregate| aggregate.commands.iter().map(|command| command.class))
            .collect();
        for said in &state {
            let Some(value) = number(said) else { continue };
            for class in &beside {
                add((*class, None, Value::Num(value)));
            }
        }
    }
    found
}

/// The states the proofs failed from, for a search to say whether each is reached: one for
/// each rule the solver did not say a command keeps, of the aggregate the command is of.
pub fn watches(model: &Model, solver: &str) -> Vec<crate::model::Watch> {
    let all = WHY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let open: Vec<(Sym, &str)> = all
        .iter()
        .filter_map(|(_, reason)| match reason {
            Reason::Open {
                by: Some(by),
                text,
                schema: false,
                ..
            } => Some((*by, text.as_str())),
            _ => None,
        })
        .collect();
    let texts: Vec<&str> = open.iter().map(|(_, text)| *text).collect();
    let names = &model.program.names;
    let mut found: Vec<crate::model::Watch> = Vec::new();
    for ((by, text), given) in open.iter().zip(examples(solver, &texts)) {
        let Some(given) = given else { continue };
        let Some(aggregate) = model
            .aggregates
            .iter()
            .find(|aggregate| aggregate.commands.iter().any(|command| command.class == *by))
        else {
            continue;
        };
        let (state, _) = example(text, &given);
        if state.is_empty() {
            continue;
        }
        let said = crate::feedback::fields(&state);
        if found
            .iter()
            .any(|known| known.aggregate == aggregate.name && known.said == said)
        {
            continue;
        }
        let mut exact = true;
        let mut fields = Vec::new();
        for (field, value) in said.as_object().into_iter().flatten() {
            let value = match value {
                serde_json::Value::Number(number) => number.as_f64().map(Value::Num),
                serde_json::Value::String(text) => Some(Value::str(text)),
                serde_json::Value::Bool(truth) => Some(Value::Bool(*truth)),
                _ => None,
            };
            match (names.find(field), value) {
                (Some(field), Some(value)) => fields.push((field, value)),
                _ => exact = false,
            }
        }
        found.push(crate::model::Watch {
            aggregate: aggregate.name,
            state: fields,
            exact,
            said,
        });
    }
    found
}

/// Why each of the model's checks is not proved, where a reason was found: one for each
/// of `model.checks`, in order. Said of a rule that is left `checked`. Where the solver
/// did not say a rule is kept, it is asked for a state and a command that would break it:
/// a state the rules proved allow, which need not be one that is ever reached.
pub fn unproved(model: &Model, solver: &str, of: &[usize]) -> Vec<Option<Told>> {
    let all = WHY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let place = |name: Sym| model.aggregates.iter().position(|one| one.name == name);
    let found: Vec<Option<(&Reason, Option<Sym>)>> = (0..model.checks.len())
        .map(|at| {
            if !of.contains(&at) {
                return None;
            }
            // What stops every proof of its aggregate stops this one first.
            let whole = place(model.checks[at].of).map(Whom::Aggregate);
            all.iter()
                .find(|(whom, _)| Some(*whom) == whole)
                .or_else(|| all.iter().find(|(whom, _)| *whom == Whom::Check(at)))
                .map(|(_, reason)| (reason, Some(model.checks[at].of)))
        })
        .collect();
    let mut all = reported(model, solver, found);
    // A rule of an aggregate whose whole numbers are any at all says so, and what to do.
    let loose = LOOSE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    for (at, said) in all.iter_mut().enumerate() {
        let Some(said) = said else { continue };
        let Some((_, by, _)) =
            place(model.checks[at].of).and_then(|of| loose.iter().find(|(known, _, _)| *known == of))
        else {
            continue;
        };
        // The state the solver gave is of numbers that are any at all: it is no example of
        // what the real code does, and is not said.
        if let Some((first, _)) = said.text.split_once('\n') {
            said.text = first.to_string();
        }
        said.text.push_str(&rounds(model, model.checks[at].of, *by));
        said.why.reason = Code::UnboundedWholeNumber.text();
        said.why.example.state = None;
        said.why.example.input = None;
        said.why.fixes = bounds(model, *by);
    }
    all
}

/// A reason as it is reported: in words, and as data.
pub struct Told {
    pub text: String,
    pub why: crate::model::Why,
}

/// What to give a most, for whole numbers to stay exact: each whole number a command takes
/// that its schema gives none.
fn bounds(model: &Model, by: Option<Sym>) -> Vec<crate::model::Fix> {
    let names = &model.program.names;
    let (stride, _) = STRIDES[STRIDES.len() - 1];
    let commands = model
        .aggregates
        .iter()
        .flat_map(|aggregate| &aggregate.commands)
        .chain(model.decisions.iter().map(|decision| &decision.command));
    let mut fixes = Vec::new();
    for command in commands.filter(|command| Some(command.class) == by) {
        let Some(Type::Struct { fields, .. }) = &command.input else {
            continue;
        };
        for (field, ty) in fields {
            if let Type::Num {
                int: true,
                max: None,
                xmax: None,
                ..
            } = ty
            {
                fixes.push(crate::model::Fix::Bound {
                    command: names.text(command.class).to_string(),
                    field: field.clone(),
                    check: format!("Schema.isLessThanOrEqualTo({stride})"),
                });
            }
        }
    }
    fixes.push(crate::model::Fix::Rewrite {
        at: None,
        instead: Some("refuse in `decide` what would take a whole number past a limit".to_string()),
    });
    fixes
}

/// What is said with a rule left unproved of an aggregate whose whole numbers a step can
/// take past the ones JavaScript holds exactly.
fn rounds(model: &Model, aggregate: Sym, by: Option<Sym>) -> String {
    let names = &model.program.names;
    let by = by.map_or("a step".to_string(), |by| names.text(by).to_string());
    let (stride, _) = STRIDES[STRIDES.len() - 1];
    format!(
        "\nthe whole numbers {} holds are taken to be any at all: {by} can take one more than {stride} past the largest the instance held, and nothing stops it short of {SAFE}, past which JavaScript rounds\nto have them exact, say the most {by} is given (`Schema.isLessThanOrEqualTo`, at most {stride}), or refuse in `decide` what would take one past a limit",
        names.text(aggregate)
    )
}

/// Why each of the model's own rules, and then each of its relations, is not proved, where
/// a reason was found: `rules` and `relations` are the ones left `checked`, by their place.
pub fn unproved_whole(
    model: &Model,
    solver: &str,
    rules: &[usize],
    relations: &[usize],
) -> (Vec<Option<Told>>, Vec<Option<Told>>) {
    let all = WHY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let of = |whom: Whom| {
        all.iter()
            .find(|(known, _)| *known == whom)
            .map(|(_, reason)| reason)
    };
    let mut found: Vec<Option<(&Reason, Option<Sym>)>> = (0..model.rules.len())
        .map(|at| {
            rules
                .contains(&at)
                .then(|| of(Whom::Rule(at)))
                .flatten()
                .map(|reason| (reason, None))
        })
        .collect();
    found.extend((0..model.relations.len()).map(|at| {
        if !relations.contains(&at) {
            return None;
        }
        // What stops every proof of an aggregate it is over stops this one too.
        of(Whom::Relation(at))
            .or_else(|| {
                model.relations[at].over.iter().find_map(|(_, over)| {
                    let place = model.aggregates.iter().position(|one| one.name == *over)?;
                    of(Whom::Aggregate(place))
                })
            })
            .map(|reason| (reason, None))
    }));
    let mut all = reported(model, solver, found);
    let related = all.split_off(model.rules.len());
    (all, related)
}

/// Each reason as it is reported: one the solver left open is asked for an example. With
/// each reason goes the aggregate the rule is of, where it is of one.
fn reported(model: &Model, solver: &str, found: Vec<Option<(&Reason, Option<Sym>)>>) -> Vec<Option<Told>> {
    use crate::model::{At, Example, Fix, Why};
    let names = &model.program.names;
    let texts: Vec<&str> = found
        .iter()
        .filter_map(|reason| match reason {
            Some((Reason::Open { text, .. }, _)) => Some(text.as_str()),
            _ => None,
        })
        .collect();
    let mut models = examples(solver, &texts).into_iter();
    found
        .into_iter()
        .map(|reason| {
            let (reason, of) = reason?;
            let aggregate = of
                .filter(|of| model.aggregates.iter().any(|one| one.name == *of))
                .map(|of| names.text(of).to_string());
            Some(match reason {
                Reason::Said(code, said) => {
                    let at = crate::feedback::at(model, said);
                    let fixes = match code {
                        Code::StartsFalse => aggregate
                            .clone()
                            .map(|aggregate| Fix::Initial { aggregate })
                            .into_iter()
                            .collect(),
                        Code::SolverGaveUp => vec![Fix::Solver],
                        Code::UnboundedWholeNumber => vec![Fix::Rewrite {
                            at: None,
                            instead: Some(
                                "give the whole numbers the commands take a most, or refuse in `decide` what would take one past a limit"
                                    .to_string(),
                            ),
                        }],
                        _ => vec![Fix::Rewrite {
                            instead: Some(crate::feedback::followed(
                                at.as_ref().map_or(said.as_str(), |at| at.code.as_str()),
                            )),
                            at: at.clone(),
                        }],
                    };
                    let text = match &at {
                        Some(At { file, line, .. }) => {
                            let (before, code) = said.split_once("line ").unwrap_or((said, ""));
                            let code = code.split_once(", ").map_or(code, |(_, code)| code);
                            format!("{before}{file}:{line}: {code}")
                        }
                        None => said.clone(),
                    };
                    Told {
                        text,
                        why: Why {
                            reason: code.text(),
                            example: Example {
                                by: crate::feedback::whose(said),
                                ..Example::default()
                            },
                            at,
                            fixes,
                            ..Why::default()
                        },
                    }
                }
                Reason::Open { by, text, schema, way } => {
                    let by = by.map_or("a step".to_string(), |by| names.text(by).to_string());
                    let kept = if *schema {
                        "leave a state its schema allows"
                    } else {
                        "keep it"
                    };
                    let mut said = format!("{by} is not shown to {kept}");
                    let mut why = Why {
                        reason: if *schema {
                            Code::SchemaNotKept.text()
                        } else {
                            Code::NotInductive.text()
                        },
                        example: Example {
                            by: Some(by.clone()),
                            way: way.clone(),
                            ..Example::default()
                        },
                        ..Why::default()
                    };
                    match models.next().flatten() {
                        Some(model) => {
                            let (state, command) = example(text, &model);
                            let mut from = Vec::new();
                            if !state.is_empty() {
                                from.push(format!("a state with {}", state.join(", ")));
                                why.example.state = Some(crate::feedback::fields(&state));
                            }
                            if !command.is_empty() {
                                from.push(format!("a command with {}", command.join(", ")));
                                why.example.input = Some(crate::feedback::fields(&command));
                            }
                            if !from.is_empty() {
                                said.push_str(&format!("\nfrom {}", from.join(", by ")));
                                said.push_str(
                                    "\nthe rules proved allow that state: it need not be one that is reached",
                                );
                            }
                            if *schema {
                                why.fixes.push(Fix::Rewrite {
                                    at: None,
                                    instead: Some(format!(
                                        "refuse in `decide` what would take the state outside what its schema allows, or say in the schema of what {by} is given what it can be"
                                    )),
                                });
                            } else {
                                if let Some(aggregate) = &aggregate {
                                    why.fixes.push(Fix::Declare {
                                        aggregate: aggregate.clone(),
                                        name: None,
                                        rule: None,
                                        excludes: why.example.state.clone(),
                                    });
                                }
                                why.fixes.push(Fix::Search { option: "depth" });
                            }
                        }
                        None => {
                            said.push_str(": the solver gave no answer in time");
                            why.reason = Code::SolverGaveUp.text();
                            why.fixes.push(Fix::Solver);
                        }
                    }
                    Told { text: said, why }
                }
            })
        })
        .collect()
}

/// For each question, a model the solver gave of it: none where it gave no answer.
fn examples(solver: &str, questions: &[&str]) -> Vec<Option<String>> {
    // A question is answered once: asked again beside other questions, a solver may give
    // another example, and a report says one state of a rule wherever it speaks of it.
    static GIVEN: std::sync::Mutex<Vec<(String, Option<String>)>> = std::sync::Mutex::new(Vec::new());
    let known = |question: &str| {
        let given = GIVEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        given
            .iter()
            .find(|(asked, _)| asked == question)
            .map(|(_, model)| model.clone())
    };
    let mut asked: Vec<&str> = Vec::new();
    for question in questions {
        if known(question).is_none() && !asked.contains(question) {
            asked.push(question);
        }
    }
    let answered = examples_asked(solver, &asked);
    {
        let mut given = GIVEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for (question, model) in asked.iter().zip(answered) {
            given.push((question.to_string(), model));
        }
    }
    questions
        .iter()
        .map(|question| known(question).flatten())
        .collect()
}

fn examples_asked(solver: &str, questions: &[&str]) -> Vec<Option<String>> {
    let none = vec![None; questions.len()];
    if questions.is_empty() {
        return none;
    }
    let mut script = String::from("(set-option :timeout 5000)\n");
    for (at, question) in questions.iter().enumerate() {
        script.push_str(&format!("(echo \"; question {at}\")\n(push)\n"));
        script.push_str(question);
        script.push_str("(check-sat)\n(get-model)\n(pop)\n");
    }
    let Some(said) = solved(solver, script) else {
        return none;
    };
    let mut found = none;
    for part in said.split("; question ").skip(1) {
        let Some((at, rest)) = part.split_once('\n') else {
            continue;
        };
        let Ok(at) = at.trim().parse::<usize>() else {
            continue;
        };
        if let (Some(slot), Some(model)) = (found.get_mut(at), rest.trim_start().strip_prefix("sat")) {
            *slot = Some(model.to_string());
        }
    }
    found
}

/// What a decision declares of each change it makes, proved: each by its place among the model's.
/// A decision's rule speaks of one step, so no rule of the states it finds is taken: only
/// what their schemas say, of the aggregates every writer is shown to keep to theirs.
fn proved_by(
    model: &Model,
    decision: &crate::model::Decision,
    solver: &str,
    provable: &[bool],
) -> P<Vec<usize>> {
    let asked: Vec<usize> = (0..model.checks.len())
        .filter(|at| model.checks[*at].of == decision.name)
        .collect();
    if asked.is_empty() {
        return Ok(asked);
    }
    let mut queries = Vec::new();
    let given = Given {
        provable: provable.to_vec(),
        ..Given::default()
    };
    let ran = ways(model, &given, &mut queries, |run, queries| {
        run.decided(decision, &asked, None, queries)
    });
    if ran.is_err() {
        let stopped_at = stopped();
        for at in &asked {
            why(
                Whom::Check(*at),
                Reason::Said(
                    Code::NotFollowed,
                    format!(
                        "the proof stops in {}{}",
                        model.program.names.text(decision.name),
                        stopped_at
                    ),
                ),
            );
        }
    }
    ran?;
    let answered = answers(solver, &queries).ok_or_else(gave_up)?;
    for (query, no) in queries.iter_mut().zip(&answered) {
        if !*no {
            query.by = Some(decision.name);
            open(model, query);
        }
    }
    Ok(asked
        .into_iter()
        .filter(|at| {
            queries
                .iter()
                .zip(&answered)
                .all(|(query, no)| query.check != *at || *no)
        })
        .collect())
}

/// What each way through each command's handler is taken on: the terms the solver would
/// be given, over a command named `command`. A handler that is not followed gives what was
/// read of it before it stopped.
pub fn guarded(model: &Model) -> Vec<Vec<String>> {
    let mut found: Vec<Vec<String>> = Vec::new();
    let mut unused = Vec::new();
    for aggregate in &model.aggregates {
        for command in &aggregate.commands {
            let _ = ways(model, &Given::default(), &mut unused, |run, queries| {
                let _ = run.way(aggregate, command, &[], queries);
                found.push(run.path.clone());
                Ok(())
            });
        }
    }
    for decision in &model.decisions {
        let _ = ways(model, &Given::default(), &mut unused, |run, queries| {
            let _ = run.decided(decision, &[], None, queries);
            found.push(run.path.clone());
            Ok(())
        });
    }
    found
}

/// Ask the solver every question at once: which could be answered no, in order.
/// What the solver said of each question it was asked, by the question: a proof asks the
/// same of the same again and again, while it finds which rules hold together.
static ANSWERED: std::sync::Mutex<Option<rustc_hash::FxHashMap<u128, bool>>> = std::sync::Mutex::new(None);

/// How many questions were asked, and how many of them the solver had not been asked before.
pub static ASKED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
pub static SOLVED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A question as two numbers: the same text is the same question.
fn print_of(text: &str) -> u128 {
    use std::hash::{Hash, Hasher};
    let mut first = rustc_hash::FxHasher::default();
    text.hash(&mut first);
    let mut second = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut second);
    (u128::from(first.finish()) << 64) | u128::from(second.finish())
}

fn answers(solver: &str, queries: &[Query]) -> Option<Vec<bool>> {
    let prints: Vec<u128> = queries.iter().map(|query| print_of(&query.text)).collect();
    ASKED.fetch_add(queries.len(), std::sync::atomic::Ordering::Relaxed);
    // Only what it has not been asked is asked: each of those once.
    let mut fresh: Vec<&Query> = Vec::new();
    {
        let known = ANSWERED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut seen = rustc_hash::FxHashSet::default();
        for (query, print) in queries.iter().zip(&prints) {
            let answered = known.as_ref().is_some_and(|known| known.contains_key(print));
            if !answered && seen.insert(*print) {
                fresh.push(query);
            }
        }
    }
    SOLVED.fetch_add(fresh.len(), std::sync::atomic::Ordering::Relaxed);
    let said = asked(solver, &fresh)?;
    let mut known = ANSWERED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let known = known.get_or_insert_with(Default::default);
    let mut used = USED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let used = used.get_or_insert_with(Default::default);
    let mut kept = String::new();
    for (query, (no, sure, core)) in fresh.iter().zip(said) {
        let print = print_of(&query.text);
        known.insert(print, no);
        // An answer is kept for another run where it is one: giving up in time is not.
        if sure {
            let names: Vec<String> = core.iter().map(usize::to_string).collect();
            let with = if names.is_empty() {
                String::new()
            } else {
                format!(" {}", names.join(","))
            };
            kept.push_str(&format!("{print:032x} {}{with}\n", u8::from(no)));
        }
        if !core.is_empty() {
            used.insert(print, core);
        }
    }
    keep(&kept);
    if queries
        .iter()
        .zip(&prints)
        .any(|(query, print)| sums(&query.text) && known.get(print).copied().unwrap_or(false))
    {
        SUMMED.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    // What followed, followed from the rules nobody declared that the solver named, and
    // from each one said where it is not asked to name it.
    for (query, print) in queries.iter().zip(&prints) {
        if known.get(print).copied() == Some(true) {
            leans_on(query.check, &query.leans);
            if let Some(named) = used.get(print) {
                leans_on(query.check, named);
            }
        }
    }
    prints.iter().map(|print| known.get(print).copied()).collect()
}

/// For each question the solver said no to, the rules nobody declared it named as used.
static USED: std::sync::Mutex<Option<rustc_hash::FxHashMap<u128, Vec<usize>>>> = std::sync::Mutex::new(None);

/// What each thing that followed so far followed from, of the rules nobody declared: what
/// was asked, by the place it is asked under, and the rule, by its place among the model's
/// checks.
static LEANED: std::sync::Mutex<Vec<(usize, usize)>> = std::sync::Mutex::new(Vec::new());

fn leans_on(asked: usize, helpers: &[usize]) {
    if helpers.is_empty() {
        return;
    }
    let mut all = LEANED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    for at in helpers {
        if !all.contains(&(asked, *at)) {
            all.push((asked, *at));
        }
    }
}

/// The rules nobody declared that some proof of something else leaned on, each by its
/// place among the model's checks. One of them that is kept only by another leans on that
/// one too. A rule that is not here is one nothing the model declares needed.
pub fn leaned(model: &Model) -> Vec<usize> {
    let all = LEANED
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let helper = |at: usize| model.checks.get(at).is_some_and(|check| check.helper);
    let mut found: Vec<usize> = Vec::new();
    for (asked, at) in &all {
        if !helper(*asked) && !found.contains(at) {
            found.push(*at);
        }
    }
    let mut at = 0;
    while at < found.len() {
        for (asked, other) in &all {
            if *asked == found[at] && !found.contains(other) {
                found.push(*other);
            }
        }
        at += 1;
    }
    found
}

/// A term said under a name, `(! term :named h3_1)`: the term, and the place among the
/// model's checks of the rule nobody declared that it is.
fn named(term: &str) -> Option<(&str, usize)> {
    let inner = term.strip_prefix("(! ")?.strip_suffix(')')?;
    let (inner, name) = inner.rsplit_once(" :named h")?;
    let (at, count) = name.split_once('_')?;
    if !count.bytes().all(|digit| digit.is_ascii_digit()) {
        return None;
    }
    Some((inner, at.parse().ok()?))
}

/// A term with every name taken off it: `(! term :named h3_1)` is `term`, wherever it is.
fn unnamed(term: &str) -> String {
    let mut text = term.to_string();
    while let Some(at) = text.rfind(" :named h") {
        // The bracket that closes the name, and the one that opened `(! `.
        let Some(close) = text[at..].find(')').map(|close| at + close) else {
            break;
        };
        let (mut depth, mut quoted, mut open) = (0usize, false, None);
        for (place, letter) in text[..at].char_indices().rev() {
            match letter {
                '"' => quoted = !quoted,
                ')' if !quoted => depth += 1,
                '(' if !quoted => {
                    if depth == 0 {
                        open = Some(place);
                        break;
                    }
                    depth -= 1;
                }
                _ => {}
            }
        }
        let Some(open) = open.filter(|open| text[*open..].starts_with("(! ")) else {
            break;
        };
        let inner = text[open + 3..at].to_string();
        text.replace_range(open..=close, &inner);
    }
    text
}

/// The rules nobody declared that are said by name anywhere in a term.
fn names_in(term: &str, into: &mut Vec<usize>) {
    for part in term.split(" :named h").skip(1) {
        let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
        if let Ok(at) = digits.parse::<usize>()
            && !into.contains(&at)
        {
            into.push(at);
        }
    }
}

/// Where answers are kept from one run to the next: a file of one answer a line.
static KEPT: std::sync::Mutex<Option<std::path::PathBuf>> = std::sync::Mutex::new(None);

/// Take up the answers an earlier run kept in a directory, and keep this run's there.
///
/// An answer is kept by the question's text, so it is the answer to that question whatever
/// asks it: a change to a model, or to how the engine writes a question, is another text.
/// Whether a set of assertions can all be true does not depend on the solver that says so.
///
/// Each model keeps its own, under its name: all of a file is read before anything is asked,
/// and what other models asked is of no use to this one. Two of one name share a file, which
/// is as right and only longer.
pub fn remember(directory: &str, model: &str) {
    let directory = std::path::Path::new(directory);
    if std::fs::create_dir_all(directory).is_err() {
        return;
    }
    let named: String = model
        .chars()
        .map(|letter| if letter.is_alphanumeric() { letter } else { '_' })
        .collect();
    let file = directory.join(format!("{named}.answers"));
    if let Ok(text) = std::fs::read_to_string(&file) {
        let mut known = ANSWERED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let known = known.get_or_insert_with(Default::default);
        for line in text.lines() {
            // A line another run was cut off in the middle of is no answer.
            let Some((print, no)) = line.split_once(' ') else {
                continue;
            };
            let (Ok(print), true) = (u128::from_str_radix(print, 16), print.len() == 32) else {
                continue;
            };
            // With a no, after it: the rules nobody declared the solver named as used.
            let (no, core) = no.split_once(' ').unwrap_or((no, ""));
            match no {
                "0" => known.insert(print, false),
                "1" => known.insert(print, true),
                _ => continue,
            };
            let core: Vec<usize> = core.split(',').filter_map(|at| at.parse().ok()).collect();
            if !core.is_empty() {
                let mut used = USED.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                used.get_or_insert_with(Default::default).insert(print, core);
            }
        }
    }
    *KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(file);
}

/// Add lines to the answers kept. Each is written whole, at the end, so two runs that keep
/// at once leave both their answers.
fn keep(lines: &str) {
    if lines.is_empty() {
        return;
    }
    let kept = KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(file) = kept.as_ref() else { return };
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(file) {
        let _ = file.write_all(lines.as_bytes());
    }
}

/// What the solver said of one question: whether it said no, whether what it said is an
/// answer and not that it gave up, and the rules nobody declared it named as what the no
/// follows from.
type Answer = (bool, bool, Vec<usize>);

/// The fewest questions worth a solver of their own: starting one costs what it takes to
/// answer about this many.
const SHARE: usize = 24;

/// Ask the solver each question, for each in order what it said.
///
/// No question rests on another, so they are shared out among as many solvers as there are
/// processors, each given every so many: ones beside each other are often as hard.
fn asked(solver: &str, queries: &[&Query]) -> Option<Vec<Answer>> {
    // Which assertions a no follows from is asked only where some are said by name: of all
    // the questions or of none, however they are shared out.
    let named = queries.iter().any(|query| query.text.contains(" :named h"));
    let processors = std::thread::available_parallelism().map_or(1, usize::from);
    let shares = queries.len().div_ceil(SHARE).clamp(1, processors);
    if shares == 1 {
        return asked_of_one(solver, queries, named);
    }
    let said: Vec<Option<Vec<Answer>>> = std::thread::scope(|scope| {
        let running: Vec<_> = (0..shares)
            .map(|share| {
                let mine: Vec<&Query> = queries.iter().skip(share).step_by(shares).copied().collect();
                scope.spawn(move || asked_of_one(solver, &mine, named))
            })
            .collect();
        running.into_iter().map(|one| one.join().ok().flatten()).collect()
    });
    let mut said = said
        .into_iter()
        .map(|one| one.map(Vec::into_iter))
        .collect::<Option<Vec<_>>>()?;
    (0..queries.len()).map(|at| said[at % shares].next()).collect()
}

/// Ask one solver each question, in order.
fn asked_of_one(solver: &str, queries: &[&Query], named: bool) -> Option<Vec<Answer>> {
    if queries.is_empty() {
        return Some(Vec::new());
    }
    let names = |query: &Query| query.text.contains(" :named h");
    let mut script = String::from("(set-option :timeout 5000)\n");
    if named {
        script.push_str("(set-option :produce-unsat-cores true)\n");
        // The fewest it can do with: a rule it could have done without is not one a proof
        // leans on, and each one named is a proof had again to find out.
        script.push_str("(set-option :smt.core.minimize true)\n");
    }
    for (at, query) in queries.iter().enumerate() {
        script.push_str(&format!("(echo \"; question {at}\")\n(push)\n"));
        script.push_str(&query.text);
        script.push_str("(check-sat)\n");
        if names(query) {
            script.push_str("(get-unsat-core)\n");
        }
        script.push_str("(pop)\n");
    }
    let said = solved(solver, script)?;
    let mut found = Vec::new();
    for (at, part) in said.split("; question ").skip(1).enumerate() {
        let (place, rest) = part.split_once('\n')?;
        // One answer for each question, in order, or the solver said something this does not read.
        if place.trim().parse::<usize>().ok() != Some(at) {
            return None;
        }
        let (answer, core) = rest.trim_start().split_once('\n').unwrap_or((rest.trim(), ""));
        let no = answer.trim() == "unsat";
        let mut used = Vec::new();
        if no {
            for name in core.split(|c: char| c == '(' || c == ')' || c.is_whitespace()) {
                if let Some(at) = name
                    .strip_prefix('h')
                    .and_then(|rest| rest.split_once('_'))
                    .and_then(|(at, _)| at.parse::<usize>().ok())
                    && !used.contains(&at)
                {
                    used.push(at);
                }
            }
        }
        found.push((no, matches!(answer.trim(), "unsat" | "sat"), used));
    }
    (found.len() == queries.len()).then_some(found)
}

/// What the solver says of a script: every question of it is asked here, and nowhere else.
///
/// The solver is the one built into this program where it was built with one (`linked`),
/// unless the request names a program. Otherwise it is that program, started once for the
/// script and given it to read.
pub(crate) fn solved(solver: &str, script: String) -> Option<String> {
    // Nothing is taken for a number of another kind, or for a number at all where it is a
    // truth: some solvers do that unasked and some do not, and what a question that mixes them
    // says is not what was meant. Every one of them says then that it cannot read it.
    //
    // It is said after the options the script starts with: a solver that has begun takes no
    // more of some of those, and this one has it begin.
    let options: usize = script
        .split_inclusive('\n')
        .take_while(|line| line.starts_with("(set-option "))
        .map(str::len)
        .sum();
    let (options, asked) = script.split_at(options);
    let script = format!("{options}(set-option :int-real-coercions false)\n{asked}");
    let said = read_by(solver, script)?;
    for line in said.lines() {
        // No model of a question that cannot hold is asked for as a matter of course.
        if line.starts_with("(error ")
            && !line.contains("model is not available")
            && !line.contains("unsat core is not available")
        {
            let mut unread = UNREAD.lock().unwrap_or_else(|held| held.into_inner());
            let line = line.to_string();
            if unread.len() < 8 && !unread.contains(&line) {
                unread.push(line);
            }
        }
    }
    Some(said)
}

/// What the solver said it could not read of what it was asked, each once and the first
/// few. A question is written by the engine, so each is a fault of the engine: what was
/// asked is then not answered, nothing is proved by it, and the report says so.
static UNREAD: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// What the solver could not read so far, taken: the next asked starts with none.
pub fn unread_by_the_solver() -> Vec<String> {
    std::mem::take(&mut *UNREAD.lock().unwrap_or_else(|held| held.into_inner()))
}

fn read_by(solver: &str, script: String) -> Option<String> {
    #[cfg(feature = "linked")]
    if solver == LINKED {
        return crate::linked::eval(&script);
    }
    // The program, and what it is given before what it reads: each part after a tab.
    let mut parts = solver.split('\t');
    let mut child = Process::new(parts.next().unwrap_or("z3"))
        .args(parts)
        .arg("-in")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    // Written from another thread: the solver answers as it reads, and a pipe holds only so much.
    let writer = std::thread::spawn(move || stdin.write_all(script.as_bytes()));
    let output = child.wait_with_output().ok()?;
    writer.join().ok()?.ok()?;
    String::from_utf8(output.stdout).ok()
}

/// The name a request's solver has where it is the one built in.
pub const LINKED: &str = "linked";

/// For whoever is finding out why a rule is not proved: said only where asked for.
fn note(what: &str) {
    if std::env::var_os("SYMBOLIC_PROOFS").is_some() {
        eprintln!("; {what}");
    }
}

/// The place of the question of whether an aggregate's whole numbers stay ones held exactly.
fn exact_of(model: &Model, aggregate: Sym) -> usize {
    usize::MAX / 4
        + model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate)
            .unwrap_or(0)
}

/// The place of the question of whether a step takes an aggregate's whole numbers no more
/// than a stride past what the instance held.
fn grown_of(model: &Model, aggregate: Sym, tier: usize) -> usize {
    usize::MAX / 8
        + tier * GROWN
        + model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate)
            .unwrap_or(0)
}

/// How far apart the places of `grown_of` are from one stride to the next: more than a
/// model has aggregates.
const GROWN: usize = 1 << 20;

/// The furthest a step may take a whole number past the largest its instance held, and
/// the events an instance that starts within the smallest stride is then exact for: a
/// stride times its events is within `SAFE`. The smallest a step keeps to is the one said.
const STRIDES: [(&str, &str); 2] = [("1048576", "4,294,967,296"), ("4294967296", "1,048,576")];

#[cfg(test)]
mod names {
    use super::{named, names_in, text, unnamed, untext};

    #[test]
    fn a_rule_nobody_declared_is_said_under_a_name_and_read_back() {
        assert_eq!(
            named("(! (<= held balance) :named h12_3)"),
            Some(("(<= held balance)", 12))
        );
        // What is not one term under one name is not one.
        assert_eq!(named("(<= held balance)"), None);
        assert_eq!(named("(and (! a :named h1_1) b)"), None);
        assert_eq!(named("(! a :named other)"), None);
    }

    #[test]
    fn a_text_is_written_for_the_solver_in_halves_and_read_back() {
        assert_eq!(text("a \"b\""), "\"a \"\"b\"\"\"");
        assert_eq!(text("\\u{41}"), "\"\\u{5c}u{41}\"");
        assert_eq!(text("😀"), "\"\\u{d83d}\\u{de00}\"");
        for said in [
            "",
            "a",
            "\"",
            "\"\"",
            "\\u{41}",
            "\\u0041",
            "\n",
            "é\u{ffff}😀",
            "\\",
        ] {
            let written = text(said);
            assert_eq!(untext(&written[1..written.len() - 1]), said);
        }
    }

    #[test]
    fn a_name_is_taken_off_wherever_it_is() {
        assert_eq!(unnamed("(! (<= a b) :named h1_1)"), "(<= a b)");
        assert_eq!(
            unnamed("(=> g (and (! (<= a b) :named h1_1) (! (>= c 0) :named h2_2)))"),
            "(=> g (and (<= a b) (>= c 0)))"
        );
        // One inside another, and a bracket inside a text.
        assert_eq!(unnamed("(! (or (! p :named h1_1) q) :named h2_2)"), "(or p q)");
        assert_eq!(unnamed("(! (= s \"a)b\") :named h3_1)"), "(= s \"a)b\")");
        assert_eq!(unnamed("(<= a b)"), "(<= a b)");
    }

    #[test]
    fn the_rules_said_by_name_in_a_term_are_found() {
        let mut found = Vec::new();
        names_in(
            "(=> (! a :named h4_1) (and (! b :named h11_2) (! c :named h4_3)))",
            &mut found,
        );
        assert_eq!(found, vec![4, 11]);
    }
}

#[cfg(test)]
mod strides {
    use super::STRIDES;

    /// The largest whole number JavaScript holds exactly.
    const SAFE: u128 = (1 << 53) - 1;

    /// An instance that starts within the smallest stride, and that no step takes more than
    /// a stride past the largest it held, is within `SAFE` after the events the report says.
    #[test]
    fn a_stride_is_exact_for_the_events_it_says() {
        let start: u128 = STRIDES[0].0.parse().unwrap();
        for (stride, events) in STRIDES {
            let stride: u128 = stride.parse().unwrap();
            let events: u128 = events.replace(',', "").parse().unwrap();
            assert!(
                start + stride * events <= SAFE,
                "{stride} a step for {events} events"
            );
        }
    }
}

/// The bounds a schema holds a `bigint` to, each with how a value is held to it. A bound
/// that is not a whole number written out is left out: what is proved then holds of more.
fn big_bounds(
    min: &Option<String>,
    max: &Option<String>,
    xmin: &Option<String>,
    xmax: &Option<String>,
) -> Vec<(String, &'static str)> {
    [(min, ">="), (max, "<="), (xmin, ">"), (xmax, "<")]
        .into_iter()
        .filter_map(|(bound, operator)| {
            let whole: Whole = bound.as_deref()?.parse().ok()?;
            Some((whole_term(&whole), operator))
        })
        .collect()
}

/// The functions of `effect/BigDecimal` a proof reads of a decimal the solver knows.
const DECIMALS: &[&str] = &[
    "sum",
    "subtract",
    "multiply",
    "negate",
    "abs",
    "sign",
    "isZero",
    "isNegative",
    "isPositive",
    "Order",
    "Equivalence",
    "equals",
    "isLessThan",
    "isLessThanOrEqualTo",
    "isGreaterThan",
    "isGreaterThanOrEqualTo",
    "min",
    "max",
    "clamp",
    "between",
];

/// A whole number of any size as the solver writes it.
fn whole_term(whole: &Whole) -> String {
    if whole.sign() == num_bigint::Sign::Minus {
        format!("(- {})", -whole)
    } else {
        whole.to_string()
    }
}

/// Every whole number a value holds that is a name for one.
fn whole_numbers(value: &S, found: &mut Vec<String>) {
    match value {
        S::Num(term, true) => {
            if !found.contains(term) {
                found.push(term.clone());
            }
        }
        S::Obj(obj) => obj
            .fields
            .iter()
            .for_each(|(_, inner)| whole_numbers(inner, found)),
        S::Arr(items) => items.iter().for_each(|item| whole_numbers(item, found)),
        S::List(list) => list.items.iter().for_each(|item| whole_numbers(item, found)),
        _ => {}
    }
}

/// Whether every number a value holds is within a stride of nothing.
fn small(value: &Value) -> bool {
    match value {
        Value::Num(number) => number.abs() <= 1_048_576.0,
        Value::Obj(obj) => obj.fields.iter().all(|(_, inner)| small(inner)),
        Value::Arr(items) => items.iter().all(small),
        _ => true,
    }
}

/// Whether every number in what broke a rule is within a stride of nothing.
pub fn small_fault(fault: &crate::model::Fault) -> bool {
    match fault {
        crate::model::Fault::Step {
            before,
            after,
            command,
            events,
            ..
        } => [before, after]
            .into_iter()
            .chain(command)
            .chain(events)
            .all(small),
        crate::model::Fault::Held(held) => held.iter().all(|(_, value)| small(value)),
    }
}

/// Where a writer is not shown to leave whole numbers held exactly: the aggregate by its
/// place, what was being run, and what the solver was asked. The first found for each.
static INEXACT: std::sync::Mutex<Vec<(usize, Option<Sym>, String)>> = std::sync::Mutex::new(Vec::new());

/// The aggregates whose whole numbers no step is shown to keep exact, each by its place:
/// what was not shown, to say with every rule of it left unproved. A proof of one takes
/// its whole numbers to be any at all.
static LOOSE: std::sync::Mutex<Vec<(usize, Option<Sym>, String)>> = std::sync::Mutex::new(Vec::new());

/// Whether an aggregate's whole numbers are taken to be any at all. Told to take whole
/// numbers as exact, none is.
fn loosed(model: &Model, aggregate: Sym) -> bool {
    if LENIENT.load(std::sync::atomic::Ordering::Relaxed) {
        return false;
    }
    let all = LOOSE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    all.iter()
        .any(|(at, _, _)| model.aggregates[*at].name == aggregate)
}

/// Whether what was proved may lean on whole numbers being exact: some were worked out as if
/// they are, or a step of some aggregate is not shown to leave its own so.
pub fn any_leaning() -> bool {
    TAKEN_EXACT.load(std::sync::atomic::Ordering::Relaxed)
        || SUMMED.load(std::sync::atomic::Ordering::Relaxed)
        || !INEXACT
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .is_empty()
}

/// The aggregates whose whole numbers are not shown to stay exact, by their place.
pub fn loose() -> Vec<usize> {
    LOOSE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .iter()
        .map(|(at, _, _)| *at)
        .collect()
}

/// Whether an aggregate's whole numbers stay exact only for as many events as the report
/// says no instance records: some step is not shown to keep them so whatever it finds, and
/// every step is shown to take none further than a stride.
fn strided(model: &Model, aggregate: Sym) -> bool {
    if LENIENT.load(std::sync::atomic::Ordering::Relaxed) || loosed(model, aggregate) {
        return false;
    }
    let all = INEXACT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    all.iter()
        .any(|(at, _, _)| model.aggregates[*at].name == aggregate)
}

/// Whether some aggregate's whole numbers are not shown to stay exact.
pub fn any_inexact() -> bool {
    !LOOSE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .is_empty()
}

/// The smallest stride every step of an aggregate was last shown to keep to, by their places.
static GROWS: std::sync::Mutex<Vec<(usize, usize)>> = std::sync::Mutex::new(Vec::new());

/// Each view a policy or a saga reads, said as what is taken for granted of it.
///
/// The built-in search gives a view an event as a step of its own, so a reaction can read
/// the view before or after. A model written out for a model checker runs a reaction with
/// the view holding every event recorded so far.
/// A platform does not promise that: a view is given an event a moment after the instance
/// records it, unless the command asked to wait, so what reacts to one event can read a
/// view that has not had the next. A rule that leans on what the reaction read is then one
/// the real model can break and no search here does.
pub fn read_as_caught_up(model: &Model) -> Vec<String> {
    let program = &model.program;
    let names = &program.names;
    let mut said = Vec::new();
    for view in &model.views {
        let mut readers: Vec<&str> = program
            .module
            .layers
            .iter()
            .filter(|(_, built)| mentions(built, view.name))
            .map(|(reaction, _)| names.text(*reaction))
            .collect();
        readers.sort_unstable();
        readers.dedup();
        if readers.is_empty() {
            continue;
        }
        said.push(format!(
            "{} holds every event recorded when {} {} it: a platform gives a view an event a moment after it is recorded, so one read then may be behind, and a rule that rests on what was read is not held to that",
            names.text(view.name),
            readers.join(", "),
            if readers.len() == 1 { "reads" } else { "read" },
        ));
    }
    said
}

/// What the proofs had take for granted of whole numbers, where they lean on it: for each
/// aggregate something is proved of, a writer not shown to keep its whole numbers ones
/// JavaScript holds exactly, with a state and a command the solver gave.
///
/// `loose` names the aggregates to say it of, by their place, where that is known already.
pub fn assumed(model: &Model, solver: &str, proved: &[bool], loose: Option<&[usize]>) -> Vec<String> {
    let names = &model.program.names;
    let found: Vec<(usize, Option<Sym>, String)> = INEXACT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .iter()
        .filter(|(at, _, _)| {
            let aggregate = model.aggregates[*at].name;
            if let Some(loose) = loose {
                return loose.contains(at);
            }
            !loosed(model, aggregate)
                && model
                    .checks
                    .iter()
                    .zip(proved)
                    .any(|(check, proved)| *proved && check.of == aggregate)
        })
        .cloned()
        .collect();
    let texts: Vec<&str> = found.iter().map(|(_, _, text)| text.as_str()).collect();
    let models = examples(solver, &texts);
    let sums = (loose.is_none() && SUMMED.load(std::sync::atomic::Ordering::Relaxed)).then(|| {
        format!("what is added up over a list, or over every instance, never comes to more than {SAFE}, nor does it on the way: JavaScript rounds past that")
    });
    found
        .iter()
        .zip(models)
        .map(|((at, by, text), model_of)| {
            let aggregate = names.text(model.aggregates[*at].name);
            let by = by.map_or("a step".to_string(), |by| names.text(by).to_string());
            let mut said = if LENIENT.load(std::sync::atomic::Ordering::Relaxed) {
                format!(
                    "the whole numbers {aggregate} holds stay ones JavaScript holds exactly, none past {SAFE}: {by} is not shown to keep them so"
                )
            } else {
                // Proved all the same: no step takes one further than a stride.
                let stride = GROWS
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .iter()
                    .find(|(known, _)| known == at)
                    .map_or(STRIDES.len() - 1, |(_, stride)| *stride);
                let (stride, events) = STRIDES[stride];
                return format!(
                    "no instance of {aggregate} records {events} events: no step takes a whole number it holds more than {stride} past the largest it held, so until then each is one JavaScript holds exactly"
                );
            };
            if let Some(model_of) = model_of {
                let (state, command) = example(text, &model_of);
                let mut from = Vec::new();
                if !state.is_empty() {
                    from.push(format!("a state with {}", state.join(", ")));
                }
                if !command.is_empty() {
                    from.push(format!("a command with {}", command.join(", ")));
                }
                if !from.is_empty() {
                    said.push_str(&format!(", from {}", from.join(", by ")));
                }
            }
            if loose.is_some() {
                let (stride, _) = STRIDES[STRIDES.len() - 1];
                said.push_str(&format!(
                    ": to have it shown, say the most {by} is given (`Schema.isLessThanOrEqualTo`, at most {stride}), or refuse in `decide` what would take one past a limit"
                ));
            }
            said
        })
        .chain(sums)
        .collect()
}

/// The place of the question every proof of an aggregate rests on: that whatever records
/// on it leaves a state its schema allows.
fn schema_of(model: &Model, aggregate: Sym) -> usize {
    usize::MAX
        - model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate)
            .unwrap_or(0)
}

/// The first field of a state that a proof does not read, by its path.
fn unread(ty: &Type) -> Option<String> {
    match ty {
        Type::Any => Some(String::new()),
        Type::Struct { fields, .. } => fields.iter().find_map(|(key, ty)| {
            unread(ty).map(|rest| {
                if rest.is_empty() {
                    key.clone()
                } else {
                    format!("{key}.{rest}")
                }
            })
        }),
        Type::Union { of } => of.iter().find_map(unread),
        _ => None,
    }
}

/// The rules aggregates declare of their states and their changes that are proved, each by
/// its place among the model's.
///
/// The rules taken as holding of any state are the ones that hold of where an instance
/// starts, less each one some writer is not shown to keep. A writer is one of the
/// aggregate's own commands, or a decision that records on it. A rule is assumed only
/// while every rule assumed with it is kept, so what is left proves itself. An aggregate
/// a writer cannot be run for, or is not shown to leave in a state its schema allows, has
/// nothing proved of it.
fn proved_of(model: &Model, solver: &str) -> (Vec<usize>, Vec<usize>, Vec<bool>, Vec<usize>) {
    let strict = !LENIENT.load(std::sync::atomic::Ordering::Relaxed);
    let program = &model.program;
    let mut blank = Run {
        model,
        program,
        decisions: Vec::new(),
        at: 0,
        declared: Vec::new(),
        path: Vec::new(),
        fresh: 0,
        depth: 0,
        contexts: Vec::new(),
        given: Given::default(),
        more: false,
        spell: false,
        quiet: false,
        forked: false,
        sends: None,
        started: Vec::new(),
        rewritten: None,
        rebuilt: None,
        chain: None,
        earning: None,
        landed: Vec::new(),
        earned: Vec::new(),
        cause: None,
        first: false,
        strict: Vec::new(),
        loose: false,
        lax: false,
        writes: Vec::new(),
        forks: 0,
        chosen: 0,
        fold: false,
        threw: false,
        still: false,
        wide: Vec::new(),
        rejected: None,
        noted: None,
        reading: None,
        trail: Vec::new(),
        rows: None,
        late: false,
        sparse: Vec::new(),
        held_rows: false,
        fewer: Vec::new(),
        others: Vec::new(),
        generic: Vec::new(),
        finals: None,
        awaits: Awaits::Never,
        waited: None,
        given_waits: Vec::new(),
        signals: Vec::new(),
        scheduled: Vec::new(),
        unknown: Vec::new(),
        mapped: Vec::new(),
        wholes: Vec::new(),
        origins: Vec::new(),
        typed: Vec::new(),
        lists: Lists::default(),
        parts: Vec::new(),
        steps: None,
        named: 0,
    };
    // Every instance starts in a state the schema allows, or no proof has a place to start.
    let mut provable: Vec<bool> = model
        .aggregates
        .iter()
        .enumerate()
        .map(|(at, aggregate)| {
            let name = program.names.text(aggregate.name);
            let stops = match &aggregate.state {
                _ if !aggregate.closed => Some(format!(
                    "something the proof is not told of can record on {name}"
                )),
                None => Some(format!("{name} declares no schema for its state")),
                Some(state) => match blank.fits(&S::Val(aggregate.initial.clone()), state) {
                    Ok(Some(goals)) if goals.is_empty() => None,
                    Ok(_) => Some(format!(
                        "where an instance of {name} starts is not a state its schema allows"
                    )),
                    Err(_) => Some(match unread(state) {
                        Some(field) => format!(
                            "the state of {name} has a field the proof does not read: {field} is a list, or of some other kind a proof does not follow"
                        ),
                        None => format!(
                            "where an instance of {name} starts holds a number a proof does not follow: NaN or an infinity"
                        ),
                    }),
                },
            };
            match stops {
                Some(stops) => {
                    why(Whom::Aggregate(at), Reason::Said(Code::NotFollowed, stops));
                    false
                }
                None => true,
            }
        })
        .collect();
    let place = |name: Sym| model.aggregates.iter().position(|one| one.name == name);
    let without = WITHOUT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let mut assumed: Vec<usize> = (0..model.checks.len())
        .filter(|at| {
            let check = &model.checks[*at];
            if without.contains(at) {
                return false;
            }
            let Some(aggregate) = place(check.of).filter(|at| provable[*at]) else {
                return false;
            };
            if check.transition {
                return false;
            }
            let held = program.call(
                &check.rule,
                vec![model.aggregates[aggregate].initial.clone()],
                0,
                &mut None,
            );
            match held {
                Ok(held) if held.truthy() => true,
                Ok(_) => {
                    why(
                        Whom::Check(*at),
                        Reason::Said(
                            Code::StartsFalse,
                            "it does not hold of where an instance starts".to_string(),
                        ),
                    );
                    false
                }
                Err(_) => {
                    why(
                        Whom::Check(*at),
                        Reason::Said(
                            Code::NotFollowed,
                            "the rule has code a proof does not follow".to_string(),
                        ),
                    );
                    false
                }
            }
        })
        .collect();
    // A rule is tried only where it runs: one the engine does not run on names for values
    // would stop the proof of everything its aggregate declares. Where the commands are run
    // with no rule asked of them and not with this one, it is the rule that is not run.
    let alone = |rules: &[usize], aggregate: &Aggregate| {
        questions(
            model,
            aggregate,
            &Given {
                provable: provable.clone(),
                solver: solver.to_string(),
                ..Given::default()
            },
            rules,
        )
        .is_ok()
    };
    let runs: Vec<bool> = model
        .aggregates
        .iter()
        .enumerate()
        .map(|(at, aggregate)| provable[at] && alone(&[], aggregate))
        .collect();
    assumed.retain(|at| {
        let check = &model.checks[*at];
        let Some(of) = place(check.of) else {
            return false;
        };
        let aggregate = &model.aggregates[of];
        if check.helper {
            return alone(&[*at], aggregate);
        }
        // Commands that are not run stop every proof of the aggregate, and say so below.
        if !runs[of] || alone(&[*at], aggregate) {
            return true;
        }
        why(
            Whom::Check(*at),
            Reason::Said(
                Code::NotFollowed,
                format!("the proof stops in the rule{}", stopped()),
            ),
        );
        false
    });
    // What each rewrite can change of its aggregate's state. One that is not read, or not
    // followed, could leave anything.
    let mut removed: Vec<usize> = Vec::new();
    let mut besides: Vec<Beside> = Vec::new();
    for unread in &model.unread_rewrites {
        if let Some(at) = place(*unread) {
            note(&format!(
                "a rewrite of {} is not read",
                model.program.names.text(*unread)
            ));
            why(
                Whom::Aggregate(at),
                Reason::Said(
                    Code::NotFollowed,
                    format!(
                        "a rewrite of {} is not read, so no proof speaks for what it leaves",
                        model.program.names.text(*unread)
                    ),
                ),
            );
            provable[at] = false;
        }
    }
    for (nth, rewrite) in model.rewrites.iter().enumerate() {
        let Some(at) = place(rewrite.of).filter(|at| provable[*at]) else {
            continue;
        };
        if rewrite.delete {
            removed.push(at);
            continue;
        }
        match changed(model, &model.aggregates[at], rewrite, solver) {
            // One that leaves every state as it was leaves every rule holding.
            Ok(fields) if fields.is_empty() => {}
            Ok(fields) => besides.push(Beside {
                of: at,
                rewrite: nth,
                measures: match &model.aggregates[at].state {
                    Some(state) => measures(&model.program.names, state, &fields),
                    None => Vec::new(),
                },
                fields,
            }),
            Err(_) => {
                note(&format!(
                    "{} is not followed",
                    model.program.names.text(rewrite.name)
                ));
                why(
                    Whom::Aggregate(at),
                    Reason::Said(
                        Code::NotFollowed,
                        format!(
                            "the proof does not follow the rewrite {}",
                            model.program.names.text(rewrite.name)
                        ),
                    ),
                );
                provable[at] = false;
            }
        }
    }
    for (of, rollup) in &model.compactions {
        if let (Some(at), None) = (place(*of), rollup) {
            note(&format!(
                "a compaction of {} is not read",
                model.program.names.text(*of)
            ));
            why(
                Whom::Aggregate(at),
                Reason::Said(
                    Code::NotFollowed,
                    format!(
                        "a compaction of {} is not read, so no proof speaks for what it leaves",
                        model.program.names.text(*of)
                    ),
                ),
            );
            provable[at] = false;
        }
    }
    assumed.retain(|at| place(model.checks[*at].of).is_some_and(|at| provable[at]));
    // A relation is over two instances, each of an aggregate a proof is being had of: a
    // writer that is not run could leave either anything.
    let mut related: Vec<usize> = (0..model.relations.len())
        .filter(|at| {
            let over = &model.relations[*at].over;
            if over.len() != 2 {
                why(
                    Whom::Relation(*at),
                    Reason::Said(
                        Code::NotFollowed,
                        "a proof of a relation is had only of one over two instances".to_string(),
                    ),
                );
                return false;
            }
            over.iter().all(|(_, of)| {
                let held = place(*of).is_some_and(|at| provable[at]);
                if !held {
                    why(
                        Whom::Relation(*at),
                        Reason::Said(
                            Code::NotFollowed,
                            format!(
                                "nothing is proved of {}, which it is over",
                                model.program.names.text(*of)
                            ),
                        ),
                    );
                }
                held
            })
        })
        .collect();
    // What holds after every event is asked only where a rewrite is followed event by event:
    // every rule to begin with, and the ones some event does not keep are left out.
    let mut each: Vec<Option<Vec<usize>>> = (0..model.aggregates.len())
        .map(|at| {
            besides.iter().any(|one| one.of == at).then(|| {
                let of = model.aggregates[at].name;
                let mine = assumed.iter().filter(|rule| model.checks[**rule].of == of);
                mine.copied().collect()
            })
        })
        .collect();
    loop {
        let mut queries = Vec::new();
        let mut changed = false;
        let given = Given {
            provable: provable.clone(),
            assumed: assumed.clone(),
            related: related.clone(),
            each: each.clone(),
            focus: 0,
            solver: solver.to_string(),
            ..Given::default()
        };
        for at in related.clone() {
            let mut more = Vec::new();
            match ways(model, &given, &mut more, |run, queries| run.based(at, queries)) {
                Ok(()) => queries.extend(more),
                Err(_) => {
                    note(&format!(
                        "{} is not run where an instance is new",
                        model.relations[at].name
                    ));
                    why(
                        Whom::Relation(at),
                        Reason::Said(
                            Code::NotFollowed,
                            format!("the proof stops in the relation{}", stopped()),
                        ),
                    );
                    related.retain(|one| *one != at);
                    changed = true;
                }
            }
        }
        for (at, aggregate) in model.aggregates.iter().enumerate() {
            if !provable[at] {
                continue;
            }
            let mine: Vec<usize> = assumed
                .iter()
                .copied()
                .filter(|rule| model.checks[*rule].of == aggregate.name)
                .collect();
            match questions(model, aggregate, &given, &mine) {
                Ok(more) => queries.extend(more),
                // Asking about each event may be what is not followed: it is left out first.
                Err(_) if each[at].take().is_some() => changed = true,
                Err(_) => {
                    note(&format!(
                        "a command of {} is not run",
                        model.program.names.text(aggregate.name)
                    ));
                    let unrun = UNRUN
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .take();
                    why(
                        Whom::Aggregate(at),
                        Reason::Said(
                            Code::NotFollowed,
                            match unrun {
                                Some(command) => format!(
                                    "the proof stops in {}{}",
                                    model.program.names.text(command),
                                    stopped()
                                ),
                                None => format!(
                                    "the proof does not follow a command of {}",
                                    model.program.names.text(aggregate.name)
                                ),
                            },
                        ),
                    );
                    provable[at] = false;
                    changed = true;
                }
            }
        }
        for (nth, beside) in besides.iter().enumerate() {
            if !provable[beside.of] || each[beside.of].is_none() {
                continue;
            }
            let aggregate = &model.aggregates[beside.of];
            for event in &aggregate.events {
                let mut more = Vec::new();
                let ran = ways(model, &given, &mut more, |run, queries| {
                    run.replayed(
                        aggregate,
                        &model.rewrites[beside.rewrite],
                        event,
                        nth,
                        beside,
                        queries,
                    )
                });
                if ran.is_err() {
                    note(&format!(
                        "{} is not followed event by event",
                        model.program.names.text(model.rewrites[beside.rewrite].name)
                    ));
                    each[beside.of] = None;
                    changed = true;
                    break;
                }
                queries.extend(more);
            }
        }
        let wrote = removed
            .iter()
            .map(|at| (at, None))
            .chain(besides.iter().map(|beside| (&beside.of, Some(beside))));
        for (at, beside) in wrote {
            if !provable[*at] {
                continue;
            }
            let aggregate = &model.aggregates[*at];
            let mine: Vec<usize> = assumed
                .iter()
                .copied()
                .filter(|rule| model.checks[*rule].of == aggregate.name)
                .collect();
            let mut more = Vec::new();
            let ran = ways(model, &given, &mut more, |run, queries| {
                run.rewritten(aggregate, beside, &mine, queries)
            });
            match ran {
                Ok(()) => queries.extend(more),
                Err(_) if each[*at].take().is_some() => changed = true,
                Err(_) => {
                    why(
                        Whom::Aggregate(*at),
                        Reason::Said(
                            Code::NotFollowed,
                            format!(
                                "the proof does not follow a rewrite of {}",
                                model.program.names.text(aggregate.name)
                            ),
                        ),
                    );
                    provable[*at] = false;
                    changed = true;
                }
            }
        }
        for (of, rollup) in &model.compactions {
            let (Some(at), Some(rollup)) = (place(*of).filter(|at| provable[*at]), rollup) else {
                continue;
            };
            let aggregate = &model.aggregates[at];
            let mine: Vec<usize> = assumed
                .iter()
                .copied()
                .filter(|rule| model.checks[*rule].of == aggregate.name)
                .collect();
            let mut more = Vec::new();
            let ran = ways(model, &given, &mut more, |run, queries| {
                run.compacted(aggregate, rollup, &mine, queries)
            });
            match ran {
                Ok(()) => queries.extend(more),
                Err(_) if each[at].take().is_some() => changed = true,
                Err(_) => {
                    note(&format!(
                        "a compaction of {} is not run",
                        model.program.names.text(*of)
                    ));
                    why(
                        Whom::Aggregate(at),
                        Reason::Said(
                            Code::NotFollowed,
                            format!(
                                "the proof does not follow the compaction of {}",
                                model.program.names.text(*of)
                            ),
                        ),
                    );
                    provable[at] = false;
                    changed = true;
                }
            }
        }
        for decision in &model.decisions {
            let reads: Vec<usize> = decision
                .reads
                .iter()
                .filter_map(|(_, aggregate)| place(*aggregate))
                .collect();
            if !reads.iter().any(|at| provable[*at]) {
                continue;
            }
            let mut more = Vec::new();
            let ran = ways(model, &given, &mut more, |run, queries| {
                run.decided(decision, &[], Some((&provable, &assumed)), queries)
            });
            match ran {
                Ok(()) => queries.extend(more),
                Err(_) if reads.iter().any(|at| each[*at].is_some()) => {
                    for at in reads {
                        each[at] = None;
                    }
                    changed = true;
                }
                // A writer that is not run could leave anything.
                Err(_) => {
                    note(&format!("{} is not run", model.program.names.text(decision.name)));
                    let stopped_at = stopped();
                    for at in reads {
                        why(
                            Whom::Aggregate(at),
                            Reason::Said(
                                Code::NotFollowed,
                                format!(
                                    "the proof stops in {}, which records on it{}",
                                    model.program.names.text(decision.name),
                                    stopped_at
                                ),
                            ),
                        );
                        changed |= provable[at];
                        provable[at] = false;
                    }
                }
            }
        }
        if !changed {
            let Some(answered) = answers(solver, &queries) else {
                for at in 0..model.aggregates.len() {
                    why(
                        Whom::Aggregate(at),
                        Reason::Said(
                            Code::SolverGaveUp,
                            "the solver gave no answer: is z3 installed?".to_string(),
                        ),
                    );
                }
                return (
                    Vec::new(),
                    Vec::new(),
                    vec![false; model.aggregates.len()],
                    Vec::new(),
                );
            };
            let kept = |at: usize| {
                queries
                    .iter()
                    .zip(&answered)
                    .all(|(query, no)| query.check != at || *no)
            };
            // Which aggregates' whole numbers stay exact only for so many events is known once
            // asked. What was asked without it is asked again before any rule is given up.
            let mut learned = false;
            for (query, no) in queries.iter().zip(&answered) {
                if !*no {
                    note(&format!("not kept: {}\n{}", query.check, query.text));
                    open(model, query);
                    let exact = query
                        .check
                        .checked_sub(usize::MAX / 4)
                        .filter(|at| *at < model.aggregates.len());
                    // Said of the largest stride: a step that does not keep to that keeps to none.
                    let grown = query
                        .check
                        .checked_sub(usize::MAX / 8 + (STRIDES.len() - 1) * GROWN)
                        .filter(|at| *at < model.aggregates.len());
                    // A step that keeps them exact outright has nothing to answer for.
                    // One that was asked with how far it can have got taken for granted does: it
                    // is taken only where every step keeps to the stride.
                    let grown = grown.filter(|at| {
                        let name = model.aggregates[*at].name;
                        strided(model, name) || !kept(exact_of(model, name))
                    });
                    if let (Some(at), true) = (grown, strict) {
                        let mut all = LOOSE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                        if !all.iter().any(|(known, _, _)| *known == at) {
                            all.push((at, query.by, query.text.clone()));
                            // Everything is asked again, of whole numbers that are any at all.
                            changed = true;
                        }
                    }
                    if let Some(at) = exact {
                        let mut all = INEXACT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                        if !all.iter().any(|(known, _, _)| *known == at) {
                            all.push((at, query.by, query.text.clone()));
                            // Everything is asked again, with that taken of what a step finds.
                            learned |= strict;
                        }
                    }
                }
            }
            if learned {
                continue;
            }
            for (at, aggregate) in model.aggregates.iter().enumerate() {
                let stride = (0..STRIDES.len()).find(|tier| kept(grown_of(model, aggregate.name, *tier)));
                {
                    let mut all = GROWS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                    all.retain(|(known, _)| *known != at);
                    if let Some(stride) = stride {
                        all.push((at, stride));
                    }
                }
                if provable[at] && !kept(schema_of(model, aggregate.name)) {
                    provable[at] = false;
                    changed = true;
                }
            }
            for (at, aggregate) in model.aggregates.iter().enumerate() {
                if each[at].is_some() && !kept(each_schema(model, aggregate.name)) {
                    each[at] = None;
                    changed = true;
                }
            }
            for (nth, beside) in besides.iter_mut().enumerate() {
                if each[beside.of].is_none() {
                    continue;
                }
                let had = beside.measures.len();
                let mut at = 0;
                beside.measures.retain(|_| {
                    at += 1;
                    kept(beside_of(nth, at - 1))
                });
                changed |= beside.measures.len() != had;
            }
            let before = assumed.len() + related.len();
            assumed.retain(|at| kept(*at));
            related.retain(|at| kept(relation_of(*at)));
            for rules in each.iter_mut().flatten() {
                let had = rules.len();
                rules.retain(|at| assumed.contains(at) && kept(each_rule(*at)));
                changed |= rules.len() != had;
            }
            changed |= assumed.len() + related.len() != before;
            if !changed {
                let taken = assumed.clone();
                let mut proved = assumed;
                proved.extend((0..model.checks.len()).filter(|at| {
                    let check = &model.checks[*at];
                    check.transition && place(check.of).is_some_and(|at| provable[at]) && kept(*at)
                }));
                return (proved, related, provable, taken);
            }
        }
        assumed.retain(|at| place(model.checks[*at].of).is_some_and(|at| provable[at]));
        related.retain(|at| {
            model.relations[*at]
                .over
                .iter()
                .all(|(_, of)| place(*of).is_some_and(|at| provable[at]))
        });
    }
}

/// Each word of a state, in the order its fields are held in: a truth, a number or a text,
/// with what the solver knows it as. Nothing where it holds anything else: a list, or
/// something that is there on one way and not on another.
fn words(state: &S) -> Option<Vec<(String, &'static str)>> {
    fn gather(value: &S, out: &mut Vec<(String, &'static str)>) -> Option<()> {
        match value {
            S::Bool(term) => out.push((term.clone(), "Bool")),
            S::Num(term, whole) => out.push((term.clone(), if *whole { "Int" } else { "Real" })),
            S::Big(term) => out.push((term.clone(), "Int")),
            S::Dec(worth, scale) => {
                out.push((worth.clone(), "Real"));
                out.push((scale.clone(), "Int"));
            }
            S::Str(term) => out.push((term.clone(), "String")),
            S::Val(Value::Bool(known)) => out.push((known.to_string(), "Bool")),
            S::Val(Value::Num(known)) => {
                let (term, whole) = number(*known)?;
                out.push((term, if whole { "Int" } else { "Real" }));
            }
            S::Val(Value::Str(known)) => out.push((text(known), "String")),
            S::Obj(obj) => {
                for (_, field) in &obj.fields {
                    gather(field, out)?;
                }
            }
            S::Val(Value::Obj(obj)) => {
                for (_, field) in &obj.fields {
                    gather(&S::Val(field.clone()), out)?;
                }
            }
            _ => return None,
        }
        Some(())
    }
    let mut out = Vec::new();
    gather(state, &mut out)?;
    Some(out)
}

/// The fields that lead to each word of a state, in the order `words` gives them.
fn paths(value: &Value, at: &mut Vec<Sym>, out: &mut Vec<Vec<Sym>>) {
    match value {
        Value::Obj(obj) => {
            for (name, field) in &obj.fields {
                at.push(*name);
                paths(field, at, out);
                at.pop();
            }
        }
        _ => out.push(at.clone()),
    }
}

/// A word as the kind another is: a whole number where a fraction is held is written as one.
fn as_kind(word: &(String, &'static str), kind: &str) -> Option<String> {
    match (word.1, kind) {
        (had, wanted) if had == wanted => Some(word.0.clone()),
        ("Int", "Real") => Some(format!("(to_real {})", word.0)),
        _ => None,
    }
}

/// What is named on a way, as what a clause is said of every value of: `(name Kind)` for
/// each constant. Nothing where something else was declared, which no clause can hold.
fn bound(declared: &[String]) -> Option<String> {
    let mut all = String::new();
    for line in declared {
        let inner = line.strip_prefix("(declare-const ")?.strip_suffix(')')?;
        all.push_str(&format!("({inner}) "));
    }
    Some(all)
}

/// The rules an aggregate declares of one state that no step keeps by itself, and that
/// hold all the same: each by its place among the model's checks.
///
/// A rule every step keeps from any state it holds in is proved by asking that. One that
/// is true only of the states an instance comes to is not: from a state it never stands
/// in, a step breaks it. What it needs is something else that is true of every state
/// reached and that the steps do keep, and nobody wrote that down.
///
/// Here the solver is asked to find it. The aggregate is written out as where an instance
/// starts and each way through each command, from the state before to the state after,
/// and the solver looks for anything that holds at the start, that every step keeps, and
/// that the rule follows from (property-directed reachability, as z3's Spacer does it).
/// Where it finds one, the rule holds of every state reached. Where it does not, or gives
/// up, nothing is said.
///
/// Only an aggregate whose state is the same words on every way is written out so, with
/// nothing else that records on it: no decision, no rewrite and no compaction.
fn kept_by_what_is_found(
    model: &Model,
    provable: &[bool],
    assumed: &[usize],
    solver: &str,
    proved: &[bool],
) -> Vec<usize> {
    let program = &model.program;
    let mut found = Vec::new();
    if !model.decisions.is_empty() {
        return found;
    }
    let without = WITHOUT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    for (place, aggregate) in model.aggregates.iter().enumerate() {
        if !provable.get(place).copied().unwrap_or(false)
            || loosed(model, aggregate.name)
            || model.rewrites.iter().any(|rewrite| rewrite.of == aggregate.name)
            || model.unread_rewrites.contains(&aggregate.name)
            || model.compactions.iter().any(|(of, _)| *of == aggregate.name)
        {
            continue;
        }
        // The rules of one state that hold where an instance starts and are not proved.
        let open: Vec<usize> = (0..model.checks.len())
            .filter(|at| {
                let check = &model.checks[*at];
                check.of == aggregate.name
                    && !without.contains(at)
                    && !check.transition
                    && !check.helper
                    && check.lifted.is_none()
                    && !proved.get(*at).copied().unwrap_or(false)
                    && !assumed.contains(at)
                    && matches!(
                        program.call(&check.rule, vec![aggregate.initial.clone()], 0, &mut None),
                        Ok(held) if held.truthy()
                    )
            })
            .collect();
        if open.is_empty() {
            continue;
        }
        let Some(start) = words(&S::Val(aggregate.initial.clone())) else {
            continue;
        };
        let mut named = Vec::new();
        paths(&aggregate.initial, &mut Vec::new(), &mut named);
        // What is proved of the aggregate already is taken of the state a step finds.
        let mine: Vec<usize> = assumed
            .iter()
            .copied()
            .filter(|at| model.checks[*at].of == aggregate.name)
            .collect();
        let given = Given {
            provable: provable.to_vec(),
            assumed: assumed.to_vec(),
            solver: solver.to_string(),
            ..Given::default()
        };
        let mut steps: Vec<Stepped> = Vec::new();
        let mut unasked = Vec::new();
        let ran = aggregate.commands.iter().all(|command| {
            ways(model, &given, &mut unasked, |run, queries| {
                run.steps = Some(Vec::new());
                let went = run.way(aggregate, command, &mine, queries);
                steps.extend(run.steps.take().unwrap_or_default());
                went
            })
            .is_ok()
        });
        if !ran {
            continue;
        }
        // Every way holds the state as the same words, each of one kind.
        let kinds: Vec<&'static str> = match steps.first() {
            Some(first) => first.before.iter().map(|(_, kind)| *kind).collect(),
            None => start.iter().map(|(_, kind)| *kind).collect(),
        };
        if kinds.is_empty() {
            continue;
        }
        let of_kinds = |words: &[(String, &'static str)]| -> Option<String> {
            if words.len() != kinds.len() {
                return None;
            }
            let mut all = Vec::new();
            for (word, kind) in words.iter().zip(&kinds) {
                all.push(as_kind(word, kind)?);
            }
            Some(all.join(" "))
        };
        let Some(start) = of_kinds(&start) else {
            continue;
        };
        let mut clauses = format!(
            "(set-option :timeout 5000)\n(declare-fun Reached ({}) Bool)\n(assert (Reached {start}))\n",
            kinds.join(" ")
        );
        let mut written = true;
        for step in &steps {
            let (Some(all), Some(before), Some(after)) = (
                bound(&step.declared),
                of_kinds(&step.before),
                of_kinds(&step.after),
            ) else {
                written = false;
                break;
            };
            let mut rounded = Rounded::default();
            let (Some(before), Some(held), Some(after)) = (
                rounded.of(&before),
                rounded.of(&unnamed(&step.path.join(" "))),
                rounded.of(&after),
            ) else {
                written = false;
                break;
            };
            let (more, told) = rounded.said();
            clauses.push_str(&format!(
                "(assert (forall ({all}{more}) (=> (and (Reached {before}) {held} {told}) (Reached {after}))))\n"
            ));
        }
        if !written {
            continue;
        }
        for at in open {
            // The rule, of any state the schema allows and what is proved holds of.
            type Goal = (Vec<String>, Vec<String>, Vec<(String, &'static str)>, Truth);
            let mut goals: Vec<Goal> = Vec::new();
            let mut none = Vec::new();
            let ran = ways(model, &given, &mut none, |run, _| {
                run.fold = true;
                let Some(state_type) = &aggregate.state else {
                    return Err(gave_up());
                };
                let state = run.any(state_type, "state", true)?;
                for kept in &mine {
                    let held = run.held(&model.checks[*kept].rule, vec![state.clone()])?;
                    match run.truth(&held) {
                        Truth::Known(true) => {}
                        Truth::Known(false) => return Ok(()),
                        Truth::Term(term) => run.path.push(term),
                    }
                }
                let held = run.held(&model.checks[at].rule, vec![state.clone()])?;
                let held = run.truth(&held);
                let Some(state) = words(&state) else {
                    return Err(gave_up());
                };
                goals.push((run.declared.clone(), run.path.clone(), state, held));
                Ok(())
            });
            if ran.is_err() {
                continue;
            }
            let mut script = clauses.clone();
            let mut written = true;
            for (declared, path, state, held) in &goals {
                let broken = match held {
                    Truth::Known(true) => continue,
                    Truth::Known(false) => "true".to_string(),
                    Truth::Term(term) => format!("(not {})", unnamed(term)),
                };
                let (Some(all), Some(state)) = (bound(declared), of_kinds(state)) else {
                    written = false;
                    break;
                };
                let mut rounded = Rounded::default();
                let (Some(state), Some(path), Some(broken)) = (
                    rounded.of(&state),
                    rounded.of(&unnamed(&path.join(" "))),
                    rounded.of(&broken),
                ) else {
                    written = false;
                    break;
                };
                let (more, told) = rounded.said();
                script.push_str(&format!(
                    "(assert (forall ({all}{more}) (=> (and (Reached {state}) {path} {told} {broken}) false)))\n",
                ));
            }
            if !written {
                continue;
            }
            // Asked as clauses, and not under a logic of them: a logic of clauses has no texts.
            // What it found is asked for too: a report says it, as a rule to declare.
            // All of it is read by now, and how it goes about finding what holds takes whole
            // numbers for real ones: see `solved`.
            script.push_str("(set-option :int-real-coercions true)\n(check-sat-using horn)\n(get-model)\n");
            // `sat` is the solver's word for having found what holds at the start, is kept
            // by every step, and leaves no state the rule is false of.
            if let Some(said) = solved(solver, script)
                && let Some(what) = said.trim_start().strip_prefix("sat")
            {
                note(&format!(
                    "{}: kept by what the solver found",
                    model.checks[at].name
                ));
                let mut all = FOUND.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                all.retain(|(known, _, _)| *known != at);
                all.push((at, what.to_string(), named.clone()));
                found.push(at);
            }
        }
    }
    found
}

/// Which of the model's aggregate and decision rules hold of every state and every command,
/// one for each of `model.checks` in order, and which of its relations hold of every two
/// instances, by their place among the model's. `solver` is the solver's program.
/// The ways a rule is proved, each by its name: a request that names some has only those tried.
pub const PASSES: [&str; 11] = [
    "own",
    "relations",
    "whole",
    "each",
    "across",
    "tally",
    "earned",
    "settled",
    "kinds",
    "decisions",
    "found",
];

/// Prove what can be proved. Each way of proving is tried in turn, and one is not tried of a
/// rule an earlier one proved. `only` names the ways to try, for holding each to what it
/// proves by itself: a way that proves what another does too is otherwise never seen to fail.
pub fn prove(model: &Model, solver: &str, only: Option<&[String]>) -> (Vec<bool>, Vec<usize>, Vec<usize>) {
    let tried = |pass: &str| only.is_none_or(|only| only.iter().any(|one| one == pass));
    let mut proved = vec![false; model.checks.len()];
    let (held, mut related, provable, assumed) = proved_of(model, solver);
    *TAKEN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = assumed.clone();
    if !tried("relations") {
        related.clear();
    }
    let mut whole = Vec::new();
    // What is shown of the rows of views is shown along with the rules a step keeps, and
    // every way of proving after this one may read a row.
    if tried("whole") || !model.views.is_empty() {
        let held = kept_whole(model, &provable, &assumed, solver);
        if tried("whole") {
            whole = held;
        }
        let all: Vec<Fitting> = (0..model.views.len()).map(fitting).collect();
        set_fitting(
            all.into_iter()
                .map(|one| Fitting { asked: false, ..one })
                .collect(),
        );
    }
    if tried("each") {
        let each = kept_each(model, &provable, &assumed, solver, &whole);
        whole.extend(each);
    }
    if tried("across") {
        let across = kept_across(model, &provable, &assumed, solver, &whole);
        whole.extend(across);
    }
    if tried("tally") {
        let tally = kept_tally(model, &provable, &assumed, solver, &whole);
        whole.extend(tally);
    }
    if tried("earned") {
        let earned = kept_earned(model, &provable, &assumed, solver, &whole);
        whole.extend(earned);
    }
    if tried("own") {
        for at in held {
            proved[at] = true;
        }
    }
    if tried("settled") {
        for at in settled(model, &provable, &assumed, solver, &proved) {
            proved[at] = true;
        }
    }
    if tried("kinds") {
        for at in settled_by_kind(model, &provable, &assumed, solver, &proved) {
            proved[at] = true;
        }
    }
    if tried("decisions") {
        for decision in &model.decisions {
            if let Ok(held) = proved_by(model, decision, solver, &provable) {
                for at in held {
                    proved[at] = true;
                }
            }
        }
    }
    if tried("found") {
        for at in kept_by_what_is_found(model, &provable, &assumed, solver, &proved) {
            proved[at] = true;
        }
    }
    // Whatever way a rule was proved, it was proved of whole numbers that are exact. A rule
    // that reads an aggregate whose whole numbers no step is shown to keep so is not.
    if !LENIENT.load(std::sync::atomic::Ordering::Relaxed) {
        let inexact: Vec<Sym> = LOOSE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
            .map(|(at, _, _)| model.aggregates[*at].name)
            .collect();
        // What each thing read is made from, down to the aggregates.
        let from = |read: &[Sym]| {
            let mut all = read.to_vec();
            let mut at = 0;
            while at < all.len() {
                let more = model
                    .views
                    .iter()
                    .filter(|view| view.name == all[at])
                    .flat_map(|view| &view.from)
                    .chain(
                        model
                            .projections
                            .iter()
                            .filter(|projection| projection.name == all[at])
                            .flat_map(|projection| &projection.from),
                    )
                    .chain(
                        model
                            .decisions
                            .iter()
                            .filter(|decision| decision.name == all[at])
                            .flat_map(|decision| decision.reads.iter().map(|(_, aggregate)| aggregate)),
                    )
                    .copied()
                    .collect::<Vec<_>>();
                for one in more {
                    if !all.contains(&one) {
                        all.push(one);
                    }
                }
                at += 1;
            }
            all
        };
        let names = &model.program.names;
        let leans = |read: Option<Vec<Sym>>| match read {
            Some(read) => from(&read).into_iter().find(|one| inexact.contains(one)),
            // It could read any of them.
            None => inexact.first().copied(),
        };
        let loose = LOOSE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let said = |of: Sym| {
            let by = loose
                .iter()
                .find(|(at, _, _)| model.aggregates[*at].name == of)
                .and_then(|(_, by, _)| *by);
            Reason::Said(
                Code::UnboundedWholeNumber,
                format!(
                    "it reads {}, and is proved only of whole numbers that are exact{}",
                    names.text(of),
                    rounds(model, of, by)
                ),
            )
        };
        let rules: Vec<&(String, Value)> = model
            .rules
            .iter()
            .chain(&model.eventually)
            .chain(&model.sometimes)
            .collect();
        whole.retain(
            |at| match rules.get(*at).and_then(|(_, rule)| leans(lists_read(rule))) {
                Some(of) => {
                    why(Whom::Rule(*at), said(of));
                    false
                }
                None => true,
            },
        );
        related.retain(|at| {
            let over = model.relations[*at].over.iter().map(|(_, of)| *of).collect();
            match leans(Some(over)) {
                Some(of) => {
                    why(Whom::Relation(*at), said(of));
                    false
                }
                None => true,
            }
        });
        // A rule of a decision is proved by a way of its own, of states that are any at all
        // but for their kind: it is of whole numbers too.
        for (at, held) in proved.iter_mut().enumerate() {
            let of = model.checks[at].of;
            if !*held || !model.decisions.iter().any(|decision| decision.name == of) {
                continue;
            }
            if let Some(of) = leans(Some(vec![of])) {
                why(Whom::Check(at), said(of));
                *held = false;
            }
        }
    }
    (proved, related, whole)
}

// What follows hands the same running of handlers to an engine that writes a model out for
// another checker: each way through a command becomes a guard and a state after.

/// A value as another checker is given it: known, a term over the state, or a record.
pub enum Tree {
    Lit(Value),
    Term(String),
    Rec(Vec<(String, Tree)>),
}

/// One way through one command on one instance: when it is taken, and the state it leaves.
pub struct Move {
    pub aggregate: Sym,
    pub id: Arc<str>,
    pub label: String,
    /// Each a term over `st`, the instance's state: all hold where the way is taken.
    pub guard: Vec<String>,
    pub after: Tree,
    /// What each rule of a change comes to on this way, by the rule's place among the
    /// model's: left out where it holds whatever the state.
    pub kept: Vec<(usize, String)>,
    /// Whether the command was taken on this way.
    pub way: Way,
    /// What was recorded, where every event is known whole: none where one is not.
    pub events: Option<Vec<Value>>,
}

/// What became of a command on one way through its handler.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Way {
    /// It recorded something.
    Taken,
    /// It was accepted and recorded nothing.
    Nothing,
    /// It was refused, with a rejection of this class where the class is known.
    Refused(Option<Sym>),
}

/// What a rule comes to of a state of one kind, on one way through the rule.
pub struct Holds {
    pub guard: Vec<String>,
    pub holds: String,
}

/// The time every command is handled at, in milliseconds: the first of January 2026.
const AT: f64 = 1_767_225_600_000.0;

impl Run<'_> {
    /// A state of an aggregate as terms over `st`: of one kind where it has several, with
    /// what says it is of that kind. `None` where a field is of a kind not written out.
    fn stated(&mut self, ty: &Type) -> P<(S, Vec<String>)> {
        self.stated_as(ty, "st")
    }

    /// The same, over a name of the caller's: one for each of several instances.
    fn stated_as(&mut self, ty: &Type, st: &str) -> P<(S, Vec<String>)> {
        fn fields_of(run: &Run, fields: &indexmap::IndexMap<String, Type>, at: &str) -> P<Vec<(Sym, S)>> {
            let mut made = Vec::with_capacity(fields.len());
            for (key, ty) in fields {
                let atom = format!("{at}.{}", if key == "_tag" { "tagOf" } else { key });
                let value = match ty {
                    Type::String { .. } => S::Str(atom),
                    Type::Bool => S::Bool(atom),
                    Type::Num { .. } => S::Num(atom, true),
                    Type::Lit { value } => S::Val(match value {
                        serde_json::Value::String(text) => Value::str(text),
                        serde_json::Value::Number(number) => Value::Num(number.as_f64().ok_or_else(gave_up)?),
                        serde_json::Value::Bool(value) => Value::Bool(*value),
                        _ => return Err(gave_up()),
                    }),
                    Type::Struct { fields, .. } => S::Obj(Arc::new(SObj {
                        class: None,
                        fields: fields_of(run, fields, &atom)?,
                    })),
                    _ => return Err(gave_up()),
                };
                made.push((run.program.names.met(key), value));
            }
            Ok(made)
        }
        match ty {
            Type::Struct { fields, .. } => {
                let made = fields_of(self, fields, st)?;
                Ok((
                    S::Obj(Arc::new(SObj {
                        class: None,
                        fields: made,
                    })),
                    Vec::new(),
                ))
            }
            Type::Union { of } => {
                let picked = self.choose(of.len() as u32) as usize;
                let Type::Struct { fields, .. } = &of[picked] else {
                    return Err(gave_up());
                };
                let Some(Type::Lit {
                    value: serde_json::Value::String(tag),
                }) = fields.get("_tag")
                else {
                    return Err(gave_up());
                };
                let made = fields_of(self, fields, st)?;
                Ok((
                    S::Obj(Arc::new(SObj {
                        class: None,
                        fields: made,
                    })),
                    vec![format!("(= {st}.tagOf {})", text(tag))],
                ))
            }
            _ => Err(gave_up()),
        }
    }

    fn tree(&self, value: &S) -> P<Tree> {
        Ok(match value {
            S::Val(Value::Obj(obj)) => Tree::Rec(
                obj.fields
                    .iter()
                    .map(|(key, value)| {
                        Ok((
                            self.program.names.text(*key).to_string(),
                            self.tree(&S::Val(value.clone()))?,
                        ))
                    })
                    .collect::<P<_>>()?,
            ),
            S::Val(value @ (Value::Num(_) | Value::Str(_) | Value::Bool(_))) => Tree::Lit(value.clone()),
            S::Num(term, _) | S::Big(term) | S::Str(term) | S::Bool(term) => Tree::Term(term.clone()),
            S::Obj(obj) => Tree::Rec(
                obj.fields
                    .iter()
                    .map(|(key, value)| Ok((self.program.names.text(*key).to_string(), self.tree(value)?)))
                    .collect::<P<_>>()?,
            ),
            _ => return Err(gave_up()),
        })
    }
}

/// Every way through one command sent to its instance by one caller, where the instance has
/// recorded something (`live`) or has not.
pub fn moves(
    model: &Model,
    aggregate: &Aggregate,
    command: &Value,
    contexts: &[(Sym, Value)],
    label: &str,
    changes: &[usize],
) -> Result<Vec<Move>, ()> {
    let program = &model.program;
    let state_type = aggregate.state.as_ref().ok_or(())?;
    let Ok(Value::Str(id)) = program.call(&aggregate.key_of, vec![command.clone()], 0, &mut None) else {
        return Err(());
    };
    let tag = program
        .tag_of(command)
        .and_then(|tag| program.names.find(&tag))
        .ok_or(())?;
    let Some(decide) = aggregate.decide.get(tag) else {
        return Ok(Vec::new());
    };
    let mut made = Vec::new();
    let mut unused = Vec::new();
    for live in [true, false] {
        ways(model, &Given::default(), &mut unused, |run, _| {
            run.contexts = contexts
                .iter()
                .map(|(class, value)| (*class, S::Val(value.clone())))
                .collect();
            let (before, mut guard) = if live {
                let (state, mut guard) = run.stated(state_type)?;
                guard.insert(0, "st.live".to_string());
                (state, guard)
            } else {
                (
                    S::Val(aggregate.initial.clone()),
                    vec!["(not st.live)".to_string()],
                )
            };
            let clock = |key: &str| {
                let fields = vec![(program.names.met(key), Value::Num(AT))];
                S::Val(Value::Obj(Arc::new(Obj { class: None, fields })))
            };
            // A way the command is not taken on: what it is guarded by, and how it ended.
            let other = |run: &Run, guard: &[String], way: Way| Move {
                aggregate: aggregate.name,
                id: id.clone(),
                label: label.to_string(),
                guard: guard.iter().chain(run.path.iter()).cloned().collect(),
                after: Tree::Rec(Vec::new()),
                kept: Vec::new(),
                way,
                events: Some(Vec::new()),
            };
            run.rejected = None;
            let decided = run.call(
                &S::Val(decide.clone()),
                vec![before.clone(), S::Val(command.clone()), clock("now")],
                0,
            )?;
            let decided = match decided {
                effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match run.perform(effect) {
                    Err(No::Rejected) => {
                        let refused = other(run, &guard, Way::Refused(run.rejected));
                        made.push(refused);
                        return Ok(());
                    }
                    made => made?,
                },
                value => value,
            };
            let rejects =
                |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
            let events: Vec<S> = match &decided {
                S::Arr(events) => events.to_vec(),
                S::Val(Value::Arr(events)) => events.iter().cloned().map(S::Val).collect(),
                S::Obj(obj) if rejects(obj.class) => {
                    let refused = other(run, &guard, Way::Refused(obj.class));
                    made.push(refused);
                    return Ok(());
                }
                S::Val(Value::Obj(obj)) if rejects(obj.class) => {
                    let refused = other(run, &guard, Way::Refused(obj.class));
                    made.push(refused);
                    return Ok(());
                }
                _ => return Err(gave_up()),
            };
            if events.is_empty() {
                let nothing = other(run, &guard, Way::Nothing);
                made.push(nothing);
                return Ok(());
            }
            let mut after = before.clone();
            for event in &events {
                let tag = match run.member(event, program.tag)? {
                    S::Val(Value::Str(tag)) => program.names.find(&tag).ok_or_else(gave_up)?,
                    _ => return Err(gave_up()),
                };
                if let Some(evolve) = aggregate.evolve.get(tag) {
                    after = run
                        .call(
                            &S::Val(evolve.clone()),
                            vec![after, event.clone(), clock("at")],
                            0,
                        )
                        .map(|after| kept(aggregate.state.as_ref(), after, program))?;
                }
            }
            let mut kept = Vec::new();
            for at in changes {
                let fields = vec![
                    (program.names.met("before"), before.clone()),
                    (program.names.met("after"), after.clone()),
                    (program.names.met("command"), S::Val(command.clone())),
                    (program.names.met("events"), S::Arr(Arc::new(events.clone()))),
                ];
                let given = S::Obj(Arc::new(SObj { class: None, fields }));
                let held = run.held(&model.checks[*at].rule, vec![given])?;
                match run.truth(&held) {
                    Truth::Known(true) => {}
                    Truth::Known(false) => kept.push((*at, "false".to_string())),
                    Truth::Term(term) => kept.push((*at, term)),
                }
            }
            guard.extend(run.path.iter().cloned());
            made.push(Move {
                aggregate: aggregate.name,
                id: id.clone(),
                label: label.to_string(),
                guard,
                after: run.tree(&after)?,
                kept,
                way: Way::Taken,
                events: events.iter().map(|event| run.whole(event)).collect(),
            });
            Ok(())
        })
        .map_err(|_| ())?;
    }
    Ok(made)
}

/// What a rule of one state comes to, on every way through it, of a state of each kind.
pub fn holds(model: &Model, aggregate: &Aggregate, rule: &Value) -> Result<Vec<Holds>, ()> {
    let state_type = aggregate.state.as_ref().ok_or(())?;
    let mut made = Vec::new();
    let mut unused = Vec::new();
    ways(model, &Given::default(), &mut unused, |run, _| {
        let (state, mut guard) = run.stated(state_type)?;
        let held = run.held(rule, vec![state])?;
        let holds = match run.truth(&held) {
            Truth::Known(true) => return Ok(()),
            Truth::Known(false) => "false".to_string(),
            Truth::Term(term) => term,
        };
        guard.extend(run.path.iter().cloned());
        made.push(Holds { guard, holds });
        Ok(())
    })
    .map_err(|_| ())?;
    Ok(made)
}

/// One way through a decision a caller's command is taken on: the instances it reads, when
/// it is taken, and the state it leaves each it records on. The terms name the state of the
/// instance in each place `sl0`, `sl1`, and so on.
pub struct Joint {
    pub label: String,
    /// Each instance it reads: its aggregate and its id.
    pub slots: Vec<(Sym, Arc<str>)>,
    pub guard: Vec<String>,
    /// What each instance is left holding: none where nothing was recorded on it.
    pub after: Vec<Option<Tree>>,
    /// What each rule of a change comes to on this way: one rule can be said of several.
    pub kept: Vec<(usize, String)>,
    /// What was recorded on each instance, where every event is known whole.
    pub events: Vec<Option<Vec<Value>>>,
}

/// Every way through a decision that records something, of one command.
pub fn joint(
    model: &Model,
    decision: &crate::model::Decision,
    command: &Value,
    contexts: &[(Sym, Value)],
    label: &str,
    changes: &[usize],
) -> Result<Vec<Joint>, ()> {
    let program = &model.program;
    let names = &program.names;
    let Ok(Value::Obj(keys)) = program.call(&decision.key_of, vec![command.clone()], 0, &mut None) else {
        return Err(());
    };
    let mut slots: Vec<(Sym, Arc<str>)> = Vec::new();
    let mut defined: Vec<&Aggregate> = Vec::new();
    for (name, aggregate) in &decision.reads {
        let Some(Value::Str(id)) = keys.get(*name) else {
            return Err(());
        };
        let one = model
            .aggregates
            .iter()
            .find(|one| one.name == *aggregate)
            .ok_or(())?;
        // Two names for one instance read one state: that is not written out.
        if slots.iter().any(|(of, known)| of == aggregate && known == id) {
            return Err(());
        }
        slots.push((*aggregate, id.clone()));
        defined.push(one);
    }
    let mut made = Vec::new();
    let mut unused = Vec::new();
    for lives in 0..1u32 << slots.len() {
        ways(model, &Given::default(), &mut unused, |run, _| {
            run.contexts = contexts
                .iter()
                .map(|(class, value)| (*class, S::Val(value.clone())))
                .collect();
            let mut guard: Vec<String> = Vec::new();
            let mut before: Vec<(Sym, S)> = Vec::new();
            let mut read: Vec<(Sym, S)> = Vec::new();
            for (slot, one) in defined.iter().enumerate() {
                let st = format!("sl{slot}");
                let state = if lives >> slot & 1 == 1 {
                    let (state, kinds) = run.stated_as(one.state.as_ref().ok_or_else(gave_up)?, &st)?;
                    guard.push(format!("{st}.live"));
                    guard.extend(kinds);
                    state
                } else {
                    guard.push(format!("(not {st}.live)"));
                    S::Val(one.initial.clone())
                };
                let name = decision.reads[slot].0;
                read.push((
                    name,
                    S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![
                            (program.id, S::Val(Value::Str(slots[slot].1.clone()))),
                            (names.met("state"), state.clone()),
                            (
                                names.met("record"),
                                S::Val(Value::Lib(Arc::new(Lib::Slot(slot as u32)))),
                            ),
                        ],
                    })),
                ));
                before.push((name, state));
            }
            let clock = |key: &str| {
                let fields = vec![(names.met(key), Value::Num(AT))];
                S::Val(Value::Obj(Arc::new(Obj { class: None, fields })))
            };
            let reads = S::Obj(Arc::new(SObj {
                class: None,
                fields: read,
            }));
            let decided = run.call(
                &S::Val(decision.decide.clone()),
                vec![reads, S::Val(command.clone()), clock("now")],
                0,
            )?;
            let decided = match decided {
                effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match run.perform(effect) {
                    Err(No::Rejected) => return Ok(()),
                    made => made?,
                },
                value => value,
            };
            let rejects =
                |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
            let recorded: Vec<S> = match &decided {
                S::Arr(recorded) => recorded.to_vec(),
                S::Val(Value::Arr(recorded)) => recorded.iter().cloned().map(S::Val).collect(),
                S::Obj(obj) if rejects(obj.class) => return Ok(()),
                S::Val(Value::Obj(obj)) if rejects(obj.class) => return Ok(()),
                _ => return Err(gave_up()),
            };
            if recorded.is_empty() {
                return Ok(());
            }
            let mut after = before.clone();
            let mut events: Vec<Option<Vec<Value>>> = vec![Some(Vec::new()); slots.len()];
            let mut wrote = vec![false; slots.len()];
            for one in &recorded {
                let pair: Vec<S> = match one {
                    S::Arr(pair) => pair.to_vec(),
                    S::Val(Value::Arr(pair)) => pair.iter().cloned().map(S::Val).collect(),
                    _ => return Err(gave_up()),
                };
                let (Some(S::Val(Value::Num(slot))), Some(event)) = (pair.first(), pair.get(1)) else {
                    return Err(gave_up());
                };
                let slot = *slot as usize;
                let aggregate = defined.get(slot).ok_or_else(gave_up)?;
                wrote[slot] = true;
                match (run.whole(event), &mut events[slot]) {
                    (Some(event), Some(known)) => known.push(event),
                    _ => events[slot] = None,
                }
                let tag = match run.member(event, program.tag)? {
                    S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                    _ => return Err(gave_up()),
                };
                if let Some(evolve) = aggregate.evolve.get(tag) {
                    let held = after[slot].1.clone();
                    after[slot].1 = run
                        .call(&S::Val(evolve.clone()), vec![held, event.clone(), clock("at")], 0)
                        .map(|after| kept(aggregate.state.as_ref(), after, program))?;
                }
            }
            let record = |fields: &[(Sym, S)]| {
                S::Obj(Arc::new(SObj {
                    class: None,
                    fields: fields.to_vec(),
                }))
            };
            let mut kept = Vec::new();
            for at in changes {
                let check = &model.checks[*at];
                // What the decision says of each change, and what an aggregate says of each
                // change to an instance the decision recorded on.
                // What was recorded on one instance, and on any of them, in the order it was.
                let recorded_on = |slot: Option<usize>| -> Vec<S> {
                    recorded
                        .iter()
                        .filter_map(|one| {
                            let pair: Vec<S> = match one {
                                S::Arr(pair) => pair.to_vec(),
                                S::Val(Value::Arr(pair)) => pair.iter().cloned().map(S::Val).collect(),
                                _ => return None,
                            };
                            match (pair.first(), pair.get(1)) {
                                (Some(S::Val(Value::Num(of))), Some(event))
                                    if slot.is_none_or(|slot| *of as usize == slot) =>
                                {
                                    Some(event.clone())
                                }
                                _ => None,
                            }
                        })
                        .collect()
                };
                let mut said: Vec<(S, S, Vec<S>)> = Vec::new();
                if check.of == decision.name {
                    said.push((record(&before), record(&after), recorded_on(None)));
                }
                for (slot, one) in defined.iter().enumerate() {
                    if check.of == one.name && wrote[slot] {
                        said.push((
                            before[slot].1.clone(),
                            after[slot].1.clone(),
                            recorded_on(Some(slot)),
                        ));
                    }
                }
                for (was, is, events) in said {
                    let fields = vec![
                        (names.met("before"), was),
                        (names.met("after"), is),
                        (names.met("command"), S::Val(command.clone())),
                        (names.met("events"), S::Arr(Arc::new(events))),
                    ];
                    let given = S::Obj(Arc::new(SObj { class: None, fields }));
                    let held = run.held(&check.rule, vec![given])?;
                    match run.truth(&held) {
                        Truth::Known(true) => {}
                        Truth::Known(false) => kept.push((*at, "false".to_string())),
                        Truth::Term(term) => kept.push((*at, term)),
                    }
                }
            }
            guard.extend(run.path.iter().cloned());
            let mut left = Vec::with_capacity(slots.len());
            for (slot, (_, state)) in after.iter().enumerate() {
                left.push(if wrote[slot] { Some(run.tree(state)?) } else { None });
            }
            made.push(Joint {
                label: label.to_string(),
                slots: slots.clone(),
                guard,
                after: left,
                kept,
                events,
            });
            Ok(())
        })
        .map_err(|_| ())?;
    }
    Ok(made)
}

/// What a relation comes to of one instance in each place, on every way through it: the
/// terms name the state of each `sl0`, `sl1`, and so on.
pub fn relates(model: &Model, relation: &crate::model::Relation, ids: &[Arc<str>]) -> Result<Vec<Holds>, ()> {
    let program = &model.program;
    let mut made = Vec::new();
    let mut unused = Vec::new();
    ways(model, &Given::default(), &mut unused, |run, _| {
        let mut guard: Vec<String> = Vec::new();
        let mut fields: Vec<(Sym, S)> = Vec::new();
        for (slot, (name, aggregate)) in relation.over.iter().enumerate() {
            let one = model
                .aggregates
                .iter()
                .find(|one| one.name == *aggregate)
                .ok_or_else(gave_up)?;
            let (state, kinds) =
                run.stated_as(one.state.as_ref().ok_or_else(gave_up)?, &format!("sl{slot}"))?;
            guard.extend(kinds);
            let events = S::List(Arc::new(SList {
                items: Vec::new(),
                rests: vec![format!("sl{slot} events")],
            }));
            fields.push((
                *name,
                S::Obj(Arc::new(SObj {
                    class: None,
                    fields: vec![
                        (program.id, S::Val(Value::Str(ids[slot].clone()))),
                        (program.names.met("state"), state),
                        (program.names.met("events"), events),
                    ],
                })),
            ));
        }
        let given = S::Obj(Arc::new(SObj { class: None, fields }));
        let held = run.held(&relation.holds, vec![given])?;
        // Anything it took that is no state of these is not something this writes out.
        if !run.declared.is_empty() {
            return Err(gave_up());
        }
        let holds = match run.truth(&held) {
            Truth::Known(true) => return Ok(()),
            Truth::Known(false) => "false".to_string(),
            Truth::Term(term) => term,
        };
        guard.extend(run.path.iter().cloned());
        made.push(Holds { guard, holds });
        Ok(())
    })
    .map_err(|_| ())?;
    Ok(made)
}

/// What the views come to on one way through what an action recorded: when that way is
/// taken, and what each key it reaches holds after, nothing where it holds nothing. The
/// terms name what the key in each place held `vw0`, `vw1`, and so on.
pub struct Folding {
    pub guard: Vec<String>,
    pub rows: Vec<(usize, Option<Tree>)>,
}

/// Each key the views were reached under, by view, and every way through.
pub type Reached = (Vec<(usize, Arc<str>)>, Vec<Folding>);

/// Whether a view is one written out: it keeps a state, sends each event to one key, and
/// folds aggregates or views that are written out themselves.
pub fn writable(model: &Model, view: &crate::model::View) -> bool {
    let plain = |handlers: &Obj| {
        handlers
            .fields
            .iter()
            .all(|(_, value)| !matches!(value, Value::Obj(_)))
    };
    view.stateful
        && view.state.is_some()
        && plain(&view.evolve)
        && plain(&view.key_of)
        && plain(&view.emit)
        && view.from.iter().all(|from| {
            model.aggregates.iter().any(|one| one.name == *from)
                || model
                    .views
                    .iter()
                    .any(|one| one.name == *from && one.name != view.name && writable(model, one))
        })
}

/// What every view written out comes to once it is given what an action recorded: each
/// instance's events, in the order they were recorded, and what each view emits of them
/// to the views that fold it. It gives each key reached, by view, and every way through.
pub fn folded(model: &Model, recorded: &[(Sym, Arc<str>, Vec<Value>)]) -> Result<Reached, ()> {
    let program = &model.program;
    let names = &program.names;
    let mut reached: Vec<(usize, Arc<str>)> = Vec::new();
    let mut made = Vec::new();
    let mut unused = Vec::new();
    ways(model, &Given::default(), &mut unused, |run, _| {
        let mut guard: Vec<String> = Vec::new();
        // What each key reached holds on this way: nothing where it is not held.
        let mut held: Vec<(usize, Option<S>)> = Vec::new();
        // What is still to be folded: where it came from, the instance or key it came
        // from, the event, and what was held there.
        let mut queue: std::collections::VecDeque<(Sym, S, S, S)> = std::collections::VecDeque::new();
        for (of, id, events) in recorded {
            let source = S::Val(Value::Obj(Arc::new(Obj {
                class: None,
                fields: {
                    let mut fields = vec![
                        (names.met("aggregate"), Value::str(names.text(*of))),
                        (program.id, Value::Str(id.clone())),
                    ];
                    fields.sort_by_key(|(name, _)| *name);
                    fields
                },
            })));
            for event in events {
                queue.push_back((*of, source.clone(), S::Val(event.clone()), S::Val(Value::Undef)));
            }
        }
        let mut folds = 0;
        while let Some((origin, source, event, state)) = queue.pop_front() {
            folds += 1;
            if folds > 64 {
                return Err(gave_up());
            }
            let tag = match run.member(&event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or_else(gave_up)?,
                _ => return Err(gave_up()),
            };
            let own = match &source {
                S::Val(Value::Str(_)) => source.clone(),
                other => run.member(other, program.id)?,
            };
            for (place, view) in model.views.iter().enumerate() {
                if !view.from.contains(&origin) || !writable(model, view) {
                    continue;
                }
                let pick = |handlers: &Obj| {
                    handlers
                        .get(tag)
                        .or_else(|| handlers.get(origin))
                        .filter(|handler| !matches!(handler, Value::Undef))
                        .cloned()
                };
                let Some(evolve) = pick(&view.evolve) else {
                    // What it emits of an event it does not fold is not written out.
                    if pick(&view.emit).is_some()
                        || view.declared.as_ref().is_some_and(|tags| tags.contains(&tag))
                    {
                        return Err(gave_up());
                    }
                    continue;
                };
                let envelope = S::Obj(Arc::new(SObj {
                    class: Some(program.given),
                    fields: vec![
                        (program.id, own.clone()),
                        (names.met("at"), S::Val(Value::Num(AT))),
                    ],
                }));
                let key = match pick(&view.key_of) {
                    Some(to) => {
                        let routing = S::Obj(Arc::new(SObj {
                            class: None,
                            fields: vec![
                                (names.met("event"), event.clone()),
                                (names.met("source"), source.clone()),
                                (names.met("state"), state.clone()),
                                (names.met("envelope"), envelope.clone()),
                            ],
                        }));
                        match run.call(&S::Val(to), vec![routing], 0)? {
                            made @ S::Val(Value::Str(_)) => made,
                            made @ (S::Obj(_) | S::Val(Value::Obj(_))) => run.member(&made, program.id)?,
                            _ => return Err(gave_up()),
                        }
                    }
                    None if view.own.contains(&origin) => own.clone(),
                    None => continue,
                };
                // A key the terms cannot name is not one a variable is kept for.
                let S::Val(Value::Str(under)) = &key else {
                    return Err(gave_up());
                };
                let row = match reached
                    .iter()
                    .position(|(of, known)| *of == place && known == under)
                {
                    Some(row) => row,
                    None => {
                        reached.push((place, under.clone()));
                        reached.len() - 1
                    }
                };
                let at = match held.iter().position(|(known, _)| *known == row) {
                    Some(at) => at,
                    None => {
                        let st = format!("vw{row}");
                        let before = if run.choose(2) == 0 {
                            let (before, kinds) =
                                run.stated_as(view.state.as_ref().ok_or_else(gave_up)?, &st)?;
                            guard.push(format!("{st}.live"));
                            guard.extend(kinds);
                            Some(before)
                        } else {
                            guard.push(format!("(not {st}.live)"));
                            None
                        };
                        held.push((row, before));
                        held.len() - 1
                    }
                };
                let about = match view.key {
                    Some(of) => S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![
                            (names.met("aggregate"), S::Val(Value::str(names.text(of)))),
                            (program.id, key.clone()),
                        ],
                    })),
                    None => key.clone(),
                };
                let around = vec![
                    (names.met("key"), about.clone()),
                    (names.met("source"), source.clone()),
                    (names.met("state"), state.clone()),
                    (names.met("envelope"), envelope),
                    (names.met("at"), S::Val(Value::Num(AT))),
                ];
                let before = held[at].1.clone().unwrap_or_else(|| S::Val(view.initial.clone()));
                let context = S::Obj(Arc::new(SObj {
                    class: None,
                    fields: around.clone(),
                }));
                let after = run.call(&S::Val(evolve), vec![before.clone(), event.clone(), context], 0)?;
                // A key given nothing back is no longer held.
                let (after, now) = match after {
                    S::Val(Value::Null | Value::Undef) => (None, S::Val(Value::Null)),
                    after => (Some(after.clone()), after),
                };
                held[at].1 = after;
                // What it emits goes on to the views that fold it.
                let out = run
                    .sends(
                        view,
                        tag,
                        pick(&view.emit).as_ref(),
                        &event,
                        around,
                        before,
                        now.clone(),
                    )?
                    .ok_or_else(gave_up)?;
                queue.extend(
                    out.into_iter()
                        .map(|out| (view.name, about.clone(), out, now.clone())),
                );
            }
        }
        guard.extend(run.path.iter().cloned());
        let mut rows = Vec::with_capacity(held.len());
        for (row, state) in &held {
            rows.push((
                *row,
                match state {
                    Some(state) => Some(run.tree(state)?),
                    None => None,
                },
            ));
        }
        made.push(Folding { guard, rows });
        Ok(())
    })
    .map_err(|_| ())?;
    Ok((reached, made))
}

/// What code reads of the model, by name: whether it reads it in no other way.
fn read_block(statements: &[Stmt], model: Sym, out: &mut Vec<Sym>) -> bool {
    statements.iter().all(|statement| match statement {
        Stmt::Let(_, expr) | Stmt::Expr(expr) => read(expr, model, out),
        Stmt::Return(expr) => expr.as_ref().is_none_or(|expr| read(expr, model, out)),
        Stmt::If(test, then, otherwise) => {
            read(test, model, out) && read_block(then, model, out) && read_block(otherwise, model, out)
        }
        Stmt::Switch(on, cases) => {
            read(on, model, out)
                && cases.iter().all(|(test, body)| {
                    test.as_ref().is_none_or(|test| read(test, model, out)) && read_block(body, model, out)
                })
        }
        Stmt::Each(_, list, body) => read(list, model, out) && read_block(body, model, out),
        Stmt::Break | Stmt::Continue => true,
        Stmt::Assign(_, expr) => read(expr, model, out),
        Stmt::Loop(test, body, step, _) => {
            read(test, model, out) && read_block(body, model, out) && read_block(step, model, out)
        }
    })
}
fn read(expr: &Expr, model: Sym, out: &mut Vec<Sym>) -> bool {
    match expr {
        Expr::Lit(_) | Expr::Unread(..) => true,
        // The model by itself, handed on or looked into some other way.
        Expr::Var(name, _) => *name != model,
        Expr::Member(object, name) => match &**object {
            Expr::Var(of, _) if *of == model => {
                if !out.contains(name) {
                    out.push(*name);
                }
                true
            }
            object => read(object, model, out),
        },
        Expr::New(_, args, _) => args.iter().all(|arg| read(arg, model, out)),
        Expr::Index(object, index) => read(object, model, out) && read(index, model, out),
        Expr::Call(callee, args, _) => {
            read(callee, model, out) && args.iter().all(|arg| read(arg, model, out))
        }
        Expr::Function(function) => match &function.body {
            Body::Expr(expr) => read(expr, model, out),
            Body::Block(statements) => read_block(statements, model, out),
        },
        Expr::Array(items) => items.iter().all(|item| match item {
            Item::One(expr) | Item::Spread(expr) => read(expr, model, out),
        }),
        Expr::Object(fields) => fields.iter().all(|field| match field {
            Field::One(_, expr) | Field::Spread(expr) => read(expr, model, out),
            Field::Computed(key, expr) => read(key, model, out) && read(expr, model, out),
        }),
        Expr::Cond(test, then, otherwise) => {
            read(test, model, out) && read(then, model, out) && read(otherwise, model, out)
        }
        Expr::Binary(_, left, right)
        | Expr::And(left, right)
        | Expr::Or(left, right)
        | Expr::Coalesce(left, right) => read(left, model, out) && read(right, model, out),
        Expr::Not(inner) | Expr::Neg(inner) | Expr::Yield(inner) | Expr::Spread(inner) => {
            read(inner, model, out)
        }
        Expr::Template(_, values) => values.iter().all(|value| read(value, model, out)),
    }
}

/// The aggregates, views and projections a rule of the model reads, where it reads the
/// model in no other way than by naming them: nothing where it hands the model on.
pub fn lists_read(rule: &Value) -> Option<Vec<Sym>> {
    let Value::Fn(closure) = rule else { return None };
    let [Pattern::Name(model)] = closure.function.params.as_slice() else {
        return None;
    };
    let mut out = Vec::new();
    let named = match &closure.function.body {
        Body::Expr(expr) => read(expr, *model, &mut out),
        Body::Block(statements) => read_block(statements, *model, &mut out),
    };
    named.then_some(out)
}

/// What a rule of the model comes to on one way through it.
pub struct Said {
    pub guard: Vec<String>,
    pub holds: String,
    /// Each thing it took of what an instance recorded, or of what a projection was given:
    /// the name the terms know it by, and what it is.
    pub taken: Vec<(String, String)>,
    /// What the events and rows it was given came to, beside each such thing.
    pub known: Vec<(String, String)>,
}

/// What a rule of the model comes to where exactly these instances and view keys are
/// there, on every way through it: each is an aggregate or a view, an id, and the name its
/// state goes by in the terms. `lists` is every aggregate and view the model is given with.
/// What each instance recorded is a part that is not known, and so is what each projection
/// was given: a rule that counts or adds over them takes each as a name. `recorded` is what
/// one of the instances has just recorded, known whole: what the rule makes of that is said
/// beside each name.
pub fn said(
    model: &Model,
    rule: &Value,
    lists: &[Sym],
    there: &[(Sym, Arc<str>, String)],
    recorded: Option<(usize, &[Value])>,
) -> Result<Vec<Said>, ()> {
    let program = &model.program;
    let names = &program.names;
    let mut made = Vec::new();
    let mut unused = Vec::new();
    ways(model, &Given::default(), &mut unused, |run, _| {
        run.loose = true;
        run.noted = Some(Vec::new());
        let mut guard: Vec<String> = Vec::new();
        let mut fields: Vec<(Sym, Vec<S>)> = lists.iter().map(|name| (*name, Vec::new())).collect();
        for (slot, (of, id, st)) in there.iter().enumerate() {
            let state_type = model
                .aggregates
                .iter()
                .find(|one| one.name == *of)
                .and_then(|one| one.state.as_ref())
                .or_else(|| {
                    model
                        .views
                        .iter()
                        .find(|one| one.name == *of)
                        .and_then(|one| one.state.as_ref())
                })
                .ok_or_else(gave_up)?;
            let (state, kinds) = run.stated_as(state_type, st)?;
            guard.extend(kinds);
            let events = S::List(Arc::new(SList {
                items: match recorded {
                    Some((acting, events)) if acting == slot => events.iter().cloned().map(S::Val).collect(),
                    _ => Vec::new(),
                },
                rests: vec![format!("{st} events")],
            }));
            let item = S::Obj(Arc::new(SObj {
                class: None,
                fields: vec![
                    (program.id, S::Val(Value::Str(id.clone()))),
                    (names.met("state"), state),
                    (names.met("events"), events),
                ],
            }));
            match fields.iter_mut().find(|(name, _)| name == of) {
                Some((_, items)) => items.push(item),
                None => return Err(gave_up()),
            }
        }
        let mut lists: Vec<(Sym, S)> = fields
            .into_iter()
            .map(|(name, items)| {
                (
                    name,
                    S::List(Arc::new(SList {
                        items,
                        rests: Vec::new(),
                    })),
                )
            })
            .collect();
        // What a projection read off its instances was given: a row for each event.
        for projection in model.projections.iter().filter(|one| one.plain) {
            let mut items = Vec::new();
            if let Some((acting, events)) = recorded {
                let (of, id, _) = &there[acting];
                if projection.from.contains(of) {
                    for event in events {
                        let class = match event {
                            Value::Obj(obj) => obj.class,
                            _ => None,
                        };
                        if class.is_some_and(|class| projection.on.contains(&class)) {
                            items.push(S::Obj(Arc::new(SObj {
                                class: None,
                                fields: vec![
                                    (program.id, S::Val(Value::Str(id.clone()))),
                                    (names.met("event"), S::Val(event.clone())),
                                ],
                            })));
                        }
                    }
                }
            }
            lists.push((
                projection.name,
                S::List(Arc::new(SList {
                    items,
                    rests: vec![format!("{} rows", names.text(projection.name))],
                })),
            ));
        }
        // What any other projection was given: a row for each event an aggregate it reads
        // records, and each a view it reads emits. What an instance has just recorded is
        // folded through the views to say which rows that gave.
        let mut given: Option<Folded> = None;
        if let Some((acting, events)) = recorded {
            let (of, id, st) = &there[acting];
            let state_type = model
                .aggregates
                .iter()
                .find(|one| one.name == *of)
                .and_then(|one| one.state.as_ref())
                .ok_or_else(gave_up)?;
            let (state, _) = run.stated_as(state_type, st)?;
            let hand = [(
                *of,
                S::Val(Value::Str(id.clone())),
                Some(state),
                true,
                events.iter().cloned().map(S::Val).collect::<Vec<S>>(),
            )];
            given = Some(run.rowed(&hand, None)?);
        }
        for (place, projection) in model.projections.iter().enumerate() {
            if projection.plain || given.as_ref().is_some_and(|given| given.lost.contains(&place)) {
                continue;
            }
            let items = match &given {
                Some(given) => given
                    .given
                    .iter()
                    .filter(|(of, _)| *of == place)
                    .map(|(_, row)| row.clone())
                    .collect(),
                None => Vec::new(),
            };
            lists.push((
                projection.name,
                S::List(Arc::new(SList {
                    items,
                    rests: vec![format!("{} rows", names.text(projection.name))],
                })),
            ));
        }
        // A view or a projection that is not written out is a part nothing is known of: a
        // rule that takes anything of it is left out below.
        let unwritten = model
            .views
            .iter()
            .map(|one| one.name)
            .chain(model.projections.iter().map(|one| one.name))
            .filter(|name| !lists.iter().any(|(known, _)| known == name))
            .collect::<Vec<Sym>>();
        for name in unwritten {
            lists.push((
                name,
                S::List(Arc::new(SList {
                    items: Vec::new(),
                    rests: vec!["!unwritten".to_string()],
                })),
            ));
        }
        let world = S::Obj(Arc::new(SObj {
            class: None,
            fields: lists,
        }));
        let held = run.held(rule, vec![world])?;
        // Anything it took that is no state of these, and nothing counted or added up of
        // what was recorded, is not something this writes out.
        // What just recorded is folded through views that hold anything: only what the rows
        // come to is read of that, below.
        if (recorded.is_none()
            && run
                .declared
                .iter()
                .any(|line| !line.starts_with("(declare-const rest!")))
            || run.unknown.iter().any(|(key, _)| key.contains("!unwritten"))
        {
            return Err(gave_up());
        }
        let holds = match run.truth(&held) {
            Truth::Known(true) => "true".to_string(),
            Truth::Known(false) => "false".to_string(),
            Truth::Term(term) => term,
        };
        guard.extend(run.path.iter().cloned());
        let mut known = Vec::new();
        for (key, value) in run.noted.take().unwrap_or_default() {
            let text = match value {
                S::Val(Value::Num(value)) => number(value).ok_or_else(gave_up)?.0,
                S::Val(Value::Bool(value)) => value.to_string(),
                S::Bool(term) | S::Num(term, _) | S::Big(term) => term,
                S::Val(Value::Big(whole)) => whole_term(&whole),
                _ => return Err(gave_up()),
            };
            // What it comes to has to be said without a name for something not known.
            if text.contains('!') {
                return Err(gave_up());
            }
            known.push((key, text));
        }
        made.push(Said {
            guard,
            holds,
            taken: run
                .unknown
                .iter()
                .map(|(key, name)| (name.clone(), key.clone()))
                .collect(),
            known,
        });
        Ok(())
    })
    .map_err(|_| ())?;
    Ok(made)
}

/// One thing a reaction did on one way through its handler.
pub enum Sent {
    /// A command sent to an aggregate: taken, or refused with the rejection at this place,
    /// less one, among those it can be refused with.
    Send(Sym, Value, u32),
    /// A saga started under a key, with what it is given.
    Start(Sym, Value, Value),
    /// A saga's run under a key given a text under a name.
    Signal(Sym, Arc<str>, Arc<str>, Arc<str>),
    /// The saga waited under a name, and went on given this.
    Await(Arc<str>, Arc<str>),
    /// A command sent to an aggregate some time from now.
    Later(Sym, Value),
}

/// Each text some Layer gives a saga's run: what a saga that waits can be given.
fn signalled(model: &Model) -> Vec<Arc<str>> {
    fn block(statements: &[Stmt], names: &Names, out: &mut Vec<Arc<str>>) {
        for statement in statements {
            match statement {
                Stmt::Let(_, expr) | Stmt::Expr(expr) => given(expr, names, out),
                Stmt::Return(expr) => {
                    if let Some(expr) = expr {
                        given(expr, names, out);
                    }
                }
                Stmt::If(test, then, otherwise) => {
                    given(test, names, out);
                    block(then, names, out);
                    block(otherwise, names, out);
                }
                Stmt::Switch(on, cases) => {
                    given(on, names, out);
                    for (test, body) in cases {
                        if let Some(test) = test {
                            given(test, names, out);
                        }
                        block(body, names, out);
                    }
                }
                Stmt::Each(_, list, body) => {
                    given(list, names, out);
                    block(body, names, out);
                }
                Stmt::Break | Stmt::Continue => {}
                Stmt::Assign(_, expr) => given(expr, names, out),
                Stmt::Loop(test, body, step, _) => {
                    given(test, names, out);
                    block(body, names, out);
                    block(step, names, out);
                }
            }
        }
    }
    fn given(expr: &Expr, names: &Names, out: &mut Vec<Arc<str>>) {
        match expr {
            Expr::Lit(_) | Expr::Unread(..) | Expr::Var(..) => {}
            Expr::New(_, args, _) => args.iter().for_each(|arg| given(arg, names, out)),
            Expr::Member(object, _) => given(object, names, out),
            Expr::Index(object, index) => {
                given(object, names, out);
                given(index, names, out);
            }
            Expr::Call(callee, args, _) => {
                if let (Expr::Member(_, name), Some(Expr::Lit(Value::Str(text)))) = (&**callee, args.get(1))
                    && names.text(*name) == "signal"
                    && !out.contains(text)
                {
                    out.push(text.clone());
                }
                given(callee, names, out);
                args.iter().for_each(|arg| given(arg, names, out));
            }
            Expr::Function(function) => match &function.body {
                Body::Expr(expr) => given(expr, names, out),
                Body::Block(statements) => block(statements, names, out),
            },
            Expr::Array(items) => items.iter().for_each(|item| match item {
                Item::One(expr) | Item::Spread(expr) => given(expr, names, out),
            }),
            Expr::Object(fields) => fields.iter().for_each(|field| match field {
                Field::One(_, expr) | Field::Spread(expr) => given(expr, names, out),
                Field::Computed(key, expr) => {
                    given(key, names, out);
                    given(expr, names, out);
                }
            }),
            Expr::Cond(test, then, otherwise) => {
                given(test, names, out);
                given(then, names, out);
                given(otherwise, names, out);
            }
            Expr::Binary(_, left, right)
            | Expr::And(left, right)
            | Expr::Or(left, right)
            | Expr::Coalesce(left, right) => {
                given(left, names, out);
                given(right, names, out);
            }
            Expr::Not(inner) | Expr::Neg(inner) | Expr::Yield(inner) | Expr::Spread(inner) => {
                given(inner, names, out)
            }
            Expr::Template(_, values) => values.iter().for_each(|value| given(value, names, out)),
        }
    }
    let mut out = Vec::new();
    for layer in model.program.module.layers.values() {
        given(layer, &model.program.names, &mut out);
    }
    out
}

/// A reaction that reads views before it sends anything: each key it reads, and each way
/// through its handler with what that way takes of what the keys hold. The terms name the
/// state of the key in each place `rd0`, `rd1`, and so on.
pub struct Gated {
    pub reads: Vec<(Sym, Arc<str>)>,
    pub ways: Vec<(Vec<String>, Vec<Sent>)>,
}

/// Every way through a reaction's handler, given what it reacts to, with each command it
/// sends taken or refused and each view it reads holding anything.
pub fn gated(model: &Model, handler: &Value, argument: &Value, saga: bool) -> Result<Gated, ()> {
    let mut reads: Vec<(Sym, Arc<str>)> = Vec::new();
    let mut found = Vec::new();
    let mut unused = Vec::new();
    ways(model, &Given::default(), &mut unused, |run, _| {
        run.reading = Some(reads.clone());
        run.sends = Some(Vec::new());
        run.started.clear();
        if saga {
            // A saga is run through what undoes its steps and what it runs at its end. Where
            // it waits it goes on given each text some Layer gives a run.
            run.awaits = Awaits::Each(signalled(model));
            let ended = run.saga(handler, S::Val(argument.clone()));
            run.awaits = Awaits::Never;
            if !matches!(ended, Ok(true)) {
                return Err(gave_up());
            }
        } else {
            let ended = match run.call(&S::Val(handler.clone()), vec![S::Val(argument.clone())], 0) {
                Ok(made) => run.perform(made),
                Err(no) => Err(no),
            };
            // It ended, or failed with what it did not catch: either way it does no more.
            if !matches!(ended, Ok(_) | Err(No::Refused(_) | No::Rejected)) {
                return Err(gave_up());
            }
        }
        reads = run.reading.take().unwrap_or_default();
        let mut sent = Vec::with_capacity(run.trail.len());
        for one in &run.trail {
            sent.push(match one {
                Trailed::Send(aggregate, command, ended) => {
                    Sent::Send(*aggregate, run.whole(command).ok_or_else(gave_up)?, *ended)
                }
                Trailed::Start(saga, key, input) => Sent::Start(
                    *saga,
                    run.whole(key).ok_or_else(gave_up)?,
                    run.whole(input).ok_or_else(gave_up)?,
                ),
                Trailed::Signal(saga, key, name, value) => match (run.whole(key), run.whole(value)) {
                    (Some(Value::Str(key)), Some(Value::Str(value))) => {
                        Sent::Signal(*saga, key, name.clone(), value)
                    }
                    _ => return Err(gave_up()),
                },
                Trailed::Await(name, value) => Sent::Await(name.clone(), value.clone()),
                Trailed::Later(aggregate, command) => {
                    Sent::Later(*aggregate, run.whole(command).ok_or_else(gave_up)?)
                }
            });
        }
        found.push((run.path.clone(), sent));
        Ok(())
    })
    .map_err(|_| ())?;
    Ok(Gated { reads, ways: found })
}
