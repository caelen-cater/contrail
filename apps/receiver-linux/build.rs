fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    #[cfg(windows)]
    {
        const ICON: &str = "../desktop/icons/icon.ico";
        println!("cargo::rerun-if-changed={ICON}");
        winresource::WindowsResource::new()
            .set("FileDescription", "Contrail display")
            .set("ProductName", "Contrail")
            .set_icon(ICON)
            .compile()
            .expect("the icon goes into the program");
    }
}
