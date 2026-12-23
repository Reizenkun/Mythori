use std::process::{Child, ExitStatus};
use std::thread;
use std::time::{Duration, Instant};

const POLL_PAUSE: Duration = Duration::from_millis(5);

// Waits for the child to exit by itself. One that has not is killed at the limit, and the kill is
// not waited for. The release check takes this file in by its path: it uses the standard library
// only and holds nothing else.
pub fn exit_within(child: &mut Child, limit: Duration) -> Result<ExitStatus, String> {
    let deadline = Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(error) => return Err(format!("the child could not be polled: {error}")),
        }
        if Instant::now() >= deadline {
            break;
        }
        thread::sleep(POLL_PAUSE);
    }
    let mut reason = format!("the child did not exit within {limit:?}");
    if let Err(error) = child.kill() {
        reason.push_str(&format!("; it could not be killed: {error}"));
    }
    Err(reason)
}
