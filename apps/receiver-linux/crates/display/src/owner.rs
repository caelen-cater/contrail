//! Whether a program of the same person is at the other end of a connection from this
//! computer. Others who use it may see our page's address, but not use it.

use std::net::{IpAddr, SocketAddr};

/// `from` is their end. Our page connects over IPv4, so anything else is not ours.
pub fn is_ours(from: SocketAddr) -> bool {
    let IpAddr::V4(ip) = from.ip().to_canonical() else {
        return false;
    };
    system::is_ours(ip.octets(), from.port())
}

#[cfg(not(windows))]
mod system {
    use std::os::unix::fs::MetadataExt;

    pub fn is_ours(ip: [u8; 4], port: u16) -> bool {
        let wanted = format!("{:08X}:{port:04X}", u32::from_ne_bytes(ip));
        let table = std::fs::read_to_string("/proc/net/tcp").unwrap_or_default();
        let user = table.lines().find_map(|line| {
            let mut fields = line.split_whitespace();
            (fields.nth(1)? == wanted).then_some(())?;
            fields.nth(5)?.parse::<u32>().ok()
        });
        let me = std::fs::metadata("/proc/self").map(|me| me.uid()).ok();
        user.is_some() && user == me
    }
}

#[cfg(windows)]
mod system {
    use std::ffi::c_void;
    use std::ptr::null_mut;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_ALL,
    };
    use windows_sys::Win32::Networking::WinSock::AF_INET;
    use windows_sys::Win32::Security::{
        EqualSid, GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    pub fn is_ours(ip: [u8; 4], port: u16) -> bool {
        let Some(process) = process_of(ip, port) else {
            return false;
        };
        if process == std::process::id() {
            return true;
        }
        // SAFETY: the handle is closed by `Handle`, and none is given for a process that is gone.
        let theirs =
            unsafe { Handle::new(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process)) };
        let theirs = theirs.and_then(|process| User::of(process.0));
        // SAFETY: this handle stands for ourselves and is not to be closed.
        let ours = User::of(unsafe { GetCurrentProcess() });
        matches!((theirs, ours), (Some(theirs), Some(ours)) if theirs.is(&ours))
    }

    fn process_of(ip: [u8; 4], port: u16) -> Option<u32> {
        let table = tcp_table()?;
        let count = *table.first()? as usize;
        let wanted = (u32::from_ne_bytes(ip), u32::from(port.to_be()));
        let rows = &table[1..];
        const WORDS: usize = size_of::<MIB_TCPROW_OWNER_PID>() / 4;
        rows.as_chunks::<WORDS>()
            .0
            .iter()
            .take(count)
            .find_map(|row| {
                // State, our address and port, theirs, and the process.
                let [_, address, port, _, _, process] = *row;
                ((address, port & 0xffff) == wanted).then_some(process)
            })
    }

    /// The number of rows, and then the rows.
    fn tcp_table() -> Option<Vec<u32>> {
        let mut bytes = 0u32;
        // It grows while we look, so once is not always enough.
        for _ in 0..4 {
            let mut table = vec![0u32; (bytes as usize).div_ceil(4) + 1024];
            bytes = (table.len() * 4) as u32;
            // SAFETY: the buffer has the size that we say, and is aligned for the table.
            let failed = unsafe {
                GetExtendedTcpTable(
                    table.as_mut_ptr().cast::<c_void>(),
                    &mut bytes,
                    0,
                    u32::from(AF_INET),
                    TCP_TABLE_OWNER_PID_ALL,
                    0,
                )
            };
            if failed == 0 {
                return Some(table);
            }
        }
        None
    }

    struct Handle(HANDLE);

    impl Handle {
        fn new(handle: HANDLE) -> Option<Self> {
            (!handle.is_null()).then_some(Self(handle))
        }
    }

    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: it is ours, and nothing uses it any more.
            unsafe { CloseHandle(self.0) };
        }
    }

    /// A `TOKEN_USER` with the identifier that it points to, in memory of their own.
    struct User(Vec<u64>);

    impl User {
        fn of(process: HANDLE) -> Option<Self> {
            let mut token = null_mut();
            // SAFETY: `token` is only read when the call has filled it in.
            if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
                return None;
            }
            let token = Handle::new(token)?;
            let mut about = vec![0u64; 64];
            let mut length = 0;
            // SAFETY: the buffer has the size that we say, and is aligned for the structure.
            let done = unsafe {
                GetTokenInformation(
                    token.0,
                    TokenUser,
                    about.as_mut_ptr().cast(),
                    (about.len() * 8) as u32,
                    &mut length,
                )
            };
            (done != 0).then_some(Self(about))
        }

        fn is(&self, other: &Self) -> bool {
            let sid = |user: &Self| {
                // SAFETY: `of` had the buffer filled with this structure.
                unsafe { (*user.0.as_ptr().cast::<TOKEN_USER>()).User.Sid }
            };
            // SAFETY: both point into buffers that outlive the call.
            unsafe { EqualSid(sid(self), sid(other)) != 0 }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};

    #[test]
    fn a_connection_of_our_own_is_ours() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let _client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (_stream, from) = listener.accept().unwrap();
        assert!(is_ours(from));
        assert!(!is_ours("127.0.0.1:1".parse().unwrap()));
        assert!(!is_ours("[::1]:80".parse().unwrap()));
    }

    /// Another program of the same person, which is what the browser is.
    #[cfg(windows)]
    #[test]
    fn a_connection_of_another_program_of_ours_is_ours() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut other = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command"])
            .arg(format!(
                "$c = New-Object Net.Sockets.TcpClient('127.0.0.1', {port}); Start-Sleep 20"
            ))
            .spawn()
            .unwrap();
        let ours = listener.accept().map(|(_stream, from)| is_ours(from));
        other.kill().unwrap();
        other.wait().unwrap();
        assert!(ours.unwrap());
    }
}
