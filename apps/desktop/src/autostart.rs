//! Starting with the desktop: a file that every Linux desktop reads, the portal for a
//! program in a sandbox, or a line in the registry of Windows.

#[cfg(target_os = "linux")]
use std::path::PathBuf;

#[cfg(target_os = "linux")]
use anyhow::Context;

#[cfg(target_os = "linux")]
const FILE: &str = "sh.contrail.Desktop.desktop";

#[cfg(target_os = "linux")]
pub fn set(on: bool) -> anyhow::Result<()> {
    if contrail_display::folders::in_flatpak() {
        return ask_the_desktop(on);
    }
    let path = folder().context("there is no home folder")?.join(FILE);
    if !on {
        return match std::fs::remove_file(&path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.into()),
            _ => Ok(()),
        };
    }
    std::fs::create_dir_all(path.parent().context("no folder")?)?;
    let program = std::env::current_exe()?;
    std::fs::write(&path, entry(&program.to_string_lossy()))?;
    Ok(())
}

/// From inside a sandbox. The desktop may ask the person.
#[cfg(target_os = "linux")]
fn ask_the_desktop(on: bool) -> anyhow::Result<()> {
    let ask = async move {
        let request = ashpd::desktop::background::Background::request()
            .reason("Contrail can then show something without being opened first")
            .auto_start(on)
            .command(["contrail", "--hidden"]);
        anyhow::Ok(request.send().await?.response()?.auto_start())
    };
    // The caller may be on a thread of the runtime that this would need.
    let asked = std::thread::spawn(move || {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?
            .block_on(ask)
    });
    let answer = asked.join().map_err(|_| anyhow::anyhow!("no answer"))??;
    anyhow::ensure!(answer == on, "the desktop said no");
    Ok(())
}

#[cfg(target_os = "linux")]
fn folder() -> Option<PathBuf> {
    let set = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    let folder = set.or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(".config")))?;
    Some(folder.join("autostart"))
}

#[cfg(target_os = "linux")]
fn entry(program: &str) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName=Contrail\nIcon=sh.contrail.Desktop\nExec={} --hidden\nTerminal=false\nX-GNOME-Autostart-enabled=true\n",
        quoted(program)
    )
}

/// The way the Desktop Entry Specification wants it.
#[cfg(target_os = "linux")]
fn quoted(word: &str) -> String {
    let mut out = String::from("\"");
    for c in word.chars() {
        match c {
            '"' | '`' | '$' | '\\' => {
                // Once for the quotes, and once for the string that they are in.
                out.push_str("\\\\");
                out.push(c);
            }
            '%' => out.push_str("%%"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(windows)]
pub use crate::system::start_with_windows as set;

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn a_strange_place_is_quoted() {
        assert_eq!(quoted("/usr/bin/contrail"), "\"/usr/bin/contrail\"");
        assert_eq!(quoted("/a b/100%/$x"), "\"/a b/100%%/\\\\$x\"");
        assert!(entry("/usr/bin/contrail").contains("\nExec=\"/usr/bin/contrail\" --hidden\n"));
    }
}
