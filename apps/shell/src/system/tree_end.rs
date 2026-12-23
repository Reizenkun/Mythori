use std::io;
use std::thread;
use std::time::{Duration, Instant};

use crate::system::job::KillOnCloseJob;

pub const TREE_END_EXIT_CODE: u32 = 1;
const READING_PAUSE: Duration = Duration::from_millis(20);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TreeEnd {
    // Nothing was left when the grace ended.
    Empty,
    // That many were left when the grace ended, were ended, and a later reading found none.
    Ended { found: u32 },
    // Alive at the limit; the error is the last one of the calls that ended them, if any failed.
    NotEnded { left: u32, error: Option<String> },
    // The count could not be read; the end was still tried.
    Unread { detail: String },
}

// Gives the job's processes the grace to end by themselves, then ends those that are left. "None
// left" is only ever said from a count read after the last end.
pub fn end_tree(job: &KillOnCloseJob, grace: Duration, limit: Duration) -> TreeEnd {
    end_tree_with(
        || job.active_processes(),
        || job.end_all(TREE_END_EXIT_CODE),
        grace,
        limit,
    )
}

fn end_tree_with(
    mut count: impl FnMut() -> io::Result<u32>,
    mut end_all: impl FnMut() -> io::Result<()>,
    grace: Duration,
    limit: Duration,
) -> TreeEnd {
    let grace_end = Instant::now() + grace;
    let found = loop {
        match count() {
            Ok(0) => return TreeEnd::Empty,
            Ok(left) if Instant::now() >= grace_end => break left,
            Ok(_) => thread::sleep(READING_PAUSE),
            Err(error) => return unread(&error, end_all()),
        }
    };
    let deadline = Instant::now() + limit;
    let mut last_error = None;
    loop {
        // Repeated at every reading: a process that is being ended can still have started another
        // one before it was gone.
        if let Err(error) = end_all() {
            last_error = Some(error.to_string());
        }
        thread::sleep(READING_PAUSE);
        match count() {
            Ok(0) => return TreeEnd::Ended { found },
            Ok(left) if Instant::now() >= deadline => {
                return TreeEnd::NotEnded {
                    left,
                    error: last_error,
                };
            }
            Ok(_) => {}
            Err(error) => return unread(&error, end_all()),
        }
    }
}

fn unread(count_error: &io::Error, ended: io::Result<()>) -> TreeEnd {
    let mut detail = format!("the processes could not be counted: {count_error}");
    if let Err(error) = ended {
        detail.push_str(&format!("; they could not be ended: {error}"));
    }
    TreeEnd::Unread { detail }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::os::windows::io::AsHandle;
    use std::process::Child;

    use super::*;
    use crate::test::test_process::{has_ended_within, open_process};
    use crate::test::test_stand_in::{start_grandchild, start_stand_in};

    const NO_GRACE: Duration = Duration::ZERO;
    const SHORT_GRACE: Duration = Duration::from_millis(300);
    const LONG_GRACE: Duration = Duration::from_secs(20);
    // Well under the long grace: a loop that sleeps the grace through returns after it.
    const EARLY_RETURN_LIMIT: Duration = Duration::from_secs(10);
    const INPUT_PAUSE: Duration = Duration::from_millis(500);
    const END_LIMIT: Duration = Duration::from_secs(10);
    const SHORT_LIMIT: Duration = Duration::from_millis(100);

    fn job_with_stand_in() -> (KillOnCloseJob, Child) {
        let job = KillOnCloseJob::create().expect("the job could not be created");
        let stand_in = start_stand_in();
        job.hold(stand_in.as_handle())
            .expect("the job did not take the stand-in");
        (job, stand_in)
    }

    fn count(job: &KillOnCloseJob) -> u32 {
        job.active_processes()
            .expect("the job's processes could not be counted")
    }

    #[test]
    fn an_empty_job_is_empty() {
        let job = KillOnCloseJob::create().expect("the job could not be created");

        let end = end_tree(&job, NO_GRACE, END_LIMIT);

        assert_eq!(end, TreeEnd::Empty);
    }

    #[test]
    fn with_no_grace_the_whole_tree_is_ended_and_gone() {
        let (job, mut stand_in) = job_with_stand_in();
        let parent = open_process(stand_in.id());
        let grandchild = start_grandchild(&mut stand_in);

        let end = end_tree(&job, NO_GRACE, END_LIMIT);

        assert_eq!(end, TreeEnd::Ended { found: 2 });
        assert!(
            has_ended_within(&parent, END_LIMIT),
            "the stand-in lives on"
        );
        assert!(
            has_ended_within(&grandchild, END_LIMIT),
            "the grandchild lives on"
        );
    }

    #[test]
    fn a_process_that_stays_is_ended_no_sooner_than_the_grace() {
        let (job, _stand_in) = job_with_stand_in();

        let started = Instant::now();
        let end = end_tree(&job, SHORT_GRACE, END_LIMIT);
        let took = started.elapsed();

        assert_eq!(end, TreeEnd::Ended { found: 1 });
        assert!(took >= SHORT_GRACE, "ended after {took:?}");
    }

    #[test]
    fn a_process_that_ends_within_the_grace_ends_the_wait() {
        let (job, mut stand_in) = job_with_stand_in();
        let input = stand_in.stdin.take().expect("the stand-in's input");
        assert_eq!(count(&job), 1);

        let started = Instant::now();
        let closing = thread::spawn(move || {
            thread::sleep(INPUT_PAUSE);
            drop(input);
        });
        let end = end_tree(&job, LONG_GRACE, END_LIMIT);
        let took = started.elapsed();

        assert_eq!(end, TreeEnd::Empty);
        assert!(took < EARLY_RETURN_LIMIT, "returned after {took:?}");
        closing.join().expect("the input was not closed");
    }

    #[test]
    fn a_count_that_cannot_be_read_is_unread_and_the_end_is_tried() {
        let ends = Cell::new(0);

        let end = end_tree_with(
            || Err(io::Error::other("no count")),
            || {
                ends.set(ends.get() + 1);
                Ok(())
            },
            LONG_GRACE,
            END_LIMIT,
        );

        let detail = "the processes could not be counted: no count".to_owned();
        assert_eq!(end, TreeEnd::Unread { detail });
        assert_eq!(ends.get(), 1);
    }

    #[test]
    fn a_count_lost_after_the_end_began_is_unread_with_both_errors() {
        let mut counts = [Ok(1), Err(io::Error::other("no count"))].into_iter();

        let end = end_tree_with(
            || counts.next().expect("a reading after the last count"),
            || Err(io::Error::other("no right")),
            NO_GRACE,
            END_LIMIT,
        );

        let detail =
            "the processes could not be counted: no count; they could not be ended: no right";
        assert_eq!(
            end,
            TreeEnd::Unread {
                detail: detail.to_owned()
            }
        );
    }

    #[test]
    fn processes_alive_at_the_limit_are_not_ended_with_the_last_error() {
        let end = end_tree_with(
            || Ok(2),
            || Err(io::Error::other("no right")),
            NO_GRACE,
            SHORT_LIMIT,
        );

        let error = Some("no right".to_owned());
        assert_eq!(end, TreeEnd::NotEnded { left: 2, error });
    }

    #[test]
    fn the_end_is_repeated_at_every_reading_that_finds_a_process() {
        let mut counts = [1, 1, 0].into_iter();
        let ends = Cell::new(0);

        let end = end_tree_with(
            || Ok(counts.next().expect("a reading after the last count")),
            || {
                ends.set(ends.get() + 1);
                Ok(())
            },
            NO_GRACE,
            END_LIMIT,
        );

        assert_eq!(end, TreeEnd::Ended { found: 1 });
        assert_eq!(ends.get(), 2);
    }
}
