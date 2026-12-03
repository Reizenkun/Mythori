use std::io;
use std::ptr;
use std::slice;

use windows::Win32::Foundation::{HLOCAL, LocalFree};
use windows::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};
use windows::core::PCWSTR;

const TOO_LONG: &str = "the bytes are too long for one call of Windows";

// Windows ties the protected bytes to the signed-in user: another user, or a copy of them on
// another machine, cannot read them back. No window may ask the user anything on the way.
pub fn protect(plain: &[u8]) -> io::Result<Vec<u8>> {
    let input = input_blob(plain)?;
    let mut output = OutputBlob::default();
    // SAFETY: `input` points into `plain`, borrowed through the call, with its own length, and
    // Windows only reads it. `output` takes the memory Windows allocates and frees it when dropped.
    unsafe {
        CryptProtectData(
            ptr::from_ref(&input),
            PCWSTR::null(),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            output.as_mut_ptr(),
        )
    }?;
    output.to_vec()
}

pub fn unprotect(blob: &[u8]) -> io::Result<Vec<u8>> {
    let input = input_blob(blob)?;
    let mut output = OutputBlob::default();
    // SAFETY: `input` points into `blob`, borrowed through the call, with its own length, and
    // Windows only reads it. `output` takes the memory Windows allocates and frees it when dropped.
    unsafe {
        CryptUnprotectData(
            ptr::from_ref(&input),
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            output.as_mut_ptr(),
        )
    }?;
    output.to_vec()
}

fn input_blob(bytes: &[u8]) -> io::Result<CRYPT_INTEGER_BLOB> {
    let length = u32::try_from(bytes.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, TOO_LONG))?;
    Ok(CRYPT_INTEGER_BLOB {
        cbData: length,
        pbData: bytes.as_ptr().cast_mut(),
    })
}

// The bytes Windows returns live in memory it allocated for the caller to free. The guard exists
// before the call, so the memory is freed on every path, the copy's failure included.
#[derive(Default)]
struct OutputBlob {
    blob: CRYPT_INTEGER_BLOB,
}

impl OutputBlob {
    fn as_mut_ptr(&mut self) -> *mut CRYPT_INTEGER_BLOB {
        ptr::from_mut(&mut self.blob)
    }

    fn to_vec(&self) -> io::Result<Vec<u8>> {
        if self.blob.pbData.is_null() {
            return Ok(Vec::new());
        }
        let length = usize::try_from(self.blob.cbData)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, TOO_LONG))?;
        // SAFETY: the pointer is not null, and Windows has filled the blob with memory of its
        // length, which stays allocated until this guard is dropped.
        let bytes = unsafe { slice::from_raw_parts(self.blob.pbData, length) };
        Ok(bytes.to_vec())
    }
}

impl Drop for OutputBlob {
    fn drop(&mut self) {
        if self.blob.pbData.is_null() {
            return;
        }
        let memory = HLOCAL(self.blob.pbData.cast());
        // A free that fails leaves the memory until the shell ends: a drop has no one to tell.
        // SAFETY: Windows allocated this memory for the blob, and nothing else frees it.
        let _ = unsafe { LocalFree(Some(memory)) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: &[u8; 32] = b"made-up bytes, never a real key!";

    #[test]
    fn protected_bytes_are_read_back() {
        let blob = protect(PLAIN).expect("the bytes could not be protected");

        let read = unprotect(&blob).expect("the blob could not be read");

        assert_eq!(read, PLAIN);
    }

    #[test]
    fn two_protections_of_the_same_bytes_differ() {
        let first = protect(PLAIN).expect("the first protection failed");
        let second = protect(PLAIN).expect("the second protection failed");

        assert_ne!(first, second);
    }

    #[test]
    fn garbage_is_an_error() {
        let result = unprotect(b"not a blob that Windows made");

        assert!(result.is_err(), "{result:?}");
    }

    #[test]
    fn an_empty_blob_is_an_error() {
        let result = unprotect(&[]);

        assert!(result.is_err(), "{result:?}");
    }
}
