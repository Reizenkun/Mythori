#[cfg(not(debug_assertions))]
compile_error!(
    "the dev-bridge feature opens an unauthenticated control socket and must never be compiled in a release profile"
);

// The crate listens on every address by default. Its socket refuses a browser's handshake but still
// has no password, and it runs any code in the window and any command of the shell, so it stays on
// this machine.
const BIND_ADDRESS: &str = "127.0.0.1";

fn builder() -> tauri_plugin_mcp_bridge::Builder {
    tauri_plugin_mcp_bridge::Builder::new().bind_address(BIND_ADDRESS)
}

pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    builder().build()
}

// The test lives here and not in tests/: on Windows an integration test that links tauri cannot
// start, because only the binary and its unit tests get the manifest for the common controls.
#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::thread;
    use std::time::{Duration, Instant};

    use super::*;

    const ANSWER_TIMEOUT: Duration = Duration::from_secs(5);
    const RETRY_PAUSE: Duration = Duration::from_millis(50);
    const SWITCHING_PROTOCOLS: u16 = 101;
    const FORBIDDEN: u16 = 403;
    const STATUS_LINE_BYTES: usize = 64;
    const LINE_END: &[u8] = b"\r\n";
    // A browser adds one of these to every WebSocket handshake and a page cannot remove it; the
    // bridge's own client sends none.
    const BROWSER_HEADERS: [&str; 5] = [
        // a page
        "Origin: https://attacker.example",
        // a sandboxed frame, a file: or data: page
        "Origin: null",
        // a browser extension
        "Origin: chrome-extension://abcdefghijklmnop",
        // the same header in lower case
        "origin: https://attacker.example",
        // the old name of the header
        "Sec-WebSocket-Origin: https://attacker.example",
    ];

    fn free_port() -> u16 {
        let listener = TcpListener::bind((BIND_ADDRESS, 0)).expect("no free port on the address");
        listener
            .local_addr()
            .expect("the free port cannot be read")
            .port()
    }

    fn handshake_status(port: u16, extra_header: Option<&str>) -> std::io::Result<u16> {
        let mut stream = TcpStream::connect((BIND_ADDRESS, port))?;
        stream.set_read_timeout(Some(ANSWER_TIMEOUT))?;
        let mut request = format!(
            "GET / HTTP/1.1\r\nHost: {BIND_ADDRESS}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n"
        );
        if let Some(header) = extra_header {
            request.push_str(header);
            request.push_str("\r\n");
        }
        request.push_str("\r\n");
        stream.write_all(request.as_bytes())?;

        read_status(&mut stream)
    }

    // A read may return only part of the answer, so the reader goes on until the line ends.
    fn read_status(answer: &mut impl Read) -> std::io::Result<u16> {
        let mut line = Vec::with_capacity(STATUS_LINE_BYTES);
        let mut piece = [0u8; STATUS_LINE_BYTES];
        loop {
            let line_end = line
                .windows(LINE_END.len())
                .position(|bytes| bytes == LINE_END);
            if let Some(end) = line_end {
                return parse_status_line(&line[..end]);
            }
            let room = STATUS_LINE_BYTES - line.len();
            if room == 0 {
                let text = String::from_utf8_lossy(&line);
                let message = format!("no status line within {STATUS_LINE_BYTES} bytes: {text:?}");
                return Err(std::io::Error::other(message));
            }
            let read = answer.read(&mut piece[..room])?;
            if read == 0 {
                let text = String::from_utf8_lossy(&line);
                let message = format!("no status line before the answer ended: {text:?}");
                return Err(std::io::Error::other(message));
            }
            line.extend_from_slice(&piece[..read]);
        }
    }

    fn parse_status_line(line: &[u8]) -> std::io::Result<u16> {
        let text = String::from_utf8_lossy(line);
        text.split(' ')
            .nth(1)
            .and_then(|code| code.parse().ok())
            .ok_or_else(|| std::io::Error::other(format!("no status line in {text:?}")))
    }

    #[test]
    fn the_bridge_accepts_a_plain_client_and_refuses_a_browser() {
        let port = free_port();
        let _app = tauri::test::mock_builder()
            .plugin(builder().base_port(port).build())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("the mock application with the bridge did not start");

        let deadline = Instant::now() + ANSWER_TIMEOUT;
        let plain_status = loop {
            match handshake_status(port, None) {
                Ok(status) => break status,
                Err(error) if Instant::now() >= deadline => {
                    panic!("the bridge did not answer on port {port}: {error}")
                }
                Err(_) => thread::sleep(RETRY_PAUSE),
            }
        };
        assert_eq!(
            plain_status, SWITCHING_PROTOCOLS,
            "a client without an Origin header"
        );

        for header in BROWSER_HEADERS {
            let status = handshake_status(port, Some(header))
                .unwrap_or_else(|error| panic!("no answer to `{header}`: {error}"));
            assert_eq!(status, FORBIDDEN, "{header}");
        }
    }

    // Gives its bytes one piece per read, as a socket may.
    struct PiecesReader {
        pieces: Vec<&'static [u8]>,
    }

    impl Read for PiecesReader {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            if self.pieces.is_empty() {
                return Ok(0);
            }
            let piece = self.pieces.remove(0);
            buffer[..piece.len()].copy_from_slice(piece);
            Ok(piece.len())
        }
    }

    #[test]
    fn a_status_line_split_over_two_reads_is_read_whole() {
        let mut answer = PiecesReader {
            pieces: vec![b"HTTP/1.1 40", b"3 Forbidden\r\n"],
        };
        assert_eq!(read_status(&mut answer).expect("a status"), FORBIDDEN);
    }

    #[test]
    fn an_answer_that_ends_inside_the_status_line_is_an_error() {
        let mut answer = PiecesReader {
            pieces: vec![b"HTTP/1.1 40"],
        };
        let error = read_status(&mut answer).expect_err("an answer without a line end");
        assert!(error.to_string().contains("no status line"), "{error}");
    }
}
