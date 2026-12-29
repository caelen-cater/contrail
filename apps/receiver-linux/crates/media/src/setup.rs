//! Starting GStreamer in every program that uses it, and tidying up after it.

use gst::prelude::*;

/// To be called once, before anything else.
pub fn init() -> Result<(), gst::glib::Error> {
    #[cfg(windows)]
    use_our_own();
    #[cfg(target_os = "linux")]
    crate::soup::load();
    gst::init()?;
    // It takes the place of a missing sound card, and the clock of a film goes by leaps of
    // some seconds with it. What GStreamer does without one is better: nothing, in time.
    if let Some(leaps) = gst::Registry::get().lookup_feature("openalsink") {
        leaps.set_rank(gst::Rank::NONE);
    }
    Ok(())
}

/// Gives back to the system what nothing uses any more. The allocator of most Linux systems
/// keeps for itself what it has had: after an evening of casts, more than a gigabyte that
/// decoded pictures were in.
pub fn give_back_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    std::thread::spawn(|| {
        // SAFETY: it looks at nothing but what is free, and other threads may go on.
        unsafe { libc::malloc_trim(0) }
    });
}

/// The installer puts GStreamer next to the program. Whoever has another one installed has
/// its plugins in the environment, and those may not go with ours. A program out of the
/// build folder has nothing next to it, and takes what there is.
#[cfg(windows)]
fn use_our_own() {
    let folder = std::env::current_exe()
        .ok()
        .and_then(|own| Some(own.parent()?.join("lib").join("gstreamer-1.0")));
    let Some(plugins) = folder.filter(|folder| folder.is_dir()) else {
        return;
    };
    let mut set = vec![("GST_PLUGIN_SYSTEM_PATH_1_0", plugins)];
    if let Some(own) = std::env::var_os("LOCALAPPDATA") {
        // What it has found out about the plugins, so that the next start is quicker.
        let folder = std::path::PathBuf::from(own).join("Contrail");
        let _ = std::fs::create_dir_all(&folder);
        set.push(("GST_REGISTRY_1_0", folder.join("plugins.bin")));
    }
    // SAFETY: on Windows other threads may read the environment while it changes.
    unsafe {
        for (name, value) in set {
            std::env::set_var(name, value);
        }
        for name in ["GST_PLUGIN_PATH_1_0", "GST_PLUGIN_PATH", "GST_REGISTRY"] {
            std::env::remove_var(name);
        }
    }
}
