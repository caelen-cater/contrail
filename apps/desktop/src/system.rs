//! What Windows wants to know about us: that we start with it, open the links of displays,
//! and stand in the menu of a file. It is all in the part of the registry that belongs to
//! the person, so nothing here needs an administrator.

use std::path::Path;

use anyhow::Context;
use windows_registry::{CURRENT_USER, Key};
use windows_sys::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};
use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
use windows_sys::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// Where the Task Manager notes what somebody has switched off there.
const SWITCHED_OFF: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
const THEME: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
const CLASSES: &str = r"Software\Classes";
const NAME: &str = "Contrail";
const LINK: &str = "contrail";

pub fn start_with_windows(on: bool) -> anyhow::Result<()> {
    if !on {
        // It may not be there.
        let _ = CURRENT_USER.create(RUN)?.remove_value(NAME);
        return Ok(());
    }
    let program = std::env::current_exe()?;
    let line = format!("{} --hidden", quoted(&program)?);
    CURRENT_USER.create(RUN)?.set_string(NAME, line)?;
    let _ = CURRENT_USER.create(SWITCHED_OFF)?.remove_value(NAME);
    Ok(())
}

/// Puts us into the menu of the files that a display can show, and makes us the program
/// for `contrail://`. The installer calls this through `contrail --register`.
pub fn register() -> anyhow::Result<()> {
    let program = std::env::current_exe()?;
    write(&CURRENT_USER.create(CLASSES)?, &quoted(&program)?)?;
    tell_explorer();
    Ok(())
}

pub fn unregister() -> anyhow::Result<()> {
    start_with_windows(false)?;
    let classes = CURRENT_USER.create(CLASSES)?;
    let _ = classes.remove_tree(LINK);
    for ending in contrail_sender::kinds::endings() {
        let _ = classes.remove_tree(verb(ending));
    }
    tell_explorer();
    Ok(())
}

fn verb(ending: &str) -> String {
    format!(r"SystemFileAssociations\.{ending}\shell\SendToContrail")
}

fn write(classes: &Key, program: &str) -> anyhow::Result<()> {
    let open = format!("{program} \"%1\"");
    let icon = format!("{program},0");
    let link = classes.create(LINK)?;
    link.set_string("", "Link to a display")?;
    link.set_string("URL Protocol", "")?;
    link.create("DefaultIcon")?.set_string("", &icon)?;
    link.create(r"shell\open\command")?.set_string("", &open)?;
    for ending in contrail_sender::kinds::endings() {
        let verb = classes.create(verb(ending))?;
        verb.set_string("", "Send to Contrail")?;
        verb.set_string("Icon", &icon)?;
        verb.create("command")?.set_string("", &open)?;
    }
    Ok(())
}

fn quoted(program: &Path) -> anyhow::Result<String> {
    let program = program.to_str().context("the folder has a strange name")?;
    Ok(format!("\"{program}\""))
}

/// It would otherwise show the old menu until the next sign-in.
fn tell_explorer() {
    // SAFETY: this event takes no items.
    unsafe {
        SHChangeNotify(
            SHCNE_ASSOCCHANGED as i32,
            SHCNF_IDLIST,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
}

/// It has a setting of its own, apart from the one for windows.
pub fn taskbar_is_light() -> bool {
    CURRENT_USER
        .open(THEME)
        .and_then(|theme| theme.get_u32("SystemUsesLightTheme"))
        .is_ok_and(|light| light != 0)
}

pub fn has_battery() -> bool {
    /// "No system battery". Set in "unknown" as well, which has every bit.
    const NONE: u8 = 128;
    let mut power = SYSTEM_POWER_STATUS::default();
    // SAFETY: the call fills the structure that it is given.
    unsafe { GetSystemPowerStatus(&mut power) != 0 && power.BatteryFlag & NONE == 0 }
}

/// A program with windows has no terminal, also when it is started from one. This lets it
/// answer `--help` there.
pub fn use_the_terminal() {
    // SAFETY: the call takes a number, and fails where there is no terminal.
    unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_and_links_lead_to_the_program() {
        let place = format!(r"Software\Contrail-test-{}", std::process::id());
        let classes = CURRENT_USER.create(&place).unwrap();
        write(&classes, r#""C:\a b\contrail.exe""#).unwrap();
        let read = |key: &str| classes.open(key).unwrap().get_string("").unwrap();
        let open = r#""C:\a b\contrail.exe" "%1""#;
        assert_eq!(read(r"contrail\shell\open\command"), open);
        assert_eq!(read(&format!(r"{}\command", verb("mp4"))), open);
        let link = classes.open(LINK).unwrap();
        assert_eq!(link.get_string("URL Protocol").unwrap(), "");
        CURRENT_USER.remove_tree(&place).unwrap();
    }
}
