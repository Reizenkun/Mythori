use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

const HEALTH_PATH: &str = "/api/health";
const LAUNCH_TOKEN_HEADER: &str = "x-launch-token";
// For the connection, and for each read and each write after it.
const STEP_LIMIT: Duration = Duration::from_secs(30);

pub fn health_status(port: u16, token: Option<&str>) -> io::Result<u16> {
    let (status, _) = request(port, token, "GET", HEALTH_PATH, "")?;
    Ok(status)
}

// One request to the backend, the way a program on this machine sends it: with the Host the
// backend expects and no Origin. HTTP/1.0 has no chunks, so the answer's body comes as it is and
// ends with the connection. A body that is not empty is JSON.
pub fn request(
    port: u16,
    token: Option<&str>,
    method: &str,
    path: &str,
    body: &str,
) -> io::Result<(u16, String)> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, STEP_LIMIT)?;
    stream.set_read_timeout(Some(STEP_LIMIT))?;
    stream.set_write_timeout(Some(STEP_LIMIT))?;
    let mut message = format!("{method} {path} HTTP/1.0\r\nHost: {address}\r\n");
    if let Some(token) = token {
        message.push_str(&format!("{LAUNCH_TOKEN_HEADER}: {token}\r\n"));
    }
    if !body.is_empty() {
        let length = body.len();
        message.push_str(&format!(
            "Content-Type: application/json\r\nContent-Length: {length}\r\n"
        ));
    }
    message.push_str(&format!("\r\n{body}"));
    stream.write_all(message.as_bytes())?;

    let mut answer = Vec::new();
    stream.read_to_end(&mut answer)?;
    parse_answer(&answer)
}

fn parse_answer(answer: &[u8]) -> io::Result<(u16, String)> {
    let text = String::from_utf8_lossy(answer);
    text.split_once("\r\n\r\n")
        .and_then(|(head, body)| {
            let status = head.split(' ').nth(1)?.parse().ok()?;
            Some((status, body.to_owned()))
        })
        .ok_or_else(|| io::Error::other(format!("not a whole answer: {text:?}")))
}
