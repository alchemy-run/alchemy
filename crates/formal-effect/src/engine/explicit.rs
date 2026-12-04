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
use std::collections::VecDeque;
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

/// What a command a reaction sent came to: kept, so that the reaction run again gets the same.
#[derive(Clone, PartialEq, Eq, Hash)]
enum Outcome {
    Accepted,
    Rejected(Value),
}

/// A reaction that has not finished: what it reacts to, and what its commands so far came to.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Task {
    /// The policy's place among the model's, or the saga's past them.
    by: u32,
    argument: Value,
    journal: Arc<Vec<Outcome>>,
}

#[derive(Clone, PartialEq, Eq, Hash, Default)]
struct State {
    /// By aggregate and id, in order: the same model is the same value however it was reached.
    instances: Vec<Instance>,
    tasks: Vec<Task>,
    /// The saga runs that have started, each once.
    started: Vec<(Sym, Arc<str>)>,
}

struct Node {
    parent: u32,
    label: Arc<str>,
    /// The commands callers sent to get here.
    used: u32,
}

/// One step of a reaction: the commands it sent before are given what they came to then,
/// the next one lands, and the one after stops it.
struct Step<'m> {
    model: &'m Model,
    state: &'m mut State,
    journal: Arc<Vec<Outcome>>,
    at: usize,
    landed: bool,
    added: Vec<Outcome>,
    /// The request contexts the reaction has given what it sends, innermost last.
    given: Vec<(Sym, Value)>,
}

/// What a command is decided with: who sent it, and when.
struct Sent<'a> {
    contexts: &'a [(Sym, Value)],
}

impl Host for Sent<'_> {
    fn send(&mut self, _aggregate: Sym, _command: &Value) -> Res<Value> {
        Err(Stop::Unread(Unread {
            line: 0,
            what: "a command sent from decide".into(),
        }))
    }
    fn start(&mut self, _saga: Sym, _key: &Value, _input: &Value) -> Res<Value> {
        Err(Stop::Unread(Unread {
            line: 0,
            what: "a saga started from decide".into(),
        }))
    }
    fn context(&mut self, context: Sym) -> Option<Value> {
        self.contexts
            .iter()
            .rev()
            .find(|(name, _)| *name == context)
            .map(|(_, value)| value.clone())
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
        let outcome = if let Some(outcome) = self.journal.get(self.at) {
            outcome.clone()
        } else if let Some(outcome) = self.added.get(self.at - self.journal.len()) {
            outcome.clone()
        } else if self.landed {
            return Err(Stop::Suspend);
        } else {
            self.landed = true;
            let outcome = apply(self.model, self.state, aggregate, command, &self.given)?;
            self.added.push(outcome.clone());
            outcome
        };
        self.at += 1;
        match outcome {
            Outcome::Accepted => Ok(Value::Undef),
            Outcome::Rejected(rejection) => Err(Stop::Reject(rejection)),
        }
    }

    fn start(&mut self, saga: Sym, key: &Value, input: &Value) -> Res<Value> {
        let Value::Str(key) = key else {
            return Err(Stop::Unread(Unread {
                line: 0,
                what: "a saga started under a key that is no text".into(),
            }));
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
            fields.sort_by_key(|(name, _)| *name);
            let by = self.model.policies.len()
                + self
                    .model
                    .sagas
                    .iter()
                    .position(|one| one.name == saga)
                    .ok_or_else(|| {
                        Stop::Unread(Unread {
                            line: 0,
                            what: format!("{} is not one of the model's sagas", names.text(saga)),
                        })
                    })?;
            self.state.tasks.push(Task {
                by: by as u32,
                argument: Value::Obj(Arc::new(Obj { class: None, fields })),
                journal: Arc::new(Vec::new()),
            });
        }
        Ok(Value::Undef)
    }
}

/// Decide a command on its instance, fold what it recorded, and queue what reacts.
fn apply(
    model: &Model,
    state: &mut State,
    aggregate: Sym,
    command: &Value,
    contexts: &[(Sym, Value)],
) -> Res<Outcome> {
    let program = &model.program;
    let no = |what: String| Stop::Unread(Unread { line: 0, what });
    let Some(defined) = model.aggregates.iter().find(|one| one.name == aggregate) else {
        return Err(no(format!(
            "{} is not one of the model's aggregates",
            program.names.text(aggregate)
        )));
    };
    let Value::Str(id) = program.call(&defined.key_of, vec![command.clone()], 0, &mut None)? else {
        return Err(no("keyOf gives something that is no text".into()));
    };
    let place = state
        .instances
        .binary_search_by(|one| (one.aggregate, &*one.id).cmp(&(aggregate, &*id)));
    let current = match place {
        Ok(at) => state.instances[at].state.clone(),
        Err(_) => defined.initial.clone(),
    };
    let Some(tag) = program.tag_of(command).and_then(|tag| program.names.find(&tag)) else {
        return Err(no("a command with no _tag".into()));
    };
    let Some(decide) = defined.decide.get(tag) else {
        return Err(no(format!(
            "{} has no decide for {}",
            program.names.text(aggregate),
            program.names.text(tag)
        )));
    };
    // The time every command is handled at: one, so that a model that reads it runs.
    let names = &program.names;
    let clock = |key: &str| {
        Value::Obj(Arc::new(Obj {
            class: None,
            fields: vec![(names.find(key).unwrap(), Value::Num(NOW))],
        }))
    };
    let mut sent = Sent { contexts };
    let decided = {
        let mut host: Option<&mut dyn Host> = Some(&mut sent);
        // A handler written as an effect is run: what it fails with is its rejection.
        match program
            .call(
                decide,
                vec![current.clone(), command.clone(), clock("now")],
                0,
                &mut host,
            )
            .and_then(|made| match &made {
                Value::Lib(_) => program.perform(&made, 0, &mut host),
                _ => Ok(made),
            }) {
            Ok(value) => value,
            Err(Stop::Reject(rejection)) => return Ok(Outcome::Rejected(rejection)),
            Err(stop) => return Err(stop),
        }
    };
    let events = match &decided {
        Value::Arr(events) => events.clone(),
        // A rejection is returned, not thrown: nothing is recorded.
        Value::Obj(_) => return Ok(Outcome::Rejected(decided)),
        _ => {
            return Err(no(
                "decide gives something that is no list of events and no rejection".into(),
            ))
        }
    };
    if events.is_empty() {
        return Ok(Outcome::Accepted);
    }
    let mut next = current;
    for event in events.iter() {
        let Some(evolve) = program
            .tag_of(event)
            .and_then(|tag| program.names.find(&tag))
            .and_then(|tag| defined.evolve.get(tag))
        else {
            continue;
        };
        next = program.call(evolve, vec![next, event.clone(), clock("at")], 0, &mut None)?;
    }
    let at = match place {
        Ok(at) => at,
        Err(at) => {
            state.instances.insert(
                at,
                Instance {
                    aggregate,
                    id: id.clone(),
                    state: Value::Undef,
                    events: Arc::new(Vec::new()),
                },
            );
            at
        }
    };
    let instance = &mut state.instances[at];
    instance.state = next;
    Arc::make_mut(&mut instance.events).extend(events.iter().cloned());
    // What reacts is queued behind what was already waiting.
    let source = Value::Obj(Arc::new(Obj {
        class: None,
        fields: {
            let mut fields = vec![
                (
                    names.find("aggregate").unwrap(),
                    Value::str(names.text(aggregate)),
                ),
                (program.id, Value::Str(id.clone())),
            ];
            fields.sort_by_key(|(name, _)| *name);
            fields
        },
    }));
    for event in events.iter() {
        let Value::Obj(recorded) = event else { continue };
        for (by, policy) in model.policies.iter().enumerate() {
            if policy.from != aggregate || !recorded.class.is_some_and(|class| policy.on.contains(&class)) {
                continue;
            }
            let mut fields = vec![
                (names.find("source").unwrap(), source.clone()),
                (names.find("key").unwrap(), source.clone()),
                (names.find("event").unwrap(), event.clone()),
            ];
            fields.sort_by_key(|(name, _)| *name);
            state.tasks.push(Task {
                by: by as u32,
                argument: Value::Obj(Arc::new(Obj { class: None, fields })),
                journal: Arc::new(Vec::new()),
            });
        }
    }
    Ok(Outcome::Accepted)
}

/// The model as a rule is given it: each aggregate's instances, with what each recorded.
fn world(model: &Model, state: &State) -> Value {
    let names = &model.program.names;
    let (id, state_key, events) = (
        model.program.id,
        names.find("state").unwrap(),
        names.find("events").unwrap(),
    );
    let mut fields: Vec<(Sym, Value)> = model
        .aggregates
        .iter()
        .map(|aggregate| {
            let instances = state
                .instances
                .iter()
                .filter(|one| one.aggregate == aggregate.name)
                .map(|one| {
                    let mut fields = vec![
                        (id, Value::Str(one.id.clone())),
                        (state_key, one.state.clone()),
                        (events, Value::Arr(one.events.clone())),
                    ];
                    fields.sort_by_key(|(name, _)| *name);
                    Value::Obj(Arc::new(Obj { class: None, fields }))
                })
                .collect();
            (aggregate.name, Value::Arr(Arc::new(instances)))
        })
        .collect();
    fields.sort_by_key(|(name, _)| *name);
    Value::Obj(Arc::new(Obj { class: None, fields }))
}

/// The time commands are handled at, in milliseconds: the first of January 2026.
const NOW: f64 = 1_767_225_600_000.0;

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

/// Every command a caller can send, with every value the request gave for each field.
fn commands(model: &Model) -> Vec<(Sym, Value, Arc<str>)> {
    let program = &model.program;
    let mut made = Vec::new();
    for aggregate in &model.aggregates {
        for command in aggregate.commands.iter().filter(|one| one.caller) {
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
                made.push((aggregate.name, value, Arc::from(label)));
            }
        }
    }
    made
}

impl Engine for Explicit {
    fn name(&self) -> &'static str {
        "explicit"
    }

    fn check(&self, model: &Model) -> Report {
        let began = Instant::now();
        let program = &model.program;
        let commands = commands(model);
        let callers = callers(model);
        let mut seen: FxHashMap<State, u32> = FxHashMap::default();
        let mut nodes: Vec<Node> = Vec::new();
        // A reaction's step costs no command and a caller's costs one: those that cost none
        // go to the front, so a model is first reached with the fewest commands it takes.
        let mut queue: VecDeque<(State, u32)> = VecDeque::new();
        let mut broken: Vec<Option<u32>> = model.rules.iter().map(|_| None).collect();
        let mut unread: Vec<String> = model.unbuilt.clone();
        let (mut settled, mut transitions, mut complete) = (0usize, 0usize, true);

        let start = State::default();
        seen.insert(start.clone(), 0);
        nodes.push(Node {
            parent: u32::MAX,
            label: Arc::from(""),
            used: 0,
        });
        queue.push_back((start, 0));

        let note = |stop: Stop, unread: &mut Vec<String>| {
            if let Stop::Unread(what) = stop {
                let text = program.place(&what);
                if !unread.contains(&text) {
                    unread.push(text);
                }
            }
        };

        while let Some((state, at)) = queue.pop_front() {
            let used = nodes[at as usize].used;
            if state.tasks.is_empty() {
                settled += 1;
                let given = world(model, &state);
                for (index, (_, rule)) in model.rules.iter().enumerate() {
                    if broken[index].is_some() {
                        continue;
                    }
                    match program.call(rule, vec![given.clone()], 0, &mut None) {
                        Ok(held) if held.truthy() => {}
                        Ok(_) => broken[index] = Some(at),
                        Err(stop) => note(stop, &mut unread),
                    }
                }
                if broken.iter().all(Option::is_some) && !broken.is_empty() {
                    break;
                }
            }
            let mut reach = |next: State, label: Arc<str>, cost: u32, queue: &mut VecDeque<(State, u32)>| {
                if seen.contains_key(&next) {
                    return;
                }
                let index = nodes.len() as u32;
                nodes.push(Node {
                    parent: at,
                    label,
                    used: used + cost,
                });
                seen.insert(next.clone(), index);
                if cost == 0 {
                    queue.push_front((next, index));
                } else {
                    queue.push_back((next, index));
                }
            };
            // Any reaction that waits takes its next step.
            for index in 0..state.tasks.len() {
                let task = &state.tasks[index];
                let by = task.by as usize;
                let (handler, name) = match model.policies.get(by) {
                    Some(policy) => (&policy.handler, policy.name),
                    None => {
                        let saga = &model.sagas[by - model.policies.len()];
                        (&saga.handler, saga.name)
                    }
                };
                let mut next = state.clone();
                let mut step = Step {
                    model,
                    state: &mut next,
                    journal: task.journal.clone(),
                    at: 0,
                    landed: false,
                    added: Vec::new(),
                    given: Vec::new(),
                };
                let ran = {
                    let mut host: Option<&mut dyn Host> = Some(&mut step);
                    program
                        .call(handler, vec![task.argument.clone()], 0, &mut host)
                        .and_then(|effect| program.perform(&effect, 0, &mut host))
                };
                let added = step.added;
                transitions += 1;
                match ran {
                    Err(Stop::Suspend) => {
                        let mut journal = task.journal.as_ref().clone();
                        journal.extend(added);
                        next.tasks[index].journal = Arc::new(journal);
                    }
                    // It ran to its end, or failed: either way it has nothing more to do.
                    Ok(_) | Err(Stop::Reject(_)) => {
                        next.tasks.remove(index);
                    }
                    Err(stop) => {
                        note(stop, &mut unread);
                        continue;
                    }
                }
                reach(
                    next,
                    Arc::from(format!("  ↳ {}", program.names.text(name))),
                    0,
                    &mut queue,
                );
            }
            if used >= model.depth {
                continue;
            }
            for (aggregate, command, label) in &commands {
                for (contexts, who) in &callers {
                    let mut next = state.clone();
                    transitions += 1;
                    match apply(model, &mut next, *aggregate, command, contexts) {
                        Ok(Outcome::Accepted) => {
                            reach(next, Arc::from(format!("{label}{who}")), 1, &mut queue)
                        }
                        Ok(Outcome::Rejected(_)) => {}
                        Err(stop) => note(stop, &mut unread),
                    }
                }
            }
            if seen.len() >= model.limit {
                complete = false;
                break;
            }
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
            rules: model
                .rules
                .iter()
                .zip(&broken)
                .map(|((name, _), at)| RuleReport {
                    name: name.clone(),
                    standing: if at.is_some() { "broken" } else { "checked" },
                    trace: at.map(trace).unwrap_or_default(),
                })
                .collect(),
            unread,
        }
    }
}
