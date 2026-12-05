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

use super::explicit::{callers, commands, To};
use super::Engine;
use crate::eval::{Host, Res, Stop};
use crate::ir::*;
use crate::lower::Kind;
use crate::model::{Aggregate, Model, Report, RuleReport, Type};
use crate::prove::{folds, holds, joint, moves, relates, said, Joint, Move, Tree, Way};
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
}

/// Runs a handler with what each command it sends comes to already said: taken, or refused
/// with one of the rejections the command declares. Past what was said, it asks.
struct Script<'m> {
    model: &'m Model,
    outcomes: &'m [u32],
    at: usize,
    did: Vec<Did>,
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
}

/// A command a reaction is waiting to send: where it goes on from, for each way it ends.
struct Waiting {
    kind: usize,
    aggregate: Sym,
    command: Value,
    next: Vec<Edge>,
}

/// One reaction to one thing: a policy's to an event of an instance, or a saga's run.
struct Reaction {
    /// The policy's place among the model's, or the saga's past them.
    by: usize,
    argument: Value,
    saga: bool,
    root: Edge,
}

/// Every reaction the model can come to, and each command one waits to send.
#[derive(Default)]
struct Reactions {
    kinds: Vec<Reaction>,
    nodes: Vec<Waiting>,
    /// The kinds whose handlers are not followed yet.
    unread: Vec<usize>,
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
        });
        self.unread.push(self.kinds.len() - 1);
        self.kinds.len() - 1
    }

    /// What the ways through a handler share from here: they are one until a command ends
    /// one way or another.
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
                Did::Send(aggregate, command, _) => {
                    let outcomes = refusals(model, aggregate, &command).len() + 1;
                    let at = self.nodes.len();
                    self.nodes.push(Waiting {
                        kind,
                        aggregate,
                        command,
                        next: Vec::new(),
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
            let ways = ways_through(model, handler, &argument)?;
            let root = self.edge(model, kind, ways.iter().map(|way| way.as_slice()).collect())?;
            self.kinds[kind].root = root;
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
            if let Some(first) = root.to {
                // A run starts once under a key: started again, nothing more waits.
                self.add(first, &format!("(IF s{started} THEN 0 ELSE 1)"));
            }
            if !self.started.contains(started) {
                self.started.push(*started);
            }
        }
        if let Some(next) = edge.to {
            self.add(next, "1");
        }
        Ok(())
    }

    /// A reaction begins: a policy's, to an event.
    fn begin(&mut self, reactions: &Reactions, kind: usize) -> Result<(), ()> {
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
        Type::String => Shape::Text,
        Type::Bool => Shape::Truth,
        Type::Num { .. } => Shape::Number,
        Type::Lit { value } => match value {
            serde_json::Value::String(_) => Shape::Text,
            serde_json::Value::Number(_) => Shape::Number,
            serde_json::Value::Bool(_) => Shape::Truth,
            _ => return None,
        },
        Type::Struct { fields } => {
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
                    return None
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
                            inner.push('"');
                        }
                        '"' => break,
                        other => inner.push(other),
                    }
                }
                tokens.push(quoted(&inner));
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
    let output = match Process::new(checker)
        .args(["check", "Model.tla", "--cpu", "--json"])
        .current_dir(dir)
        .output()
    {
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
        .unwrap_or(0) as usize;
    match said["result"].as_str() {
        Some("violation") => Checked {
            violated: said["violation"]["property"].as_str().map(str::to_string),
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
            said["error"]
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
            {
                if !held[place].ids.iter().any(|known| **known == *id) {
                    held[place].ids.push(id.to_string());
                }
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
                        {
                            if !known.ids.iter().any(|other| **other == **id) {
                                known.ids.push(id.to_string());
                            }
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
                let label = format!(
                    "  ↳ {}",
                    names.text(match model.policies.get(by) {
                        Some(policy) => policy.name,
                        None => model.sagas[by - model.policies.len()].name,
                    })
                );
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

        // Each view that folds aggregates, with what each action makes of each of its keys.
        // One an action is not folded into is not written out, and a rule that reads it is
        // left out.
        let mut seen: Vec<Seen> = Vec::new();
        for view in &model.views {
            let Some(Shape::Record(shape)) = view.state.as_ref().and_then(shape_of) else {
                continue;
            };
            let var = format!("w_{}", names.text(view.name));
            let mut keys: Vec<String> = Vec::new();
            let mut sets: Vec<Vec<(String, String)>> = Vec::with_capacity(acts.len());
            let mut wrote = true;
            for act in &acts {
                let mut set = Vec::new();
                if act.step.way == Way::Taken {
                    let mut recorded = Vec::new();
                    for ((_, aggregate, id), events) in act.step.reads.iter().zip(&act.step.events) {
                        match events {
                            Some(events) => {
                                recorded.push((*aggregate, std::sync::Arc::from(id.as_str()), events.clone()))
                            }
                            None if view.from.contains(aggregate) => wrote = false,
                            None => {}
                        }
                    }
                    let Ok(made) = folds(model, view, &recorded) else {
                        wrote = false;
                        break;
                    };
                    for fold in made {
                        let key = quoted(&fold.key);
                        let within = |text: &str| {
                            text.replace("vw.live", &format!("{var}[{key}].live"))
                                .replace("vw.", &format!("{var}[{key}].at."))
                        };
                        // Each way in turn: the last is what is left where no other is taken.
                        let mut becomes: Option<String> = None;
                        for (guard, after) in fold.ways.iter().rev() {
                            let guard: Option<Vec<String>> = guard.iter().map(|part| term(part)).collect();
                            let after = match after {
                                Some(tree) => written(tree, &Shape::Record(clone(&shape)))
                                    .map(|at| format!("[live |-> TRUE, at |-> {}]", within(&at))),
                                None => Some(format!(
                                    "[live |-> FALSE, at |-> {}]",
                                    blank(&Shape::Record(clone(&shape)))
                                )),
                            };
                            let (Some(guard), Some(after)) = (guard, after) else {
                                wrote = false;
                                break;
                            };
                            becomes = Some(match becomes {
                                None => after,
                                Some(otherwise) if guard.is_empty() => {
                                    let _ = otherwise;
                                    after
                                }
                                Some(otherwise) => format!(
                                    "(IF {} THEN {after} ELSE {otherwise})",
                                    guard
                                        .iter()
                                        .map(|part| within(part))
                                        .collect::<Vec<_>>()
                                        .join(" /\\ ")
                                ),
                            });
                        }
                        if let Some(becomes) = becomes {
                            if !keys.contains(&fold.key.to_string()) {
                                keys.push(fold.key.to_string());
                            }
                            set.push((key, becomes));
                        }
                    }
                }
                sets.push(set);
            }
            if wrote {
                seen.push(Seen {
                    name: view.name,
                    var,
                    shape,
                    keys,
                    sets,
                });
            }
        }

        let mut module = String::from("---- MODULE Model ----\nEXTENDS Integers\n");
        let variables: Vec<String> = held
            .iter()
            .map(|one| one.name.clone())
            .chain(seen.iter().map(|one| one.var.clone()))
            .chain(["sent".to_string()])
            .chain(changes.iter().map(|at| format!("t{at}")))
            .chain(waits.iter().cloned())
            .chain(runs.iter().map(|kind| format!("s{kind}")))
            .collect();
        module.push_str(&format!("VARIABLES {}\n", variables.join(", ")));
        let mut init = vec!["sent = 0".to_string()];
        // A rule of a change holds until an action breaks it: each has a flag that stays so.
        init.extend(changes.iter().map(|at| format!("t{at} = TRUE")));
        init.extend(waits.iter().map(|wait| format!("{wait} = 0")));
        init.extend(runs.iter().map(|kind| format!("s{kind} = FALSE")));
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
                    vec![format!("q{node} > 0")]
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
                waits
                    .iter()
                    .map(|wait| format!("{wait} = 0"))
                    .collect::<Vec<_>>()
                    .join(" /\\ ")
            }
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
        for one in &held {
            types.push(format!(
                "{} \\in [Ids_{} -> [live : BOOLEAN, at : {}]]",
                one.name,
                one.name,
                typed(&Shape::Record(clone(&one.shape)))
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
            if check.transition || check.helper || check.eventual {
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
            let when = if check.lifted.is_some() { "Quiet => " } else { "" };
            module.push_str(&format!(
                "{rule} == {when}(\\A i \\in Ids_{} : {}[i].live => ({body}))\n",
                one.name, one.name
            ));
            asked.push((rule, place_of(at)));
        }
        // A rule of the model that reads states and what views hold: said of each choice of
        // which instances and keys are there, wherever nothing is left to react. One that
        // reads anything else, or a model with more to choose among than is written, is
        // left out.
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
        for (at, (_, rule)) in model.rules.iter().enumerate() {
            if things.len() > 8 || asked.iter().any(|(_, place)| *place == at) {
                continue;
            }
            let mut parts: Vec<String> = Vec::new();
            let mut wrote = true;
            for chosen in 0..1u32 << things.len() {
                let mut there = Vec::new();
                let mut when: Vec<String> = Vec::with_capacity(things.len());
                for (slot, (name, var, id)) in things.iter().enumerate() {
                    let live = format!("{var}[{}].live", quoted(id));
                    if chosen >> slot & 1 == 1 {
                        there.push((*name, std::sync::Arc::from(id.as_str()), format!("it{slot}")));
                        when.push(live);
                    } else {
                        when.push(format!("(~{live})"));
                    }
                }
                let within = |text: &str| {
                    let mut text = text.to_string();
                    // The later names first: `it1` is the start of `it10`.
                    for (slot, (_, var, id)) in things.iter().enumerate().rev() {
                        text = text.replace(&format!("it{slot}."), &format!("{var}[{}].at.", quoted(id)));
                    }
                    text
                };
                let Ok(found) = said(model, rule, &lists, &there) else {
                    wrote = false;
                    break;
                };
                for way in &found {
                    let guard: Option<Vec<String>> = way.guard.iter().map(|part| term(part)).collect();
                    match (guard, term(&way.holds)) {
                        (Some(guard), Some(holds)) => {
                            let mut all = when.clone();
                            all.extend(guard.iter().map(|part| within(part)));
                            parts.push(format!("(({}) => {})", all.join(" /\\ "), within(&holds)));
                        }
                        _ => wrote = false,
                    }
                }
                if !wrote {
                    break;
                }
            }
            if !wrote {
                continue;
            }
            let name = format!("M{at}");
            module.push_str(&format!(
                "{name} == Quiet => ({})\n",
                if parts.is_empty() {
                    "TRUE".to_string()
                } else {
                    parts.join(" /\\ ")
                }
            ));
            asked.push((name, at));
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

        let dir = std::env::temp_dir().join(format!("formal-effect-{}", std::process::id()));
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
