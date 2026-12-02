use std::io::{self, Read, Write};
use std::net::TcpStream;
use std::time::Duration;

const LOOPBACK_HOST: &str = "127.0.0.1";
const LAUNCH_TOKEN_HEADER: &str = "x-launch-token";
const ANSWER_LIMIT: Duration = Duration::from_secs(5);

// One request to the backend's health route, the way a program on this machine sends it: with the
// Host the backend expects and no Origin. The answer ends with the connection.
pub fn health_status(port: u16, token: Option<&str>) -> io::Result<u16> {
    let mut stream = TcpStream::connect((LOOPBACK_HOST, port))?;
    stream.set_read_timeout(Some(ANSWER_LIMIT))?;
    let mut request = format!(
        "GET /api/health HTTP/1.1\r\nHost: {LOOPBACK_HOST}:{port}\r\nConnection: close\r\n"
    );
    if let Some(token) = token {
        request.push_str(&format!("{LAUNCH_TOKEN_HEADER}: {token}\r\n"));
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes())?;

    let mut answer = Vec::new();
    stream.read_to_end(&mut answer)?;
    parse_status(&answer)
}

fn parse_status(answer: &[u8]) -> io::Result<u16> {
    let text = String::from_utf8_lossy(answer);
    text.split(' ')
        .nth(1)
        .and_then(|code| code.parse().ok())
        .ok_or_else(|| io::Error::other(format!("no status line in {text:?}")))
}
