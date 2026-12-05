use std::thread;
use std::time::{Duration, Instant};

const POLL_PAUSE: Duration = Duration::from_millis(5);

// Checks again and again until the check holds or the time is up, and says whether it held.
pub fn holds_within(limit: Duration, mut check: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        if check() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(POLL_PAUSE);
    }
}
