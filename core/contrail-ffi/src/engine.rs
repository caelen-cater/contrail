//! What the two objects have in common: a lock and a clock.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Mutex, MutexGuard, PoisonError};

use contrail_core::Millis;

use crate::number::{signed, unsigned};

/// How long an engine is left alone after a bug, so that a `tick` that fails every
/// time does not keep the processor busy.
const REST: Millis = 1_000;

struct Inner<E> {
    engine: E,
    /// The latest time that anyone has given.
    now: Millis,
    rest_until: Millis,
}

/// An engine that any thread may call.
pub struct Shared<E>(Mutex<Inner<E>>);

impl<E> Shared<E> {
    pub fn new(engine: E, now: i64) -> Self {
        Self(Mutex::new(Inner {
            engine,
            now: unsigned(now),
            rest_until: 0,
        }))
    }

    fn lock(&self) -> MutexGuard<'_, Inner<E>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn read<T>(&self, read: impl FnOnce(&E) -> T) -> T {
        read(&self.lock().engine)
    }

    pub fn read_at<T>(&self, now: i64, read: impl FnOnce(&E, Millis) -> T) -> T {
        let inner = self.lock();
        read(&inner.engine, inner.now.max(unsigned(now)))
    }

    /// Calls the engine. Two threads that read the clock and then race for the lock
    /// can arrive in the wrong order, so time never goes back here. A bug in the
    /// engine costs this one call, which then gives `otherwise`. In Swift it would
    /// end the app, and the bytes that cause it may come from a stranger.
    pub fn call<T>(&self, now: i64, otherwise: T, call: impl FnOnce(&mut E, Millis) -> T) -> T {
        let mut inner = self.lock();
        let now = inner.now.max(unsigned(now));
        inner.now = now;
        let engine = &mut inner.engine;
        match catch_unwind(AssertUnwindSafe(|| call(engine, now))) {
            Ok(result) => result,
            Err(_) => {
                inner.rest_until = now.saturating_add(REST);
                otherwise
            }
        }
    }

    /// Takes the next output.
    pub fn take<T>(&self, take: impl FnOnce(&mut E) -> Option<T>) -> Option<T> {
        take(&mut self.lock().engine)
    }

    pub fn deadline(&self, deadline: impl FnOnce(&E) -> Option<Millis>) -> Option<i64> {
        let inner = self.lock();
        deadline(&inner.engine).map(|at| signed(at.max(inner.rest_until)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bug_costs_one_call_and_the_lock_goes_on() {
        let shared = Shared::new(1_u32, 100);
        let result = shared.call(200, 7, |engine, _| {
            *engine = 2;
            std::panic::resume_unwind(Box::new("a bug, for this test"))
        });
        assert_eq!(result, 7);
        assert_eq!(shared.read(|engine| *engine), 2);
        assert_eq!(shared.deadline(|_| Some(200)), Some(1_200));
        assert_eq!(shared.deadline(|_| None), None);
    }

    #[test]
    fn time_does_not_go_back() {
        let shared = Shared::new((), 100);
        assert_eq!(shared.call(50, 0, |(), now| now), 100);
        assert_eq!(shared.call(-1, 0, |(), now| now), 100);
        assert_eq!(shared.call(150, 0, |(), now| now), 150);
    }
}
