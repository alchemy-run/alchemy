//! The engines a model can be checked with, behind one interface.
//!
//! An engine is given a model already read and lowered, and gives a report.
//! Which one runs is the caller's choice, or the fastest that can run the
//! model. One that hands the model to another checker is an engine like any
//! other: it writes the lowered code out in that checker's language, runs
//! it, and reads back what it found.

use crate::model::{Model, Report};

pub mod explicit;
pub mod tla;
pub mod walk;

pub trait Engine {
    fn name(&self) -> &'static str;
    /// Check every rule of the model, as far as this engine goes.
    fn check(&self, model: &Model) -> Report;
}

/// Every engine built in, the one to try first at the front.
pub fn all() -> Vec<Box<dyn Engine>> {
    vec![
        Box::new(explicit::Explicit),
        Box::new(walk::Walk),
        Box::new(tla::Tla),
    ]
}

pub fn named(name: Option<&str>) -> Result<Box<dyn Engine>, String> {
    let mut engines = all();
    match name {
        None => Ok(engines.remove(0)),
        Some(name) => {
            let known: Vec<&str> = engines.iter().map(|engine| engine.name()).collect();
            match engines.iter().position(|engine| engine.name() == name) {
                Some(at) => Ok(engines.remove(at)),
                None => Err(format!(
                    "no engine is named {name}: there is {}",
                    known.join(", ")
                )),
            }
        }
    }
}
