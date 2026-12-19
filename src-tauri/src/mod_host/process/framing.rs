use std::io::{self, Read, Write};

pub(crate) const MAX_PAYLOAD: usize = 65_536;

pub(crate) fn read_frame<R: Read>(source: &mut R) -> io::Result<Option<String>> {
    let mut header = [0; 4];
    loop {
        match source.read(&mut header[..1]) {
            Ok(0) => return Ok(None),
            Ok(_) => break,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    source.read_exact(&mut header[1..])?;
    let len = u32::from_be_bytes(header) as usize;
    check_length(len)?;
    let mut payload = vec![0; len];
    source.read_exact(&mut payload)?;
    String::from_utf8(payload)
        .map(Some)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

pub(crate) fn write_frame<W: Write>(sink: &mut W, payload: &str) -> io::Result<()> {
    check_length(payload.len())?;
    sink.write_all(&(payload.len() as u32).to_be_bytes())?;
    sink.write_all(payload.as_bytes())
}

fn check_length(len: usize) -> io::Result<()> {
    if !(1..=MAX_PAYLOAD).contains(&len) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid process frame length",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{self, Cursor, Read};

    fn assert_read_error(source: &mut impl Read, kind: io::ErrorKind) {
        assert_eq!(read_frame(source).unwrap_err().kind(), kind);
    }

    #[test]
    fn frame_bounds_and_end_of_stream() {
        for (len, header) in [(1, [0, 0, 0, 1]), (65_536, [0, 1, 0, 0])] {
            let text = "x".repeat(len);
            let mut wire = Vec::new();
            write_frame(&mut wire, &text).unwrap();
            assert_eq!(&wire[..4], &header);
            assert_eq!(&wire[4..], text.as_bytes());
            let mut source = wire.as_slice();
            assert_eq!(read_frame(&mut source).unwrap(), Some(text));
            assert_eq!(read_frame(&mut source).unwrap(), None);
        }
    }

    #[test]
    fn invalid_lengths_do_not_read_a_payload_or_write_a_header() {
        for len in [0u32, 65_537] {
            let mut wire = Cursor::new([len.to_be_bytes().as_slice(), b"x"].concat());
            assert_read_error(&mut wire, io::ErrorKind::InvalidData);
            assert_eq!(wire.position(), 4);
            let mut out = Vec::new();
            assert_eq!(
                write_frame(&mut out, &"x".repeat(len as usize))
                    .unwrap_err()
                    .kind(),
                io::ErrorKind::InvalidData
            );
            assert!(out.is_empty());
        }
    }

    #[test]
    fn truncated_frames_are_not_clean_eof() {
        for wire in [b"\0".as_slice(), b"\0\0\0", b"\0\0\0\x02x"] {
            assert_read_error(&mut &wire[..], io::ErrorKind::UnexpectedEof);
        }
    }

    #[test]
    fn invalid_utf8_is_fatal() {
        assert_read_error(
            &mut b"\0\0\0\x01\xff".as_slice(),
            io::ErrorKind::InvalidData,
        );
    }

    #[test]
    fn read_tolerates_short_reads_across_concatenated_frames() {
        struct Bytewise<'a>(&'a [u8]);
        impl Read for Bytewise<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                let limit = buf.len().min(1);
                self.0.read(&mut buf[..limit])
            }
        }
        let mut source = Bytewise(b"\0\0\0\x02\xc3\xa9\0\0\0\x01x");
        assert_eq!(read_frame(&mut source).unwrap().as_deref(), Some("é"));
        assert_eq!(read_frame(&mut source).unwrap().as_deref(), Some("x"));
        assert_eq!(read_frame(&mut source).unwrap(), None);
    }
}
