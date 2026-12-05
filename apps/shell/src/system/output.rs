use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::thread;

use crate::system::journal::write_note;

// The backend writes its journal to stderr and only this line to stdout. A library that prints to
// stdout cannot pass for it: the prefix must stand at the first byte of a whole line.
pub const PORT_LINE_PREFIX: &[u8] = b"MYTHORI_PORT=";
// Output is read at most this many bytes at a time, so a line that never ends cannot fill the
// shell's memory. A port line is far shorter.
pub const CHUNK_LIMIT_BYTES: u64 = 8192;
// 65535 has five digits; zeros in front of the port count among them.
const PORT_DIGITS_MAX: usize = 5;
const OUTPUT_THREAD: &str = "backend-output";

#[derive(Debug, PartialEq, Eq)]
pub enum Piece {
    Port(u16),
    BadPort,
    Stray,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PortReport {
    Port(u16),
    BadPortLine,
    Ended,
}

pub fn classify(line: &[u8]) -> Piece {
    let Some(rest) = line.strip_prefix(PORT_LINE_PREFIX) else {
        return Piece::Stray;
    };
    let rest = rest.strip_suffix(b"\n").unwrap_or(rest);
    let digits = rest.strip_suffix(b"\r").unwrap_or(rest);
    let has_port_digits = !digits.is_empty()
        && digits.len() <= PORT_DIGITS_MAX
        && digits.iter().all(u8::is_ascii_digit);
    if !has_port_digits {
        return Piece::BadPort;
    }
    let mut value: u32 = 0;
    for digit in digits {
        value = value * 10 + u32::from(digit - b'0');
    }
    match u16::try_from(value) {
        Ok(0) | Err(_) => Piece::BadPort,
        Ok(port) => Piece::Port(port),
    }
}

// A piece is a line, or one chunk of a line longer than CHUNK_LIMIT_BYTES. Only a whole line can be
// the port line: a chunk of a longer one is stray whatever it holds.
pub fn next_piece(
    reader: &mut impl BufRead,
    is_mid_line: &mut bool,
    chunk: &mut Vec<u8>,
) -> io::Result<Option<Piece>> {
    chunk.clear();
    let read = reader
        .by_ref()
        .take(CHUNK_LIMIT_BYTES)
        .read_until(b'\n', chunk)?;
    if read == 0 {
        return Ok(None);
    }
    let has_line_end = chunk.ends_with(b"\n");
    let is_whole_line = !*is_mid_line && has_line_end;
    *is_mid_line = !has_line_end;
    if !is_whole_line {
        return Ok(Some(Piece::Stray));
    }
    Ok(Some(classify(chunk)))
}

pub fn follow_output(
    stdout: impl Read + Send + 'static,
    journal: File,
) -> io::Result<Receiver<PortReport>> {
    // At most one report is sent, so a channel of one never blocks the thread.
    let (sender, receiver) = mpsc::sync_channel(1);
    thread::Builder::new()
        .name(OUTPUT_THREAD.to_owned())
        .spawn(move || follow(stdout, journal, &sender))?;
    Ok(receiver)
}

// Reads on after the report until the output ends: a backend whose stdout pipe is full stops at
// its next write.
fn follow(stdout: impl Read, mut journal: File, sender: &SyncSender<PortReport>) {
    let mut reader = BufReader::new(stdout);
    let mut is_mid_line = false;
    let mut chunk = Vec::new();
    let mut is_reported = false;
    loop {
        let piece = match next_piece(&mut reader, &mut is_mid_line, &mut chunk) {
            Ok(Some(piece)) => piece,
            Ok(None) => break,
            Err(error) => {
                let note = format!("the backend's output could not be read: {error}");
                write_note(&journal, &note);
                break;
            }
        };
        let report = if is_reported { None } else { report_of(&piece) };
        let is_port_report = matches!(report, Some(PortReport::Port(_)));
        if !is_port_report {
            // A chunk that cannot be written is dropped: there is no other place to tell it, and
            // the output must still be read.
            let _ = journal.write_all(&chunk);
        }
        if let Some(report) = report {
            is_reported = true;
            send(sender, report);
        }
    }
    if !is_reported {
        send(sender, PortReport::Ended);
    }
}

fn report_of(piece: &Piece) -> Option<PortReport> {
    match piece {
        Piece::Port(port) => Some(PortReport::Port(*port)),
        Piece::BadPort => Some(PortReport::BadPortLine),
        Piece::Stray => None,
    }
}

// The launch may have stopped waiting, and then nobody needs the report.
fn send(sender: &SyncSender<PortReport>, report: PortReport) {
    let _ = sender.send(report);
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::io::Cursor;
    use std::path::PathBuf;
    use std::sync::mpsc::RecvTimeoutError;
    use std::time::{Duration, Instant};

    use super::*;
    use crate::test::test_folder::TestFolder;

    const REPORT_LIMIT: Duration = Duration::from_secs(5);
    const LONG_OUTPUT_BYTES: u64 = 64 * 1024 * 1024;
    const LONG_OUTPUT_LIMIT: Duration = Duration::from_secs(2);

    fn pieces(output: impl Read) -> Vec<Piece> {
        let mut reader = BufReader::new(output);
        let mut is_mid_line = false;
        let mut chunk = Vec::new();
        let mut pieces = Vec::new();
        while let Some(piece) = next_piece(&mut reader, &mut is_mid_line, &mut chunk)
            .expect("the output could not be read")
        {
            pieces.push(piece);
        }
        pieces
    }

    fn chunk_of(byte: u8) -> Vec<u8> {
        let length = usize::try_from(CHUNK_LIMIT_BYTES).expect("a chunk's length fits in memory");
        vec![byte; length]
    }

    fn follow_into_journal(
        folder: &TestFolder,
        output: &'static [u8],
    ) -> (Receiver<PortReport>, PathBuf) {
        let journal_path = folder.path().join("journal.log");
        let journal = File::create(&journal_path).expect("the journal could not be created");
        let reports = follow_output(Cursor::new(output), journal).expect("no output thread");
        (reports, journal_path)
    }

    #[test]
    fn a_port_line_gives_the_port() {
        let cases: [(&[u8], u16); 4] = [
            (b"MYTHORI_PORT=49152\n", 49152),
            (b"MYTHORI_PORT=49152\r\n", 49152),
            (b"MYTHORI_PORT=65535\n", 65535),
            (b"MYTHORI_PORT=00080\n", 80),
        ];
        for (line, port) in cases {
            assert_eq!(pieces(line), [Piece::Port(port)], "{}", line.escape_ascii());
        }
    }

    #[test]
    fn a_malformed_port_line_is_bad() {
        let lines: &[&[u8]] = &[
            b"MYTHORI_PORT=0\n",
            b"MYTHORI_PORT=65536\n",
            b"MYTHORI_PORT=\n",
            b"MYTHORI_PORT=port\n",
            b"MYTHORI_PORT=+80\n",
            b"MYTHORI_PORT=-80\n",
            b"MYTHORI_PORT= 80\n",
            b"MYTHORI_PORT=80 \n",
            b"MYTHORI_PORT=8 0\n",
            b"MYTHORI_PORT=000080\n",
            b"MYTHORI_PORT=80\r\r\n",
            b"MYTHORI_PORT=8\x000\n",
            // eight and zero in Arabic-Indic digits
            b"MYTHORI_PORT=\xd9\xa8\xd9\xa0\n",
        ];
        for line in lines {
            assert_eq!(pieces(*line), [Piece::BadPort], "{}", line.escape_ascii());
        }
    }

    #[test]
    fn a_line_that_only_resembles_a_port_line_is_stray() {
        let lines: &[&[u8]] = &[
            b" MYTHORI_PORT=80\n",
            b"listening MYTHORI_PORT=80\n",
            b"\xef\xbb\xbfMYTHORI_PORT=80\n",
            b"mythori_port=80\n",
            b"\n",
            b"\xff\xfe\n",
        ];
        for line in lines {
            assert_eq!(pieces(*line), [Piece::Stray], "{}", line.escape_ascii());
        }
    }

    #[test]
    fn a_port_line_cut_by_the_end_of_output_is_stray() {
        let output: &[u8] = b"MYTHORI_PORT=80";
        assert_eq!(pieces(output), [Piece::Stray]);
    }

    #[test]
    fn every_chunk_of_an_overlong_line_is_stray() {
        let mut port_in_the_tail = chunk_of(b'x');
        port_in_the_tail.extend_from_slice(b"MYTHORI_PORT=7\n");
        let mut prefix_at_the_head = PORT_LINE_PREFIX.to_vec();
        prefix_at_the_head.extend(chunk_of(b'1'));
        prefix_at_the_head.push(b'\n');

        for long_line in [port_in_the_tail, prefix_at_the_head] {
            let mut output = long_line;
            output.extend_from_slice(b"MYTHORI_PORT=8\n");
            let expected = [Piece::Stray, Piece::Stray, Piece::Port(8)];
            assert_eq!(pieces(output.as_slice()), expected);
        }
    }

    #[test]
    fn sixty_four_megabytes_without_a_newline_are_read_in_time() {
        let output = io::repeat(b'x').take(LONG_OUTPUT_BYTES);
        let started = Instant::now();

        let pieces = pieces(output);

        let elapsed = started.elapsed();
        let chunks = usize::try_from(LONG_OUTPUT_BYTES / CHUNK_LIMIT_BYTES).expect("a count fits");
        assert_eq!(pieces.len(), chunks);
        assert!(pieces.iter().all(|piece| *piece == Piece::Stray));
        assert!(elapsed < LONG_OUTPUT_LIMIT, "read in {elapsed:?}");
    }

    #[test]
    fn the_port_is_reported_once_and_the_rest_reaches_the_journal() {
        let folder = TestFolder::new();
        let output = b"starting\nMYTHORI_PORT=49152\nMYTHORI_PORT=49153\nlistening\n";

        let (reports, journal_path) = follow_into_journal(&folder, output);

        assert_eq!(
            reports.recv_timeout(REPORT_LIMIT),
            Ok(PortReport::Port(49152))
        );
        assert_eq!(
            reports.recv_timeout(REPORT_LIMIT),
            Err(RecvTimeoutError::Disconnected)
        );
        let journal = fs::read(&journal_path).expect("the journal could not be read");
        assert_eq!(journal, b"starting\nMYTHORI_PORT=49153\nlistening\n");
    }

    #[test]
    fn the_end_of_output_before_a_port_is_reported() {
        let folder = TestFolder::new();
        let output = b"starting\nfailed";

        let (reports, journal_path) = follow_into_journal(&folder, output);

        assert_eq!(reports.recv_timeout(REPORT_LIMIT), Ok(PortReport::Ended));
        assert_eq!(
            reports.recv_timeout(REPORT_LIMIT),
            Err(RecvTimeoutError::Disconnected)
        );
        let journal = fs::read(&journal_path).expect("the journal could not be read");
        assert_eq!(journal, output);
    }

    #[test]
    fn a_bad_port_line_is_reported_and_kept_in_the_journal() {
        let folder = TestFolder::new();
        let output = b"MYTHORI_PORT=port\nMYTHORI_PORT=80\n";

        let (reports, journal_path) = follow_into_journal(&folder, output);

        assert_eq!(
            reports.recv_timeout(REPORT_LIMIT),
            Ok(PortReport::BadPortLine)
        );
        assert_eq!(
            reports.recv_timeout(REPORT_LIMIT),
            Err(RecvTimeoutError::Disconnected)
        );
        let journal = fs::read(&journal_path).expect("the journal could not be read");
        assert_eq!(journal, output);
    }
}
