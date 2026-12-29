//! Reaches every model a sequence of commands can leave, one at a time.
//!
//! A caller sends a command with each value the request gave for its
//! fields. What reacts to it is queued, and runs one command at a time: a
//! policy or a saga is stopped before each command it sends, so a caller's
//! next command, or another reaction's, lands between any two. Every order
//! is reached. A rule is looked at wherever nothing is left to react.

use super::Engine;
use crate::eval::{Host, Res, Stop};
use crate::ir::*;
use crate::model::{Fault, Model, Report, RuleReport};
use rustc_hash::FxHashMap;
use std::sync::Arc;
use std::time::Instant;

pub struct Explicit;

#[derive(Clone, PartialEq, Eq, Hash)]
struct Instance {
    aggregate: Sym,
    id: Arc<str>,
    state: Value,
    events: Arc<Vec<Value>>,
    /// How many events it has recorded, where some code of the model reads a `version`:
    /// nothing otherwise, so that two models that differ only by it are one.
    version: u32,
}

/// What something a reaction did came to: kept, so that the reaction run again gets the same.
#[derive(Clone, PartialEq, Eq, Hash)]
enum Outcome {
    Accepted,
    Rejected(Value),
    /// Which of the answers an external system can give it gave.
    Answered(u32),
    /// A command was scheduled.
    Armed,
    /// What a saga's step read: a step run again reads what it read.
    Read(Value),
}

/// A reaction that has not finished: what it reacts to, and what it has done so far.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Task {
    /// The policy's place among the model's, or the saga's past them.
    by: u32,
    /// The key it is run under, a policy's or a saga's: a policy takes the events of one
    /// key one at a time, and those of two keys at once.
    key: Arc<str>,
    /// The instance the event is from: a policy is given the events of one in order.
    source: Arc<str>,
    argument: Value,
    journal: Arc<Vec<Outcome>>,
    /// What a saga's run waits to be given, by name.
    waiting: Option<Arc<str>>,
    /// It runs something a second time: an event delivered again, or a step run again.
    again: Option<Arc<Again>>,
}

/// A reaction as the models it waits in hold it: one for all of them, and its number worked
/// out once. How many wait grows as a search goes on, and each step leaves all but one be.
#[derive(Clone)]
struct Held {
    task: Arc<Task>,
    print: u128,
}

impl From<Task> for Held {
    fn from(task: Task) -> Self {
        let print = print_of(&task);
        Held {
            task: Arc::new(task),
            print,
        }
    }
}

impl std::ops::Deref for Held {
    type Target = Task;
    fn deref(&self) -> &Task {
        &self.task
    }
}

impl PartialEq for Held {
    fn eq(&self, other: &Self) -> bool {
        self.print == other.print && self.task == other.task
    }
}
impl Eq for Held {}

impl std::hash::Hash for Held {
    fn hash<H: std::hash::Hasher>(&self, into: &mut H) {
        self.print.hash(into);
    }
}

/// What is run a second time, and which commands were taken the first: a command's id comes
/// from the delivery or the step and its place in it, so the instance that took one then
/// does nothing more now.
#[derive(PartialEq, Eq, Hash)]
struct Again {
    /// The saga's step, or the whole of a policy's handler.
    step: Option<Arc<str>>,
    took: Took,
}

/// Which instance took each command something sent, in order: none for one that was refused.
type Took = Vec<Option<(Sym, Arc<str>)>>;

/// An event as it was recorded: on which instance, and which of the model's times it was.
type Recorded = (Sym, Arc<str>, Value, u8);

/// What a projection was given: under a key, an event and its source's state.
type Fed = (Sym, Arc<str>, Value, Value);

/// What a saga's run was given: the saga, its key, the name, and what was given.
type Signal = (Sym, Arc<str>, Arc<str>, Value);

/// What the views hold, and what the projections were given, once given some events.
#[derive(Clone, PartialEq, Eq, Hash, Default)]
struct Told {
    views: Shared<Vec<(Sym, Arc<str>, Value)>>,
    fed: Shared<Vec<Fed>>,
}

/// A list as the models that hold the same one hold it: one for all of them, with its number
/// worked out once. A step copies the lists it changes, and leaves the rest be.
#[derive(Default)]
struct Shared<T>(Arc<Numbered<T>>);

#[derive(Default)]
struct Numbered<T> {
    list: T,
    print: std::sync::OnceLock<u128>,
}

impl<T: Clone> Clone for Numbered<T> {
    /// It is copied to be changed: its number is another's by then.
    fn clone(&self) -> Self {
        Numbered {
            list: self.list.clone(),
            print: std::sync::OnceLock::new(),
        }
    }
}

impl<T> Clone for Shared<T> {
    fn clone(&self) -> Self {
        Shared(self.0.clone())
    }
}

impl<T> From<T> for Shared<T> {
    fn from(list: T) -> Self {
        Shared(Arc::new(Numbered {
            list,
            print: std::sync::OnceLock::new(),
        }))
    }
}

impl<T: Clone> Shared<T> {
    /// The list itself: taken where nothing else holds it, and a copy where something does.
    fn own(self) -> T {
        Arc::try_unwrap(self.0).map_or_else(|held| held.list.clone(), |held| held.list)
    }
}

impl<T> std::ops::Deref for Shared<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.0.list
    }
}

impl<T: Clone> std::ops::DerefMut for Shared<T> {
    fn deref_mut(&mut self) -> &mut T {
        let held = Arc::make_mut(&mut self.0);
        held.print = std::sync::OnceLock::new();
        &mut held.list
    }
}

impl<T: PartialEq> PartialEq for Shared<T> {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0) || self.0.list == other.0.list
    }
}
impl<T: Eq> Eq for Shared<T> {}

impl<T: std::hash::Hash> std::hash::Hash for Shared<T> {
    fn hash<H: std::hash::Hasher>(&self, into: &mut H) {
        self.0.print.get_or_init(|| print_of(&self.0.list)).hash(into);
    }
}

#[derive(Clone, PartialEq, Eq, Hash, Default)]
pub(super) struct State {
    /// By aggregate and id, in order: the same model is the same value however it was reached.
    /// Each is held by every model it is the same in: a step copies the one it changes.
    instances: Vec<Arc<Instance>>,
    tasks: Vec<Held>,
    /// The saga runs that have started, each once.
    started: Shared<Vec<(Sym, Arc<str>)>>,
    /// What each saga's run was given, by saga, key and name: the first of each stands.
    signals: Shared<Vec<Signal>>,
    /// The commands scheduled, each to land some time from now.
    timers: Vec<(Sym, Value)>,
    /// Each key of each view the engine folds, with what it holds.
    views: Shared<Vec<(Sym, Arc<str>, Value)>>,
    /// What a view some reaction reads held under a key before an event it has been given
    /// here and a platform may not have given it yet, oldest first: nothing for a key it
    /// did not hold. A reaction reads the oldest of a key, until the view catches up.
    behind: Vec<(Sym, Arc<str>, Value)>,
    /// What each projection was given that the instances do not show: under a key, an event
    /// and its source's state.
    fed: Shared<Vec<Fed>>,
    /// What every instance recorded, in the order it was recorded, with the time it was:
    /// kept where a rewrite is followed by building views again.
    log: Shared<Vec<Recorded>>,
    /// What a view that what comes first makes a difference to was given last, in the order it
    /// was: each can still come before another. Kept where such a view is.
    recent: Shared<Vec<Recorded>>,
    /// What each such view held before that, and what each projection it tells was given.
    earlier: Told,
    /// A saga's step was run again: one is, in a sequence.
    reran: bool,
    /// Which of the model's times it is.
    clock: u8,
}

struct Node {
    parent: u32,
    label: Arc<str>,
    /// The commands callers sent to get here.
    used: u32,
}

/// The time commands are handled at, in milliseconds: the first of January 2026.
const NOW: f64 = 1_767_225_600_000.0;

fn no(what: impl Into<String>) -> Stop {
    Stop::Unread(Unread {
        line: 0,
        what: what.into(),
    })
}

/// Something the engine itself hands to the model's code: who an event is from, a model's
/// instances, a step before and after. A real platform may give more of it than is here,
/// so a field of it that is not here is not run, where a plain object would read it as
/// `undefined`.
fn object(mut fields: Vec<(Sym, Value)>) -> Value {
    fields.sort_by_key(|(name, _)| *name);
    Value::Obj(Arc::new(Obj {
        class: Some(crate::eval::given()),
        fields,
    }))
}

/// What a command is decided with: who sent it.
struct Sent<'a> {
    contexts: &'a [(Sym, Value)],
    /// What the handler itself provides, as it runs: innermost last.
    provided: Vec<(Sym, Value)>,
    /// The time it is decided at.
    now: f64,
}

impl Host for Sent<'_> {
    fn now(&mut self) -> Option<f64> {
        Some(self.now)
    }
    fn send(&mut self, _aggregate: Sym, _command: &Value) -> Res<Value> {
        Err(no("a command sent from decide"))
    }
    fn start(&mut self, _saga: Sym, _key: &Value, _input: &Value) -> Res<Value> {
        Err(no("a saga started from decide"))
    }
    fn context(&mut self, context: Sym) -> Option<Value> {
        self.provided
            .iter()
            .rev()
            .chain(self.contexts.iter().rev())
            .find(|(name, _)| *name == context)
            .map(|(_, value)| value.clone())
    }

    fn provided(&mut self) -> Vec<(Sym, Value)> {
        self.contexts
            .iter()
            .chain(self.provided.iter())
            .cloned()
            .collect()
    }

    fn provide(&mut self, context: Sym, value: Option<Value>) -> Option<Value> {
        let before = self
            .provided
            .iter()
            .rev()
            .find(|(name, _)| *name == context)
            .map(|(_, value)| value.clone());
        self.provided.retain(|(name, _)| *name != context);
        if let Some(value) = value {
            self.provided.push((context, value));
        }
        before
    }
}

/// One step of a reaction: what it did before is given what it came to then, the next
/// command lands, and the one after stops it.
struct Step<'m> {
    model: &'m Model,
    state: &'m mut State,
    journal: Arc<Vec<Outcome>>,
    at: usize,
    landed: bool,
    added: Vec<Outcome>,
    /// The request contexts the reaction has given what it sends, innermost last.
    given: Vec<(Sym, Value)>,
    /// The answers picked for the external systems this step calls for the first time.
    choices: &'m [u32],
    chosen: usize,
    /// What to run when the saga ends, in the order it was registered.
    finalizers: Vec<Value>,
    /// The saga's run this is a step of.
    run: Option<(Sym, Arc<str>)>,
    /// What this runs a second time, where it does.
    again: Option<Arc<Again>>,
    /// The saga's step being run: none in a policy's handler, which is one whole.
    scope: Option<Arc<str>>,
    /// Whether what is run can be run again at all: a policy's handler, or a saga's step.
    scoped: bool,
    /// Where in the journal the scope began.
    began: usize,
    /// How many commands the scope has sent.
    ordinal: usize,
    /// Which instance took each command the scope sent: none for one that was refused.
    took: Vec<Option<(Sym, Arc<str>)>>,
    /// Run again, the scope can come to something else: an external system answered, or a
    /// command was refused.
    differs: bool,
    /// The scope read something: where it had sent something too, it can come to something
    /// else once it is run again, on what there is by then.
    looked: bool,
    /// What this step read, where that is what it did.
    saw: Option<Sym>,
    /// The scope did something in this step that it had not done before.
    fresh: bool,
    /// The step that was run again has ended: from here on the run is as any other.
    settled: bool,
    /// A step that ended in this one, to run again: where it began, its name, and what it took.
    redo: Option<(usize, Arc<str>, Took)>,
}

impl Step<'_> {
    /// What was done at this place before, where anything was.
    fn before(&self) -> Option<Outcome> {
        self.journal
            .get(self.at)
            .or_else(|| self.added.get(self.at - self.journal.len()))
            .cloned()
    }

    /// What was read at this place before. A reaction goes on from what it read, whatever is
    /// there by now: a read is a moment of its own, and what others do lands between it and
    /// what the reaction does next.
    fn had_read(&mut self) -> Res<Option<Value>> {
        match self.before() {
            Some(Outcome::Read(held)) => {
                self.looked = true;
                self.at += 1;
                Ok(Some(held))
            }
            Some(_) => Err(no("something read where something else was done before")),
            None if self.landed => Err(Stop::Suspend),
            None => Ok(None),
        }
    }

    /// Whether the scope, run again, can come to something else than it did.
    fn varies(&self) -> bool {
        self.differs || (self.looked && !self.took.is_empty())
    }

    fn has_read(&mut self, of: Sym, held: Value) {
        self.saw = Some(of);
        self.landed = true;
        self.fresh = true;
        self.looked = true;
        self.added.push(Outcome::Read(held));
        self.at += 1;
    }
}

impl Host for Step<'_> {
    fn now(&mut self) -> Option<f64> {
        Some(time(self.model, self.state))
    }
    fn context(&mut self, context: Sym) -> Option<Value> {
        self.given
            .iter()
            .rev()
            .find(|(name, _)| *name == context)
            .map(|(_, value)| value.clone())
    }

    fn provided(&mut self) -> Vec<(Sym, Value)> {
        self.given.clone()
    }

    fn provide(&mut self, context: Sym, value: Option<Value>) -> Option<Value> {
        let before = self.context(context);
        self.given.retain(|(name, _)| *name != context);
        if let Some(value) = value {
            self.given.push((context, value));
        }
        before
    }

    fn send(&mut self, aggregate: Sym, command: &Value) -> Res<Value> {
        crate::scope::sent(aggregate);
        let target = if self.scoped {
            addressed(self.model, aggregate, command)
        } else {
            None
        };
        let ordinal = self.ordinal;
        self.ordinal += 1;
        let outcome = match self.before() {
            Some(outcome) => outcome,
            // The instance took this command the first time: it does nothing more.
            None if target.is_some()
                && self
                    .again
                    .as_ref()
                    .filter(|again| again.step == self.scope)
                    .and_then(|again| again.took.get(ordinal))
                    == Some(&target) =>
            {
                self.added.push(Outcome::Accepted);
                Outcome::Accepted
            }
            None if self.landed => return Err(Stop::Suspend),
            None => {
                self.landed = true;
                self.fresh = true;
                let outcome = apply(self.model, self.state, aggregate, command, &self.given)?;
                self.added.push(outcome.clone());
                outcome
            }
        };
        self.at += 1;
        match &outcome {
            Outcome::Rejected(_) => {
                self.differs = true;
                self.took.push(None);
            }
            _ => self.took.push(target),
        }
        match outcome {
            Outcome::Rejected(rejection) => Err(Stop::Reject(rejection)),
            _ => Ok(Value::Undef),
        }
    }

    fn read(&mut self, view: Sym, key: &Value) -> Res<Option<Value>> {
        crate::scope::read(view);
        let names = &self.model.program.names;
        if !self.model.views.iter().any(|one| one.name == view) {
            return Err(no(format!(
                "{}, a view the engine left out, read",
                names.text(view)
            )));
        }
        let Some(key) = id_of(self.model, key) else {
            return Err(no(format!(
                "{} read under a key that is no text",
                names.text(view)
            )));
        };
        if let Some(held) = self.had_read()? {
            return Ok((!matches!(held, Value::Undef)).then_some(held));
        }
        // A view that has not caught up is read as it was before what it has yet to be given.
        let late = self
            .state
            .behind
            .iter()
            .find(|(of, under, _)| *of == view && *under == key)
            .map(|(.., was)| was.clone());
        let held = match late {
            Some(was) => (!matches!(was, Value::Undef)).then_some(was),
            None => self
                .state
                .views
                .iter()
                .find(|(of, under, _)| *of == view && *under == key)
                .map(|(.., held)| held.clone()),
        };
        self.has_read(view, held.clone().unwrap_or(Value::Undef));
        Ok(held)
    }

    fn get(&mut self, aggregate: Sym, key: &Value) -> Res<Value> {
        let names = &self.model.program.names;
        let Some(id) = id_of(self.model, key) else {
            return Err(no(format!(
                "{} read under a key that is no text",
                names.text(aggregate)
            )));
        };
        if let Some(held) = self.had_read()? {
            return Ok(held);
        }
        let Some(defined) = self.model.aggregates.iter().find(|one| one.name == aggregate) else {
            return Err(no(format!(
                "{} is not one of the model's aggregates",
                names.text(aggregate)
            )));
        };
        crate::scope::addressed(aggregate, &id);
        crate::scope::read(aggregate);
        let held = match self
            .state
            .instances
            .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(aggregate, &*id)))
        {
            Ok(at) => self.state.instances[at].state.clone(),
            Err(_) => defined.initial.clone(),
        };
        self.has_read(aggregate, held.clone());
        Ok(held)
    }

    fn rewrite(&mut self, aggregate: Sym, id: &Value, rewrite: &Value) -> Res<Value> {
        crate::scope::sent(aggregate);
        let names = &self.model.program.names;
        match self.before() {
            Some(_) => {
                self.at += 1;
                return Ok(Value::Undef);
            }
            // It changes the model as a command does: the one after stops here.
            None if self.landed => return Err(Stop::Suspend),
            None => {}
        }
        let Some(id) = id_of(self.model, id) else {
            return Err(no(format!(
                "{} rewritten under a key that is no text",
                names.text(aggregate)
            )));
        };
        let class = match rewrite {
            Value::Obj(obj) => obj.class,
            _ => None,
        };
        let Some(defined) = self
            .model
            .rewrites
            .iter()
            .find(|one| Some(one.name) == class && one.of == aggregate)
        else {
            return Err(no(format!(
                "a rewrite of {} the engine did not read",
                names.text(aggregate)
            )));
        };
        self.landed = true;
        self.fresh = true;
        rewrite_now(self.model, self.state, aggregate, &id, defined, rewrite)?;
        self.added.push(Outcome::Accepted);
        self.at += 1;
        Ok(Value::Undef)
    }

    fn enter(&mut self, step: &Arc<str>) {
        self.scope = Some(step.clone());
        self.scoped = true;
        self.began = self.at;
        self.ordinal = 0;
        self.took.clear();
        self.differs = false;
        self.looked = false;
        self.fresh = false;
    }

    fn leave(&mut self, step: &Arc<str>, well: bool) -> Res<()> {
        self.scope = None;
        self.scoped = false;
        if !(well && self.fresh) {
            return Ok(());
        }
        // The step ran in this one. The saga's next step runs some time after: it stops here,
        // and may have stopped before what the step gave was kept, which runs the step again.
        let reran = self
            .again
            .as_ref()
            .is_some_and(|again| again.step.as_ref() == Some(step));
        self.settled = reran;
        if self.model.faults.rerun && self.varies() && !self.state.reran && !reran {
            self.redo = Some((self.began, step.clone(), std::mem::take(&mut self.took)));
        }
        Err(Stop::Suspend)
    }

    fn schedule(&mut self, aggregate: Sym, command: &Value) -> Res<Value> {
        crate::scope::sent(aggregate);
        if self.before().is_none() {
            // Scheduled again by what runs a second time, it stays as it is.
            if !self.again.as_ref().is_some_and(|again| again.step == self.scope) || !self.scoped {
                self.state.timers.push((aggregate, command.clone()));
            }
            self.added.push(Outcome::Armed);
        }
        self.at += 1;
        Ok(Value::Undef)
    }

    fn answer(&mut self, system: Sym, operation: Sym) -> Res<Value> {
        let names = &self.model.program.names;
        let Some((_, _, successes, errors)) = self
            .model
            .externals
            .iter()
            .find(|(of, named, ..)| *of == system && *named == operation)
        else {
            return Err(no(format!(
                "{}.{}, which the request gives no answers for",
                names.text(system),
                names.text(operation)
            )));
        };
        let picked = match self.before() {
            Some(Outcome::Answered(picked)) => picked,
            Some(_) => return Err(no("an external system called where a command was sent before")),
            None => match self.choices.get(self.chosen) {
                Some(picked) => {
                    self.chosen += 1;
                    self.fresh = true;
                    self.added.push(Outcome::Answered(*picked));
                    *picked
                }
                // Which answer it gives is the engine's to pick: every one is tried.
                None => return Err(Stop::Choose(successes.len() + errors.len())),
            },
        };
        self.at += 1;
        self.differs = true;
        match successes.get(picked as usize) {
            Some(value) => Ok(value.clone()),
            None => match errors.get(picked as usize - successes.len()) {
                Some(error) => Err(Stop::Reject(error.clone())),
                None => Err(no("an answer past the ones the request gave")),
            },
        }
    }

    fn signal(&mut self, saga: Sym, key: &Value, name: &Arc<str>, value: &Value) -> Res<Value> {
        crate::scope::sent(saga);
        let Value::Str(key) = key else {
            return Err(no("a saga signalled under a key that is no text"));
        };
        // A run takes the first it is given under a name: one that comes again changes nothing.
        if !self
            .state
            .signals
            .iter()
            .any(|(of, at, named, _)| *of == saga && at == key && named == name)
        {
            self.state
                .signals
                .push((saga, key.clone(), name.clone(), value.clone()));
        }
        Ok(Value::Undef)
    }

    fn awaited(&mut self, name: &Arc<str>) -> Res<Value> {
        let Some((saga, key)) = &self.run else {
            return Err(no("a wait outside a saga"));
        };
        match self
            .state
            .signals
            .iter()
            .find(|(of, at, named, _)| of == saga && at == key && named == name)
        {
            Some((.., value)) => Ok(value.clone()),
            None => Err(Stop::Wait(name.clone())),
        }
    }

    fn finalizer(&mut self, run: Value) {
        self.finalizers.push(run);
    }

    fn start(&mut self, saga: Sym, key: &Value, input: &Value) -> Res<Value> {
        let Value::Str(key) = key else {
            return Err(no("a saga started under a key that is no text"));
        };
        let run = (saga, key.clone());
        crate::scope::sent(saga);
        if let Err(at) = self.state.started.binary_search(&run) {
            self.state.started.insert(at, run);
            let names = &self.model.program.names;
            let mut fields = match input {
                Value::Obj(obj) => obj.fields.clone(),
                _ => Vec::new(),
            };
            fields.push((names.met("key"), Value::Str(key.clone())));
            let by = self.model.policies.len()
                + self
                    .model
                    .sagas
                    .iter()
                    .position(|one| one.name == saga)
                    .ok_or_else(|| no(format!("{} is not one of the model's sagas", names.text(saga))))?;
            self.state.tasks.push(Held::from(Task {
                by: by as u32,
                key: key.clone(),
                source: Arc::from(""),
                argument: object(fields),
                journal: Arc::new(Vec::new()),
                waiting: None,
                again: None,
            }));
        }
        Ok(Value::Undef)
    }
}

/// The instance a command is sent to, where its `keyOf` says. A decision keeps that it took
/// one with the first of the instances it reads.
fn addressed(model: &Model, aggregate: Sym, command: &Value) -> Option<(Sym, Arc<str>)> {
    if let Some(decision) = model.decisions.iter().find(|one| one.name == aggregate) {
        let made = model
            .program
            .call(&decision.key_of, vec![command.clone()], 0, &mut None);
        let Ok(Value::Obj(keys)) = made else { return None };
        return decision
            .reads
            .iter()
            .map(|(name, of)| match keys.get(*name) {
                Some(Value::Str(id)) => Some((model.program.names.text(*of), id.clone())),
                _ => None,
            })
            .collect::<Option<Vec<_>>>()?
            .into_iter()
            .min()
            .map(|(of, id)| (aggregate, Arc::from(format!("{of}/{id}"))));
    }
    let defined = model.aggregates.iter().find(|one| one.name == aggregate)?;
    match model
        .program
        .call(&defined.key_of, vec![command.clone()], 0, &mut None)
    {
        Ok(Value::Str(id)) => Some((aggregate, id)),
        _ => None,
    }
}

/// A time, as the moment the library makes of it: what a handler is given as `now`.
fn moment(model: &Model, time: f64) -> Value {
    model.program.moment(time)
}

/// `{ now }` and `{ at }`: the time a command is handled at. One, so that a model that reads it runs.
fn clock(model: &Model, state: &State, key: &str) -> Value {
    given(
        model,
        vec![(model.program.names.met(key), moment(model, time(model, state)))],
    )
}

/// What the engine hands a handler beside the state and the command. It is not all a real
/// platform gives one: a field of it that is not here is not run, where a plain object
/// would read it as `undefined`.
fn given(model: &Model, fields: Vec<(Sym, Value)>) -> Value {
    Value::Obj(Arc::new(Obj {
        class: Some(model.program.given),
        fields,
    }))
}

/// What `decide` is handed of the instance a command is for: the time, the instance's id,
/// its stream, and how many events it has recorded where the model reads that.
fn deciding(model: &Model, state: &State, aggregate: Sym, id: &Arc<str>) -> Value {
    let names = &model.program.names;
    let mut fields = vec![
        (names.met("now"), moment(model, time(model, state))),
        (model.program.id, Value::Str(id.clone())),
        (
            names.met("stream"),
            Value::str(&format!("{}/{id}", names.text(aggregate))),
        ),
    ];
    if model.versioned {
        let version = state
            .instances
            .iter()
            .find(|one| one.aggregate == aggregate && one.id == *id)
            .map_or(0, |one| one.version);
        fields.push((names.met("version"), Value::Num(f64::from(version))));
    }
    given(model, fields)
}

/// The time it is in a model, in milliseconds.
fn time(model: &Model, state: &State) -> f64 {
    NOW + model.times.get(state.clock as usize).copied().unwrap_or(0.0)
}

/// Run a handler that may be an effect: what it gives, or the rejection it fails with.
fn decided(
    model: &Model,
    handler: &Value,
    args: Vec<Value>,
    contexts: &[(Sym, Value)],
    now: f64,
) -> Res<Result<Value, Value>> {
    let program = &model.program;
    let mut sent = Sent {
        contexts,
        provided: Vec::new(),
        now,
    };
    let mut host: Option<&mut dyn Host> = Some(&mut sent);
    match program
        .call(handler, args, 0, &mut host)
        .and_then(|made| match &made {
            Value::Lib(_) => program.perform(&made, 0, &mut host),
            _ => Ok(made),
        }) {
        Ok(value) => Ok(Ok(value)),
        // A handler that dies records nothing and answers with no rejection: it is not run.
        Err(Stop::Die(_)) => Err(no("a handler that dies: its defect is not followed")),
        Err(Stop::Cause(_)) => Err(no(
            "a handler that ends for more than one reason: they are not followed",
        )),
        Err(Stop::Reject(rejection)) => Ok(Err(rejection)),
        Err(stop) => Err(stop),
    }
}

/// Put the reactions that wait in one order, once a step is done: two models that differ
/// only by which of two keys was given something first are the same. What one key was given
/// from one source stays in the order it was.
fn in_line(model: &Model, state: &mut State) {
    state
        .tasks
        .sort_by(|one, two| place(model, one).cmp(&place(model, two)));
}

/// Which line a reaction waits in: who runs it, under which key, and where it came from.
fn place<'t>(model: &Model, task: &'t Task) -> (Sym, &'t str, &'t str) {
    (reactor(model, task), &task.key, &task.source)
}

/// The policy or the saga a reaction is run by.
fn reactor(model: &Model, task: &Task) -> Sym {
    let by = task.by as usize;
    match model.policies.get(by) {
        Some(policy) => policy.name,
        None => model.sagas[by - model.policies.len()].name,
    }
}

/// Which reactions wait for their turn. A policy runs what comes to one key one at a time,
/// and what one instance recorded in the order it did: what two instances recorded comes to
/// a key in any order. Nothing keeps two keys, or two policies, from running at once.
///
/// They are in line, so what comes to one key of a policy is side by side, and what one
/// instance recorded is within that.
fn queued(model: &Model, state: &State) -> Vec<bool> {
    let mut waits = Vec::with_capacity(state.tasks.len());
    let alike = |one: &Held, two: &Held| reactor(model, one) == reactor(model, two) && one.key == two.key;
    for line in state.tasks.chunk_by(alike) {
        let is_policy = |task: &Held| (task.by as usize) < model.policies.len();
        let begun = |task: &Held| !task.journal.is_empty() || task.again.is_some();
        let running = line.iter().filter(|task| begun(task)).count();
        for (at, task) in line.iter().enumerate() {
            let after = at > 0 && line[at - 1].source == task.source;
            waits.push(is_policy(task) && (after || running > usize::from(begun(task))));
        }
    }
    waits
}

/// Queue each policy that reacts to an event, under each key it goes to.
fn react(
    model: &Model,
    state: &mut State,
    from: Sym,
    source: &Value,
    event: &Value,
    held: Option<&Value>,
) -> Res<()> {
    let names = &model.program.names;
    let Value::Obj(recorded) = event else {
        return Ok(());
    };
    for (by, policy) in model.policies.iter().enumerate() {
        if policy.from != from
            || matches!(policy.handler, Value::Undef)
            || !recorded.class.is_some_and(|class| policy.on.contains(&class))
        {
            continue;
        }
        let of = id_of(model, source).unwrap_or_else(|| Arc::from(""));
        let to = if policy.keyed {
            let Some(tag) = model.program.tag_of(event).and_then(|tag| names.find(&tag)) else {
                continue;
            };
            let routing = object(vec![
                (names.met("event"), event.clone()),
                (names.met("source"), source.clone()),
                (names.met("state"), held.cloned().unwrap_or(Value::Undef)),
                (names.met("envelope"), envelope(model, state, source)),
            ]);
            let own: &[Sym] = if policy.own { &[from] } else { &[] };
            routes(model, &policy.key_of, own, tag, from, source, &routing)?
                .into_iter()
                .map(|(route, key)| (route, reference(model, policy.key, &key), key))
                .collect()
        } else {
            vec![(None, source.clone(), of.clone())]
        };
        for (route, keyed, key) in to {
            let mut fields = vec![
                (names.met("source"), source.clone()),
                (names.met("key"), keyed),
                (names.met("event"), event.clone()),
            ];
            if policy.keyed {
                let route = route.map_or(Value::Undef, |route| Value::str(names.text(route)));
                fields.push((names.met("route"), route));
            }
            if let Some(held) = held {
                fields.push((names.met("state"), held.clone()));
            }
            let task = Task {
                by: by as u32,
                key,
                source: Arc::from(format!("{}/{of}", names.text(from))),
                argument: object(fields),
                journal: Arc::new(Vec::new()),
                waiting: None,
                again: None,
            };
            state.tasks.push(task.into());
        }
    }
    Ok(())
}

/// What a route is told of an event besides the event: whose it is, and when it was.
fn envelope(model: &Model, state: &State, source: &Value) -> Value {
    let id = id_of(model, source).map(Value::Str).unwrap_or(Value::Undef);
    let at = moment(model, time(model, state));
    given(
        model,
        vec![(model.program.id, id), (model.program.names.met("at"), at)],
    )
}

/// What `evolve` is told of an event an instance records: whose it is, when it was, and its
/// place among all the instance recorded, the first of them `1`.
fn recorded(model: &Model, state: &State, aggregate: Sym, id: &Arc<str>, seq: u32) -> Value {
    let names = &model.program.names;
    let stream = format!("{}/{id}", names.text(aggregate));
    let mut fields = vec![
        (names.met("at"), moment(model, time(model, state))),
        (model.program.id, Value::Str(id.clone())),
        (names.met("stream"), Value::str(&stream)),
    ];
    if model.versioned {
        fields.push((names.met("seq"), Value::Num(f64::from(seq))));
    }
    given(model, fields)
}

/// Record events on an instance: fold them into its state, into the views that read it,
/// and queue what reacts.
fn commit(model: &Model, state: &mut State, aggregate: Sym, id: &Arc<str>, events: &[Value]) -> Res<()> {
    let program = &model.program;
    let names = &program.names;
    let Some(defined) = model.aggregates.iter().find(|one| one.name == aggregate) else {
        return Err(no(format!(
            "{} is not one of the model's aggregates",
            names.text(aggregate)
        )));
    };
    crate::scope::made(aggregate, id);
    let place = state
        .instances
        .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(aggregate, &**id)));
    let at = match place {
        Ok(at) => at,
        Err(at) => {
            state.instances.insert(
                at,
                Arc::new(Instance {
                    aggregate,
                    id: id.clone(),
                    state: defined.initial.clone(),
                    events: Arc::new(Vec::new()),
                    version: 0,
                }),
            );
            at
        }
    };
    let mut next = state.instances[at].state.clone();
    let mut seq = state.instances[at].version;
    let tag_of = |event: &Value| program.tag_of(event).and_then(|tag| names.find(&tag));
    for event in events {
        seq += 1;
        if let Some(evolve) = tag_of(event).and_then(|tag| defined.evolve.get(tag)) {
            next = program.call(
                evolve,
                vec![next, event.clone(), recorded(model, state, aggregate, id, seq)],
                0,
                &mut None,
            )?;
        }
    }
    // A platform writes the state down through its schema and reads it back.
    if let Some(ty) = &defined.state {
        next = crate::model::kept(ty, &next, names);
    }
    came(model, Some(aggregate), aggregate, Kind::State, &next);
    let instance = Arc::make_mut(&mut state.instances[at]);
    instance.state = next;
    if model.versioned {
        instance.version += events.len() as u32;
    }
    if model.histories.contains(&aggregate) {
        Arc::make_mut(&mut instance.events).extend(events.iter().cloned());
    }
    if !model.replayed.is_empty() {
        let clock = state.clock;
        state.log.extend(
            events
                .iter()
                .map(|event| (aggregate, id.clone(), event.clone(), clock)),
        );
    }

    let source = reference(model, Some(aggregate), id);
    for event in events {
        react(model, state, aggregate, &source, event, None)?;
        deliver(model, state, aggregate, &source, &Value::Undef, event)?;
    }
    if arrives_apart(model) && apart(model, aggregate) {
        let clock = state.clock;
        state.recent.extend(
            events
                .iter()
                .map(|event| (aggregate, id.clone(), event.clone(), clock)),
        );
        // The oldest is given by now, and nothing comes before it any more.
        let given = state.recent.len().saturating_sub(LATE);
        if given > 0 {
            let given: Vec<Recorded> = state.recent.drain(..given).collect();
            state.earlier = folded(model, &state.earlier, given.iter())?;
        }
    }
    Ok(())
}

/// How many events a view is given in any order that keeps each instance's own: the last
/// so many. What came before them it has been given.
const LATE: usize = 3;

/// Whether what comes first makes a difference to what a view holds.
fn sways(model: &Model, view: Sym) -> bool {
    model.unordered.contains(&view)
}

/// Whether what comes first makes a difference to what a projection is given: a view it hears
/// of holds something else, or tells of it otherwise.
fn swayed(model: &Model, projection: &crate::model::Projection) -> bool {
    !projection.plain
        && projection
            .from
            .iter()
            .any(|from| sways(model, *from) || model.telling.iter().any(|(view, _)| view == from))
}

/// Whether what an aggregate records comes to a view, or a projection, that what comes first
/// makes a difference to.
fn apart(model: &Model, aggregate: Sym) -> bool {
    model
        .views
        .iter()
        .any(|view| sways(model, view.name) && fed_by(model, &view.from, aggregate))
        || model
            .projections
            .iter()
            .any(|one| swayed(model, one) && fed_by(model, &one.from, aggregate))
}

/// What the views hold and the projections were given, once given these too, in this order:
/// of the ones what comes first makes a difference to. Every event the others are given is
/// not among these.
fn folded<'e>(model: &Model, held: &Told, events: impl Iterator<Item = &'e Recorded>) -> Res<Told> {
    let mut state = State {
        views: held.views.clone(),
        fed: held.fed.clone(),
        ..State::default()
    };
    for (aggregate, id, event, at) in events {
        state.clock = *at;
        let source = reference(model, Some(*aggregate), id);
        deliver(model, &mut state, *aggregate, &source, &Value::Undef, event)?;
    }
    Ok(Told {
        views: state.views,
        fed: state.fed,
    })
}

/// What a model comes to where the views and projections that what comes first makes a
/// difference to were told this: the others are as they were.
fn retold(model: &Model, state: &State, told: Told) -> Told {
    let of = |name: Sym| {
        model
            .projections
            .iter()
            .any(|one| one.name == name && swayed(model, one))
    };
    let mut views: Vec<_> = state
        .views
        .iter()
        .filter(|(view, ..)| !sways(model, *view))
        .cloned()
        .chain(
            told.views
                .own()
                .into_iter()
                .filter(|(view, ..)| sways(model, *view)),
        )
        .collect();
    views.sort_by(|one, two| (one.0, &*one.1).cmp(&(two.0, &*two.1)));
    let mut fed: Vec<_> = state
        .fed
        .iter()
        .filter(|(name, ..)| !of(*name))
        .cloned()
        .chain(told.fed.own().into_iter().filter(|(name, ..)| of(*name)))
        .collect();
    // What was given under one key stays in the order it was.
    fed.sort_by(|one, two| (one.0, &*one.1).cmp(&(two.0, &*two.1)));
    Told {
        views: views.into(),
        fed: fed.into(),
    }
}

/// One instance, addressed: an aggregate's by its name and id, or the value that keys it.
fn reference(model: &Model, aggregate: Option<Sym>, id: &Arc<str>) -> Value {
    let names = &model.program.names;
    match aggregate {
        Some(aggregate) => object(vec![
            (names.met("aggregate"), Value::str(names.text(aggregate))),
            (model.program.id, Value::Str(id.clone())),
        ]),
        None => Value::Str(id.clone()),
    }
}

/// The id a route gives: of the instance it addresses, or the value that is the key.
fn id_of(model: &Model, made: &Value) -> Option<Arc<str>> {
    match made {
        Value::Str(id) => Some(id.clone()),
        Value::Obj(obj) => match obj.get(model.program.id) {
            Some(Value::Str(id)) => Some(id.clone()),
            _ => None,
        },
        _ => None,
    }
}

/// A handler for an input: by its tag or its source's name, and by route where it has routes.
fn pick(handlers: &Obj, tag: Sym, origin: Sym, route: Option<Sym>) -> Option<&Value> {
    match handlers.get(tag).or_else(|| handlers.get(origin))? {
        Value::Obj(routes) => routes.get(route?),
        Value::Undef => None,
        handler => Some(handler),
    }
}

/// The keys an input goes to, as the kernel routes it: each with the route that sent it there.
#[allow(clippy::too_many_arguments)]
fn routes(
    model: &Model,
    key_of: &Obj,
    own: &[Sym],
    tag: Sym,
    origin: Sym,
    source: &Value,
    routing: &Value,
) -> Res<Vec<(Option<Sym>, Arc<str>)>> {
    let program = &model.program;
    let mut made = Vec::new();
    match key_of.get(tag).or_else(|| key_of.get(origin)) {
        Some(Value::Obj(named)) => {
            for (route, to) in &named.fields {
                let given = program.call(to, vec![routing.clone()], 0, &mut None)?;
                if let Some(id) = id_of(model, &given) {
                    made.push((Some(*route), id));
                }
            }
        }
        Some(to) if !matches!(to, Value::Undef) => {
            let given = program.call(to, vec![routing.clone()], 0, &mut None)?;
            if let Some(id) = id_of(model, &given) {
                made.push((None, id));
            }
        }
        // The source is the key: an input goes to the key of the instance it came from.
        _ => {
            if own.contains(&origin)
                && let Some(id) = id_of(model, source)
            {
                made.push((None, id));
            }
        }
    }
    Ok(made)
}

/// Give an event to each view and projection that reads its source, as the kernel does:
/// route it to its keys, and for each `evolve`, then `emit` with the state before and after.
/// What a view emits is reacted to, and read by the views that read it.
fn deliver(
    model: &Model,
    state: &mut State,
    origin: Sym,
    source: &Value,
    held: &Value,
    event: &Value,
) -> Res<()> {
    let program = &model.program;
    let names = &program.names;
    let Value::Obj(recorded) = event else {
        return Ok(());
    };
    let Some(tag) = program.tag_of(event).and_then(|tag| names.find(&tag)) else {
        return Ok(());
    };
    let reads = |from: &[Sym]| from.contains(&origin);
    if !model.views.iter().any(|view| reads(&view.from))
        && !model
            .projections
            .iter()
            .any(|projection| !projection.plain && reads(&projection.from))
    {
        return Ok(());
    }
    let at = moment(model, time(model, state));
    let envelope = envelope(model, state, source);
    let (key_name, source_name, state_name, envelope_name, event_name) = (
        names.met("key"),
        names.met("source"),
        names.met("state"),
        names.met("envelope"),
        names.met("event"),
    );
    let routing = object(vec![
        (event_name, event.clone()),
        (source_name, source.clone()),
        (state_name, held.clone()),
        (envelope_name, envelope.clone()),
    ]);
    for projection in model
        .projections
        .iter()
        .filter(|one| !one.plain && reads(&one.from))
    {
        if !recorded.class.is_some_and(|class| projection.on.contains(&class)) {
            continue;
        }
        for (_, key) in routes(
            model,
            &projection.key_of,
            &projection.own,
            tag,
            origin,
            source,
            &routing,
        )? {
            let at = state
                .fed
                .partition_point(|(name, under, ..)| (*name, &**under) <= (projection.name, &*key));
            state
                .fed
                .insert(at, (projection.name, key, event.clone(), held.clone()));
        }
    }
    for view in model.views.iter().filter(|view| reads(&view.from)) {
        let declares = view.declared.as_ref().is_some_and(|tags| tags.contains(&tag));
        let named = |handlers: &Obj| handlers.get(tag).or_else(|| handlers.get(origin)).is_some();
        if !(named(&view.evolve) || named(&view.emit) || declares) {
            continue;
        }
        for (route, key) in routes(model, &view.key_of, &view.own, tag, origin, source, &routing)? {
            // A key an event names is which row it is folded into: a field it comes from is
            // tried with two values, as an instance's id is, so that two rows are reached.
            crate::scope::addressed(view.name, &key);
            let keyed = reference(model, view.key, &key);
            let context = |more: Vec<(Sym, Value)>| {
                let mut fields = vec![
                    (key_name, keyed.clone()),
                    (source_name, source.clone()),
                    (state_name, held.clone()),
                    (envelope_name, envelope.clone()),
                    (names.met("at"), at.clone()),
                ];
                fields.extend(more);
                object(fields)
            };
            let place = state
                .views
                .binary_search_by(|(of, under, _)| (*of, &**under).cmp(&(view.name, &*key)));
            let current = place.ok().map(|at| state.views[at].2.clone());
            let before = match (&current, view.stateful) {
                (_, false) => Value::Null,
                (Some(current), _) => current.clone(),
                (None, _) => view.initial.clone(),
            };
            let evolve = if view.stateful {
                pick(&view.evolve, tag, origin, route)
            } else {
                None
            };
            let current_was = current.clone();
            let mut after = current;
            if let Some(evolve) = evolve {
                let made = program.call(
                    evolve,
                    vec![before.clone(), event.clone(), context(Vec::new())],
                    0,
                    &mut None,
                )?;
                // A view that gives nothing back for a key no longer holds it.
                after = (!matches!(made, Value::Null | Value::Undef)).then_some(made);
                // What reads it may read it as it was, until it catches up.
                // It is behind only to what reads it, and only while something that does is
                // waiting to run: with nothing to read it, when it catches up changes nothing.
                let read_by = model
                    .lagged
                    .iter()
                    .find(|(of, _)| *of == view.name)
                    .map(|(_, readers)| readers.as_slice())
                    .unwrap_or(&[]);
                let awaited = state.tasks.iter().any(|task| {
                    // One that waits for something it is given reads nothing until then.
                    if !ready(model, state, task) {
                        return false;
                    }
                    read_by.contains(&reactor(model, task))
                });
                // It is read as it was before the first of what it has yet to be given, and
                // catches up with all of it at once.
                let already = state
                    .behind
                    .iter()
                    .any(|(of, under, _)| *of == view.name && **under == *key);
                if after != current_was && awaited && !already {
                    state.behind.push((
                        view.name,
                        key.clone(),
                        current_was.clone().unwrap_or(Value::Undef),
                    ));
                }
                match (place, &after) {
                    (Ok(at), Some(next)) => state.views[at].2 = next.clone(),
                    (Ok(at), None) => {
                        state.views.remove(at);
                    }
                    (Err(at), Some(next)) => state.views.insert(at, (view.name, key.clone(), next.clone())),
                    (Err(_), None) => {}
                }
            }
            let now = after.clone().unwrap_or(Value::Null);
            let emitted: Vec<Value> = match (&view.declared, pick(&view.emit, tag, origin, route)) {
                // It declares no events: it emits each one it folds, unchanged.
                (None, _) => evolve.map(|_| event.clone()).into_iter().collect(),
                (Some(_), Some(emit)) => {
                    let given = context(vec![
                        (names.met("before"), before),
                        (names.met("after"), now.clone()),
                    ]);
                    match program.call(emit, vec![event.clone(), given], 0, &mut None)? {
                        Value::Arr(several) => several.to_vec(),
                        one => vec![one],
                    }
                }
                (Some(_), None) if declares => vec![event.clone()],
                (Some(_), None) => Vec::new(),
            };
            for out in emitted.iter().filter(|out| !matches!(out, Value::Undef)) {
                react(model, state, view.name, &keyed, out, Some(&now))?;
                deliver(model, state, view.name, &keyed, &now, out)?;
            }
        }
    }
    Ok(())
}

/// What an instance records once something is run on what it recorded: nothing where it is
/// removed. With it, what became of each event it had, and what the step is called.
type Change = (Option<Vec<Value>>, Vec<Option<Value>>, String);

/// Run a rewrite on what one instance recorded, as a saga does: what it holds is folded
/// again from what is left, and so is everything built from it.
fn rewrite_now(
    model: &Model,
    state: &mut State,
    aggregate: Sym,
    id: &Arc<str>,
    rewrite: &crate::model::Rewrite,
    input: &Value,
) -> Res<()> {
    let program = &model.program;
    let Ok(at) = state
        .instances
        .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(aggregate, &**id)))
    else {
        return Ok(());
    };
    if !model.rewritten.contains(&aggregate) {
        return Err(no(format!(
            "a rewrite of {}, whose instances do not keep what they recorded",
            program.names.text(aggregate)
        )));
    }
    let Some(defined) = model.aggregates.iter().find(|one| one.name == aggregate) else {
        return Ok(());
    };
    let became: Option<Vec<Option<Value>>> = if rewrite.delete {
        None
    } else {
        let mut became = Vec::with_capacity(state.instances[at].events.len());
        for event in state.instances[at].events.iter() {
            let tag = program.tag_of(event).and_then(|tag| program.names.find(&tag));
            became.push(match tag.and_then(|tag| rewrite.handlers.get(tag)) {
                None | Some(Value::Undef) => Some(event.clone()),
                Some(handler) => {
                    match program.call(handler, vec![event.clone(), input.clone()], 0, &mut None)? {
                        Value::Null => None,
                        made => Some(made),
                    }
                }
            });
        }
        Some(became)
    };
    match &became {
        None => {
            state.instances.remove(at);
        }
        Some(became) => {
            let events: Vec<Value> = became.iter().flatten().cloned().collect();
            let mut held = defined.initial.clone();
            for event in &events {
                let tag = program.tag_of(event).and_then(|tag| program.names.find(&tag));
                if let Some(evolve) = tag.and_then(|tag| defined.evolve.get(tag)) {
                    held = program.call(
                        evolve,
                        vec![held, event.clone(), clock(model, state, "at")],
                        0,
                        &mut None,
                    )?;
                }
            }
            let instance = Arc::make_mut(&mut state.instances[at]);
            instance.state = held;
            instance.events = Arc::new(events);
        }
    }
    if model.replayed.contains(&aggregate) {
        let mut left = became.map(|became| became.into_iter());
        state.log = std::mem::take(&mut state.log)
            .own()
            .into_iter()
            .filter_map(|(of, under, event, at)| {
                if of != aggregate || under != *id {
                    return Some((of, under, event, at));
                }
                left.as_mut()?
                    .next()
                    .flatten()
                    .map(|event| (of, under, event, at))
            })
            .collect::<Vec<_>>()
            .into();
        rebuild(model, state)?;
    }
    Ok(())
}

/// Whether some view can hold something else where what two instances recorded comes to it
/// the other way round, and each such order is one a platform could take.
///
/// Where a reaction hears of a view, or reads one, what it did may have come of what the view
/// was given first: that is then not tried the other way round.
fn arrives_apart(model: &Model) -> bool {
    (!model.unordered.is_empty() || !model.telling.is_empty()) && !heard(model)
}

/// Whether what reads these is given what an aggregate records, or what a view that is emits.
fn fed_by(model: &Model, from: &[Sym], aggregate: Sym) -> bool {
    from.iter().any(|from| {
        *from == aggregate
            || model
                .views
                .iter()
                .any(|one| one.name == *from && fed_by(model, &one.from, aggregate))
    })
}

/// Whether a reaction hears of a view or reads one.
fn heard(model: &Model) -> bool {
    !model.lagged.is_empty()
        || model
            .policies
            .iter()
            .any(|policy| model.views.iter().any(|view| view.name == policy.from))
}

/// What a search takes for granted of the order views and projections are given events in.
pub fn taken_in_order(model: &Model) -> Vec<String> {
    let names = &model.program.names;
    let views = model.unordered.iter().map(|view| {
        let view = names.text(*view);
        if heard(model) {
            format!(
                "{view} is given what several instances record in the order they recorded it: a platform keeps the order of each instance alone, and a reaction reads a view of this model, so a search does not try the others"
            )
        } else {
            format!(
                "{view} is given no event after {LATE} that were recorded later: a search tries every order of the last {LATE}, and a platform keeps the order of each instance alone"
            )
        }
    });
    let projections = model
        .projections
        .iter()
        .filter(|projection| !projection.plain)
        .map(|projection| {
            if swayed(model, projection) && !heard(model) {
                return format!(
                    "{} is told of no event after {LATE} that were recorded later: a search tries every order of the last {LATE}, and a platform keeps the order of each instance alone",
                    names.text(projection.name)
                );
            }
            format!(
                "{} is given what several instances record in the order they recorded it: a platform keeps the order of each instance alone, and a rule that reads which came first is not held to the others",
                names.text(projection.name)
            )
        });
    views.chain(projections).collect()
}

/// Build every view and projection again from what the instances recorded, as the kernel
/// does once a rewrite has changed it. What reacted to an event has reacted: nothing does again.
fn rebuild(model: &Model, state: &mut State) -> Res<()> {
    let tasks = std::mem::take(&mut state.tasks);
    let clock = state.clock;
    let log = std::mem::take(&mut state.log);
    state.views.clear();
    // Built again, every view holds what it is built from.
    state.behind.clear();
    state.fed.clear();
    let mut built = Ok(());
    for (aggregate, id, event, at) in log.iter() {
        state.clock = *at;
        let source = reference(model, Some(*aggregate), id);
        built = deliver(model, state, *aggregate, &source, &Value::Undef, event);
        if built.is_err() {
            break;
        }
    }
    state.log = log;
    state.clock = clock;
    state.tasks = tasks;
    state.recent.clear();
    state.earlier = if arrives_apart(model) {
        Told {
            views: state.views.clone(),
            fed: state.fed.clone(),
        }
    } else {
        Told::default()
    };
    built
}

/// Decide a command on its instance, and record what it gives.
fn apply(
    model: &Model,
    state: &mut State,
    aggregate: Sym,
    command: &Value,
    contexts: &[(Sym, Value)],
) -> Res<Outcome> {
    let program = &model.program;
    if let Some(at) = model.decisions.iter().position(|one| one.name == aggregate) {
        return apply_decision(model, state, at, command, contexts);
    }
    let Some(defined) = model.aggregates.iter().find(|one| one.name == aggregate) else {
        return Err(no(format!(
            "{} is not one of the model's aggregates",
            program.names.text(aggregate)
        )));
    };
    let Value::Str(id) = program.call(&defined.key_of, vec![command.clone()], 0, &mut None)? else {
        return Err(no("keyOf gives something that is no text"));
    };
    crate::scope::addressed(aggregate, &id);
    let current = match state
        .instances
        .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(aggregate, &*id)))
    {
        Ok(at) => state.instances[at].state.clone(),
        Err(_) => defined.initial.clone(),
    };
    let Some(tag) = program.tag_of(command).and_then(|tag| program.names.find(&tag)) else {
        return Err(no("a command with no _tag"));
    };
    let Some(decide) = defined.decide.get(tag) else {
        return Err(no(format!(
            "{} has no decide for {}",
            program.names.text(aggregate),
            program.names.text(tag)
        )));
    };
    let names = &program.names;
    // What a call of `decide` is written down as, with what it came to.
    let version = state
        .instances
        .iter()
        .find(|one| one.aggregate == aggregate && one.id == id)
        .map_or(0, |one| one.version);
    let now = time(model, state);
    let decided_as = |came: &str, what: serde_json::Value, after: Option<&Value>| {
        serde_json::json!({
            "kind": "decide",
            "aggregate": names.text(aggregate),
            "command": command.json(names),
            "before": current.json(names),
            "now": now,
            "version": version,
            "contexts": contexts
                .iter()
                .map(|(name, value)| (names.text(*name).to_string(), value.json(names)))
                .collect::<serde_json::Map<_, _>>(),
            came: what,
            "after": after.map(|after| after.json(names)),
        })
    };
    let kind = |came: &str| format!("decide {} {} {came}", names.text(aggregate), names.text(tag));
    let events = match decided(
        model,
        decide,
        vec![
            current.clone(),
            command.clone(),
            deciding(model, state, aggregate, &id),
        ],
        contexts,
        time(model, state),
    )? {
        Err(rejection) => {
            came(model, Some(aggregate), tag, Kind::Rejects, &rejection);
            sample(model, kind("rejects"), || {
                decided_as("rejected", rejection.json(names), None)
            });
            return Ok(Outcome::Rejected(rejection));
        }
        Ok(Value::Arr(events)) => events,
        // A rejection is returned, not thrown: nothing is recorded.
        Ok(rejection @ Value::Obj(_)) => {
            came(model, Some(aggregate), tag, Kind::Rejects, &rejection);
            sample(model, kind("rejects"), || {
                decided_as("rejected", rejection.json(names), None)
            });
            return Ok(Outcome::Rejected(rejection));
        }
        Ok(_) => {
            return Err(no(
                "decide gives something that is no list of events and no rejection",
            ));
        }
    };
    let recorded = serde_json::Value::Array(events.iter().map(|event| event.json(names)).collect());
    if events.is_empty() {
        sample(model, kind("records"), || {
            decided_as("recorded", recorded.clone(), Some(&current))
        });
    }
    if !events.is_empty() {
        commit(model, state, aggregate, &id, &events)?;
        if let Ok(at) = state
            .instances
            .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(aggregate, &*id)))
        {
            let after = state.instances[at].state.clone();
            sample(model, kind("records"), || {
                decided_as("recorded", recorded, Some(&after))
            });
        }
        for event in events.iter() {
            came(model, Some(aggregate), tag, Kind::Records, event);
        }
        if !model.checks.is_empty()
            && let Ok(at) = state
                .instances
                .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(aggregate, &*id)))
        {
            let after = state.instances[at].state.clone();
            look(
                model,
                (aggregate, Some(&state.instances[at].id)),
                &current,
                &after,
                command,
                &events,
                (contexts, time(model, state)),
            );
        }
    }
    Ok(Outcome::Accepted)
}

/// Decide a command against several instances at once, and record on each what it gives.
fn apply_decision(
    model: &Model,
    state: &mut State,
    at: usize,
    command: &Value,
    contexts: &[(Sym, Value)],
) -> Res<Outcome> {
    let program = &model.program;
    let names = &program.names;
    let decision = &model.decisions[at];
    let Value::Obj(keys) = program.call(&decision.key_of, vec![command.clone()], 0, &mut None)? else {
        return Err(no("a decision's keyOf gives something that is no record of ids"));
    };
    let mut ids: Vec<Arc<str>> = Vec::new();
    let mut read: Vec<(Sym, Value)> = Vec::new();
    let mut before: Vec<(Sym, Value)> = Vec::new();
    for (slot, (name, aggregate)) in decision.reads.iter().enumerate() {
        let Some(Value::Str(id)) = keys.get(*name) else {
            return Err(no(format!(
                "a decision's keyOf gives no id for {}",
                names.text(*name)
            )));
        };
        crate::scope::addressed(*aggregate, id);
        let held = match state
            .instances
            .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(*aggregate, &**id)))
        {
            Ok(at) => state.instances[at].state.clone(),
            Err(_) => model
                .aggregates
                .iter()
                .find(|one| one.name == *aggregate)
                .map(|one| one.initial.clone())
                .ok_or_else(|| no("a decision reads an aggregate the request did not give"))?,
        };
        before.push((*name, held.clone()));
        read.push((
            *name,
            object(vec![
                (program.id, Value::Str(id.clone())),
                (names.met("state"), held),
                (names.met("record"), Value::Lib(Arc::new(Lib::Slot(slot as u32)))),
            ]),
        ));
        ids.push(id.clone());
    }
    let args = vec![object(read), command.clone(), clock(model, state, "now")];
    let recorded = match decided(model, &decision.decide, args, contexts, time(model, state))? {
        Err(rejection) => {
            came(model, None, decision.command.tag, Kind::Rejects, &rejection);
            return Ok(Outcome::Rejected(rejection));
        }
        Ok(Value::Arr(recorded)) => recorded,
        Ok(rejection @ Value::Obj(_)) => {
            came(model, None, decision.command.tag, Kind::Rejects, &rejection);
            return Ok(Outcome::Rejected(rejection));
        }
        Ok(_) => {
            return Err(no(
                "a decision gives something that is no list of what it records and no rejection",
            ));
        }
    };
    // The first name of the instance in each place: two names can be one instance.
    let first: Vec<usize> = (0..ids.len())
        .map(|slot| {
            (0..slot)
                .find(|one| decision.reads[*one].1 == decision.reads[slot].1 && ids[*one] == ids[slot])
                .unwrap_or(slot)
        })
        .collect();
    // What was recorded on the instance in a place, under any of its names, in the order it was.
    let on = |slot: usize| -> Vec<Value> {
        recorded
            .iter()
            .filter_map(|one| match one {
                Value::Arr(pair) => match (&pair[0], &pair[1]) {
                    (Value::Num(of), event) if first.get(*of as usize) == Some(&first[slot]) => {
                        Some(event.clone())
                    }
                    _ => None,
                },
                _ => None,
            })
            .collect()
    };
    // What it recorded on each instance, in the order it recorded: all of it, or none.
    for (slot, (_, aggregate)) in decision.reads.iter().enumerate() {
        if first[slot] != slot {
            continue;
        }
        let events = on(slot);
        if !events.is_empty() {
            commit(model, state, *aggregate, &ids[slot], &events)?;
            for event in &events {
                came(model, None, decision.command.tag, Kind::Records, event);
            }
        }
    }
    if !model.checks.is_empty() && !recorded.is_empty() {
        // What was recorded on any of them, in the order it was.
        let all: Vec<Value> = recorded
            .iter()
            .filter_map(|one| match one {
                Value::Arr(pair) => pair.get(1).cloned(),
                _ => None,
            })
            .collect();
        let mut after: Vec<(Sym, Value)> = Vec::new();
        for (slot, (name, aggregate)) in decision.reads.iter().enumerate() {
            let held = match state
                .instances
                .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(*aggregate, &*ids[slot])))
            {
                Ok(at) => state.instances[at].state.clone(),
                Err(_) => before[slot].1.clone(),
            };
            // What an aggregate says of each of its states holds of what a decision records too,
            // and what it says of each change holds of the instances the decision recorded on.
            let wrote = !on(slot).is_empty();
            for (at, check) in model.checks.iter().enumerate() {
                if check.of != *aggregate
                    || (check.lifted.is_some() || check.helper)
                    || (check.transition && !wrote)
                {
                    continue;
                }
                let given = if check.transition {
                    object(vec![
                        (names.met("before"), before[slot].1.clone()),
                        (names.met("after"), held.clone()),
                        (names.met("command"), command.clone()),
                        // What the decision recorded on this instance, in order.
                        (names.met("events"), Value::Arr(Arc::new(on(slot)))),
                    ])
                } else {
                    held.clone()
                };
                match decided(model, &check.rule, vec![given], contexts, time(model, state)) {
                    Ok(Ok(kept)) if !kept.truthy() => {
                        let id = Arc::from(&*ids[slot]);
                        blame(at, Some(&id), &before[slot].1, &held, Some(command), &on(slot));
                    }
                    Err(stop) => unran(model, &check.name, &stop),
                    _ => {}
                }
            }
            after.push((*name, held));
        }
        look(
            model,
            (decision.name, None),
            &object(before),
            &object(after),
            command,
            &all,
            (contexts, time(model, state)),
        );
    }
    Ok(Outcome::Accepted)
}

/// The model as a rule is given it: each aggregate's instances with what each recorded,
/// each view's keys, and what each projection was given.
fn world(model: &Model, state: &State) -> Value {
    let names = &model.program.names;
    let (id, held, events, event) = (
        model.program.id,
        names.met("state"),
        names.met("events"),
        names.met("event"),
    );
    let mut fields: Vec<(Sym, Value)> = Vec::new();
    for aggregate in &model.aggregates {
        let instances = state
            .instances
            .iter()
            .filter(|one| one.aggregate == aggregate.name)
            .map(|one| {
                object(vec![
                    (id, Value::Str(one.id.clone())),
                    (held, one.state.clone()),
                    (events, Value::Arr(one.events.clone())),
                ])
            })
            .collect();
        fields.push((aggregate.name, Value::Arr(Arc::new(instances))));
    }
    for view in &model.views {
        let keys = state
            .views
            .iter()
            .filter(|(of, ..)| *of == view.name)
            .map(|(_, key, value)| object(vec![(id, Value::Str(key.clone())), (held, value.clone())]))
            .collect();
        fields.push((view.name, Value::Arr(Arc::new(keys))));
    }
    for projection in model.projections.iter().filter(|one| !one.plain) {
        let rows = state
            .fed
            .iter()
            .filter(|(name, ..)| *name == projection.name)
            .map(|(_, key, given, with)| {
                object(vec![
                    (id, Value::Str(key.clone())),
                    (event, given.clone()),
                    (held, with.clone()),
                ])
            })
            .collect();
        fields.push((projection.name, Value::Arr(Arc::new(rows))));
    }
    for projection in model.projections.iter().filter(|one| one.plain) {
        let rows = state
            .instances
            .iter()
            .filter(|one| projection.from.contains(&one.aggregate))
            .flat_map(|one| {
                one.events
                    .iter()
                    .filter(|recorded| match recorded {
                        Value::Obj(obj) => obj.class.is_some_and(|class| projection.on.contains(&class)),
                        _ => false,
                    })
                    .map(|recorded| object(vec![(id, Value::Str(one.id.clone())), (event, recorded.clone())]))
            })
            .collect();
        fields.push((projection.name, Value::Arr(Arc::new(rows))));
    }
    object(fields)
}

/// Every way a caller can be who the request says a caller is: one value of each context.
pub(super) fn callers(model: &Model) -> Vec<(Vec<(Sym, Value)>, String)> {
    let mut made: Vec<(Vec<(Sym, Value)>, String)> = vec![(Vec::new(), String::new())];
    for (context, values) in &model.contexts {
        made = made
            .into_iter()
            .flat_map(|(given, label)| {
                values.iter().map(move |value| {
                    let mut given = given.clone();
                    given.push((*context, value.clone()));
                    (given, format!("{label} as {}", value.shown(&model.program.names)))
                })
            })
            .collect();
    }
    made
}

/// What a caller sends: to an aggregate, or to a decision by its place among the model's.
#[derive(Clone, Copy)]
pub(super) enum To {
    Aggregate(Sym),
    Decision(usize),
}

/// Every command a caller can send, with every value the request gave for each field.
pub(super) fn commands(model: &Model) -> Vec<(To, Value, Arc<str>)> {
    let program = &model.program;
    let mut made = Vec::new();
    let mut each = |to: To, command: &crate::model::Command| {
        let mut inputs: Vec<Vec<(Sym, Value)>> = vec![Vec::new()];
        for (name, values) in &command.fields {
            inputs = inputs
                .into_iter()
                .flat_map(|input| {
                    values.iter().map(move |value| {
                        let mut input = input.clone();
                        input.push((*name, value.clone()));
                        input
                    })
                })
                .collect();
        }
        for fields in inputs {
            let fields = program.instance(command.class, fields);
            let value = Value::Obj(Arc::new(Obj {
                class: Some(command.class),
                fields,
            }));
            let label = format!(
                "{} {}",
                program.names.text(command.tag),
                value.shown(&program.names)
            );
            made.push((to, value, Arc::from(label)));
        }
    };
    for aggregate in model.aggregates.iter().filter(|one| model.matters(one.name)) {
        for command in aggregate.commands.iter().filter(|one| one.caller) {
            each(To::Aggregate(aggregate.name), command);
        }
    }
    for (at, decision) in model
        .decisions
        .iter()
        .enumerate()
        .filter(|(_, one)| one.command.caller && model.matters(one.name))
    {
        each(To::Decision(at), &decision.command);
    }
    made
}

/// The key a saga's run is under: what it was started for.
fn key_of(model: &Model, task: &Task) -> Option<Arc<str>> {
    match &task.argument {
        Value::Obj(obj) => match obj.get(model.program.names.met("key")) {
            Some(Value::Str(key)) => Some(key.clone()),
            _ => None,
        },
        _ => None,
    }
}

/// Whether a reaction can take a step: one that waits can once it has been given what it waits for.
fn ready(model: &Model, state: &State, task: &Task) -> bool {
    let Some(waiting) = &task.waiting else { return true };
    let Some(saga) = (task.by as usize)
        .checked_sub(model.policies.len())
        .and_then(|at| model.sagas.get(at))
    else {
        return true;
    };
    let key = key_of(model, task);
    state
        .signals
        .iter()
        .any(|(of, at, named, _)| *of == saga.name && Some(at) == key.as_ref() && named == waiting)
}

/// Calls of the model's handlers and rules, written down as a search makes them: each
/// thread writes down the first few of each kind it makes, and they are put together.
static SAMPLES: std::sync::Mutex<Vec<(String, serde_json::Value)>> = std::sync::Mutex::new(Vec::new());

/// Write a call down, where fewer of its kind than are asked for have been by this thread.
fn sample(model: &Model, kind: String, made: impl FnOnce() -> serde_json::Value) {
    // What is run to find the values to try is not a call the search makes.
    if model.samples == 0 || crate::scope::weighing() {
        return;
    }
    let wanted = SEEN.with(|seen| {
        let mut seen = seen.borrow_mut();
        let count = seen.entry(kind.clone()).or_insert(0usize);
        *count += 1;
        *count <= model.samples
    });
    if wanted {
        let made = made();
        SAMPLES
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push((kind, made));
    }
}

/// The calls written down: so many of each kind, the same ones every time the same calls
/// were made.
pub fn sampled() -> Vec<serde_json::Value> {
    let mut all = std::mem::take(&mut *SAMPLES.lock().unwrap_or_else(|poisoned| poisoned.into_inner()));
    let mut keyed: Vec<(String, String, serde_json::Value)> = all
        .drain(..)
        .map(|(kind, made)| (kind, made.to_string(), made))
        .collect();
    keyed.sort_by(|left, right| (&left.0, &left.1).cmp(&(&right.0, &right.1)));
    keyed.dedup_by(|left, right| left.0 == right.0 && left.1 == right.1);
    keyed.into_iter().map(|(_, _, made)| made).collect()
}

thread_local! {
    /// How many calls of each kind this thread has written down.
    static SEEN: std::cell::RefCell<FxHashMap<String, usize>> = std::cell::RefCell::new(FxHashMap::default());
    /// The aggregate rules the command being applied broke, each by its place among the model's.
    static BROKE: std::cell::RefCell<Vec<(usize, Fault)>> = const { std::cell::RefCell::new(Vec::new()) };
    /// What the commands applied since the last was taken came to, where that is asked for.
    static CAME: std::cell::RefCell<Vec<Came>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// What a command came to: who handles it (none for a decision's), the command, what
/// came of it, and the tag of the event, the rejection, or the state an instance is in.
pub(super) type Came = (Option<Sym>, Sym, Kind, Arc<str>);

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Kind {
    Records,
    Rejects,
    /// An instance of the aggregate came to be in this state.
    State,
}

/// Note what a command came to, for a search that reports what was reached.
fn came(model: &Model, by: Option<Sym>, command: Sym, kind: Kind, what: &Value) {
    if !model.reach {
        return;
    }
    if let Some(tag) = model.program.tag_of(what) {
        CAME.with(|all| all.borrow_mut().push((by, command, kind, tag)));
    }
}

/// The rules the engine could not run somewhere it looked at them, by name, with what stopped
/// it. Such a rule was not checked: it stands `skipped`, never `checked`.
static UNRAN: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());

/// A rule could not be run: it is code the engine has no model for.
fn unran(model: &Model, rule: &str, stop: &Stop) {
    let Stop::Unread(what) = stop else { return };
    let mut unran = UNRAN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if !unran.iter().any(|(name, _)| name == rule) {
        unran.push((rule.to_string(), model.program.place(what)));
    }
}

/// Whether a rule was one the engine could not run.
fn was_unran(rule: &str) -> bool {
    UNRAN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .iter()
        .any(|(name, _)| name == rule)
}

/// What to say of each rule the engine could not run.
pub(super) fn unran_notes() -> Vec<String> {
    UNRAN
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .iter()
        .map(|(rule, what)| format!("{rule} is a rule the engine does not run: {what}"))
        .collect()
}

/// Look at each rule an aggregate declares of itself, on what one of its instances just recorded.
/// Hold what `of` declares to one step: its rules of a state to the state after, and its
/// rules of a change to the state before and after, the command, and the events it recorded.
fn look(
    model: &Model,
    (of, id): (Sym, Option<&Arc<str>>),
    before: &Value,
    after: &Value,
    command: &Value,
    events: &[Value],
    (contexts, now): (&[(Sym, Value)], f64),
) {
    let names = &model.program.names;
    for (at, check) in model
        .checks
        .iter()
        .enumerate()
        .filter(|(_, check)| check.of == of && (check.lifted.is_none() && !check.helper))
    {
        let given = if check.transition {
            object(vec![
                (names.met("before"), before.clone()),
                (names.met("after"), after.clone()),
                (names.met("command"), command.clone()),
                (names.met("events"), Value::Arr(Arc::new(events.to_vec()))),
            ])
        } else {
            after.clone()
        };
        // A rule the engine does not run is not passed off as broken, nor as checked.
        let ran = decided(model, &check.rule, vec![given], contexts, now);
        if let Ok(Ok(held)) = &ran {
            sample(model, format!("rule {} {}", check.name, held.truthy()), || {
                serde_json::json!({
                    "kind": "rule",
                    "rule": check.name,
                    "aggregate": names.text(of),
                    "transition": check.transition,
                    "before": before.json(names),
                    "after": after.json(names),
                    "command": command.json(names),
                    "events": events.iter().map(|event| event.json(names)).collect::<Vec<_>>(),
                    "held": held.truthy(),
                })
            });
        }
        match ran {
            Ok(Ok(held)) if !held.truthy() => blame(at, id, before, after, Some(command), events),
            Err(stop) => unran(model, &check.name, &stop),
            _ => {}
        }
    }
}

/// Note that a step broke a rule, by its place among the model's checks, and what the step was.
fn blame(
    rule: usize,
    id: Option<&Arc<str>>,
    before: &Value,
    after: &Value,
    command: Option<&Value>,
    events: &[Value],
) {
    let fault = Fault::Step {
        id: id.cloned(),
        before: before.clone(),
        after: after.clone(),
        command: command.cloned(),
        events: events.to_vec(),
    };
    BROKE.with(|broke| broke.borrow_mut().push((rule, fault)));
}

/// Forget what the last command broke: before another is applied.
fn afresh() {
    BROKE.with(|broke| broke.borrow_mut().clear());
    CAME.with(|all| all.borrow_mut().clear());
}

/// What the command that made the last of `next` broke.
fn taken(out: &mut Expanded) {
    let at = out.next.len() - 1;
    BROKE.with(|broke| {
        out.broke.extend(
            broke
                .borrow_mut()
                .drain(..)
                .map(|(rule, fault)| (rule, at, fault)),
        )
    });
    let label = out.next[at].1.clone();
    refused(out, &label);
}

/// What the commands just applied came to, by the step that applied them.
fn refused(out: &mut Expanded, label: &Arc<str>) {
    CAME.with(|all| {
        out.came
            .extend(all.borrow_mut().drain(..).map(|one| (one, label.clone())))
    });
}

/// A length of time, as a person says it.
fn span(millis: f64) -> String {
    let units = [
        (86_400_000.0, "day"),
        (3_600_000.0, "hour"),
        (60_000.0, "minute"),
        (1_000.0, "second"),
    ];
    for (size, name) in units {
        if millis >= size && millis % size == 0.0 {
            let count = millis / size;
            return if count == 1.0 {
                format!("a {name} passes")
            } else {
                format!("{count} {name}s pass")
            };
        }
    }
    format!("{millis} milliseconds pass")
}

impl Expanded {
    /// Each model reached, as it is told from another.
    fn ordered(&mut self, model: &Model) {
        for (next, ..) in &mut self.next {
            in_line(model, next);
        }
        self.prints = self.next.iter().map(|(next, ..)| print_of(next)).collect();
    }
}

/// How many models of a level are gone on from at once.
const PART: usize = 16_384;
/// The fewest: with less than this each, the processors wait on each other.
const LEAST_PART: usize = 64;

/// How one step of a reaction ended.
enum Stepped {
    /// The model it left, the one it left where something is run again, and what it read,
    /// where all it did was read.
    Moved(Box<State>, Option<Box<State>>, Option<Sym>),
    /// It called an external system for the first time: this many answers to try.
    Choose(usize),
    Unread(Stop),
}

/// One step of a reaction, with these answers picked for the external systems it calls.
fn step(model: &Model, state: &State, index: usize, choices: &[u32]) -> Stepped {
    let stepped = stepping(model, state, index, choices);
    crate::scope::reacting(None);
    stepped
}

fn stepping(model: &Model, state: &State, index: usize, choices: &[u32]) -> Stepped {
    let program = &model.program;
    let names = &program.names;
    let task = &state.tasks[index];
    let by = task.by as usize;
    let (handler, run) = match model.policies.get(by) {
        Some(policy) => (&policy.handler, None),
        None => {
            let saga = &model.sagas[by - model.policies.len()];
            (&saga.handler, key_of(model, task).map(|key| (saga.name, key)))
        }
    };
    let mut next = state.clone();
    let mut host = Step {
        model,
        state: &mut next,
        journal: task.journal.clone(),
        at: 0,
        landed: false,
        added: Vec::new(),
        given: Vec::new(),
        choices,
        chosen: 0,
        finalizers: Vec::new(),
        run,
        again: task.again.clone(),
        scope: None,
        // A policy's handler is one whole: delivered again, it is all run again.
        scoped: by < model.policies.len(),
        began: 0,
        ordinal: 0,
        took: Vec::new(),
        differs: false,
        looked: false,
        saw: None,
        fresh: false,
        settled: false,
        redo: None,
    };
    crate::scope::reacting(Some(reactor(model, task)));
    let mut ran = {
        let mut held: Option<&mut dyn Host> = Some(&mut host);
        program
            .call(handler, vec![task.argument.clone()], 0, &mut held)
            .and_then(|effect| program.perform(&effect, 0, &mut held))
    };
    // The body ended: what it registered to run at its end runs now, last registered first,
    // given how it ended. What undoes a step runs only where the saga failed.
    if matches!(ran, Ok(_) | Err(Stop::Reject(_))) {
        let exit = match &ran {
            Ok(value) => program.exit(Ok(value.clone())),
            Err(Stop::Reject(error)) => program.exit(Err(("Fail", "error", error.clone()))),
            Err(_) => Value::Undef,
        };
        let failed = ran.is_err();
        let cause = match &exit {
            Value::Obj(obj) => obj.get(names.met("cause")).cloned().unwrap_or(Value::Undef),
            _ => Value::Undef,
        };
        let finalizers = std::mem::take(&mut host.finalizers);
        for finalizer in finalizers.iter().rev() {
            let mut held: Option<&mut dyn Host> = Some(&mut host);
            let undo = match finalizer {
                Value::Lib(inner) => match &**inner {
                    Lib::Op(Op::Compensate(Value::Arr(pair))) => Some(pair.clone()),
                    _ => None,
                },
                _ => None,
            };
            let made = match undo {
                Some(pair) if failed => {
                    program.call(&pair[0], vec![pair[1].clone(), cause.clone()], 0, &mut held)
                }
                Some(_) => continue,
                None => program.call(finalizer, vec![exit.clone()], 0, &mut held),
            };
            match made.and_then(|effect| program.perform(&effect, 0, &mut held)) {
                // What a finalizer fails with is nobody's to handle: the saga ends as it did.
                Ok(_) | Err(Stop::Reject(_)) => {}
                Err(stop) => {
                    ran = Err(stop);
                    break;
                }
            }
        }
    }
    let (redo, differs, took) = (host.redo.take(), host.varies(), std::mem::take(&mut host.took));
    let settled = host.settled;
    let saw = host.saw;
    let added = host.added;
    // The step ran, and the saga stopped before what it gave was kept: it runs again from
    // where the step began, and every instance that took a command of it does nothing more.
    let other = match (&ran, redo) {
        (Err(Stop::Suspend), Some((began, step, took))) => {
            let mut other = next.clone();
            let mut journal = task.journal.as_ref().clone();
            journal.extend(added.iter().cloned());
            journal.truncate(began);
            other.tasks[index] = Held::from(Task {
                journal: Arc::new(journal),
                waiting: None,
                again: Some(Arc::new(Again {
                    step: Some(step),
                    took,
                })),
                ..Task::clone(task)
            });
            other.reran = true;
            Some(other)
        }
        _ => None,
    };
    let extended = |next: &mut State, waiting: Option<Arc<str>>| {
        let mut journal = task.journal.as_ref().clone();
        journal.extend(added.iter().cloned());
        next.tasks[index] = Held::from(Task {
            journal: Arc::new(journal),
            waiting,
            again: if settled {
                None
            } else {
                next.tasks[index].again.clone()
            },
            ..Task::clone(task)
        });
    };
    match ran {
        Err(Stop::Suspend) => extended(&mut next, None),
        Err(Stop::Wait(name)) => extended(&mut next, Some(name)),
        Err(Stop::Choose(of)) => return Stepped::Choose(of),
        // It ran to its end, or failed: either way it has nothing more to do.
        Ok(_) | Err(Stop::Reject(_)) => {
            let done = next.tasks.remove(index);
            // Delivery is at least once: the event can come again, before what its key was
            // given next. The handler sends the same commands under the same ids, and every
            // instance that took one does nothing more. What can change is what it reads,
            // what an external system answers, and a command refused the first time.
            if model.faults.redeliver && by < model.policies.len() && done.again.is_none() && differs {
                let mut other = next.clone();
                other.tasks.insert(
                    index,
                    Held::from(Task {
                        journal: Arc::new(Vec::new()),
                        waiting: None,
                        again: Some(Arc::new(Again { step: None, took })),
                        ..Task::clone(&done)
                    }),
                );
                return Stepped::Moved(Box::new(next), Some(Box::new(other)), saw);
            }
        }
        Err(stop) => return Stepped::Unread(stop),
    }
    Stepped::Moved(Box::new(next), other.map(Box::new), saw)
}

/// A model, as two numbers: two models are taken for the same when both agree. A search
/// keeps these in place of the models it has reached, which is what lets it reach many.
///
/// The model is gone over once, and each word of it is mixed into both numbers, each its
/// own way: going over it is most of what a number costs, and a second time for a second
/// number was a third of a search's time.
fn print_of(state: &impl std::hash::Hash) -> u128 {
    let mut both = Twofold::default();
    state.hash(&mut both);
    both.print()
}

/// Two numbers made of the same words, each mixed its own way: by another odd number, and
/// turned another distance. Each is stirred once more at the end, so that words that
/// differ in a few bits give numbers that differ in about half of theirs.
struct Twofold {
    first: u64,
    second: u64,
}

impl Default for Twofold {
    fn default() -> Self {
        Twofold {
            first: 0x243f_6a88_85a3_08d3,
            second: 0x1319_8a2e_0370_7344,
        }
    }
}

impl Twofold {
    #[inline]
    fn word(&mut self, word: u64) {
        self.first = (self.first.rotate_left(5) ^ word).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        self.second = (self.second.rotate_left(23) ^ word).wrapping_mul(0xc2b2_ae3d_27d4_eb4f);
    }

    fn print(&self) -> u128 {
        let stirred = |mut held: u64| {
            held ^= held >> 33;
            held = held.wrapping_mul(0xff51_afd7_ed55_8ccd);
            held ^= held >> 33;
            held = held.wrapping_mul(0xc4ce_b9fe_1a85_ec53);
            held ^ (held >> 33)
        };
        (u128::from(stirred(self.first)) << 64) | u128::from(stirred(self.second))
    }
}

impl std::hash::Hasher for Twofold {
    fn finish(&self) -> u64 {
        self.print() as u64
    }

    fn write(&mut self, bytes: &[u8]) {
        let (chunks, rest) = bytes.as_chunks::<8>();
        for chunk in chunks {
            self.word(u64::from_le_bytes(*chunk));
        }
        if !rest.is_empty() {
            let mut last = [0u8; 8];
            last[..rest.len()].copy_from_slice(rest);
            self.word(u64::from_le_bytes(last));
        }
        // How long it was is a word too: `ab` then `c` is not `a` then `bc`.
        self.word(bytes.len() as u64);
    }

    #[inline]
    fn write_u8(&mut self, word: u8) {
        self.word(u64::from(word));
    }

    #[inline]
    fn write_u16(&mut self, word: u16) {
        self.word(u64::from(word));
    }

    #[inline]
    fn write_u32(&mut self, word: u32) {
        self.word(u64::from(word));
    }

    #[inline]
    fn write_u64(&mut self, word: u64) {
        self.word(word);
    }

    #[inline]
    fn write_usize(&mut self, word: usize) {
        self.word(word as u64);
    }
}

/// What one model leads to: the rules it breaks, and each model one step on.
pub(super) struct Expanded {
    pub(super) settled: bool,
    pub(super) broken: Vec<usize>,
    /// Each model reached, what led there, and whether a caller's command did.
    pub(super) next: Vec<(State, Arc<str>, bool)>,
    /// The print of each, in the same order: taken where the model was made, on its own core.
    prints: Vec<u128>,
    /// The aggregate rules broken on the way to each: the rule, and the model's place in `next`.
    pub(super) broke: Vec<(usize, usize, Fault)>,
    pub(super) transitions: usize,
    pub(super) unread: Vec<String>,
    /// What each command applied came to, and the step that applied it.
    pub(super) came: Vec<(Came, Arc<str>)>,
}

/// When a rule of the model is looked at, and what is looked for.
#[derive(Clone, Copy)]
pub(super) enum Rule<'m> {
    /// It holds wherever nothing is left to react.
    Invariant,
    /// It holds once nothing is scheduled either.
    Eventually,
    /// It can come true: a model where nothing is left to react and it holds is looked for.
    Sometimes,
    /// It holds of every choice of instances, in every model.
    Relation(&'m [(Sym, Sym)]),
}

/// Whether a relation holds of every choice of one instance for each of its names, no
/// instance chosen twice.
fn related(model: &Model, state: &State, over: &[(Sym, Sym)], holds: &Value) -> Res<Option<Vec<usize>>> {
    let names = &model.program.names;
    let held = names.met("state");
    let mut chosen: Vec<usize> = Vec::with_capacity(over.len());
    fn choose(
        model: &Model,
        state: &State,
        over: &[(Sym, Sym)],
        holds: &Value,
        held: Sym,
        chosen: &mut Vec<usize>,
    ) -> Res<Option<Vec<usize>>> {
        if chosen.len() == over.len() {
            let given = object(
                over.iter()
                    .zip(chosen.iter())
                    .map(|((name, _), at)| {
                        let one = &state.instances[*at];
                        (
                            *name,
                            object(vec![
                                (model.program.id, Value::Str(one.id.clone())),
                                (held, one.state.clone()),
                            ]),
                        )
                    })
                    .collect(),
            );
            let kept = model.program.call(holds, vec![given], 0, &mut None)?.truthy();
            return Ok((!kept).then(|| chosen.clone()));
        }
        let aggregate = over[chosen.len()].1;
        for at in 0..state.instances.len() {
            if state.instances[at].aggregate != aggregate || chosen.contains(&at) {
                continue;
            }
            chosen.push(at);
            let broken = choose(model, state, over, holds, held, chosen)?;
            chosen.pop();
            if broken.is_some() {
                return Ok(broken);
            }
        }
        Ok(None)
    }
    choose(model, state, over, holds, held, &mut chosen)
}

pub(super) struct Search<'m> {
    model: &'m Model,
    commands: Vec<(To, Value, Arc<str>)>,
    callers: Vec<(Vec<(Sym, Value)>, String)>,
    pub(super) rules: Vec<(&'m String, &'m Value, Rule<'m>)>,
}

impl<'m> Search<'m> {
    /// What is searched: the commands callers can send, who they can be, and the rules.
    pub(super) fn new(model: &'m Model) -> Self {
        let mut commands = commands(model);
        if let Some(sent) = &model.sent {
            // Who sent it is said after it.
            commands.retain(|(.., label)| sent.iter().any(|one| one.starts_with(&**label)));
        }
        Search {
            model,
            commands,
            callers: callers(model),
            rules: model
                .rules
                .iter()
                .map(|(name, rule)| (name, rule, Rule::Invariant))
                .chain(
                    model
                        .eventually
                        .iter()
                        .map(|(name, rule)| (name, rule, Rule::Eventually)),
                )
                .chain(
                    model
                        .sometimes
                        .iter()
                        .map(|(name, rule)| (name, rule, Rule::Sometimes)),
                )
                .chain(
                    model
                        .relations
                        .iter()
                        .map(|one| (&one.name, &one.holds, Rule::Relation(&one.over))),
                )
                .collect(),
        }
    }

    /// The same search with only some of what callers send: some of the commands, and of each
    /// field one or two of its values. `pick` gives a number below the one it is given.
    ///
    /// Everything at once is so much that a sequence of any length is hardly ever the one
    /// that breaks a rule. A few commands with a few values come to it soon, where they are
    /// the right ones, and so many different few are tried.
    pub(super) fn some(&self, mut pick: impl FnMut(usize) -> usize) -> Search<'m> {
        let mut kinds: Vec<(Sym, bool)> = Vec::new();
        // Each value seen of each field, by the field's name, whichever command has it: a
        // command that opens an instance and one that draws on it are to name the same one.
        let mut values: Vec<(Sym, Vec<Value>)> = Vec::new();
        for (_, command, _) in &self.commands {
            let Value::Obj(command) = command else { continue };
            let Some(class) = command.class else { continue };
            if !kinds.iter().any(|(known, _)| *known == class) {
                // Three of four are kept.
                kinds.push((class, pick(4) > 0));
            }
            for (field, value) in &command.fields {
                match values.iter_mut().find(|(known, _)| known == field) {
                    Some((_, known)) if known.contains(value) => {}
                    Some((_, known)) => known.push(value.clone()),
                    None => values.push((*field, vec![value.clone()])),
                }
            }
        }
        let tag = self.model.program.tag;
        for (field, values) in &mut values {
            if *field == tag {
                continue;
            }
            let keep = 1 + pick(2);
            while values.len() > keep {
                values.swap_remove(pick(values.len()));
            }
        }
        let commands = self
            .commands
            .iter()
            .filter(|(_, command, _)| {
                let Value::Obj(command) = command else { return true };
                command
                    .class
                    .is_none_or(|class| kinds.iter().any(|(known, kept)| *known == class && *kept))
                    && command.fields.iter().all(|(field, value)| {
                        values
                            .iter()
                            .any(|(known, kept)| known == field && kept.contains(value))
                    })
            })
            .cloned()
            .collect();
        Search {
            model: self.model,
            commands,
            callers: self.callers.clone(),
            rules: self.rules.clone(),
        }
    }

    /// How each rule stands: where one was found is given as a place, and `trace` says how
    /// that place was reached.
    pub(super) fn reports<At: Copy>(
        &self,
        broken: &[Option<At>],
        strayed: &[Option<At>],
        (held, stepped): (&[Option<Fault>], &[Option<Fault>]),
        trace: &dyn Fn(At) -> Vec<String>,
    ) -> Vec<RuleReport> {
        self.rules
            .iter()
            .zip(broken)
            .zip(held)
            .map(|(((name, _, kind), at), fault)| RuleReport {
                fault: fault.clone(),
                name: (*name).clone(),
                kind: match kind {
                    Rule::Invariant => "invariant",
                    Rule::Eventually => "eventually",
                    Rule::Sometimes => "sometimes",
                    Rule::Relation(_) => "relation",
                },
                standing: match (kind, at.is_some()) {
                    (Rule::Sometimes, true) => "reached",
                    (_, true) => "broken",
                    // A rule that could not be run was not looked at.
                    (_, false) if was_unran(name) => "skipped",
                    (Rule::Sometimes, false) => "unreached",
                    (_, false) => "checked",
                },
                trace: at.map(trace).unwrap_or_default(),
                unproved: None,
                why: None,
                inferred: Vec::new(),
                given: None,
            })
            .chain(
                self.model
                    .checks
                    .iter()
                    .zip(strayed)
                    .zip(stepped)
                    .filter(|((check, _), _)| check.lifted.is_none() && !check.helper)
                    .map(|((check, at), fault)| RuleReport {
                        fault: fault.clone(),
                        name: check.name.clone(),
                        kind: if check.transition {
                            "transition"
                        } else {
                            "aggregate"
                        },
                        standing: if at.is_some() {
                            "broken"
                        } else if was_unran(&check.name) {
                            "skipped"
                        } else {
                            "checked"
                        },
                        trace: at.map(trace).unwrap_or_default(),
                        unproved: None,
                        why: None,
                        inferred: Vec::new(),
                        given: None,
                    }),
            )
            .collect()
    }
}

impl Search<'_> {
    /// What one of the model's own rules was given where it is broken: the instances a
    /// relation is false of, by the names it knows them by, or everything a rule can read.
    pub(super) fn held(&self, state: &State, index: usize) -> Fault {
        let names = &self.model.program.names;
        let (_, holds, kind) = &self.rules[index];
        if let Rule::Relation(over) = kind {
            let chosen = related(self.model, state, over, holds)
                .ok()
                .flatten()
                .unwrap_or_default();
            return Fault::Held(
                over.iter()
                    .zip(chosen)
                    .map(|((name, _), at)| {
                        let one = &state.instances[at];
                        (format!("{} {}", names.text(*name), one.id), one.state.clone())
                    })
                    .collect(),
            );
        }
        let instances = state.instances.iter().map(|one| {
            (
                format!("{} {}", names.text(one.aggregate), one.id),
                one.state.clone(),
            )
        });
        let views = state
            .views
            .iter()
            .map(|(view, key, value)| (format!("{} {key}", names.text(*view)), value.clone()));
        Fault::Held(instances.chain(views).collect())
    }

    /// Everything one model leads to. It reads the model and nothing else, so many are done at once.
    pub(super) fn expand(&self, state: &State, used: u32, skip: &[bool]) -> Expanded {
        let model = self.model;
        let program = &model.program;
        let mut out = Expanded {
            settled: false,
            broken: Vec::new(),
            next: Vec::new(),
            prints: Vec::new(),
            broke: Vec::new(),
            transitions: 0,
            unread: Vec::new(),
            came: Vec::new(),
        };
        let note = |stop: Stop, unread: &mut Vec<String>| {
            if let Stop::Unread(what) = stop {
                let text = program.place(&what);
                if !unread.contains(&text) {
                    unread.push(text);
                }
            }
        };
        let waiting: Vec<bool> = state
            .tasks
            .iter()
            .zip(queued(model, state))
            .map(|(task, waits)| waits || !ready(model, state, task))
            .collect();
        // Nothing is left to react, and every view holds what it has been given.
        if waiting.iter().all(|waits| *waits) && state.behind.is_empty() {
            out.settled = true;
            let given = world(model, state);
            // What holds in the end is looked at where nothing is scheduled either.
            let ended = state.timers.is_empty();
            for (index, (_, rule, kind)) in self.rules.iter().enumerate() {
                if skip[index]
                    || (matches!(kind, Rule::Eventually) && !ended)
                    || matches!(kind, Rule::Relation(_))
                {
                    continue;
                }
                // What can come true is found where it holds: what never is, where it does not.
                let found = matches!(kind, Rule::Sometimes);
                match program.call(rule, vec![given.clone()], 0, &mut None) {
                    Ok(held) if held.truthy() != found => {}
                    Ok(_) => out.broken.push(index),
                    Err(stop) => unran(model, self.rules[index].0, &stop),
                }
            }
        }
        for (index, (_, holds, kind)) in self.rules.iter().enumerate() {
            let Rule::Relation(over) = kind else { continue };
            if skip[index] {
                continue;
            }
            match related(model, state, over, holds) {
                Ok(None) => {}
                Ok(Some(_)) => out.broken.push(index),
                Err(stop) => unran(model, self.rules[index].0, &stop),
            }
        }
        // Any reaction that can takes its next step, with each answer an external system can give.
        for index in 0..state.tasks.len() {
            if waiting[index] {
                continue;
            }
            let name = program.names.text(reactor(model, &state.tasks[index]));
            // What it runs a second time is said after what it does.
            let again = match state.tasks[index].again.as_deref() {
                None => String::new(),
                Some(Again { step: None, .. }) => ", handling its event again".to_string(),
                Some(Again { step: Some(step), .. }) => format!(", running its step {step} again"),
            };
            let mut trying: Vec<Vec<u32>> = vec![Vec::new()];
            while let Some(choices) = trying.pop() {
                out.transitions += 1;
                afresh();
                match step(model, state, index, &choices) {
                    Stepped::Moved(next, other, saw) => {
                        let name = match saw {
                            Some(of) => format!("{name} reads {}{again}", program.names.text(of)),
                            None => format!("{name}{again}"),
                        };
                        out.next.push((*next, Arc::from(format!("  ↳ {name}")), false));
                        taken(&mut out);
                        if let Some(other) = other {
                            // What a policy is given again is said where it handles it.
                            let label = if (state.tasks[index].by as usize) < model.policies.len() {
                                format!("  ↳ {name}")
                            } else {
                                format!("  ↳ {name}, which stops before what its step gave is kept")
                            };
                            out.next.push((*other, Arc::from(label), false));
                        }
                    }
                    Stepped::Choose(of) => trying.extend((0..of as u32).map(|picked| {
                        let mut longer = choices.clone();
                        longer.push(picked);
                        longer
                    })),
                    Stepped::Unread(stop) => note(stop, &mut out.unread),
                }
            }
        }
        // Time passes: to the next of the model's times, at any point.
        if (state.clock as usize) + 1 < model.times.len() {
            let mut next = state.clone();
            next.clock += 1;
            out.transitions += 1;
            let passed = model.times[next.clock as usize] - model.times[state.clock as usize];
            out.next
                .push((next, Arc::from(format!("  ⏲ {}", span(passed))), false));
        }
        // A view that is behind catches up, one event at a time and the oldest first.
        for index in 0..state.behind.len() {
            let (view, key, _) = &state.behind[index];
            if state.behind[..index]
                .iter()
                .any(|(of, under, _)| of == view && under == key)
            {
                continue;
            }
            let label = format!("  ⟳ {} catches up", program.names.text(*view));
            let mut next = state.clone();
            next.behind.remove(index);
            out.transitions += 1;
            out.next.push((next, Arc::from(label), false));
            taken(&mut out);
        }
        // What one instance recorded comes to a view before what others did, though it was
        // recorded after: each of the last events before each other, but for its instance's own.
        for late in 1..state.recent.len() {
            let (aggregate, id, event, _) = &state.recent[late];
            for before in (0..late).rev() {
                let other = &state.recent[before];
                if (other.0, &other.1) == (*aggregate, id) {
                    break;
                }
                let mut recent = state.recent.clone();
                let moved = recent.remove(late);
                recent.insert(before, moved);
                match folded(model, &state.earlier, recent.iter()) {
                    Ok(told) => {
                        let Told { views, fed } = retold(model, state, told);
                        // It makes no difference: it is not a model of its own.
                        if views == state.views && fed == state.fed {
                            continue;
                        }
                        let view = model
                            .views
                            .iter()
                            .filter(|view| {
                                sways(model, view.name)
                                    || model.telling.iter().any(|(of, _)| *of == view.name)
                            })
                            .find(|view| fed_by(model, &view.from, *aggregate))
                            .map_or("a view", |view| program.names.text(view.name));
                        let label = format!(
                            "  ⇄ {view} hears of {} before {}",
                            program.tag_of(event).as_deref().unwrap_or("a later event"),
                            program.tag_of(&other.2).as_deref().unwrap_or("an earlier one"),
                        );
                        out.transitions += 1;
                        let next = State {
                            recent,
                            views,
                            fed,
                            ..state.clone()
                        };
                        out.next.push((next, Arc::from(label), false));
                        afresh();
                        taken(&mut out);
                    }
                    Err(stop) => note(stop, &mut out.unread),
                }
            }
        }
        // A command that was scheduled lands, at any time from now.
        for index in 0..state.timers.len() {
            let mut next = state.clone();
            let (aggregate, command) = next.timers.remove(index);
            out.transitions += 1;
            afresh();
            match apply(model, &mut next, aggregate, &command, &[]) {
                Ok(_) => {
                    let tag = program.tag_of(&command);
                    let label = format!("  ⏱ {}", tag.as_deref().unwrap_or("a scheduled command"));
                    out.next.push((next, Arc::from(label), false));
                    taken(&mut out);
                }
                Err(stop) => note(stop, &mut out.unread),
            }
        }
        if used >= model.depth {
            out.ordered(model);
            return out;
        }
        for (to, command, label) in &self.commands {
            for (contexts, who) in &self.callers {
                let mut next = state.clone();
                out.transitions += 1;
                afresh();
                let applied = match to {
                    To::Aggregate(aggregate) => apply(model, &mut next, *aggregate, command, contexts),
                    To::Decision(at) => apply_decision(model, &mut next, *at, command, contexts),
                };
                match applied {
                    Ok(Outcome::Rejected(_)) => {
                        if model.reach {
                            refused(&mut out, &Arc::from(format!("{label}{who}")));
                        }
                    }
                    Ok(_) => {
                        out.next.push((next, Arc::from(format!("{label}{who}")), true));
                        taken(&mut out);
                    }
                    Err(stop) => note(stop, &mut out.unread),
                }
            }
        }
        // What an operator runs on what an instance recorded: each rewrite, with each value it
        // can be given, and each compaction, on each instance.
        // A saga nothing in the model starts is started by an operator, under each key, once.
        for (at, saga) in model.sagas.iter().enumerate() {
            if !model.matters(saga.name) {
                continue;
            }
            for key in &saga.starts {
                let run = (saga.name, key.clone());
                let Err(place) = state.started.binary_search(&run) else {
                    continue;
                };
                let mut next = state.clone();
                out.transitions += 1;
                afresh();
                next.started.insert(place, run);
                let task = Task {
                    by: (model.policies.len() + at) as u32,
                    key: key.clone(),
                    source: Arc::from(""),
                    argument: object(vec![(program.names.met("key"), Value::Str(key.clone()))]),
                    journal: Arc::new(Vec::new()),
                    waiting: None,
                    again: None,
                };
                next.tasks.push(task.into());
                out.next.push((
                    next,
                    Arc::from(format!("  ▶ {} on {key}", program.names.text(saga.name))),
                    true,
                ));
                taken(&mut out);
            }
        }
        for at in 0..state.instances.len() {
            let instance = &state.instances[at];
            if !model.run_rewrites
                || !model.rewritten.contains(&instance.aggregate)
                || !model.matters(instance.aggregate)
            {
                continue;
            }
            let Some(defined) = model.aggregates.iter().find(|one| one.name == instance.aggregate) else {
                continue;
            };
            // What the instance holds once it records these in place of what it did.
            let refold = |events: &[Value]| -> Res<Value> {
                let mut held = defined.initial.clone();
                for event in events {
                    let tag = program.tag_of(event).and_then(|tag| program.names.find(&tag));
                    if let Some(evolve) = tag.and_then(|tag| defined.evolve.get(tag)) {
                        held = program.call(
                            evolve,
                            vec![held, event.clone(), clock(model, state, "at")],
                            0,
                            &mut None,
                        )?;
                    }
                }
                Ok(held)
            };
            let replayed = model.replayed.contains(&instance.aggregate);
            // What is recorded after each change, and what became of each event before it.
            let mut changes: Vec<Change> = Vec::new();
            for rewrite in model.rewrites.iter().filter(|one| one.of == instance.aggregate) {
                let mut inputs: Vec<Vec<(Sym, Value)>> = vec![Vec::new()];
                for (name, values) in &rewrite.fields {
                    inputs = inputs
                        .into_iter()
                        .flat_map(|input| {
                            values.iter().map(move |value| {
                                let mut input = input.clone();
                                input.push((*name, value.clone()));
                                input
                            })
                        })
                        .collect();
                }
                for mut fields in inputs {
                    fields.sort_by_key(|(name, _)| *name);
                    let input = Value::Obj(Arc::new(Obj { class: None, fields }));
                    let label = format!(
                        "  ⟲ {} {} on {}",
                        program.names.text(rewrite.name),
                        input.shown(&program.names),
                        instance.id
                    );
                    if rewrite.delete {
                        changes.push((None, Vec::new(), label));
                        continue;
                    }
                    let mut became = Vec::with_capacity(instance.events.len());
                    let mut ran = true;
                    for event in instance.events.iter() {
                        let tag = program.tag_of(event).and_then(|tag| program.names.find(&tag));
                        match tag.and_then(|tag| rewrite.handlers.get(tag)) {
                            None | Some(Value::Undef) => became.push(Some(event.clone())),
                            Some(handler) => {
                                match program.call(handler, vec![event.clone(), input.clone()], 0, &mut None)
                                {
                                    Ok(Value::Null) => became.push(None),
                                    Ok(made) => became.push(Some(made)),
                                    Err(stop) => {
                                        note(stop, &mut out.unread);
                                        ran = false;
                                    }
                                }
                            }
                        }
                    }
                    let events: Vec<Value> = became.iter().flatten().cloned().collect();
                    if ran && events != **instance.events {
                        changes.push((Some(events), became, label));
                    }
                }
            }
            for (_, rollup) in model
                .compactions
                .iter()
                .filter(|(of, _)| *of == instance.aggregate && !replayed)
            {
                let Some(rollup) = rollup else { continue };
                match program.call(rollup, vec![instance.state.clone()], 0, &mut None) {
                    Ok(Value::Arr(events)) if *events != **instance.events => {
                        changes.push((
                            Some(events.to_vec()),
                            Vec::new(),
                            format!("  ⟲ rolled up {}", instance.id),
                        ));
                    }
                    Ok(_) => {}
                    Err(stop) => note(stop, &mut out.unread),
                }
            }
            for (events, became, label) in changes {
                let mut next = state.clone();
                // What was built from what it recorded is built again from what is left.
                if replayed {
                    let (aggregate, id) = (instance.aggregate, instance.id.clone());
                    let mut became = became.into_iter();
                    let gone = events.is_none();
                    next.log = std::mem::take(&mut next.log)
                        .own()
                        .into_iter()
                        .filter_map(|(of, under, event, at)| {
                            if of != aggregate || under != id {
                                return Some((of, under, event, at));
                            }
                            if gone {
                                return None;
                            }
                            became.next().flatten().map(|event| (of, under, event, at))
                        })
                        .collect::<Vec<_>>()
                        .into();
                    if let Err(stop) = rebuild(model, &mut next) {
                        note(stop, &mut out.unread);
                        continue;
                    }
                }
                out.transitions += 1;
                afresh();
                match events {
                    // Removed, it is as if it never recorded anything.
                    None => {
                        next.instances.remove(at);
                    }
                    Some(events) => match refold(&events) {
                        Ok(held) => {
                            // What the aggregate says of each of its states holds of what is left.
                            for (rule, check) in model.checks.iter().enumerate() {
                                if check.of != instance.aggregate
                                    || check.transition
                                    || check.lifted.is_some()
                                    || check.helper
                                {
                                    continue;
                                }
                                match decided(model, &check.rule, vec![held.clone()], &[], time(model, state))
                                {
                                    Ok(Ok(kept)) if !kept.truthy() => {
                                        blame(rule, Some(&instance.id), &instance.state, &held, None, &events)
                                    }
                                    Err(stop) => unran(model, &check.name, &stop),
                                    _ => {}
                                }
                            }
                            let instance = Arc::make_mut(&mut next.instances[at]);
                            instance.state = held;
                            instance.events = Arc::new(events);
                        }
                        Err(stop) => {
                            note(stop, &mut out.unread);
                            continue;
                        }
                    },
                }
                out.next.push((next, Arc::from(label), true));
                taken(&mut out);
            }
        }
        out.ordered(model);
        out
    }
}

/// Whether a state is one a proof failed from: every field the solver named holds what it said.
fn holds(state: &Value, watch: &crate::model::Watch) -> bool {
    let Value::Obj(state) = state else {
        return false;
    };
    watch.exact
        && !watch.state.is_empty()
        && watch
            .state
            .iter()
            .all(|(field, value)| state.get(*field) == Some(value))
}

impl Engine for Explicit {
    fn name(&self) -> &'static str {
        "explicit"
    }

    fn check(&self, model: &Model) -> Report {
        use rayon::prelude::*;
        let began = Instant::now();
        let search = Search::new(model);
        let mut seen: FxHashMap<u128, u32> = FxHashMap::default();
        let mut nodes: Vec<Node> = Vec::new();
        let mut broken: Vec<Option<u32>> = search.rules.iter().map(|_| None).collect();
        // Where each rule an aggregate declares of itself was first broken.
        let mut strayed: Vec<Option<u32>> = model.checks.iter().map(|_| None).collect();
        // What each was false of there.
        let mut faults: (Vec<Option<Fault>>, Vec<Option<Fault>>) =
            (vec![None; broken.len()], vec![None; strayed.len()]);
        let mut unread: Vec<String> = model.unbuilt.clone();
        let (mut settled, mut transitions, mut complete) = (0usize, 0usize, true);
        // What each command came to, with the model it was first sent from and the step.
        let mut reached: Vec<(Came, u32, Arc<str>)> = Vec::new();

        // What is seen of each state a proof failed from: where it is first met.
        let mut watched: Vec<crate::model::Watched> =
            model.watch.iter().map(|_| Default::default()).collect();
        let mut met: Vec<Option<u32>> = model.watch.iter().map(|_| None).collect();
        // An instance is where it starts before anything is sent it: a model with none.
        for ((watch, at), saw) in model.watch.iter().zip(&mut met).zip(&mut watched) {
            let Some(defined) = model.aggregates.iter().find(|one| one.name == watch.aggregate) else {
                continue;
            };
            if holds(&defined.initial, watch) {
                *at = Some(0);
            }
            if let Value::Obj(state) = &defined.initial {
                for (field, value) in &state.fields {
                    if matches!(value, Value::Num(_) | Value::Str(_) | Value::Bool(_)) {
                        let mut seen = crate::model::Seen::default();
                        seen.note(value);
                        saw.seen.push((*field, seen));
                    }
                }
            }
        }
        let start = State::default();
        seen.insert(print_of(&start), 0);
        nodes.push(Node {
            parent: u32::MAX,
            label: Arc::from(""),
            used: 0,
        });
        // The models reached with as many commands as the ones being gone on from, and the
        // ones that took one more: a model is first reached with the fewest commands it takes.
        let mut level: Vec<(State, u32)> = vec![(start, 0)];
        let mut deeper: Vec<(State, u32)> = Vec::new();
        // What a proof settled is not looked for: a rule of the model by its place, and one
        // an aggregate declares after them.
        let settled_at = |at: usize| model.open && model.settled.get(at).copied().unwrap_or(false);
        let declared: Vec<usize> = (0..model.checks.len())
            .filter(|at| model.checks[*at].lifted.is_none() && !model.checks[*at].helper)
            .collect();
        let done = |broken: &[Option<u32>], strayed: &[Option<u32>]| {
            broken
                .iter()
                .enumerate()
                .all(|(at, found)| found.is_some() || settled_at(at))
                && declared
                    .iter()
                    .enumerate()
                    .all(|(place, at)| strayed[*at].is_some() || settled_at(broken.len() + place))
        };
        if model.open && !model.reach && done(&broken, &strayed) {
            level.clear();
        }
        // How many models were gone on from.
        let mut gone_on = 0usize;
        'search: loop {
            while !level.is_empty() {
                let skip: Vec<bool> = broken
                    .iter()
                    .enumerate()
                    .map(|(at, found)| found.is_some() || settled_at(at))
                    .collect();
                let batch = std::mem::take(&mut level);
                // A part of the level at a time: what each model leads to is held only until
                // it has been put with the rest.
                let mut rest = batch.as_slice();
                while !rest.is_empty() {
                    // No more than reach the limit, going by how many each led to so far: a
                    // search stops between parts, and one part can lead to many times itself.
                    let room = model.limit.saturating_sub(seen.len());
                    let each = (seen.len() / gone_on.max(1)).max(1);
                    let (part, after) = rest.split_at(rest.len().min((room / each).clamp(LEAST_PART, PART)));
                    rest = after;
                    gone_on += part.len();
                    let expanded: Vec<Expanded> = part
                        .par_iter()
                        .map(|(state, at)| search.expand(state, nodes[*at as usize].used, &skip))
                        .collect();
                    for ((state, at), found) in part.iter().zip(expanded) {
                        let used = nodes[*at as usize].used;
                        settled += usize::from(found.settled);
                        transitions += found.transitions;
                        for index in found.broken {
                            if broken[index].is_none() {
                                broken[index] = Some(*at);
                                faults.0[index] = Some(search.held(state, index));
                            }
                        }
                        for text in found.unread {
                            if !unread.contains(&text) {
                                unread.push(text);
                            }
                        }
                        for (one, label) in found.came {
                            if !reached.iter().any(|(known, ..)| *known == one) {
                                reached.push((one, *at, label));
                            }
                        }
                        let made = found.next.into_iter().zip(found.prints).enumerate();
                        for (place, ((next, label, costs), print)) in made {
                            let known = seen.contains_key(&print);
                            // A model reached before is still the end of a new way to break a rule.
                            let news = found
                                .broke
                                .iter()
                                .any(|(rule, of, _)| *of == place && strayed[*rule].is_none());
                            if known && !news {
                                continue;
                            }
                            let index = nodes.len() as u32;
                            nodes.push(Node {
                                parent: *at,
                                label,
                                used: used + u32::from(costs),
                            });
                            for (rule, of, fault) in &found.broke {
                                if *of == place && strayed[*rule].is_none() {
                                    strayed[*rule] = Some(index);
                                    faults.1[*rule] = Some(fault.clone());
                                }
                            }
                            if known {
                                continue;
                            }
                            seen.insert(print, index);
                            for (at, watch) in model.watch.iter().enumerate() {
                                for instance in next
                                    .instances
                                    .iter()
                                    .filter(|one| one.aggregate == watch.aggregate)
                                {
                                    if let Value::Obj(state) = &instance.state {
                                        for (field, value) in &state.fields {
                                            if !matches!(
                                                value,
                                                Value::Num(_) | Value::Str(_) | Value::Bool(_)
                                            ) {
                                                continue;
                                            }
                                            let all = &mut watched[at].seen;
                                            match all.iter_mut().find(|(known, _)| known == field) {
                                                Some((_, seen)) => seen.note(value),
                                                None => {
                                                    let mut seen = crate::model::Seen::default();
                                                    seen.note(value);
                                                    all.push((*field, seen));
                                                }
                                            }
                                        }
                                    }
                                    if met[at].is_none() && holds(&instance.state, watch) {
                                        met[at] = Some(index);
                                    }
                                }
                            }
                            if costs {
                                deeper.push((next, index))
                            } else {
                                level.push((next, index))
                            }
                        }
                    }
                    // A search for what is reached goes on to the depth, whatever is broken.
                    if !model.reach
                        && !(broken.is_empty() && strayed.is_empty())
                        && broken.iter().chain(&strayed).all(Option::is_some)
                    {
                        break 'search;
                    }
                    if model.open && !model.reach && done(&broken, &strayed) {
                        break 'search;
                    }
                    if seen.len() >= model.limit {
                        complete = false;
                        break 'search;
                    }
                }
            }
            if deeper.is_empty() {
                break;
            }
            level = std::mem::take(&mut deeper);
        }

        let trace = |mut at: u32| {
            let mut labels = Vec::new();
            while at != u32::MAX && at != 0 {
                labels.push(nodes[at as usize].label.to_string());
                at = nodes[at as usize].parent;
            }
            labels.reverse();
            labels
        };
        Report {
            engine: self.name().to_string(),
            depth: model.depth,
            millis: began.elapsed().as_millis() as u64,
            states: seen.len(),
            settled,
            transitions,
            complete,
            rules: search.reports(&broken, &strayed, (&faults.0, &faults.1), &trace),
            unread: {
                for note in unran_notes() {
                    if !unread.contains(&note) {
                        unread.push(note);
                    }
                }
                unread
            },
            left: model.left.clone(),
            not_run: Vec::new(),
            assumed: Vec::new(),
            refuted: Vec::new(),
            alone: Default::default(),
            watched: watched
                .into_iter()
                .zip(met)
                .map(|(mut one, at)| {
                    one.met = at.map(trace);
                    one
                })
                .collect(),
            questions: None,
            tried: serde_json::Value::Null,
            samples: Vec::new(),
            reach: None,
            reached: model
                .aggregates
                .iter()
                // A new instance is in its first state before any command.
                .filter(|_| model.reach)
                .filter_map(|defined| {
                    let tag = model.program.tag_of(&defined.initial)?;
                    let name = model.program.names.text(defined.name).to_string();
                    Some(crate::model::Reached {
                        by: Some(name.clone()),
                        command: name,
                        kind: "state",
                        tag: tag.to_string(),
                        trace: Vec::new(),
                    })
                })
                .chain(reached.into_iter().map(|((by, command, kind, tag), at, label)| {
                    let names = &model.program.names;
                    let mut steps = trace(at);
                    steps.push(label.to_string());
                    crate::model::Reached {
                        by: by.map(|by| names.text(by).to_string()),
                        command: names.text(command).to_string(),
                        kind: match kind {
                            Kind::Records => "records",
                            Kind::Rejects => "rejects",
                            Kind::State => "state",
                        },
                        tag: tag.to_string(),
                        trace: steps,
                    }
                }))
                .collect(),
        }
    }
}
