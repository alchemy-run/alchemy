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
use crate::model::{Model, Report, RuleReport};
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
}

/// A reaction that has not finished: what it reacts to, and what it has done so far.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Task {
    /// The policy's place among the model's, or the saga's past them.
    by: u32,
    argument: Value,
    journal: Arc<Vec<Outcome>>,
    /// What a saga's run waits to be given, by name.
    waiting: Option<Arc<str>>,
}

#[derive(Clone, PartialEq, Eq, Hash, Default)]
struct State {
    /// By aggregate and id, in order: the same model is the same value however it was reached.
    instances: Vec<Instance>,
    tasks: Vec<Task>,
    /// The saga runs that have started, each once.
    started: Vec<(Sym, Arc<str>)>,
    /// What each saga's run was given, by saga, key and name: the first of each stands.
    signals: Vec<(Sym, Arc<str>, Arc<str>, Value)>,
    /// The commands scheduled, each to land some time from now.
    timers: Vec<(Sym, Value)>,
    /// Each key of each view the engine folds, with what it holds.
    views: Vec<(Sym, Arc<str>, Value)>,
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

fn object(mut fields: Vec<(Sym, Value)>) -> Value {
    fields.sort_by_key(|(name, _)| *name);
    Value::Obj(Arc::new(Obj { class: None, fields }))
}

/// What a command is decided with: who sent it.
struct Sent<'a> {
    contexts: &'a [(Sym, Value)],
}

impl Host for Sent<'_> {
    fn send(&mut self, _aggregate: Sym, _command: &Value) -> Res<Value> {
        Err(no("a command sent from decide"))
    }
    fn start(&mut self, _saga: Sym, _key: &Value, _input: &Value) -> Res<Value> {
        Err(no("a saga started from decide"))
    }
    fn context(&mut self, context: Sym) -> Option<Value> {
        self.contexts
            .iter()
            .rev()
            .find(|(name, _)| *name == context)
            .map(|(_, value)| value.clone())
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
}

impl Step<'_> {
    /// What was done at this place before, where anything was.
    fn before(&self) -> Option<Outcome> {
        self.journal
            .get(self.at)
            .or_else(|| self.added.get(self.at - self.journal.len()))
            .cloned()
    }
}

impl Host for Step<'_> {
    fn context(&mut self, context: Sym) -> Option<Value> {
        self.given
            .iter()
            .rev()
            .find(|(name, _)| *name == context)
            .map(|(_, value)| value.clone())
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
        let outcome = match self.before() {
            Some(outcome) => outcome,
            None if self.landed => return Err(Stop::Suspend),
            None => {
                self.landed = true;
                let outcome = apply(self.model, self.state, aggregate, command, &self.given)?;
                self.added.push(outcome.clone());
                outcome
            }
        };
        self.at += 1;
        match outcome {
            Outcome::Rejected(rejection) => Err(Stop::Reject(rejection)),
            _ => Ok(Value::Undef),
        }
    }

    fn schedule(&mut self, aggregate: Sym, command: &Value) -> Res<Value> {
        if self.before().is_none() {
            self.state.timers.push((aggregate, command.clone()));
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
                    self.added.push(Outcome::Answered(*picked));
                    *picked
                }
                // Which answer it gives is the engine's to pick: every one is tried.
                None => return Err(Stop::Choose(successes.len() + errors.len())),
            },
        };
        self.at += 1;
        match successes.get(picked as usize) {
            Some(value) => Ok(value.clone()),
            None => match errors.get(picked as usize - successes.len()) {
                Some(error) => Err(Stop::Reject(error.clone())),
                None => Err(no("an answer past the ones the request gave")),
            },
        }
    }

    fn signal(&mut self, saga: Sym, key: &Value, name: &Arc<str>, value: &Value) -> Res<Value> {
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
        if let Err(at) = self.state.started.binary_search(&run) {
            self.state.started.insert(at, run);
            let names = &self.model.program.names;
            let mut fields = match input {
                Value::Obj(obj) => obj.fields.clone(),
                _ => Vec::new(),
            };
            fields.push((names.find("key").unwrap(), Value::Str(key.clone())));
            let by = self.model.policies.len()
                + self
                    .model
                    .sagas
                    .iter()
                    .position(|one| one.name == saga)
                    .ok_or_else(|| no(format!("{} is not one of the model's sagas", names.text(saga))))?;
            self.state.tasks.push(Task {
                by: by as u32,
                argument: object(fields),
                journal: Arc::new(Vec::new()),
                waiting: None,
            });
        }
        Ok(Value::Undef)
    }
}

/// `{ now }` and `{ at }`: the time a command is handled at. One, so that a model that reads it runs.
fn clock(model: &Model, key: &str) -> Value {
    object(vec![(model.program.names.find(key).unwrap(), Value::Num(NOW))])
}

/// Run a handler that may be an effect: what it gives, or the rejection it fails with.
fn decided(
    model: &Model,
    handler: &Value,
    args: Vec<Value>,
    contexts: &[(Sym, Value)],
) -> Res<Result<Value, Value>> {
    let program = &model.program;
    let mut sent = Sent { contexts };
    let mut host: Option<&mut dyn Host> = Some(&mut sent);
    match program
        .call(handler, args, 0, &mut host)
        .and_then(|made| match &made {
            Value::Lib(_) => program.perform(&made, 0, &mut host),
            _ => Ok(made),
        }) {
        Ok(value) => Ok(Ok(value)),
        Err(Stop::Reject(rejection)) => Ok(Err(rejection)),
        Err(stop) => Err(stop),
    }
}

/// Queue each policy that reacts to an event: behind what was already waiting.
fn react(model: &Model, state: &mut State, from: Sym, id: &Arc<str>, event: &Value, held: Option<&Value>) {
    let names = &model.program.names;
    let Value::Obj(recorded) = event else { return };
    let source = object(vec![
        (names.find("aggregate").unwrap(), Value::str(names.text(from))),
        (model.program.id, Value::Str(id.clone())),
    ]);
    for (by, policy) in model.policies.iter().enumerate() {
        if policy.from != from
            || matches!(policy.handler, Value::Undef)
            || !recorded.class.is_some_and(|class| policy.on.contains(&class))
        {
            continue;
        }
        let mut fields = vec![
            (names.find("source").unwrap(), source.clone()),
            (names.find("key").unwrap(), source.clone()),
            (names.find("event").unwrap(), event.clone()),
        ];
        if let Some(held) = held {
            fields.push((names.find("state").unwrap(), held.clone()));
        }
        state.tasks.push(Task {
            by: by as u32,
            argument: object(fields),
            journal: Arc::new(Vec::new()),
            waiting: None,
        });
    }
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
    let place = state
        .instances
        .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(aggregate, &**id)));
    let at = match place {
        Ok(at) => at,
        Err(at) => {
            state.instances.insert(
                at,
                Instance {
                    aggregate,
                    id: id.clone(),
                    state: defined.initial.clone(),
                    events: Arc::new(Vec::new()),
                },
            );
            at
        }
    };
    let mut next = state.instances[at].state.clone();
    let tag_of = |event: &Value| program.tag_of(event).and_then(|tag| names.find(&tag));
    for event in events {
        if let Some(evolve) = tag_of(event).and_then(|tag| defined.evolve.get(tag)) {
            next = program.call(
                evolve,
                vec![next, event.clone(), clock(model, "at")],
                0,
                &mut None,
            )?;
        }
    }
    let instance = &mut state.instances[at];
    instance.state = next;
    Arc::make_mut(&mut instance.events).extend(events.iter().cloned());

    for event in events {
        react(model, state, aggregate, id, event, None);
        // Each view that reads the aggregate folds the event into the key of this instance,
        // and what it emits is reacted to as an event is.
        for view in model.views.iter().filter(|view| view.of == aggregate) {
            let Some(tag) = tag_of(event) else { continue };
            let Some(evolve) = view.evolve.get(tag) else {
                continue;
            };
            let slot = state
                .views
                .iter()
                .position(|(of, key, _)| *of == view.name && key == id);
            let before = slot
                .map(|at| state.views[at].2.clone())
                .unwrap_or_else(|| view.initial.clone());
            let after = program.call(
                evolve,
                vec![before.clone(), event.clone(), clock(model, "at")],
                0,
                &mut None,
            )?;
            match slot {
                Some(at) => state.views[at].2 = after.clone(),
                None => {
                    let at = state
                        .views
                        .binary_search_by(|(of, key, _)| (*of, &**key).cmp(&(view.name, &**id)))
                        .unwrap_or_else(|at| at);
                    state.views.insert(at, (view.name, id.clone(), after.clone()));
                }
            }
            if let Some(emit) = view.emit.get(tag) {
                let change = object(vec![
                    (names.find("before").unwrap(), before),
                    (names.find("after").unwrap(), after.clone()),
                ]);
                let emitted = program.call(emit, vec![event.clone(), change], 0, &mut None)?;
                if matches!(emitted, Value::Obj(_)) {
                    react(model, state, view.name, id, &emitted, Some(&after));
                }
            }
        }
    }
    Ok(())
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
    let Some(defined) = model.aggregates.iter().find(|one| one.name == aggregate) else {
        return Err(no(format!(
            "{} is not one of the model's aggregates",
            program.names.text(aggregate)
        )));
    };
    let Value::Str(id) = program.call(&defined.key_of, vec![command.clone()], 0, &mut None)? else {
        return Err(no("keyOf gives something that is no text"));
    };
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
    let events = match decided(
        model,
        decide,
        vec![current.clone(), command.clone(), clock(model, "now")],
        contexts,
    )? {
        Err(rejection) => return Ok(Outcome::Rejected(rejection)),
        Ok(Value::Arr(events)) => events,
        // A rejection is returned, not thrown: nothing is recorded.
        Ok(rejection @ Value::Obj(_)) => return Ok(Outcome::Rejected(rejection)),
        Ok(_) => {
            return Err(no(
                "decide gives something that is no list of events and no rejection",
            ))
        }
    };
    if !events.is_empty() {
        commit(model, state, aggregate, &id, &events)?;
        if !model.checks.is_empty() {
            if let Ok(at) = state
                .instances
                .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(aggregate, &*id)))
            {
                let after = state.instances[at].state.clone();
                look(model, aggregate, &current, &after, command, contexts);
            }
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
                (names.find("state").unwrap(), held),
                (
                    names.find("record").unwrap(),
                    Value::Lib(Arc::new(Lib::Slot(slot as u32))),
                ),
            ]),
        ));
        ids.push(id.clone());
    }
    let args = vec![object(read), command.clone(), clock(model, "now")];
    let recorded = match decided(model, &decision.decide, args, contexts)? {
        Err(rejection) => return Ok(Outcome::Rejected(rejection)),
        Ok(Value::Arr(recorded)) => recorded,
        Ok(rejection @ Value::Obj(_)) => return Ok(Outcome::Rejected(rejection)),
        Ok(_) => {
            return Err(no(
                "a decision gives something that is no list of what it records and no rejection",
            ))
        }
    };
    // What it recorded on each instance, in the order it recorded: all of it, or none.
    for (slot, (_, aggregate)) in decision.reads.iter().enumerate() {
        let events: Vec<Value> = recorded
            .iter()
            .filter_map(|one| match one {
                Value::Arr(pair) => match (&pair[0], &pair[1]) {
                    (Value::Num(of), event) if *of as usize == slot => Some(event.clone()),
                    _ => None,
                },
                _ => None,
            })
            .collect();
        if !events.is_empty() {
            commit(model, state, *aggregate, &ids[slot], &events)?;
        }
    }
    if !model.checks.is_empty() && !recorded.is_empty() {
        let mut after: Vec<(Sym, Value)> = Vec::new();
        for (slot, (name, aggregate)) in decision.reads.iter().enumerate() {
            let held = match state
                .instances
                .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(*aggregate, &*ids[slot])))
            {
                Ok(at) => state.instances[at].state.clone(),
                Err(_) => before[slot].1.clone(),
            };
            // What an aggregate says of each of its states holds of what a decision records too.
            for (at, check) in model.checks.iter().enumerate() {
                if check.of == *aggregate && !check.transition {
                    if let Ok(Ok(kept)) = decided(model, &check.rule, vec![held.clone()], contexts) {
                        if !kept.truthy() {
                            BROKE.with(|broke| broke.borrow_mut().push(at));
                        }
                    }
                }
            }
            after.push((*name, held));
        }
        look(
            model,
            decision.name,
            &object(before),
            &object(after),
            command,
            contexts,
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
        names.find("state").unwrap(),
        names.find("events").unwrap(),
        names.find("event").unwrap(),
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
    for projection in &model.projections {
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
fn callers(model: &Model) -> Vec<(Vec<(Sym, Value)>, String)> {
    let mut made: Vec<(Vec<(Sym, Value)>, String)> = vec![(Vec::new(), String::new())];
    for (context, values) in &model.contexts {
        made = made
            .into_iter()
            .flat_map(|(given, label)| {
                values.iter().map(move |value| {
                    let mut given = given.clone();
                    given.push((*context, value.clone()));
                    (given, format!("{label} as {}", value.json(&model.program.names)))
                })
            })
            .collect();
    }
    made
}

/// What a caller sends: to an aggregate, or to a decision by its place among the model's.
#[derive(Clone, Copy)]
enum To {
    Aggregate(Sym),
    Decision(usize),
}

/// Every command a caller can send, with every value the request gave for each field.
fn commands(model: &Model) -> Vec<(To, Value, Arc<str>)> {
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
        for mut fields in inputs {
            fields.push((program.tag, Value::str(program.names.text(command.tag))));
            fields.sort_by_key(|(name, _)| *name);
            let value = Value::Obj(Arc::new(Obj {
                class: Some(command.class),
                fields,
            }));
            let label = format!(
                "{} {}",
                program.names.text(command.tag),
                value.json(&program.names)
            );
            made.push((to, value, Arc::from(label)));
        }
    };
    for aggregate in &model.aggregates {
        for command in aggregate.commands.iter().filter(|one| one.caller) {
            each(To::Aggregate(aggregate.name), command);
        }
    }
    for (at, decision) in model
        .decisions
        .iter()
        .enumerate()
        .filter(|(_, one)| one.command.caller)
    {
        each(To::Decision(at), &decision.command);
    }
    made
}

/// The key a saga's run is under: what it was started for.
fn key_of(model: &Model, task: &Task) -> Option<Arc<str>> {
    match &task.argument {
        Value::Obj(obj) => match obj.get(model.program.names.find("key").unwrap()) {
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

thread_local! {
    /// The aggregate rules the command being applied broke, each by its place among the model's.
    static BROKE: std::cell::RefCell<Vec<usize>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Look at each rule an aggregate declares of itself, on what one of its instances just recorded.
fn look(model: &Model, of: Sym, before: &Value, after: &Value, command: &Value, contexts: &[(Sym, Value)]) {
    let names = &model.program.names;
    for (at, check) in model
        .checks
        .iter()
        .enumerate()
        .filter(|(_, check)| check.of == of)
    {
        let given = if check.transition {
            object(vec![
                (names.find("before").unwrap(), before.clone()),
                (names.find("after").unwrap(), after.clone()),
                (names.find("command").unwrap(), command.clone()),
            ])
        } else {
            after.clone()
        };
        // A rule the engine does not run is not passed off as broken.
        if let Ok(Ok(held)) = decided(model, &check.rule, vec![given], contexts) {
            if !held.truthy() {
                BROKE.with(|broke| broke.borrow_mut().push(at));
            }
        }
    }
}

/// Forget what the last command broke: before another is applied.
fn afresh() {
    BROKE.with(|broke| broke.borrow_mut().clear());
}

/// What the command that made the last of `next` broke.
fn taken(out: &mut Expanded) {
    let at = out.next.len() - 1;
    BROKE.with(|broke| {
        out.broke
            .extend(broke.borrow_mut().drain(..).map(|rule| (rule, at)))
    });
}

/// How many models of a level are gone on from at once.
const PART: usize = 16_384;

/// How one step of a reaction ended.
enum Stepped {
    /// The model it left.
    Moved(State),
    /// It called an external system for the first time: this many answers to try.
    Choose(usize),
    Unread(Stop),
}

/// One step of a reaction, with these answers picked for the external systems it calls.
fn step(model: &Model, state: &State, index: usize, choices: &[u32]) -> Stepped {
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
    };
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
            Ok(value) => object(vec![
                (program.tag, Value::str("Success")),
                (names.find("value").unwrap(), value.clone()),
            ]),
            Err(Stop::Reject(error)) => object(vec![
                (program.tag, Value::str("Failure")),
                (
                    names.find("cause").unwrap(),
                    object(vec![(
                        names.find("reasons").unwrap(),
                        Value::Arr(Arc::new(vec![object(vec![
                            (program.tag, Value::str("Fail")),
                            (names.find("error").unwrap(), error.clone()),
                        ])])),
                    )]),
                ),
            ]),
            Err(_) => Value::Undef,
        };
        let failed = ran.is_err();
        let cause = match &exit {
            Value::Obj(obj) => obj
                .get(names.find("cause").unwrap())
                .cloned()
                .unwrap_or(Value::Undef),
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
    let added = host.added;
    let extended = |next: &mut State, waiting: Option<Arc<str>>| {
        let mut journal = task.journal.as_ref().clone();
        journal.extend(added.iter().cloned());
        next.tasks[index].journal = Arc::new(journal);
        next.tasks[index].waiting = waiting;
    };
    match ran {
        Err(Stop::Suspend) => extended(&mut next, None),
        Err(Stop::Wait(name)) => extended(&mut next, Some(name)),
        Err(Stop::Choose(of)) => return Stepped::Choose(of),
        // It ran to its end, or failed: either way it has nothing more to do.
        Ok(_) | Err(Stop::Reject(_)) => {
            next.tasks.remove(index);
        }
        Err(stop) => return Stepped::Unread(stop),
    }
    Stepped::Moved(next)
}

/// A model, as two numbers: two models are taken for the same when both agree. A search
/// keeps these in place of the models it has reached, which is what lets it reach many.
fn print_of(state: &State) -> u128 {
    use std::hash::{Hash, Hasher};
    let mut first = rustc_hash::FxHasher::default();
    state.hash(&mut first);
    let mut second = std::collections::hash_map::DefaultHasher::new();
    state.hash(&mut second);
    (u128::from(first.finish()) << 64) | u128::from(second.finish())
}

/// What one model leads to: the rules it breaks, and each model one step on.
struct Expanded {
    settled: bool,
    broken: Vec<usize>,
    /// Each model reached, what led there, and whether a caller's command did.
    next: Vec<(State, Arc<str>, bool)>,
    /// The print of each, in the same order: taken where the model was made, on its own core.
    prints: Vec<u128>,
    /// The aggregate rules broken on the way to each: the rule, and the model's place in `next`.
    broke: Vec<(usize, usize)>,
    transitions: usize,
    unread: Vec<String>,
}

struct Search<'m> {
    model: &'m Model,
    commands: Vec<(To, Value, Arc<str>)>,
    callers: Vec<(Vec<(Sym, Value)>, String)>,
    rules: Vec<(&'m String, &'m Value, bool)>,
}

impl Search<'_> {
    /// Everything one model leads to. It reads the model and nothing else, so many are done at once.
    fn expand(&self, state: &State, used: u32, skip: &[bool]) -> Expanded {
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
            .map(|task| !ready(model, state, task))
            .collect();
        if waiting.iter().all(|waits| *waits) {
            out.settled = true;
            let given = world(model, state);
            // What holds in the end is looked at where nothing is scheduled either.
            let ended = state.timers.is_empty();
            for (index, (_, rule, eventually)) in self.rules.iter().enumerate() {
                if skip[index] || (*eventually && !ended) {
                    continue;
                }
                match program.call(rule, vec![given.clone()], 0, &mut None) {
                    Ok(held) if held.truthy() => {}
                    Ok(_) => out.broken.push(index),
                    Err(stop) => note(stop, &mut out.unread),
                }
            }
        }
        // Any reaction that can takes its next step, with each answer an external system can give.
        for index in 0..state.tasks.len() {
            if waiting[index] {
                continue;
            }
            let by = state.tasks[index].by as usize;
            let name = match model.policies.get(by) {
                Some(policy) => policy.name,
                None => model.sagas[by - model.policies.len()].name,
            };
            let mut trying: Vec<Vec<u32>> = vec![Vec::new()];
            while let Some(choices) = trying.pop() {
                out.transitions += 1;
                afresh();
                match step(model, state, index, &choices) {
                    Stepped::Moved(next) => {
                        out.next.push((
                            next,
                            Arc::from(format!("  ↳ {}", program.names.text(name))),
                            false,
                        ));
                        taken(&mut out);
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
            out.prints = out.next.iter().map(|(next, ..)| print_of(next)).collect();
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
                    Ok(Outcome::Rejected(_)) => {}
                    Ok(_) => {
                        out.next.push((next, Arc::from(format!("{label}{who}")), true));
                        taken(&mut out);
                    }
                    Err(stop) => note(stop, &mut out.unread),
                }
            }
        }
        out.prints = out.next.iter().map(|(next, ..)| print_of(next)).collect();
        out
    }
}

impl Engine for Explicit {
    fn name(&self) -> &'static str {
        "explicit"
    }

    fn check(&self, model: &Model) -> Report {
        use rayon::prelude::*;
        let began = Instant::now();
        let search = Search {
            model,
            commands: commands(model),
            callers: callers(model),
            rules: model
                .rules
                .iter()
                .map(|(name, rule)| (name, rule, false))
                .chain(model.eventually.iter().map(|(name, rule)| (name, rule, true)))
                .collect(),
        };
        let mut seen: FxHashMap<u128, u32> = FxHashMap::default();
        let mut nodes: Vec<Node> = Vec::new();
        let mut broken: Vec<Option<u32>> = search.rules.iter().map(|_| None).collect();
        // Where each rule an aggregate declares of itself was first broken.
        let mut strayed: Vec<Option<u32>> = model.checks.iter().map(|_| None).collect();
        let mut unread: Vec<String> = model.unbuilt.clone();
        let (mut settled, mut transitions, mut complete) = (0usize, 0usize, true);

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
        'search: loop {
            while !level.is_empty() {
                let skip: Vec<bool> = broken.iter().map(Option::is_some).collect();
                let batch = std::mem::take(&mut level);
                // A part of the level at a time: what each model leads to is held only until
                // it has been put with the rest.
                for part in batch.chunks(PART) {
                    let expanded: Vec<Expanded> = part
                        .par_iter()
                        .map(|(state, at)| search.expand(state, nodes[*at as usize].used, &skip))
                        .collect();
                    for ((_, at), found) in part.iter().zip(expanded) {
                        let used = nodes[*at as usize].used;
                        settled += usize::from(found.settled);
                        transitions += found.transitions;
                        for index in found.broken {
                            broken[index].get_or_insert(*at);
                        }
                        for text in found.unread {
                            if !unread.contains(&text) {
                                unread.push(text);
                            }
                        }
                        let made = found.next.into_iter().zip(found.prints).enumerate();
                        for (place, ((next, label, costs), print)) in made {
                            let known = seen.contains_key(&print);
                            // A model reached before is still the end of a new way to break a rule.
                            let news = found
                                .broke
                                .iter()
                                .any(|(rule, of)| *of == place && strayed[*rule].is_none());
                            if known && !news {
                                continue;
                            }
                            let index = nodes.len() as u32;
                            nodes.push(Node {
                                parent: *at,
                                label,
                                used: used + u32::from(costs),
                            });
                            for (rule, of) in &found.broke {
                                if *of == place {
                                    strayed[*rule].get_or_insert(index);
                                }
                            }
                            if known {
                                continue;
                            }
                            seen.insert(print, index);
                            if costs {
                                deeper.push((next, index))
                            } else {
                                level.push((next, index))
                            }
                        }
                    }
                    if !(broken.is_empty() && strayed.is_empty())
                        && broken.iter().chain(&strayed).all(Option::is_some)
                    {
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
            rules: search
                .rules
                .iter()
                .zip(&broken)
                .map(|((name, _, eventually), at)| RuleReport {
                    name: (*name).clone(),
                    kind: if *eventually { "eventually" } else { "invariant" },
                    standing: if at.is_some() { "broken" } else { "checked" },
                    trace: at.map(&trace).unwrap_or_default(),
                })
                .chain(model.checks.iter().zip(&strayed).map(|(check, at)| RuleReport {
                    name: check.name.clone(),
                    kind: if check.transition {
                        "transition"
                    } else {
                        "aggregate"
                    },
                    standing: if at.is_some() { "broken" } else { "checked" },
                    trace: at.map(&trace).unwrap_or_default(),
                }))
                .collect(),
            unread,
        }
    }
}
