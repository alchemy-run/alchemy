//! Hands a model to a TLA+ model checker.
//!
//! The model is written out as a TLA+ module and its configuration, and
//! `warpspec` checks it: on every core, or on a GPU where the machine has
//! one. Each way through each command's handler becomes one action, with the
//! conditions the way was taken on as its guard, so the checker never runs
//! any TypeScript: it is given what the handlers come to.
//!
//! It writes out aggregates, each command of each, each decision, the policies
//! and sagas that react, the rules that say one thing of a state, and the
//! relations between instances. A decision is one action over every instance it
//! reads. A reaction's handler is run with each command it sends taken or
//! refused, every way; each command it waits to send is an action of its own,
//! with a count of how many wait. A view that folds aggregates is a variable
//! too, from each of its keys to what the key holds, and each action folds what
//! it records into it. A rule of the model that reads states and views is
//! written out for each choice of which instances and keys are there. A
//! reaction that reads a view, and any other rule, is said to be left out:
//! nothing is reported of what was not checked.

use super::Engine;
use super::explicit::{To, callers, commands};
use crate::eval::{Host, Res, Stop};
use crate::ir::*;
use crate::lower::Kind;
use crate::model::{Aggregate, Model, Report, RuleReport, Type};
use crate::prove::{
    Joint, Move, Sent, Tree, Way, folded, gated, holds, joint, lists_read, moves, relates, said, writable,
};
use std::collections::BTreeMap;
use std::process::Command as Process;
use std::time::Instant;

pub struct Tla;

/// One thing a reaction did on one way through its handler: a command it sent, with how
/// that ended, or a saga it started under a key.
#[derive(Clone)]
enum Did {
    Send(Sym, Value, u32),
    Start(Sym, Value, Value),
    /// A saga's run under a key given a text under a name.
    Signal(Sym, std::sync::Arc<str>, std::sync::Arc<str>, std::sync::Arc<str>),
    /// The saga waited under a name, and went on given this.
    Await(std::sync::Arc<str>, std::sync::Arc<str>),
    /// A command sent some time from now.
    Later(Sym, Value),
}

/// Runs a handler with what each command it sends comes to already said: taken, or refused
/// with one of the rejections the command declares. Past what was said, it asks.
struct Script<'m> {
    model: &'m Model,
    outcomes: &'m [u32],
    at: usize,
    did: Vec<Did>,
    /// It registered something to run at its end, which this does not run.
    ends: bool,
}

/// The rejections a command can be refused with: what it declares, or any the model has.
fn refusals(model: &Model, aggregate: Sym, command: &Value) -> Vec<Sym> {
    let program = &model.program;
    let class = match command {
        Value::Obj(obj) => obj.class,
        _ => None,
    };
    let declared = model
        .aggregates
        .iter()
        .filter(|one| one.name == aggregate)
        .flat_map(|one| &one.commands)
        .find(|one| Some(one.class) == class)
        .and_then(|one| one.rejects.clone());
    let mut all: Vec<Sym> = program
        .module
        .classes
        .iter()
        .filter(|(_, declared)| declared.kind == Kind::Rejection)
        .map(|(class, _)| *class)
        .collect();
    all.sort();
    if let Some(declared) = declared {
        all.retain(|one| declared.contains(one));
    }
    all
}

impl Host for Script<'_> {
    fn send(&mut self, aggregate: Sym, command: &Value) -> Res<Value> {
        let options = refusals(self.model, aggregate, command);
        let Some(pick) = self.outcomes.get(self.at).copied() else {
            return Err(Stop::Choose(options.len() + 1));
        };
        self.at += 1;
        self.did.push(Did::Send(aggregate, command.clone(), pick));
        match pick {
            0 => Ok(Value::Undef),
            refused => Err(Stop::Reject(
                self.model.program.make(options[refused as usize - 1], None),
            )),
        }
    }

    fn start(&mut self, saga: Sym, key: &Value, input: &Value) -> Res<Value> {
        self.did.push(Did::Start(saga, key.clone(), input.clone()));
        Ok(Value::Undef)
    }

    fn finalizer(&mut self, _run: Value) {
        self.ends = true;
    }
}

/// Every way through a reaction's handler: what it does on each, with each command it
/// sends taken or refused.
fn ways_through(model: &Model, handler: &Value, argument: &Value) -> Result<Vec<Vec<Did>>, ()> {
    let program = &model.program;
    let mut done = Vec::new();
    let mut left: Vec<Vec<u32>> = vec![Vec::new()];
    while let Some(outcomes) = left.pop() {
        if done.len() + left.len() > 256 {
            return Err(());
        }
        let mut script = Script {
            model,
            outcomes: &outcomes,
            at: 0,
            did: Vec::new(),
            ends: false,
        };
        let ended = {
            let mut host: Option<&mut dyn Host> = Some(&mut script);
            program
                .call(handler, vec![argument.clone()], 0, &mut host)
                .and_then(|made| match &made {
                    Value::Lib(_) => program.perform(&made, 0, &mut host),
                    _ => Ok(made),
                })
        };
        // What it runs at its end, or to undo a step, is followed another way.
        if script.ends {
            return Err(());
        }
        match ended {
            // It ended, or failed with what it did not catch: either way it does no more.
            Ok(_) | Err(Stop::Reject(_)) => done.push(script.did),
            Err(Stop::Choose(of)) => {
                for pick in (0..of).rev() {
                    let mut next = outcomes.clone();
                    next.push(pick as u32);
                    left.push(next);
                }
            }
            Err(_) => return Err(()),
        }
    }
    Ok(done)
}

/// Where a reaction goes on from a point: the sagas it starts on the way, and the command
/// it sends next, where it sends another.
#[derive(Default)]
struct Edge {
    starts: Vec<usize>,
    to: Option<usize>,
    /// Where the saga waits for something: the first command of each way it can go on,
    /// all waiting at once.
    alike: Vec<usize>,
    /// What it gives sagas' runs on the way: the run's place among those given anything,
    /// and the text.
    signals: Vec<(usize, String)>,
    /// The commands it sends some time from now: each lands whenever it does.
    laters: Vec<usize>,
}

/// A command a reaction is waiting to send: where it goes on from, for each way it ends.
/// One with no command is a reaction that sends nothing: it only has its say.
struct Waiting {
    kind: usize,
    aggregate: Sym,
    command: Value,
    next: Vec<Edge>,
    /// It is the first thing its reaction does, a read, on one of several ways that turn on
    /// what views hold.
    gate: Option<Gate>,
    /// It was sent for some time from now: nothing waits on it, and it lands whenever.
    later: bool,
}

/// What a reaction that reads views takes of them on one way: read some time before its first
/// command lands.
struct Gate {
    /// Each key read, by view: the terms name its state by its place here.
    reads: Vec<(Sym, std::sync::Arc<str>)>,
    guard: Vec<String>,
    /// What a saga's run has to have been given for this way: written as the module writes it.
    given: Vec<String>,
    /// The first of the other ways: taking this way, none of them waits any more.
    rivals: Vec<usize>,
    /// The sagas the reaction starts before its first command.
    starts: Vec<usize>,
}

/// One reaction to one thing: a policy's to an event of an instance, or a saga's run.
struct Reaction {
    /// The policy's place among the model's, or the saga's past them.
    by: usize,
    argument: Value,
    saga: bool,
    root: Edge,
    /// Where it reads views: the first command of each way through it, all waiting at once.
    firsts: Vec<usize>,
}

/// Every reaction the model can come to, and each command one waits to send.
#[derive(Default)]
struct Reactions {
    kinds: Vec<Reaction>,
    nodes: Vec<Waiting>,
    /// The kinds whose handlers are not followed yet.
    unread: Vec<usize>,
    /// Each thing a saga's run can be given: the saga, its key, and the name it waits under.
    given: Vec<(Sym, String, std::sync::Arc<str>)>,
}

impl Reactions {
    fn kind(&mut self, by: usize, argument: Value, saga: bool) -> usize {
        if let Some(at) = self
            .kinds
            .iter()
            .position(|one| one.by == by && one.argument == argument)
        {
            return at;
        }
        self.kinds.push(Reaction {
            by,
            argument,
            saga,
            root: Edge::default(),
            firsts: Vec::new(),
        });
        self.unread.push(self.kinds.len() - 1);
        self.kinds.len() - 1
    }

    /// What the ways through a handler share from here: they are one until a command ends
    /// one way or another.
    /// The place of what a saga's run under a key is given under a name.
    fn given(&mut self, saga: Sym, key: &str, name: &std::sync::Arc<str>) -> usize {
        if let Some(at) = self
            .given
            .iter()
            .position(|(of, under, named)| *of == saga && under == key && named == name)
        {
            return at;
        }
        self.given.push((saga, key.to_string(), name.clone()));
        self.given.len() - 1
    }

    fn edge(&mut self, model: &Model, kind: usize, ways: Vec<&[Did]>) -> Result<Edge, ()> {
        let names = &model.program.names;
        let mut ways = ways;
        let mut edge = Edge::default();
        loop {
            let Some(first) = ways.first().and_then(|way| way.first()) else {
                return Ok(edge);
            };
            match first.clone() {
                Did::Start(saga, key, input) => {
                    let by = model.policies.len()
                        + model.sagas.iter().position(|one| one.name == saga).ok_or(())?;
                    let mut fields = match &input {
                        Value::Obj(obj) => obj.fields.clone(),
                        _ => Vec::new(),
                    };
                    fields.push((names.met("key"), key.clone()));
                    fields.sort_by_key(|(name, _)| *name);
                    let started = self.kind(
                        by,
                        Value::Obj(std::sync::Arc::new(Obj { class: None, fields })),
                        true,
                    );
                    edge.starts.push(started);
                    ways = ways.into_iter().map(|way| &way[1..]).collect();
                }
                Did::Later(aggregate, command) => {
                    let outcomes = refusals(model, aggregate, &command).len() + 1;
                    self.nodes.push(Waiting {
                        kind,
                        aggregate,
                        command,
                        next: (0..outcomes).map(|_| Edge::default()).collect(),
                        gate: None,
                        later: true,
                    });
                    edge.laters.push(self.nodes.len() - 1);
                    ways = ways.into_iter().map(|way| &way[1..]).collect();
                }
                Did::Signal(saga, key, name, value) => {
                    let at = self.given(saga, &key, &name);
                    edge.signals.push((at, value.to_string()));
                    ways = ways.into_iter().map(|way| &way[1..]).collect();
                }
                // The saga waits: it goes on by the way of whatever it is given, once it is.
                Did::Await(name, _) => {
                    let by = self.kinds[kind].by;
                    let saga = model
                        .sagas
                        .get(by.wrapping_sub(model.policies.len()))
                        .ok_or(())?
                        .name;
                    let key = match &self.kinds[kind].argument {
                        Value::Obj(given) => match given.get(names.met("key")) {
                            Some(Value::Str(key)) => key.to_string(),
                            _ => return Err(()),
                        },
                        _ => return Err(()),
                    };
                    let at = self.given(saga, &key, &name);
                    let mut values: Vec<std::sync::Arc<str>> = Vec::new();
                    for way in &ways {
                        if let Some(Did::Await(_, value)) = way.first()
                            && !values.contains(value)
                        {
                            values.push(value.clone());
                        }
                    }
                    let mut firsts = Vec::with_capacity(values.len());
                    for value in &values {
                        let rest: Vec<&[Did]> = ways
                            .iter()
                            .filter(|way| matches!(way.first(), Some(Did::Await(_, given)) if given == value))
                            .map(|way| &way[1..])
                            .collect();
                        let on = self.edge(model, kind, rest)?;
                        // One that waits again at once, or gives something first, is not written out.
                        if !on.alike.is_empty() || !on.signals.is_empty() || !on.laters.is_empty() {
                            return Err(());
                        }
                        let first = match on.to {
                            Some(first) => first,
                            None => {
                                self.nodes.push(Waiting {
                                    kind,
                                    aggregate: model.program.id,
                                    command: Value::Undef,
                                    next: vec![Edge::default()],
                                    gate: None,
                                    later: false,
                                });
                                self.nodes.len() - 1
                            }
                        };
                        if self.nodes[first].gate.is_some() {
                            return Err(());
                        }
                        self.nodes[first].gate = Some(Gate {
                            reads: Vec::new(),
                            guard: Vec::new(),
                            given: vec![format!("d{at} = {}", quoted(value))],
                            rivals: Vec::new(),
                            starts: on.starts,
                        });
                        firsts.push(first);
                    }
                    for first in &firsts {
                        if let Some(gate) = self.nodes[*first].gate.as_mut() {
                            gate.rivals = firsts.iter().copied().filter(|other| other != first).collect();
                        }
                    }
                    edge.alike = firsts;
                    return Ok(edge);
                }
                Did::Send(aggregate, command, _) => {
                    let outcomes = refusals(model, aggregate, &command).len() + 1;
                    let at = self.nodes.len();
                    self.nodes.push(Waiting {
                        kind,
                        aggregate,
                        command,
                        next: Vec::new(),
                        gate: None,
                        later: false,
                    });
                    let mut next = Vec::with_capacity(outcomes);
                    for outcome in 0..outcomes as u32 {
                        let rest: Vec<&[Did]> = ways
                            .iter()
                            .filter(|way| matches!(way.first(), Some(Did::Send(_, _, ended)) if *ended == outcome))
                            .map(|way| &way[1..])
                            .collect();
                        next.push(self.edge(model, kind, rest)?);
                    }
                    self.nodes[at].next = next;
                    edge.to = Some(at);
                    return Ok(edge);
                }
            }
        }
    }

    /// Follow every handler not followed yet, and each one those lead to.
    fn read(&mut self, model: &Model) -> Result<(), ()> {
        while let Some(kind) = self.unread.pop() {
            if self.kinds.len() > 64 || self.nodes.len() > 256 {
                return Err(());
            }
            let by = self.kinds[kind].by;
            let handler = match model.policies.get(by) {
                Some(policy) => &policy.handler,
                None => &model.sagas.get(by - model.policies.len()).ok_or(())?.handler,
            };
            if matches!(handler, Value::Undef) {
                return Err(());
            }
            let argument = self.kinds[kind].argument.clone();
            if let Ok(ways) = ways_through(model, handler, &argument) {
                let root = self.edge(model, kind, ways.iter().map(|way| way.as_slice()).collect())?;
                self.kinds[kind].root = root;
                continue;
            }
            // A handler that reads views: each way through it, by what it takes of what
            // they hold. The ways that take the same go on as one.
            let read = gated(model, handler, &argument, self.kinds[kind].saga)?;
            let mut groups: Vec<(Vec<String>, Vec<Vec<Did>>)> = Vec::new();
            for (guard, sent) in read.ways {
                let did: Vec<Did> = sent
                    .into_iter()
                    .map(|one| match one {
                        Sent::Send(aggregate, command, ended) => Did::Send(aggregate, command, ended),
                        Sent::Start(saga, key, input) => Did::Start(saga, key, input),
                        Sent::Signal(saga, key, name, value) => Did::Signal(saga, key, name, value),
                        Sent::Await(name, value) => Did::Await(name, value),
                        Sent::Later(aggregate, command) => Did::Later(aggregate, command),
                    })
                    .collect();
                match groups.iter_mut().find(|(known, _)| *known == guard) {
                    Some((_, ways)) => ways.push(did),
                    None => groups.push((guard, vec![did])),
                }
            }
            let mut firsts = Vec::with_capacity(groups.len());
            for (guard, ways) in groups {
                let edge = self.edge(model, kind, ways.iter().map(|way| way.as_slice()).collect())?;
                // Where no view is read there is one way, which is the reaction as it is.
                if read.reads.is_empty() && guard.is_empty() && firsts.is_empty() {
                    self.kinds[kind].root = edge;
                    continue;
                }
                if !edge.alike.is_empty() || !edge.signals.is_empty() || !edge.laters.is_empty() {
                    return Err(());
                }
                // The read is a step of its own: what others do lands between it and what
                // the reaction sends next. A way that sends nothing is still a say it has.
                self.nodes.push(Waiting {
                    kind,
                    aggregate: model.program.id,
                    command: Value::Undef,
                    next: vec![Edge {
                        to: edge.to,
                        ..Edge::default()
                    }],
                    gate: None,
                    later: false,
                });
                let first = self.nodes.len() - 1;
                self.nodes[first].gate = Some(Gate {
                    reads: read.reads.clone(),
                    guard,
                    given: Vec::new(),
                    rivals: Vec::new(),
                    starts: edge.starts,
                });
                firsts.push(first);
            }
            for first in &firsts {
                if let Some(gate) = self.nodes[*first].gate.as_mut() {
                    gate.rivals = firsts.iter().copied().filter(|other| other != first).collect();
                }
            }
            self.kinds[kind].firsts = firsts;
        }
        Ok(())
    }

    /// What reacts to what an instance recorded: each policy that takes each event.
    fn triggered(&mut self, model: &Model, aggregate: Sym, id: &str, events: &[Value]) -> Vec<usize> {
        let names = &model.program.names;
        let mut made = Vec::new();
        for event in events {
            let Value::Obj(recorded) = event else { continue };
            for (by, policy) in model.policies.iter().enumerate() {
                if policy.from != aggregate || !recorded.class.is_some_and(|class| policy.on.contains(&class))
                {
                    continue;
                }
                let mut source = vec![
                    (names.met("aggregate"), Value::str(names.text(aggregate))),
                    (model.program.id, Value::str(id)),
                ];
                source.sort_by_key(|(name, _)| *name);
                let source = Value::Obj(std::sync::Arc::new(Obj {
                    class: None,
                    fields: source,
                }));
                let mut fields = vec![
                    (names.met("source"), source.clone()),
                    (names.met("key"), source),
                    (names.met("event"), event.clone()),
                ];
                fields.sort_by_key(|(name, _)| *name);
                made.push(self.kind(
                    by,
                    Value::Obj(std::sync::Arc::new(Obj { class: None, fields })),
                    false,
                ));
            }
        }
        made
    }
}

/// What an action adds to how many of each command wait, and the saga runs it starts.
#[derive(Default)]
struct Queued {
    added: BTreeMap<usize, Vec<String>>,
    started: Vec<usize>,
    /// What it gives sagas' runs: the run's place among those given anything, and the text.
    given: Vec<(usize, String)>,
}

impl Queued {
    fn add(&mut self, node: usize, term: &str) {
        self.added.entry(node).or_default().push(term.to_string());
    }

    /// Go on along an edge: start what it starts, and wait to send what it sends next.
    fn along(&mut self, reactions: &Reactions, edge: &Edge) -> Result<(), ()> {
        for started in &edge.starts {
            let root = &reactions.kinds[*started].root;
            // A saga that starts another as it begins is not written out.
            if !root.starts.is_empty() {
                return Err(());
            }
            // A run starts once under a key: started again, nothing more waits.
            let once = format!("(IF s{started} THEN 0 ELSE 1)");
            if !root.signals.is_empty() || !root.laters.is_empty() {
                return Err(());
            }
            if let Some(first) = root.to {
                self.add(first, &once);
            }
            for first in &root.alike {
                self.add(*first, &once);
            }
            for first in &reactions.kinds[*started].firsts {
                self.add(*first, &once);
            }
            if !self.started.contains(started) {
                self.started.push(*started);
            }
        }
        if let Some(next) = edge.to {
            self.add(next, "1");
        }
        for next in edge.alike.iter().chain(&edge.laters) {
            self.add(*next, "1");
        }
        self.given.extend(edge.signals.iter().cloned());
        Ok(())
    }

    /// A reaction begins: a policy's, to an event.
    fn begin(&mut self, reactions: &Reactions, kind: usize) -> Result<(), ()> {
        // Where it reads views, the first command of every way through it waits: the one
        // whose way the views allow lands, and the others wait no more.
        for first in &reactions.kinds[kind].firsts {
            self.add(*first, "1");
        }
        self.along(reactions, &reactions.kinds[kind].root)
    }
}

/// One way through a command, on every instance it reads.
struct Step {
    label: String,
    /// Each instance read: the name its state goes by in the terms, its aggregate, its id.
    reads: Vec<(String, Sym, String)>,
    guard: Vec<String>,
    /// What each is left holding: none where nothing was recorded on it.
    after: Vec<Option<Tree>>,
    kept: Vec<(usize, String)>,
    way: Way,
    /// What was recorded on each, where every event is known whole.
    events: Vec<Option<Vec<Value>>>,
}

impl From<Move> for Step {
    fn from(mv: Move) -> Step {
        Step {
            label: mv.label,
            reads: vec![("st".to_string(), mv.aggregate, mv.id.to_string())],
            guard: mv.guard,
            after: vec![(mv.way == Way::Taken).then_some(mv.after)],
            kept: mv.kept,
            way: mv.way,
            events: vec![mv.events],
        }
    }
}

impl From<Joint> for Step {
    fn from(one: Joint) -> Step {
        Step {
            label: one.label,
            reads: one
                .slots
                .iter()
                .enumerate()
                .map(|(slot, (aggregate, id))| (format!("sl{slot}"), *aggregate, id.to_string()))
                .collect(),
            guard: one.guard,
            after: one.after,
            kept: one.kept,
            way: Way::Taken,
            events: one.events,
        }
    }
}

/// One action of the module: a way through a command, and what it does to what waits.
struct Act {
    step: Step,
    /// The command a reaction was waiting to send, where this is one landing.
    from: Option<usize>,
    queued: Queued,
}

/// What a state's fields are, once every kind of state is put in one record.
enum Shape {
    Text,
    Number,
    Truth,
    Record(BTreeMap<String, Shape>),
}

fn shape_of(ty: &Type) -> Option<Shape> {
    Some(match ty {
        Type::String { .. } => Shape::Text,
        Type::Bool => Shape::Truth,
        Type::Num { .. } => Shape::Number,
        Type::Lit { value } => match value {
            serde_json::Value::String(_) => Shape::Text,
            serde_json::Value::Number(_) => Shape::Number,
            serde_json::Value::Bool(_) => Shape::Truth,
            _ => return None,
        },
        Type::Struct { fields, .. } => {
            let mut made = BTreeMap::new();
            for (key, ty) in fields {
                made.insert(named(key), shape_of(ty)?);
            }
            Shape::Record(made)
        }
        // Each kind of state is one record with every kind's fields: a field two kinds
        // have has to be the same in both.
        Type::Union { of } => {
            let mut made: BTreeMap<String, Shape> = BTreeMap::new();
            for kind in of {
                let Shape::Record(fields) = shape_of(kind)? else {
                    return None;
                };
                for (key, shape) in fields {
                    match made.get(&key) {
                        Some(known) if !same(known, &shape) => return None,
                        Some(_) => {}
                        None => {
                            made.insert(key, shape);
                        }
                    }
                }
            }
            Shape::Record(made)
        }
        _ => return None,
    })
}

fn same(a: &Shape, b: &Shape) -> bool {
    match (a, b) {
        (Shape::Text, Shape::Text) | (Shape::Number, Shape::Number) | (Shape::Truth, Shape::Truth) => true,
        (Shape::Record(a), Shape::Record(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, shape)| b.get(key).is_some_and(|other| same(shape, other)))
        }
        _ => false,
    }
}

/// A field's name as the module writes it.
fn named(key: &str) -> String {
    if key == "_tag" {
        "tagOf".to_string()
    } else {
        key.to_string()
    }
}

fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// What a field holds where no kind of state says: something of its shape.
fn blank(shape: &Shape) -> String {
    match shape {
        Shape::Text => "\"\"".to_string(),
        Shape::Number => "0".to_string(),
        Shape::Truth => "FALSE".to_string(),
        Shape::Record(fields) => record(
            fields
                .iter()
                .map(|(key, shape)| (key.clone(), blank(shape)))
                .collect(),
        ),
    }
}

fn record(fields: Vec<(String, String)>) -> String {
    let inner: Vec<String> = fields
        .into_iter()
        .map(|(key, value)| format!("{key} |-> {value}"))
        .collect();
    format!("[{}]", inner.join(", "))
}

/// A term the handlers' runner wrote, as the module writes it.
fn term(text: &str) -> Option<String> {
    fn parse(tokens: &[String], at: &mut usize) -> Option<String> {
        let token = tokens.get(*at)?;
        *at += 1;
        if token != "(" {
            return Some(match token.as_str() {
                "true" => "TRUE".to_string(),
                "false" => "FALSE".to_string(),
                // A number that is not whole is not one this writes out.
                other
                    if other.contains('.')
                        && other.chars().next().is_some_and(|first| first.is_ascii_digit()) =>
                {
                    return None;
                }
                other => other.to_string(),
            });
        }
        let head = tokens.get(*at)?.clone();
        *at += 1;
        let mut args = Vec::new();
        while tokens.get(*at)? != ")" {
            args.push(parse(tokens, at)?);
        }
        *at += 1;
        Some(match (head.as_str(), args.len()) {
            ("not", 1) => format!("(~{})", args[0]),
            ("-", 1) => format!("(0 - {})", args[0]),
            ("to_real", 1) => args[0].clone(),
            ("is_int", 1) => "TRUE".to_string(),
            // A choice between two values, which a proof puts together as one.
            ("ite", 3) => format!("(IF {} THEN {} ELSE {})", args[0], args[1], args[2]),
            ("=>", 2) => format!("({} => {})", args[0], args[1]),
            ("and", _) => format!("({})", args.join(" /\\ ")),
            ("or", _) => format!("({})", args.join(" \\/ ")),
            ("+" | "-" | "*", _) if args.len() >= 2 => format!("({})", args.join(&format!(" {head} "))),
            ("=", 2) => format!("({} = {})", args[0], args[1]),
            ("<", 2) => format!("({} < {})", args[0], args[1]),
            ("<=", 2) => format!("({} <= {})", args[0], args[1]),
            (">", 2) => format!("({} > {})", args[0], args[1]),
            (">=", 2) => format!("({} >= {})", args[0], args[1]),
            _ => return None,
        })
    }
    let mut tokens = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(next) = chars.next() {
        match next {
            '(' | ')' => tokens.push(next.to_string()),
            ' ' | '\n' => {}
            '"' => {
                // Text is written with a quote doubled.
                let mut inner = String::new();
                loop {
                    match chars.next()? {
                        '"' if chars.peek() == Some(&'"') => {
                            chars.next();
                            inner.push_str("\"\"");
                        }
                        '"' => break,
                        other => inner.push(other),
                    }
                }
                tokens.push(quoted(&crate::prove::untext(&inner)));
            }
            other => {
                let mut atom = other.to_string();
                while let Some(more) = chars
                    .peek()
                    .filter(|more| !matches!(more, '(' | ')' | ' ' | '\n'))
                {
                    atom.push(*more);
                    chars.next();
                }
                tokens.push(atom);
            }
        }
    }
    let mut at = 0;
    let made = parse(&tokens, &mut at)?;
    (at == tokens.len()).then_some(made)
}

/// A state a handler left, as a record with every field of every kind.
fn written(tree: &Tree, shape: &Shape) -> Option<String> {
    Some(match (tree, shape) {
        (Tree::Term(text), _) => term(text)?,
        (Tree::Lit(Value::Str(text)), Shape::Text) => quoted(text),
        (Tree::Lit(Value::Bool(value)), Shape::Truth) => if *value { "TRUE" } else { "FALSE" }.to_string(),
        (Tree::Lit(Value::Num(value)), Shape::Number) if value.fract() == 0.0 => {
            if *value < 0.0 {
                format!("(0 - {})", -*value as i64)
            } else {
                format!("{}", *value as i64)
            }
        }
        (Tree::Rec(given), Shape::Record(fields)) => {
            let mut made = Vec::with_capacity(fields.len());
            for (key, shape) in fields {
                let value = match given.iter().find(|(name, _)| named(name) == *key) {
                    Some((_, tree)) => written(tree, shape)?,
                    None => blank(shape),
                };
                made.push((key.clone(), value));
            }
            record(made)
        }
        _ => return None,
    })
}

/// One aggregate as the module holds it: a variable from each id to a record.
struct Held<'m> {
    aggregate: &'m Aggregate,
    name: String,
    shape: BTreeMap<String, Shape>,
    ids: Vec<String>,
}

/// One view as the module holds it: a variable from each key to a record, and what each
/// action sets each key it folds into.
struct Seen {
    name: Sym,
    var: String,
    shape: BTreeMap<String, Shape>,
    keys: Vec<String>,
    /// For each action, each key it folds into with what the key becomes.
    sets: Vec<Vec<(String, String)>>,
}

/// What the checker said of one run.
struct Checked {
    violated: Option<String>,
    trace: Vec<String>,
    states: usize,
    error: Option<String>,
}

fn run(checker: &str, dir: &std::path::Path, module: &str, rules: &[String]) -> Checked {
    let failed = |what: String| Checked {
        violated: None,
        trace: Vec::new(),
        states: 0,
        error: Some(what),
    };
    let mut cfg = String::from("INIT Init\nNEXT Next\nCHECK_DEADLOCK FALSE\nINVARIANT TypeOK\n");
    for rule in rules {
        cfg.push_str(&format!("INVARIANT {rule}\n"));
    }
    if std::fs::write(dir.join("Model.tla"), module).is_err()
        || std::fs::write(dir.join("Model.cfg"), cfg).is_err()
    {
        return failed("the module could not be written".to_string());
    }
    // Each checker is started its own way, and is known by its program's name. `everystate`
    // takes TLC's options; anything else is taken to be `warpspec`.
    let everystate = std::path::Path::new(checker)
        .file_stem()
        .is_some_and(|name| name.to_string_lossy().starts_with("everystate"));
    let args: &[&str] = if everystate {
        &["-json", "-deadlock", "-workers", "auto", "Model.tla"]
    } else {
        &["check", "Model.tla", "--cpu", "--json"]
    };
    let output = match Process::new(checker).args(args).current_dir(dir).output() {
        Ok(output) => output,
        Err(error) => return failed(format!("{checker} could not be started: {error}")),
    };
    let text = String::from_utf8_lossy(&output.stdout);
    let Some(said) = text
        .lines()
        .rev()
        .find_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
    else {
        return failed(format!(
            "{checker} gave no report: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    };
    let trace = said["trace"]
        .as_array()
        .map(|steps| {
            steps
                .iter()
                .filter_map(|step| step["action"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let states = said["stats"]["distinct"]
        .as_u64()
        .or(said["stats"]["distinct_states"].as_u64())
        .or(said["distinct"].as_u64())
        .unwrap_or(0) as usize;
    // `warpspec` says `result`, and names what was broken under `violation`. `everystate`
    // says `status`, and names it beside.
    match said["result"].as_str().or(said["status"].as_str()) {
        Some("violation") => Checked {
            violated: said["violation"]["property"].as_str().map(str::to_string),
            trace,
            states,
            error: None,
        },
        Some("invariant") => Checked {
            violated: said["name"].as_str().map(str::to_string),
            trace,
            states,
            error: None,
        },
        Some("ok" | "success" | "pass" | "no_error") => Checked {
            violated: None,
            trace,
            states,
            error: None,
        },
        other => failed(format!(
            "{checker} said {}: {}",
            other.unwrap_or("nothing this reads"),
            if said["error"].is_null() {
                &said["message"]
            } else {
                &said["error"]
            }
            .as_str()
            .or(said["error"]["message"].as_str())
            .unwrap_or("")
        )),
    }
}

impl Engine for Tla {
    fn name(&self) -> &'static str {
        "tla"
    }

    fn check(&self, model: &Model) -> Report {
        let began = Instant::now();
        let names = &model.program.names;
        let mut unread = model.unbuilt.clone();
        // How every rule stands where nothing is checked of it.
        let declared: Vec<&crate::model::Check> = model
            .checks
            .iter()
            .filter(|check| check.lifted.is_none() && !check.helper)
            .collect();
        let mut rules: Vec<RuleReport> = Vec::new();
        let skipped = |name: &str, kind: &'static str| RuleReport {
            name: name.to_string(),
            kind,
            standing: "skipped",
            trace: Vec::new(),
            unproved: None,
            why: None,
            fault: None,
            inferred: Vec::new(),
            given: None,
        };
        for (name, _) in &model.rules {
            rules.push(skipped(name, "invariant"));
        }
        for (name, _) in &model.eventually {
            rules.push(skipped(name, "eventually"));
        }
        for (name, _) in &model.sometimes {
            rules.push(skipped(name, "sometimes"));
        }
        for relation in &model.relations {
            rules.push(skipped(&relation.name, "relation"));
        }
        let first = rules.len();
        for check in &declared {
            rules.push(skipped(
                &check.name,
                if check.transition {
                    "transition"
                } else {
                    "aggregate"
                },
            ));
        }
        let report = |rules: Vec<RuleReport>, unread: Vec<String>, states: usize, complete: bool| Report {
            engine: "tla".to_string(),
            depth: model.depth,
            millis: began.elapsed().as_millis() as u64,
            states,
            settled: states,
            transitions: 0,
            complete,
            rules,
            unread,
            left: model.left.clone(),
            not_run: Vec::new(),
            assumed: Vec::new(),
            refuted: Vec::new(),
            alone: Default::default(),
            watched: Vec::new(),
            questions: None,
            tried: serde_json::Value::Null,
            samples: Vec::new(),
            reach: None,
            reached: Vec::new(),
        };
        // A view or a projection is built from what the aggregates record and changes none of
        // them, so the aggregates are written out without it: a rule that reads one is left
        // out. What reacts to a view's events, or reads a view, is not written out.
        if let Some(policy) = model
            .policies
            .iter()
            .find(|policy| !model.aggregates.iter().any(|one| one.name == policy.from))
        {
            unread.push(format!(
                "{} reacts to what a view emits, which the tla engine does not write out",
                names.text(policy.name)
            ));
            return report(rules, unread, 0, false);
        }
        if let Some(policy) = model.policies.iter().find(|policy| policy.keyed) {
            unread.push(format!(
                "{} says what its keys are, which the tla engine does not write out",
                names.text(policy.name)
            ));
            return report(rules, unread, 0, false);
        }
        if model.times.len() > 1 {
            unread.push("the tla engine handles every command at one time: time does not pass".to_string());
        }

        // Each aggregate, with every id a command can name.
        let mut held: Vec<Held> = Vec::new();
        for aggregate in &model.aggregates {
            let shape = aggregate.state.as_ref().and_then(shape_of);
            let Some(Shape::Record(shape)) = shape else {
                unread.push(format!(
                    "{} holds a state the tla engine does not write out",
                    names.text(aggregate.name)
                ));
                return report(rules, unread, 0, false);
            };
            held.push(Held {
                aggregate,
                name: format!("v_{}", names.text(aggregate.name)),
                shape,
                ids: Vec::new(),
            });
        }
        // Each way through each command a caller can send, as each caller.
        let mut changes: Vec<usize> = (0..model.checks.len())
            .filter(|at| {
                model.checks[*at].transition
                    && !model.checks[*at].helper
                    && model.checks[*at].lifted.is_none()
            })
            .collect();
        let mut reactions = Reactions::default();
        let mut acts: Vec<Act> = Vec::new();
        // The ways through one command on its instance, with the rules of a change it keeps.
        let landings = |command: &Value,
                        of: Sym,
                        contexts: &[(Sym, Value)],
                        label: &str,
                        changes: &mut Vec<usize>,
                        held: &mut Vec<Held>|
         -> Result<Vec<Step>, ()> {
            let place = held.iter().position(|one| one.aggregate.name == of).ok_or(())?;
            let aggregate = held[place].aggregate;
            let mine: Vec<usize> = changes
                .iter()
                .copied()
                .filter(|at| model.checks[*at].of == of)
                .collect();
            // What the aggregate says of each change is written out with the action. Where
            // one is not something this writes out, the actions are written without them.
            let tried = match moves(model, aggregate, command, contexts, label, &mine) {
                Err(()) if !mine.is_empty() => {
                    changes.retain(|at| model.checks[*at].of != of);
                    moves(model, aggregate, command, contexts, label, &[])
                }
                tried => tried,
            };
            if let Ok(Value::Str(id)) =
                model
                    .program
                    .call(&aggregate.key_of, vec![command.clone()], 0, &mut None)
                && !held[place].ids.iter().any(|known| **known == *id)
            {
                held[place].ids.push(id.to_string());
            }
            tried.map(|made| made.into_iter().map(Step::from).collect())
        };
        // Each way through each decision: one action over every instance it reads.
        for (to, command, label) in commands(model) {
            let To::Decision(at) = to else { continue };
            let decision = &model.decisions[at];
            for (contexts, who) in callers(model) {
                let label = format!("{label}{who}");
                let mine: Vec<usize> = changes
                    .iter()
                    .copied()
                    .filter(|at| {
                        let of = model.checks[*at].of;
                        of == decision.name || decision.reads.iter().any(|(_, read)| *read == of)
                    })
                    .collect();
                let tried = match joint(model, decision, &command, &contexts, &label, &mine) {
                    Err(()) if !mine.is_empty() => {
                        changes.retain(|at| !mine.contains(at));
                        joint(model, decision, &command, &contexts, &label, &[])
                    }
                    tried => tried,
                };
                let Ok(made) = tried else {
                    unread.push(format!("{label} is not something the tla engine writes out"));
                    return report(rules, unread, 0, false);
                };
                for one in made {
                    for (aggregate, id) in &one.slots {
                        if let Some(known) = held.iter_mut().find(|known| known.aggregate.name == *aggregate)
                            && !known.ids.iter().any(|other| **other == **id)
                        {
                            known.ids.push(id.to_string());
                        }
                    }
                    acts.push(Act {
                        step: one.into(),
                        from: None,
                        queued: Queued::default(),
                    });
                }
            }
        }
        for (to, command, label) in commands(model) {
            let To::Aggregate(of) = to else { continue };
            for (contexts, who) in callers(model) {
                let label = format!("{label}{who}");
                let Ok(made) = landings(&command, of, &contexts, &label, &mut changes, &mut held) else {
                    unread.push(format!("{label} is not something the tla engine writes out"));
                    return report(rules, unread, 0, false);
                };
                // A caller's command refused, or one that records nothing, changes nothing.
                acts.extend(
                    made.into_iter()
                        .filter(|one| one.way == Way::Taken)
                        .map(|step| Act {
                            step,
                            from: None,
                            queued: Queued::default(),
                        }),
                );
            }
        }
        // What reacts to what each action records, and each command a reaction waits to
        // send, taken or refused by the state it lands on: until nothing new is found.
        let mut followed = 0;
        let mut landed = 0;
        loop {
            for act in &mut acts[followed..] {
                if act.step.way != Way::Taken {
                    continue;
                }
                for (place, events) in act.step.events.iter().enumerate() {
                    let (_, aggregate, id) = &act.step.reads[place];
                    let Some(events) = events else {
                        // Where nothing reacts to the aggregate, what it recorded is not needed.
                        if !model.policies.iter().any(|policy| policy.from == *aggregate) {
                            continue;
                        }
                        unread.push(format!(
                            "{} records something only the state says, which the tla engine does not write out for what reacts",
                            act.step.label
                        ));
                        return report(rules, unread, 0, false);
                    };
                    for kind in reactions.triggered(model, *aggregate, id, events) {
                        act.queued.started.push(usize::MAX - kind);
                    }
                }
            }
            followed = acts.len();
            if reactions.read(model).is_err() {
                unread.push("something that reacts is not something the tla engine writes out".to_string());
                return report(rules, unread, 0, false);
            }
            if landed == reactions.nodes.len() {
                break;
            }
            for node in landed..reactions.nodes.len() {
                let (aggregate, command, kind) = {
                    let waiting = &reactions.nodes[node];
                    (waiting.aggregate, waiting.command.clone(), waiting.kind)
                };
                let by = reactions.kinds[kind].by;
                let label = match reactions.nodes[node].later {
                    true => format!(
                        "  ⏱ {}",
                        model
                            .program
                            .tag_of(&command)
                            .as_deref()
                            .unwrap_or("a scheduled command")
                    ),
                    false => {
                        let name = names.text(match model.policies.get(by) {
                            Some(policy) => policy.name,
                            None => model.sagas[by - model.policies.len()].name,
                        });
                        match reactions.nodes[node]
                            .gate
                            .as_ref()
                            .and_then(|gate| gate.reads.last())
                        {
                            Some((view, _)) => format!("  ↳ {name} reads {}", names.text(*view)),
                            None => format!("  ↳ {name}"),
                        }
                    }
                };
                if matches!(command, Value::Undef) {
                    acts.push(Act {
                        step: Step {
                            label,
                            reads: Vec::new(),
                            guard: Vec::new(),
                            after: Vec::new(),
                            kept: Vec::new(),
                            way: Way::Nothing,
                            events: Vec::new(),
                        },
                        from: Some(node),
                        queued: Queued::default(),
                    });
                    continue;
                }
                let Ok(made) = landings(&command, aggregate, &[], &label, &mut changes, &mut held) else {
                    unread.push(format!(
                        "{} sends something the tla engine does not write out",
                        label.trim()
                    ));
                    return report(rules, unread, 0, false);
                };
                acts.extend(made.into_iter().map(|step| Act {
                    step,
                    from: Some(node),
                    queued: Queued::default(),
                }));
            }
            landed = reactions.nodes.len();
        }
        // What each action does to what waits: a landing takes its command off, and goes on
        // along the way it ended; whatever was recorded begins what reacts to it.
        for act in &mut acts {
            let begun: Vec<usize> = act
                .queued
                .started
                .drain(..)
                .map(|kind| usize::MAX - kind)
                .collect();
            let mut queued = Queued::default();
            let mut wrote = true;
            if let Some(node) = act.from {
                queued.add(node, "(0 - 1)");
                let waiting = &reactions.nodes[node];
                let ended = match act.step.way {
                    Way::Taken | Way::Nothing => Some(0),
                    Way::Refused(Some(class)) => refusals(model, waiting.aggregate, &waiting.command)
                        .iter()
                        .position(|one| *one == class)
                        .map(|at| at + 1),
                    Way::Refused(None) => None,
                };
                match ended.and_then(|ended| waiting.next.get(ended)) {
                    Some(edge) => wrote &= queued.along(&reactions, edge).is_ok(),
                    None => wrote = false,
                }
                // The first command of a way that turns on what views hold: the other ways
                // wait no more, and what the reaction starts before it is started now.
                if let Some(gate) = &waiting.gate {
                    for rival in &gate.rivals {
                        queued.add(*rival, "(0 - 1)");
                    }
                    let before = Edge {
                        starts: gate.starts.clone(),
                        ..Edge::default()
                    };
                    wrote &= queued.along(&reactions, &before).is_ok();
                }
            }
            for kind in begun {
                wrote &= queued.begin(&reactions, kind).is_ok();
            }
            if !wrote {
                unread.push(format!(
                    "{} ends in a way the tla engine does not write out",
                    act.step.label.trim()
                ));
                return report(rules, unread, 0, false);
            }
            act.queued = queued;
        }
        let waits: Vec<String> = (0..reactions.nodes.len())
            .map(|node| format!("q{node}"))
            .collect();
        let runs: Vec<usize> = (0..reactions.kinds.len())
            .filter(|kind| reactions.kinds[*kind].saga)
            .collect();

        // Each view written out, with what each action makes of each of its keys: what it
        // records is folded into the views that read it, and what those emit into the views
        // that read them. A view that is not followed is not written out, and a rule that
        // reads it is left out.
        let mut seen: Vec<Seen> = Vec::new();
        let mut places: Vec<usize> = Vec::new();
        for (place, view) in model.views.iter().enumerate() {
            let Some(Shape::Record(shape)) = view.state.as_ref().and_then(shape_of) else {
                continue;
            };
            if !writable(model, view) {
                continue;
            }
            places.push(place);
            seen.push(Seen {
                name: view.name,
                var: format!("w_{}", names.text(view.name)),
                shape,
                keys: Vec::new(),
                sets: Vec::with_capacity(acts.len()),
            });
        }
        let mut wrote = !seen.is_empty();
        for act in &acts {
            if !wrote {
                break;
            }
            for one in &mut seen {
                one.sets.push(Vec::new());
            }
            if act.step.way != Way::Taken {
                continue;
            }
            let mut recorded = Vec::new();
            for ((_, aggregate, id), events) in act.step.reads.iter().zip(&act.step.events) {
                match events {
                    Some(events) => {
                        recorded.push((*aggregate, std::sync::Arc::from(id.as_str()), events.clone()))
                    }
                    None => wrote = false,
                }
            }
            let Ok((reached, ways)) = folded(model, &recorded) else {
                wrote = false;
                break;
            };
            // The name each key's state goes by, as the variable that holds it.
            let mut homes: Vec<Option<(usize, String)>> = Vec::with_capacity(reached.len());
            for (place, key) in &reached {
                homes.push(
                    places
                        .iter()
                        .position(|known| known == place)
                        .map(|at| (at, quoted(key))),
                );
            }
            if homes.iter().any(|home| home.is_none()) {
                wrote = false;
                break;
            }
            let within = |text: &str| {
                let mut text = text.to_string();
                for (row, home) in homes.iter().enumerate().rev() {
                    let Some((at, key)) = home else { continue };
                    let var = &seen[*at].var;
                    text = text
                        .replace(&format!("vw{row}.live"), &format!("{var}[{key}].live"))
                        .replace(&format!("vw{row}."), &format!("{var}[{key}].at."));
                }
                text
            };
            let mut sets: Vec<(usize, String, String)> = Vec::new();
            for (row, home) in homes.iter().enumerate() {
                let Some((at, key)) = home else { continue };
                let shape = Shape::Record(clone(&seen[*at].shape));
                let var = seen[*at].var.clone();
                // Each way in turn: the last is what is left where no other is taken.
                let mut becomes: Option<String> = None;
                for way in ways.iter().rev() {
                    let guard: Option<Vec<String>> = way.guard.iter().map(|part| term(part)).collect();
                    let after = match way.rows.iter().find(|(known, _)| *known == row) {
                        Some((_, Some(tree))) => {
                            written(tree, &shape).map(|at| format!("[live |-> TRUE, at |-> {}]", within(&at)))
                        }
                        Some((_, None)) => Some(format!("[live |-> FALSE, at |-> {}]", blank(&shape))),
                        // A way that does not reach the key leaves it as it is.
                        None => Some(format!("{var}[{key}]")),
                    };
                    let (Some(guard), Some(after)) = (guard, after) else {
                        wrote = false;
                        break;
                    };
                    becomes = Some(match becomes {
                        Some(otherwise) if !guard.is_empty() => format!(
                            "(IF {} THEN {after} ELSE {otherwise})",
                            guard
                                .iter()
                                .map(|part| within(part))
                                .collect::<Vec<_>>()
                                .join(" /\\ ")
                        ),
                        _ => after,
                    });
                }
                if let Some(becomes) = becomes {
                    sets.push((*at, key.clone(), becomes));
                }
            }
            for (at, key, becomes) in sets {
                let (_, bare) = &reached[homes
                    .iter()
                    .position(|home| {
                        home.as_ref()
                            .is_some_and(|(known, quoted)| *known == at && *quoted == key)
                    })
                    .unwrap_or(0)];
                if !seen[at].keys.contains(&bare.to_string()) {
                    seen[at].keys.push(bare.to_string());
                }
                if let Some(set) = seen[at].sets.last_mut() {
                    set.push((key, becomes));
                }
            }
        }
        if std::env::var_os("SYMBOLIC_PROOFS").is_some() {
            eprintln!(
                "; tla views written: {} of {}, folded: {wrote}",
                seen.len(),
                model.views.len()
            );
        }
        if !wrote {
            seen.clear();
        }

        // What a reaction reads of a view is read of the view as it is written out.
        for waiting in &reactions.nodes {
            let Some(gate) = &waiting.gate else { continue };
            for (view, key) in &gate.reads {
                match seen.iter_mut().find(|one| one.name == *view) {
                    Some(one) => {
                        if !one.keys.contains(&key.to_string()) {
                            one.keys.push(key.to_string());
                        }
                    }
                    None => {
                        unread.push(format!(
                            "something reacts by reading {}, which the tla engine does not write out",
                            names.text(*view)
                        ));
                        return report(rules, unread, 0, false);
                    }
                }
            }
        }

        // A rule of the model that reads states and what views hold: said of each choice of
        // which instances and keys are there. What it counts or adds up of what an instance
        // recorded, or of what a projection was given, is a variable of its own, which
        // each action adds what it recorded to. One that reads anything else, or a model
        // with more to choose among than is written, is left out.
        let mut things: Vec<(Sym, String, String)> = Vec::new();
        for one in &held {
            for id in &one.ids {
                things.push((one.aggregate.name, one.name.clone(), id.clone()));
            }
        }
        for one in &seen {
            for key in &one.keys {
                things.push((one.name, one.var.clone(), key.clone()));
            }
        }
        let lists: Vec<Sym> = held
            .iter()
            .map(|one| one.aggregate.name)
            .chain(seen.iter().map(|one| one.name))
            .collect();
        // Each thing counted or added up: its variable, what it is, what it starts as, and
        // how what an action recorded is put with it.
        let mut ghosts: Vec<(String, String, &'static str, &'static str)> = Vec::new();
        let mut ghost_sets: Vec<Vec<(usize, String)>> = vec![Vec::new(); acts.len()];
        let mut bodies: Vec<(usize, String)> = Vec::new();
        let within_things = |text: &str| {
            let mut text = text.to_string();
            // The later names first: `it1` is the start of `it10`.
            for (slot, (_, var, id)) in things.iter().enumerate().rev() {
                text = text.replace(&format!("it{slot}."), &format!("{var}[{}].at.", quoted(id)));
            }
            text
        };
        let ruled: Vec<(usize, &Value)> = model
            .rules
            .iter()
            .chain(&model.eventually)
            .map(|(_, rule)| rule)
            .enumerate()
            .collect();
        for (at, rule) in ruled {
            // Only what the rule reads is chosen among: an instance of an aggregate it does
            // not name is there or not, and the rule says the same.
            let read = lists_read(rule).filter(|read| {
                !read
                    .iter()
                    .any(|name| model.projections.iter().any(|one| one.name == *name))
            });
            let ranged: Vec<usize> = (0..things.len())
                .filter(|slot| read.as_ref().is_none_or(|read| read.contains(&things[*slot].0)))
                .collect();
            if ranged.len() > 10 {
                continue;
            }
            let before = ghosts.len();
            let mut parts: Vec<String> = Vec::new();
            let mut wrote = true;
            'chosen: for chosen in 0..1u32 << ranged.len() {
                let mut there = Vec::new();
                let mut when: Vec<String> = Vec::with_capacity(ranged.len());
                for (bit, slot) in ranged.iter().copied().enumerate() {
                    let (name, var, id) = &things[slot];
                    let live = format!("{var}[{}].live", quoted(id));
                    if chosen >> bit & 1 == 1 {
                        there.push((*name, std::sync::Arc::from(id.as_str()), format!("it{slot}")));
                        when.push(live);
                    } else {
                        when.push(format!("(~{live})"));
                    }
                }
                let Ok(found) = said(model, rule, &lists, &there, None) else {
                    wrote = false;
                    break;
                };
                for way in found.iter().filter(|way| way.holds != "true") {
                    // Each name it took, as the variable that holds it: the longest first.
                    let mut renames: Vec<(String, String)> = Vec::new();
                    for (name, key) in &way.taken {
                        let place = match ghosts.iter().skip(before).position(|(_, known, ..)| known == key) {
                            Some(place) => before + place,
                            None => {
                                let last = key.rsplit('|').next().unwrap_or("");
                                let (starts, with) = if key.starts_with("count ") || key.starts_with("sum ") {
                                    ("0", "+")
                                } else if key.starts_with("holds ") && last.starts_with("every:") {
                                    ("TRUE", "/\\")
                                } else if key.starts_with("holds ") && last.starts_with("some:") {
                                    ("FALSE", "\\/")
                                } else {
                                    wrote = false;
                                    break 'chosen;
                                };
                                ghosts.push((
                                    format!("g{at}_{}", ghosts.len() - before),
                                    key.clone(),
                                    starts,
                                    with,
                                ));
                                ghosts.len() - 1
                            }
                        };
                        renames.push((name.clone(), ghosts[place].0.clone()));
                    }
                    renames.sort_by_key(|(name, _)| std::cmp::Reverse(name.len()));
                    let named = |text: &str| {
                        let mut text = within_things(text);
                        for (name, var) in &renames {
                            text = text.replace(name, var);
                        }
                        text
                    };
                    let guard: Option<Vec<String>> = way.guard.iter().map(|part| term(part)).collect();
                    match (guard, term(&way.holds)) {
                        (Some(guard), Some(holds)) => {
                            let mut all = when.clone();
                            all.extend(guard.iter().map(|part| named(part)));
                            parts.push(format!("(({}) => {})", all.join(" /\\ "), named(&holds)));
                        }
                        _ => {
                            wrote = false;
                            break 'chosen;
                        }
                    }
                }
            }
            // What each action that records on an instance adds to each thing counted of it.
            if wrote && ghosts.len() > before {
                let everything: Vec<(Sym, std::sync::Arc<str>, String)> = ranged
                    .iter()
                    .map(|slot| {
                        let (name, _, id) = &things[*slot];
                        (*name, std::sync::Arc::from(id.as_str()), format!("it{slot}"))
                    })
                    .collect();
                'acts: for (number, act) in acts.iter().enumerate() {
                    if act.step.way != Way::Taken {
                        continue;
                    }
                    for ((_, aggregate, id), events) in act.step.reads.iter().zip(&act.step.events) {
                        let Some(slot) = things
                            .iter()
                            .position(|(name, _, known)| name == aggregate && known == id)
                        else {
                            continue;
                        };
                        // The things counted of this instance, and of the projections it feeds.
                        let of_events = format!("it{slot} events");
                        let fed: Vec<String> = model
                            .projections
                            .iter()
                            .filter(|one| {
                                one.from.contains(aggregate)
                                    || model.views.iter().any(|view| {
                                        one.from.contains(&view.name) && view.from.contains(aggregate)
                                    })
                            })
                            .map(|one| format!("{} rows", names.text(one.name)))
                            .collect();
                        let mine: Vec<usize> = (before..ghosts.len())
                            .filter(|place| {
                                let part = ghosts[*place].1.split_once(' ').map_or("", |(_, part)| part);
                                part.starts_with(&of_events) || fed.iter().any(|rows| part.starts_with(rows))
                            })
                            .collect();
                        if mine.is_empty() {
                            continue;
                        }
                        let Some(events) = events else {
                            wrote = false;
                            break 'acts;
                        };
                        if events.is_empty() {
                            continue;
                        }
                        let Some(acting) = ranged.iter().position(|known| *known == slot) else {
                            wrote = false;
                            break 'acts;
                        };
                        let Ok(found) = said(model, rule, &lists, &everything, Some((acting, events))) else {
                            wrote = false;
                            break 'acts;
                        };
                        for place in mine {
                            let key = &ghosts[place].1;
                            let mut added: Option<String> = None;
                            for way in &found {
                                for (known, value) in way.known.iter().filter(|(known, _)| known == key) {
                                    let _ = known;
                                    match &added {
                                        None => added = Some(value.clone()),
                                        Some(same) if same == value => {}
                                        Some(_) => {
                                            wrote = false;
                                            break 'acts;
                                        }
                                    }
                                }
                            }
                            let Some(added) = added.and_then(|added| term(&added)) else {
                                wrote = false;
                                break 'acts;
                            };
                            if ghost_sets[number].iter().any(|(known, _)| *known == place) {
                                wrote = false;
                                break 'acts;
                            }
                            ghost_sets[number].push((
                                place,
                                format!(
                                    "({} {} {})",
                                    ghosts[place].0,
                                    ghosts[place].3,
                                    within_things(&added)
                                ),
                            ));
                        }
                    }
                }
            }
            if !wrote {
                ghosts.truncate(before);
                for set in &mut ghost_sets {
                    set.retain(|(place, _)| *place < before);
                }
                continue;
            }
            bodies.push((
                at,
                if parts.is_empty() {
                    "TRUE".to_string()
                } else {
                    parts.join(" /\\ ")
                },
            ));
        }

        let mut module = String::from("---- MODULE Model ----\nEXTENDS Integers\n");
        let variables: Vec<String> = held
            .iter()
            .map(|one| one.name.clone())
            .chain(seen.iter().map(|one| one.var.clone()))
            .chain(ghosts.iter().map(|(var, ..)| var.clone()))
            .chain(["sent".to_string()])
            .chain(changes.iter().map(|at| format!("t{at}")))
            .chain(waits.iter().cloned())
            .chain(runs.iter().map(|kind| format!("s{kind}")))
            .chain((0..reactions.given.len()).map(|at| format!("d{at}")))
            .collect();
        module.push_str(&format!("VARIABLES {}\n", variables.join(", ")));
        let mut init = vec!["sent = 0".to_string()];
        // A rule of a change holds until an action breaks it: each has a flag that stays so.
        init.extend(changes.iter().map(|at| format!("t{at} = TRUE")));
        init.extend(waits.iter().map(|wait| format!("{wait} = 0")));
        init.extend(runs.iter().map(|kind| format!("s{kind} = FALSE")));
        init.extend((0..reactions.given.len()).map(|at| format!("d{at} = \"\"")));
        for one in &held {
            let ids: Vec<String> = one.ids.iter().map(|id| quoted(id)).collect();
            module.push_str(&format!("Ids_{} == {{{}}}\n", one.name, ids.join(", ")));
            let tree = match &one.aggregate.initial {
                Value::Obj(obj) => Tree::Rec(
                    obj.fields
                        .iter()
                        .map(|(key, value)| (names.text(*key).to_string(), lit(value, names)))
                        .collect(),
                ),
                _ => Tree::Rec(Vec::new()),
            };
            let mut shape = Shape::Record(clone(&one.shape));
            let Some(start) = written(&tree, &shape) else {
                unread.push(format!(
                    "{} starts in a state the tla engine does not write out",
                    one.name
                ));
                return report(rules, unread, 0, false);
            };
            if let Shape::Record(fields) = &mut shape {
                fields.clear();
            }
            init.push(format!(
                "{} = [i \\in Ids_{} |-> [live |-> FALSE, at |-> {start}]]",
                one.name, one.name
            ));
        }
        init.extend(
            ghosts
                .iter()
                .map(|(var, _, starts, _)| format!("{var} = {starts}")),
        );
        for one in &seen {
            let keys: Vec<String> = one.keys.iter().map(|key| quoted(key)).collect();
            module.push_str(&format!("Keys_{} == {{{}}}\n", one.var, keys.join(", ")));
            init.push(format!(
                "{} = [k \\in Keys_{} |-> [live |-> FALSE, at |-> {}]]",
                one.var,
                one.var,
                blank(&Shape::Record(clone(&one.shape)))
            ));
        }
        module.push_str(&format!("Init == {}\n", init.join(" /\\ ")));
        let mut labels: Vec<String> = Vec::new();
        // The most of one command that can wait: more than a sequence comes to.
        let most_waiting = 8 * (i64::from(model.depth.min(64)) + 1);
        for (number, act) in acts.iter().enumerate() {
            let action = &act.step;
            // Each instance read: the name its state goes by, where it is held, and its id.
            let mut reads: Vec<(&str, &Held, String)> = Vec::with_capacity(action.reads.len());
            for (st, aggregate, id) in &action.reads {
                if let Some(one) = held.iter().find(|one| one.aggregate.name == *aggregate) {
                    reads.push((st.as_str(), one, quoted(id)));
                }
            }
            if reads.len() != action.reads.len() {
                continue;
            }
            // `st` is a state, and `st.live` whether the instance has recorded anything.
            let within = |text: &str| {
                let mut text = text.to_string();
                for (st, one, id) in &reads {
                    text = text
                        .replace(&format!("{st}.live"), &format!("{}[{id}].live", one.name))
                        .replace(&format!("{st}."), &format!("{}[{id}].at.", one.name));
                }
                text
            };
            let guard: Option<Vec<String>> = action.guard.iter().map(|part| term(part)).collect();
            // What each aggregate holds after: each instance recorded on, one inside the next.
            let mut left: Vec<(&str, String)> = Vec::new();
            let mut wrote = guard.is_some();
            for (place, after) in action.after.iter().enumerate() {
                let Some(after) = after else { continue };
                let (_, one, id) = &reads[place];
                let Some(after) = written(after, &Shape::Record(clone(&one.shape))) else {
                    wrote = false;
                    break;
                };
                let was = match left.iter().position(|(name, _)| *name == one.name) {
                    Some(at) => left.remove(at).1,
                    None => one.name.clone(),
                };
                left.push((
                    one.name.as_str(),
                    format!(
                        "[{was} EXCEPT ![{id}] = [live |-> TRUE, at |-> {}]]",
                        within(&after)
                    ),
                ));
            }
            let (true, Some(guard)) = (wrote, guard) else {
                unread.push(format!(
                    "{} leaves a state the tla engine does not write out",
                    action.label
                ));
                return report(rules, unread, 0, false);
            };
            let mut unchanged: Vec<String> = held
                .iter()
                .filter(|other| !left.iter().any(|(name, _)| *name == other.name))
                .map(|other| other.name.clone())
                .collect();
            let mut parts = match act.from {
                // A caller's command is one of the sequence's. What a reaction sends is not.
                None => vec![format!("sent < {}", model.depth), "sent' = sent + 1".to_string()],
                Some(node) => {
                    unchanged.push("sent".to_string());
                    let mut waits = vec![format!("q{node} > 0")];
                    // The way it is on is the one the views it reads allow, and the one a
                    // saga that waited was given.
                    if let Some(gate) = &reactions.nodes[node].gate {
                        waits.extend(gate.given.iter().cloned());
                        for part in &gate.guard {
                            let Some(mut part) = term(part) else {
                                unread.push(format!(
                                    "{} reads a view in a way the tla engine does not write out",
                                    action.label.trim()
                                ));
                                return report(rules, unread, 0, false);
                            };
                            for (place, (view, key)) in gate.reads.iter().enumerate().rev() {
                                let Some(one) = seen.iter().find(|one| one.name == *view) else {
                                    continue;
                                };
                                let key = quoted(key);
                                part = part
                                    .replace(&format!("rd{place}.live"), &format!("{}[{key}].live", one.var))
                                    .replace(&format!("rd{place}."), &format!("{}[{key}].at.", one.var));
                            }
                            waits.push(part);
                        }
                    }
                    waits
                }
            };
            parts.extend(guard.iter().map(|part| within(part)));
            for (name, after) in &left {
                parts.push(format!("{name}' = {after}"));
            }
            for at in &changes {
                let said: Vec<Option<String>> = action
                    .kept
                    .iter()
                    .filter(|(rule, _)| rule == at)
                    .map(|(_, held)| term(held))
                    .collect();
                if said.is_empty() {
                    unchanged.push(format!("t{at}"));
                    continue;
                }
                let Some(said) = said.into_iter().collect::<Option<Vec<String>>>() else {
                    unread.push(format!(
                        "{} breaks or keeps a rule in a way the tla engine does not write out",
                        action.label
                    ));
                    return report(rules, unread, 0, false);
                };
                let said: Vec<String> = said.iter().map(|held| within(held)).collect();
                parts.push(format!("t{at}' = (t{at} /\\ {})", said.join(" /\\ ")));
            }
            for node in 0..reactions.nodes.len() {
                match act.queued.added.get(&node) {
                    Some(terms) => {
                        let sum = format!("q{node} + {}", terms.join(" + "));
                        parts.push(format!("{sum} <= {most_waiting}"));
                        parts.push(format!("q{node}' = {sum}"));
                    }
                    None => unchanged.push(format!("q{node}")),
                }
            }
            for kind in &runs {
                if act.queued.started.contains(kind) {
                    parts.push(format!("s{kind}' = TRUE"));
                } else {
                    unchanged.push(format!("s{kind}"));
                }
            }
            // What a run is given first is what it has: given again, nothing changes.
            for at in 0..reactions.given.len() {
                match act.queued.given.iter().find(|(known, _)| *known == at) {
                    Some((_, text)) => parts.push(format!(
                        "d{at}' = (IF d{at} = \"\" THEN {} ELSE d{at})",
                        quoted(text)
                    )),
                    None => unchanged.push(format!("d{at}")),
                }
            }
            // What it records is put with each thing a rule counts or adds up.
            for (place, (var, ..)) in ghosts.iter().enumerate() {
                match ghost_sets[number].iter().find(|(known, _)| *known == place) {
                    Some((_, becomes)) => parts.push(format!("{var}' = {becomes}")),
                    None => unchanged.push(var.clone()),
                }
            }
            // What it records is folded into each view, a key inside the next.
            for one in &seen {
                let set = &one.sets[number];
                if set.is_empty() {
                    unchanged.push(one.var.clone());
                    continue;
                }
                let mut after = one.var.clone();
                for (key, becomes) in set {
                    after = format!("[{after} EXCEPT ![{key}] = {becomes}]");
                }
                parts.push(format!("{}' = {after}", one.var));
            }
            if !unchanged.is_empty() {
                parts.push(format!("UNCHANGED <<{}>>", unchanged.join(", ")));
            }
            module.push_str(&format!("A{} == {}\n", labels.len(), parts.join(" /\\ ")));
            labels.push(action.label.clone());
        }
        // Nothing is left to react: no command waits to be sent.
        module.push_str(&format!(
            "Quiet == {}\n",
            if waits.is_empty() {
                "TRUE".to_string()
            } else {
                // A saga that waits for what it has not been given is left to no one.
                waits
                    .iter()
                    .enumerate()
                    .map(|(node, wait)| match &reactions.nodes[node].gate {
                        // What was sent for later is waited on by nothing.
                        _ if reactions.nodes[node].later => "TRUE".to_string(),
                        Some(gate) if !gate.given.is_empty() => {
                            format!("({wait} = 0 \\/ ~({}))", gate.given.join(" /\\ "))
                        }
                        _ => format!("{wait} = 0"),
                    })
                    .collect::<Vec<_>>()
                    .join(" /\\ ")
            }
        ));
        // Nothing is left to react, and nothing is sent for later either.
        let pending: Vec<String> = (0..reactions.nodes.len())
            .filter(|node| reactions.nodes[*node].later)
            .map(|node| format!("q{node} = 0"))
            .collect();
        module.push_str(&format!(
            "Settled == Quiet{}\n",
            pending
                .iter()
                .map(|part| format!(" /\\ {part}"))
                .collect::<String>()
        ));
        let next: Vec<String> = (0..labels.len()).map(|at| format!("A{at}")).collect();
        module.push_str(&format!(
            "Next == {}\n",
            if next.is_empty() {
                "FALSE /\\ UNCHANGED <<sent>>".to_string()
            } else {
                next.join(" \\/ ")
            }
        ));
        // What each variable holds, since the checker has to be told: every text the module
        // writes, and numbers as far as adding the largest of them at each command can go.
        let mut texts: Vec<String> = vec!["\"\"".to_string()];
        let mut largest: i64 = 1;
        let mut chars = module.char_indices().peekable();
        while let Some((at, next)) = chars.next() {
            if next == '"' {
                let mut end = at + 1;
                while let Some((to, more)) = chars.next() {
                    end = to;
                    if more == '\\' {
                        chars.next();
                    } else if more == '"' {
                        break;
                    }
                }
                let text = module[at..=end].to_string();
                if !texts.contains(&text) {
                    texts.push(text);
                }
            } else if next.is_ascii_digit() {
                let mut end = at;
                while let Some((to, _)) = chars.next_if(|(_, more)| more.is_ascii_digit()) {
                    end = to;
                }
                largest = largest.max(module[at..=end].parse().unwrap_or(1));
            }
        }
        let most = largest.saturating_mul(i64::from(model.depth) + 1);
        fn typed(shape: &Shape) -> String {
            match shape {
                Shape::Text => "Texts".to_string(),
                Shape::Number => "Numbers".to_string(),
                Shape::Truth => "BOOLEAN".to_string(),
                Shape::Record(fields) => {
                    let inner: Vec<String> = fields
                        .iter()
                        .map(|(key, shape)| format!("{key} : {}", typed(shape)))
                        .collect();
                    format!("[{}]", inner.join(", "))
                }
            }
        }
        module.push_str(&format!(
            "Texts == {{{}}}\nNumbers == (0 - {most})..{most}\n",
            texts.join(", ")
        ));
        let mut types = vec![format!("sent \\in 0..{}", model.depth)];
        types.extend(changes.iter().map(|at| format!("t{at} \\in BOOLEAN")));
        types.extend(waits.iter().map(|wait| format!("{wait} \\in 0..{most_waiting}")));
        types.extend(runs.iter().map(|kind| format!("s{kind} \\in BOOLEAN")));
        types.extend((0..reactions.given.len()).map(|at| format!("d{at} \\in Texts")));
        for one in &held {
            types.push(format!(
                "{} \\in [Ids_{} -> [live : BOOLEAN, at : {}]]",
                one.name,
                one.name,
                typed(&Shape::Record(clone(&one.shape)))
            ));
        }
        for (var, _, starts, _) in &ghosts {
            types.push(format!(
                "{var} \\in {}",
                if *starts == "0" { "Int" } else { "BOOLEAN" }
            ));
        }
        for one in &seen {
            types.push(format!(
                "{} \\in [Keys_{} -> [live : BOOLEAN, at : {}]]",
                one.var,
                one.var,
                typed(&Shape::Record(clone(&one.shape)))
            ));
        }
        module.push_str(&format!("TypeOK == {}\n", types.join(" /\\ ")));

        // The rules that say one thing of a state: an aggregate's own, and the model's said
        // of each instance.
        let mut asked: Vec<(String, usize)> = Vec::new();
        // Where a rule an aggregate or the model declares stands among the report's.
        let place_of = |at: usize| {
            let check = &model.checks[at];
            match check.lifted {
                Some(of) => of,
                None => {
                    first
                        + declared
                            .iter()
                            .position(|one| std::ptr::eq(*one, check))
                            .unwrap_or(0)
                }
            }
        };
        for at in &changes {
            module.push_str(&format!("R{at} == t{at}\n"));
            asked.push((format!("R{at}"), place_of(*at)));
        }
        for (at, check) in model.checks.iter().enumerate() {
            if check.transition || check.helper {
                continue;
            }
            let Some(one) = held.iter().find(|one| one.aggregate.name == check.of) else {
                continue;
            };
            let Ok(found) = holds(model, one.aggregate, &check.rule) else {
                continue;
            };
            let mut parts = Vec::new();
            let mut wrote = true;
            for way in &found {
                let guard: Option<Vec<String>> = way.guard.iter().map(|part| term(part)).collect();
                match (guard, term(&way.holds)) {
                    (Some(guard), Some(holds)) if guard.is_empty() => parts.push(holds),
                    (Some(guard), Some(holds)) => {
                        parts.push(format!("(({}) => {holds})", guard.join(" /\\ ")))
                    }
                    _ => wrote = false,
                }
            }
            if !wrote {
                continue;
            }
            let body = if parts.is_empty() {
                "TRUE".to_string()
            } else {
                parts.join(" /\\ ")
            };
            let body = body.replace("st.", &format!("{}[i].at.", one.name));
            let rule = format!("R{at}");
            // A rule of the model holds wherever nothing is left to react. What an aggregate
            // says of itself holds wherever it has recorded.
            let when = match (check.lifted.is_some(), check.eventual) {
                (_, true) => "Settled => ",
                (true, false) => "Quiet => ",
                (false, false) => "",
            };
            module.push_str(&format!(
                "{rule} == {when}(\\A i \\in Ids_{} : {}[i].live => ({body}))\n",
                one.name, one.name
            ));
            asked.push((rule, place_of(at)));
        }
        // A rule of the model, written before the actions were: asked wherever nothing is
        // left to react, unless it was asked as what each instance's state has to be.
        for (at, body) in &bodies {
            if asked.iter().any(|(_, place)| place == at) {
                continue;
            }
            let name = format!("M{at}");
            // What holds in the end is asked where nothing is sent for later either.
            let when = if *at < model.rules.len() {
                "Quiet"
            } else {
                "Settled"
            };
            module.push_str(&format!("{name} == {when} => ({body})\n"));
            asked.push((name, *at));
        }
        // What a relation says of the instances it is over: of each one that has recorded,
        // in each place, no instance in two.
        let before_relations = model.rules.len() + model.eventually.len() + model.sometimes.len();
        for (place, relation) in model.relations.iter().enumerate() {
            let over: Option<Vec<&Held>> = relation
                .over
                .iter()
                .map(|(_, aggregate)| held.iter().find(|one| one.aggregate.name == *aggregate))
                .collect();
            let Some(over) = over else { continue };
            let mut parts: Vec<String> = Vec::new();
            let mut wrote = true;
            let mut chosen = vec![0usize; over.len()];
            let mut more = over.iter().all(|one| !one.ids.is_empty());
            while more && wrote {
                let apart = (0..over.len())
                    .all(|a| (0..a).all(|b| over[a].name != over[b].name || chosen[a] != chosen[b]));
                if apart {
                    let ids: Vec<std::sync::Arc<str>> = over
                        .iter()
                        .zip(&chosen)
                        .map(|(one, at)| std::sync::Arc::from(one.ids[*at].as_str()))
                        .collect();
                    let within = |text: &str| {
                        let mut text = text.to_string();
                        for (slot, one) in over.iter().enumerate() {
                            text = text.replace(
                                &format!("sl{slot}."),
                                &format!("{}[{}].at.", one.name, quoted(&ids[slot])),
                            );
                        }
                        text
                    };
                    match relates(model, relation, &ids) {
                        Ok(found) => {
                            for way in &found {
                                let mut when: Vec<String> = over
                                    .iter()
                                    .enumerate()
                                    .map(|(slot, one)| format!("{}[{}].live", one.name, quoted(&ids[slot])))
                                    .collect();
                                let guard: Option<Vec<String>> =
                                    way.guard.iter().map(|part| term(part)).collect();
                                match (guard, term(&way.holds)) {
                                    (Some(guard), Some(holds)) => {
                                        when.extend(guard.iter().map(|part| within(part)));
                                        parts.push(format!(
                                            "(({}) => {})",
                                            when.join(" /\\ "),
                                            within(&holds)
                                        ));
                                    }
                                    _ => wrote = false,
                                }
                            }
                        }
                        Err(()) => wrote = false,
                    }
                }
                // The next choice of an instance for each place.
                more = false;
                for slot in (0..over.len()).rev() {
                    if chosen[slot] + 1 < over[slot].ids.len() {
                        chosen[slot] += 1;
                        more = true;
                        break;
                    }
                    chosen[slot] = 0;
                }
            }
            if !wrote {
                continue;
            }
            let rule = format!("L{place}");
            module.push_str(&format!(
                "{rule} == {}\n",
                if parts.is_empty() {
                    "TRUE".to_string()
                } else {
                    parts.join(" /\\ ")
                }
            ));
            asked.push((rule, before_relations + place));
        }
        module.push_str("====\n");

        let dir = std::env::temp_dir().join(format!("symbolic-{}", std::process::id()));
        if std::fs::create_dir_all(&dir).is_err() {
            unread.push("the tla engine could not make a place to write the module".to_string());
            return report(rules, unread, 0, false);
        }
        // The checker stops at the first rule broken: it is asked again without that one,
        // until what is left holds.
        let mut left: Vec<String> = asked.iter().map(|(rule, _)| rule.clone()).collect();
        let mut broken: Vec<(String, Vec<String>)> = Vec::new();
        let mut states = 0;
        loop {
            let checked = run(&model.checker, &dir, &module, &left);
            states = states.max(checked.states);
            if let Some(error) = checked.error {
                let _ = std::fs::remove_dir_all(&dir);
                unread.push(error);
                return report(rules, unread, states, false);
            }
            match checked.violated {
                Some(rule) if left.contains(&rule) => {
                    let trace = checked
                        .trace
                        .iter()
                        .filter_map(|action| action.strip_prefix('A').and_then(|at| at.parse::<usize>().ok()))
                        .filter_map(|at| labels.get(at).cloned())
                        .collect();
                    left.retain(|one| *one != rule);
                    broken.push((rule, trace));
                }
                Some(other) => {
                    let _ = std::fs::remove_dir_all(&dir);
                    unread.push(format!(
                        "the checker stopped on {other}, which is none of the model's rules"
                    ));
                    return report(rules, unread, states, false);
                }
                None => break,
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
        for (rule, place) in &asked {
            let place = *place;
            match broken.iter().find(|(name, _)| name == rule) {
                Some((_, trace)) => {
                    rules[place].standing = "broken";
                    rules[place].trace = trace.clone();
                }
                None => rules[place].standing = "checked",
            }
        }
        report(rules, unread, states, true)
    }
}

fn clone(shape: &BTreeMap<String, Shape>) -> BTreeMap<String, Shape> {
    shape
        .iter()
        .map(|(key, shape)| {
            (
                key.clone(),
                match shape {
                    Shape::Text => Shape::Text,
                    Shape::Number => Shape::Number,
                    Shape::Truth => Shape::Truth,
                    Shape::Record(inner) => Shape::Record(clone(inner)),
                },
            )
        })
        .collect()
}

fn lit(value: &Value, names: &Names) -> Tree {
    match value {
        Value::Obj(obj) => Tree::Rec(
            obj.fields
                .iter()
                .map(|(key, value)| (names.text(*key).to_string(), lit(value, names)))
                .collect(),
        ),
        other => Tree::Lit(other.clone()),
    }
}
