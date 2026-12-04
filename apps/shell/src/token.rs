// 256 bits: no program on the machine can guess it by trying the port.
const TOKEN_BYTES: usize = 32;

pub fn launch_token() -> Result<String, getrandom::Error> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes)?;
    Ok(lower_hex(&bytes))
}

pub(crate) fn lower_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN_CHARACTERS: usize = 64;

    #[test]
    fn a_token_is_64_lower_case_hex_characters() {
        let token = launch_token().expect("no token");
        assert_eq!(token.len(), TOKEN_CHARACTERS, "{token}");
        let is_lower_case_hex = token
            .chars()
            .all(|character| matches!(character, '0'..='9' | 'a'..='f'));
        assert!(is_lower_case_hex, "{token}");
    }

    #[test]
    fn two_tokens_differ() {
        let first = launch_token().expect("no first token");
        let second = launch_token().expect("no second token");
        assert_ne!(first, second);
    }
}
