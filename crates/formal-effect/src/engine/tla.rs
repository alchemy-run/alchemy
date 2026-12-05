//! Hands a model to a TLA+ model checker.
//!
//! The model is written out as a TLA+ module and its configuration, and
//! `warpspec` checks it: on every core, or on a GPU where the machine has
//! one. Each way through each command's handler becomes one action, with the
//! conditions the way was taken on as its guard, so the checker never runs
//! any TypeScript: it is given what the handlers come to.
//!
//! It writes out a model of aggregates, each command of each, and the rules
//! that say one thing of a state. A model with anything that reacts, and any
//! other rule, is said to be left out: nothing is reported of what was not
//! checked.

use super::explicit::{callers, commands, To};
use super::Engine;
use crate::ir::*;
use crate::model::{Aggregate, Model, Report, RuleReport, Type};
use crate::prove::{holds, moves, Move, Tree};
use std::collections::BTreeMap;
use std::process::Command as Process;
use std::time::Instant;

pub struct Tla;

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
        if !model.policies.is_empty()
            || !model.sagas.is_empty()
            || !model.decisions.is_empty()
            || !model.views.is_empty()
        {
            unread.push("the tla engine writes out aggregates and their commands: a model with a policy, a saga, a decision or a view is left to another engine".to_string());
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
        let mut actions: Vec<Move> = Vec::new();
        let mut changes: Vec<usize> = (0..model.checks.len())
            .filter(|at| {
                model.checks[*at].transition
                    && !model.checks[*at].helper
                    && model.checks[*at].lifted.is_none()
            })
            .collect();
        for (to, command, label) in commands(model) {
            let To::Aggregate(of) = to else { continue };
            let Some(place) = held.iter().position(|one| one.aggregate.name == of) else {
                continue;
            };
            for (contexts, who) in callers(model) {
                let label = format!("{label}{who}");
                let aggregate = held[place].aggregate;
                // What the aggregate says of each change is written out with the action. Where
                // one is not something this writes out, the actions are written without them.
                let mine: Vec<usize> = changes
                    .iter()
                    .copied()
                    .filter(|at| model.checks[*at].of == of)
                    .collect();
                let tried = match moves(model, aggregate, &command, &contexts, &label, &mine) {
                    Err(()) if !mine.is_empty() => {
                        changes.retain(|at| model.checks[*at].of != of);
                        moves(model, aggregate, &command, &contexts, &label, &[])
                    }
                    tried => tried,
                };
                match tried {
                    Ok(made) => actions.extend(made),
                    Err(()) => {
                        unread.push(format!("{label} is not something the tla engine writes out"));
                        return report(rules, unread, 0, false);
                    }
                }
            }
            if let Ok(Value::Str(id)) =
                model
                    .program
                    .call(&held[place].aggregate.key_of, vec![command.clone()], 0, &mut None)
            {
                if !held[place].ids.iter().any(|known| **known == *id) {
                    held[place].ids.push(id.to_string());
                }
            }
        }

        let mut module = String::from("---- MODULE Model ----\nEXTENDS Integers\n");
        let variables: Vec<String> = held
            .iter()
            .map(|one| one.name.clone())
            .chain(["sent".to_string()])
            .chain(changes.iter().map(|at| format!("t{at}")))
            .collect();
        module.push_str(&format!("VARIABLES {}\n", variables.join(", ")));
        let mut init = vec!["sent = 0".to_string()];
        // A rule of a change holds until an action breaks it: each has a flag that stays so.
        init.extend(changes.iter().map(|at| format!("t{at} = TRUE")));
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
        module.push_str(&format!("Init == {}\n", init.join(" /\\ ")));
        let mut labels: Vec<String> = Vec::new();
        for action in &actions {
            let Some(one) = held.iter().find(|one| one.aggregate.name == action.aggregate) else {
                continue;
            };
            let after = written(&action.after, &Shape::Record(clone(&one.shape)));
            let guard: Option<Vec<String>> = action.guard.iter().map(|part| term(part)).collect();
            let (Some(after), Some(guard)) = (after, guard) else {
                unread.push(format!(
                    "{} leaves a state the tla engine does not write out",
                    action.label
                ));
                return report(rules, unread, 0, false);
            };
            let unchanged: Vec<String> = held
                .iter()
                .filter(|other| other.name != one.name)
                .map(|other| other.name.clone())
                .collect();
            let id = quoted(&action.id);
            // `st` is the state, and `st.live` whether the instance has recorded anything.
            let within = |text: &str| {
                text.replace("st.live", &format!("{}[{id}].live", one.name))
                    .replace("st.", &format!("{}[{id}].at.", one.name))
            };
            let mut parts = vec![format!("sent < {}", model.depth), "sent' = sent + 1".to_string()];
            parts.extend(guard.iter().map(|part| within(part)));
            parts.push(format!(
                "{}' = [{} EXCEPT ![{id}] = [live |-> TRUE, at |-> {}]]",
                one.name,
                one.name,
                within(&after)
            ));
            let mut unchanged = unchanged;
            for at in &changes {
                match action
                    .kept
                    .iter()
                    .find(|(rule, _)| rule == at)
                    .map(|(_, held)| term(held))
                {
                    Some(Some(held)) => parts.push(format!("t{at}' = (t{at} /\\ {})", within(&held))),
                    Some(None) => {
                        unread.push(format!(
                            "{} breaks or keeps a rule in a way the tla engine does not write out",
                            action.label
                        ));
                        return report(rules, unread, 0, false);
                    }
                    None => unchanged.push(format!("t{at}")),
                }
            }
            if !unchanged.is_empty() {
                parts.push(format!("UNCHANGED <<{}>>", unchanged.join(", ")));
            }
            module.push_str(&format!("A{} == {}\n", labels.len(), parts.join(" /\\ ")));
            labels.push(action.label.clone());
        }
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
        for one in &held {
            types.push(format!(
                "{} \\in [Ids_{} -> [live : BOOLEAN, at : {}]]",
                one.name,
                one.name,
                typed(&Shape::Record(clone(&one.shape)))
            ));
        }
        module.push_str(&format!("TypeOK == {}\n", types.join(" /\\ ")));

        // The rules that say one thing of a state: an aggregate's own, and the model's said
        // of each instance.
        let mut asked: Vec<(String, usize)> = Vec::new();
        for at in &changes {
            module.push_str(&format!("R{at} == t{at}\n"));
            asked.push((format!("R{at}"), *at));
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
            module.push_str(&format!(
                "{rule} == \\A i \\in Ids_{} : {}[i].live => ({body})\n",
                one.name, one.name
            ));
            asked.push((rule, at));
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
        for (rule, at) in &asked {
            let check = &model.checks[*at];
            let place = match check.lifted {
                Some(of) => of,
                None => {
                    first
                        + declared
                            .iter()
                            .position(|one| std::ptr::eq(*one, check))
                            .unwrap_or(0)
                }
            };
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
