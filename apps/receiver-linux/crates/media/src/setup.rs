//! Starting GStreamer, in every program that uses it.

/// To be called once, before anything else.
pub fn init() -> Result<(), gst::glib::Error> {
    #[cfg(windows)]
    use_our_own();
    gst::init()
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
