//! Synchronous executor helpers, wall clock, and UUID generator for native FFI.

use std::future::Future;
use std::pin::pin;
use std::task::{Context, Poll, Waker};
use std::time::{SystemTime, UNIX_EPOCH};

use kaizen_app::AppError;
use kaizen_app::ports::{ClockPort, IdGeneratorPort};

/// Drives an immediately-ready future backed by synchronous SQLite and `ureq` adapters.
pub fn block_on_ready_or_err<F, T>(fut: F) -> Result<T, AppError>
where
    F: Future<Output = Result<T, AppError>>,
{
    let waker = Waker::noop();
    let mut cx = Context::from_waker(waker);
    match pin!(fut).poll(&mut cx) {
        Poll::Ready(res) => res,
        Poll::Pending => Err(AppError::Sync(
            "unexpected pending future in synchronous native runtime".to_owned(),
        )),
    }
}

/// System wall clock returning Unix epoch milliseconds.
#[derive(Clone, Copy, Default)]
pub struct SystemClock;

impl ClockPort for SystemClock {
    fn now_ms(&self) -> i64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0)
    }
}

/// Random UUID v4 generator for local record creation.
#[derive(Clone, Copy, Default)]
pub struct RandomUuidGenerator;

impl IdGeneratorPort for RandomUuidGenerator {
    fn next_id(&self) -> String {
        uuid::Uuid::new_v4().to_string()
    }
}
