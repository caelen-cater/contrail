//! What travels on the data channel of a file cast (PROTOCOL.md section 13).

use contrail_core::{cbor::Map, text::cut};

use crate::{
    error::ContrailError,
    number::{signed, unsigned},
};

const HEADER: usize = 5;
/// One message has at most 16 KiB, header included.
const MAX_DATA: usize = 16_384 - HEADER;

/// The label of the data channel, which the sender opens as reliable and ordered.
#[uniffi::export]
pub fn file_channel_label() -> String {
    "contrail.file.1".to_owned()
}

/// The most bytes that one `FileRequest.Read` may ask for: 4 MiB.
#[uniffi::export]
pub fn file_read_limit() -> i32 {
    4 * 1024 * 1024
}

/// The most bytes of a file that fit in one `FileReply.Data`, so that the message with
/// its header stays within 16 KiB.
#[uniffi::export]
pub fn file_data_limit() -> i32 {
    const { MAX_DATA as i32 }
}

/// What a receiver asks for on the file channel.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum FileRequest {
    /// Send a part of a file. The answer is any number of `Data`, then `End`, or
    /// `Failed` at any point.
    Read {
        /// Names this read, from 0 to 4294967295, and is never used again in the
        /// session.
        id: i64,
        /// The `id` in the media source.
        file: i64,
        /// Where to start, in bytes.
        offset: i64,
        /// How many bytes, up to `file_read_limit`.
        length: i64,
    },
    /// Stop answering a read.
    Cancel {
        /// The read.
        id: i64,
    },
    /// Something from a later version. Ignore it.
    Other {
        /// The word for it in the protocol.
        name: String,
    },
}

/// What a sender answers on the file channel.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum FileReply {
    /// The next bytes of a read.
    Data {
        /// The read.
        id: i64,
        /// Up to `file_data_limit` bytes.
        data: Vec<u8>,
    },
    /// The read is complete, or the file ends here.
    End {
        /// The read.
        id: i64,
    },
    /// The read cannot be finished.
    Failed {
        /// The read.
        id: i64,
        /// Plain English, for logs.
        detail: String,
    },
    /// Something from a later version. Ignore it.
    Other {
        /// The read.
        id: i64,
    },
}

/// Writes a request, on a receiver. Fails when a number is out of range.
#[uniffi::export]
pub fn encode_file_request(request: FileRequest) -> Result<Vec<u8>, ContrailError> {
    let map = match request {
        FileRequest::Read {
            id,
            file,
            offset,
            length,
        } => {
            if file < 0 || offset < 0 || !is_length(length) {
                return Err(ContrailError::InvalidFileMessage);
            }
            Map::new()
                .with("op", "read")
                .with("id", u64::from(read_id(id)?))
                .with("file", unsigned(file))
                .with("off", unsigned(offset))
                .with("len", unsigned(length))
        }
        FileRequest::Cancel { id } => Map::new()
            .with("op", "cancel")
            .with("id", u64::from(read_id(id)?)),
        FileRequest::Other { .. } => return Err(ContrailError::InvalidFileMessage),
    };
    Ok(map.encode())
}

/// Reads a request, on a sender.
#[uniffi::export]
pub fn read_file_request(data: Vec<u8>) -> Result<FileRequest, ContrailError> {
    let map = Map::decode(&data).map_err(|_| ContrailError::InvalidFileMessage)?;
    let number = |key: &str| {
        map.uint(key)
            .map(signed)
            .map_err(|_| ContrailError::InvalidFileMessage)
    };
    let id = || read_id(number("id")?).map(i64::from);
    match map.text("op") {
        Ok("read") => {
            let length = number("len")?;
            if !is_length(length) {
                return Err(ContrailError::InvalidFileMessage);
            }
            Ok(FileRequest::Read {
                id: id()?,
                file: number("file")?,
                offset: number("off")?,
                length,
            })
        }
        Ok("cancel") => Ok(FileRequest::Cancel { id: id()? }),
        Ok(name) => Ok(FileRequest::Other {
            name: name.to_owned(),
        }),
        Err(_) => Err(ContrailError::InvalidFileMessage),
    }
}

/// Writes an answer, on a sender. Fails when a number is out of range or there is too
/// much data.
#[uniffi::export]
pub fn encode_file_reply(reply: FileReply) -> Result<Vec<u8>, ContrailError> {
    let (id, kind, data) = match reply {
        FileReply::Data { id, data } => (id, 0, data),
        FileReply::End { id } => (id, 1, Vec::new()),
        FileReply::Failed { id, detail } => (id, 2, cut(&detail, MAX_DATA).as_bytes().to_vec()),
        FileReply::Other { .. } => return Err(ContrailError::InvalidFileMessage),
    };
    if data.len() > MAX_DATA {
        return Err(ContrailError::InvalidFileMessage);
    }
    let mut out = Vec::with_capacity(HEADER + data.len());
    out.extend_from_slice(&read_id(id)?.to_be_bytes());
    out.push(kind);
    out.extend_from_slice(&data);
    Ok(out)
}

/// Reads an answer, on a receiver.
#[uniffi::export]
pub fn read_file_reply(data: Vec<u8>) -> Result<FileReply, ContrailError> {
    let [a, b, c, d, kind, rest @ ..] = data.as_slice() else {
        return Err(ContrailError::InvalidFileMessage);
    };
    let id = i64::from(u32::from_be_bytes([*a, *b, *c, *d]));
    Ok(match kind {
        0 => FileReply::Data {
            id,
            data: rest.to_vec(),
        },
        1 => FileReply::End { id },
        2 => FileReply::Failed {
            id,
            detail: String::from_utf8_lossy(rest).into_owned(),
        },
        _ => FileReply::Other { id },
    })
}

fn read_id(id: i64) -> Result<u32, ContrailError> {
    u32::try_from(id).map_err(|_| ContrailError::InvalidFileMessage)
}

fn is_length(length: i64) -> bool {
    (1..=i64::from(file_read_limit())).contains(&length)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn requests_are_the_cbor_of_the_specification() {
        let request = FileRequest::Read {
            id: 7,
            file: 1,
            offset: 65_536,
            length: 1_024,
        };
        let bytes = encode_file_request(request.clone()).unwrap();
        // Written out by hand from RFC 8949.
        let expected = b"\xa5\x62id\x07\x62op\x64read\x63len\x19\x04\x00\x63off\x1a\x00\x01\x00\x00\x64file\x01";
        assert_eq!(bytes, expected);
        assert_eq!(read_file_request(bytes), Ok(request));
        let cancel = FileRequest::Cancel { id: 4_294_967_295 };
        let bytes = encode_file_request(cancel.clone()).unwrap();
        assert_eq!(read_file_request(bytes), Ok(cancel));
    }

    #[test]
    fn requests_out_of_range_are_refused() {
        let read = |id, file, offset, length| {
            encode_file_request(FileRequest::Read {
                id,
                file,
                offset,
                length,
            })
        };
        assert!(read(1, 1, 0, 4_194_304).is_ok());
        for (id, file, offset, length) in [
            (-1, 1, 0, 1),
            (4_294_967_296, 1, 0, 1),
            (1, -1, 0, 1),
            (1, 1, -1, 1),
            (1, 1, 0, 0),
            (1, 1, 0, 4_194_305),
        ] {
            assert!(read(id, file, offset, length).is_err());
        }
        let bytes = Map::new().with("op", "write").with("id", 1).encode();
        assert_eq!(
            read_file_request(bytes),
            Ok(FileRequest::Other {
                name: "write".to_owned()
            })
        );
        for bytes in [
            Vec::new(),
            Map::new().encode(),
            Map::new().with("op", "read").encode(),
        ] {
            assert!(read_file_request(bytes).is_err());
        }
    }

    #[test]
    fn replies_have_an_id_and_a_kind_in_front() {
        let data = FileReply::Data {
            id: 258,
            data: vec![9, 8],
        };
        let bytes = encode_file_reply(data.clone()).unwrap();
        assert_eq!(bytes, [0, 0, 1, 2, 0, 9, 8]);
        assert_eq!(read_file_reply(bytes), Ok(data));
        assert_eq!(
            read_file_reply(vec![0, 0, 0, 1, 1]),
            Ok(FileReply::End { id: 1 })
        );
        assert_eq!(
            read_file_reply(vec![0, 0, 0, 1, 2, b'n', b'o']),
            Ok(FileReply::Failed {
                id: 1,
                detail: "no".to_owned()
            })
        );
        assert_eq!(
            read_file_reply(vec![0, 0, 0, 1, 9]),
            Ok(FileReply::Other { id: 1 })
        );
        assert!(read_file_reply(vec![0, 0, 0, 1]).is_err());
        let most = vec![0; usize::try_from(file_data_limit()).unwrap()];
        let fits = FileReply::Data { id: 1, data: most };
        assert_eq!(encode_file_reply(fits).unwrap().len(), 16_384);
        let too_much = FileReply::Data {
            id: 1,
            data: vec![0; 16_380],
        };
        assert!(encode_file_reply(too_much).is_err());
    }
}
