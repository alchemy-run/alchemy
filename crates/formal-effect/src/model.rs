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
    /// The request contexts a caller's command is sent with, by class: each value to try.
    #[serde(default)]
    pub contexts: BTreeMap<String, Vec<serde_json::Value>>,
    /// The rules to check: every invariant of the model, left out.
    pub rules: Option<Vec<String>>,
    /// The most commands callers send in a sequence.
    #[serde(default = "two")]
    pub depth: u32,
    /// The most states to hold before giving up.
    #[serde(default = "many")]
    pub limit: usize,
    /// Which engine to run: the fastest that can run the model, left out.
    pub engine: Option<String>,
}

fn two() -> u32 {
    2
}

fn many() -> usize {
    20_000_000
}

#[derive(Deserialize)]
pub struct AggregateRequest {
    pub name: String,
    pub commands: Vec<CommandRequest>,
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
}

#[derive(Deserialize)]
pub struct PolicyRequest {
    pub name: String,
    /// The aggregate whose events it reacts to.
    pub from: String,
    /// The events it reacts to, each by its class's name.
    pub on: Vec<String>,
}

pub struct Aggregate {
    pub name: Sym,
    pub initial: Value,
    pub key_of: Value,
    pub decide: Arc<Obj>,
    pub evolve: Arc<Obj>,
    pub commands: Vec<Command>,
}

pub struct Command {
    pub class: Sym,
    pub tag: Sym,
    pub caller: bool,
    pub fields: Vec<(Sym, Vec<Value>)>,
}

pub struct Reaction {
    pub name: Sym,
    pub from: Sym,
    pub on: Vec<Sym>,
    /// What handles an event: the function its Layer was built with.
    pub handler: Value,
}

pub struct Saga {
    pub name: Sym,
    pub handler: Value,
}

pub struct Model {
    /// The request contexts a caller's command is sent with: each class, and the values to try.
    pub contexts: Vec<(Sym, Vec<Value>)>,
    /// What was left out of the model, and why: the report carries it.
    pub unbuilt: Vec<String>,
    pub program: Program,
    pub aggregates: Vec<Aggregate>,
    pub policies: Vec<Reaction>,
    pub sagas: Vec<Saga>,
    pub rules: Vec<(String, Value)>,
    pub depth: u32,
    pub limit: usize,
}

/// How one rule stands once an engine has run.
#[derive(Serialize)]
pub struct RuleReport {
    pub name: String,
    /// `broken`, with the shortest sequence that breaks it, or `checked`.
    pub standing: &'static str,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub trace: Vec<String>,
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
}

fn field(program: &Program, obj: &Obj, name: &str) -> Value {
    program
        .names
        .find(name)
        .and_then(|key| obj.get(key).cloned())
        .unwrap_or(Value::Undef)
}

fn value_of(json: &serde_json::Value, names: &Names) -> Value {
    match json {
        serde_json::Value::String(text) => Value::str(text),
        serde_json::Value::Bool(value) => Value::Bool(*value),
        serde_json::Value::Number(number) => Value::Num(number.as_f64().unwrap_or(f64::NAN)),
        serde_json::Value::Array(items) => {
            Value::Arr(Arc::new(items.iter().map(|item| value_of(item, names)).collect()))
        }
        serde_json::Value::Object(fields) => {
            let mut fields: Vec<(Sym, Value)> = fields
                .iter()
                .filter_map(|(name, value)| names.find(name).map(|name| (name, value_of(value, names))))
                .collect();
            fields.sort_by_key(|(name, _)| *name);
            Value::Obj(Arc::new(Obj { class: None, fields }))
        }
        serde_json::Value::Null => Value::Null,
    }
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
        names.of("now");
        names.of("at");
        names.of("source");
        names.of("event");
        names.of("key");
        names.of("aggregate");
        names.of("state");
        names.of("events");
        let program = Program::new(names, module);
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
                return Err(format!("{} declares no {name}", request.source));
            };
            // Only what an engine runs is built: a schema is declared with much it never reads.
            let Expr::Object(fields) = expr else {
                return Err(format!("{name} is declared with something that is no object"));
            };
            let mut built = Vec::new();
            for field in fields {
                let Field::One(key, expr) = field else { continue };
                if !matches!(
                    program.names.text(*key),
                    "decide" | "evolve" | "keyOf" | "initial" | "invariants"
                ) {
                    continue;
                }
                let value = program
                    .eval(expr, &Env::default(), &mut None)
                    .map_err(|stop| stopped(stop, name))?;
                built.push((*key, value));
            }
            Ok(Arc::new(Obj {
                class: None,
                fields: built,
            }))
        };

        let mut aggregates = Vec::new();
        for requested in &request.aggregates {
            let defined = definition(&requested.name)?;
            let Value::Obj(evolve) = field(&program, &defined, "evolve") else {
                return Err(format!(
                    "{} has no evolve written where it is declared",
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
                let Some(class) = program.names.find(&command.name) else {
                    return Err(format!("{} declares no command {}", request.source, command.name));
                };
                let Some(declared) = program
                    .module
                    .classes
                    .get(&class)
                    .filter(|one| one.kind == Kind::Command)
                else {
                    return Err(format!("{} is no command in {}", command.name, request.source));
                };
                commands.push(Command {
                    class,
                    tag: declared.tag,
                    caller: command.caller,
                    fields: command
                        .fields
                        .iter()
                        .map(|(name, values)| {
                            (
                                program.names.find(name).unwrap(),
                                values
                                    .iter()
                                    .map(|value| value_of(value, &program.names))
                                    .collect(),
                            )
                        })
                        .collect(),
                });
            }
            aggregates.push(Aggregate {
                name: program.names.find(&requested.name).unwrap(),
                initial: field(&program, &defined, "initial"),
                key_of: field(&program, &defined, "keyOf"),
                decide,
                evolve,
                commands,
            });
        }

        // A Layer is built once: what it gives is the function that handles each event or run.
        let handler = |name: &str| -> Result<Value, String> {
            let Some(layer) = program
                .names
                .find(name)
                .and_then(|sym| program.module.layers.get(&sym))
            else {
                return Err(format!("{} has no {name}.toLayer(...)", request.source));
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
        let mut unbuilt: Vec<String> = Vec::new();
        let mut handler = |name: &str| match handler(name) {
            Ok(handler) => handler,
            Err(why) => {
                unbuilt.push(format!("{name} is left out: {why}"));
                Value::Undef
            }
        };
        let mut policies = Vec::new();
        for requested in &request.policies {
            let sym = |name: &str| {
                program
                    .names
                    .find(name)
                    .ok_or_else(|| format!("{} declares no {name}", request.source))
            };
            policies.push(Reaction {
                name: sym(&requested.name)?,
                from: sym(&requested.from)?,
                on: requested
                    .on
                    .iter()
                    .map(|name| sym(name))
                    .collect::<Result<_, _>>()?,
                handler: handler(&requested.name),
            });
        }
        let mut sagas = Vec::new();
        for name in &request.sagas {
            let Some(sym) = program.names.find(name) else {
                return Err(format!("{} declares no {name}", request.source));
            };
            sagas.push(Saga {
                name: sym,
                handler: handler(name),
            });
        }

        let model = definition(&request.model)?;
        let invariants = match field(&program, &model, "invariants") {
            Value::Obj(obj) => obj,
            _ => Arc::new(Obj {
                class: None,
                fields: Vec::new(),
            }),
        };
        let rules = invariants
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
                    (
                        sym,
                        values
                            .iter()
                            .map(|value| value_of(value, &program.names))
                            .collect(),
                    )
                })
            })
            .collect();
        Ok(Model {
            contexts,
            unbuilt,
            program,
            aggregates,
            policies,
            sagas,
            rules,
            depth: request.depth,
            limit: request.limit,
        })
    }
}
