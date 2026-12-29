//! The video: GStreamer's own Wayland sink, hung onto a surface of ours. The sink
//! hands its buffers to the compositor as they are, so a decoder's DMABufs can go
//! to the display without being drawn once more. Until our surface has a picture,
//! nothing that hangs on it is visible.

use std::sync::{Arc, Mutex, OnceLock};

use anyhow::Context;
use gst::glib;
use gst::glib::translate::UnsafeFrom;
use gst::prelude::*;
use gst_video::prelude::*;
use smithay_client_toolkit::reexports::client::protocol::wl_surface::WlSurface;
use smithay_client_toolkit::reexports::client::{Connection, Proxy};

use super::panels::View;
use crate::media::VideoOutput;

/// GStreamer keeps the address of the connection for as long as any of its objects
/// live, which is not something we can see. So the connection stays open until the
/// program ends.
static CONNECTION: OnceLock<Connection> = OnceLock::new();

const DISPLAY_CONTEXT: &str = "GstWlDisplayHandleContextType";
/// From here on the sink has the compositor turn what was filmed with an upright phone.
/// Before, it named a part of the turned picture that is not there, and the compositor ended
/// the connection.
const SINK_TURNS: (u32, u32, u32, u32) = (1, 24, 6, 0);

pub(super) struct Target {
    pub surface: WlSurface,
    pub view: View,
    /// The sink of the latest pipeline, to tell it when the display changes.
    pub sink: glib::WeakRef<gst::Element>,
}

/// Locked while the stage changes the surface as well: a new sink commits it from
/// the thread that makes the pipeline, and must not do so halfway through a change.
pub(super) type SharedTarget = Arc<Mutex<Target>>;

pub(super) struct KioskOutput {
    target: SharedTarget,
}

impl KioskOutput {
    pub fn new(connection: &Connection, target: SharedTarget) -> anyhow::Result<Self> {
        let _ = CONNECTION.set(connection.clone());
        if gst::ElementFactory::find("waylandsink").is_none() {
            anyhow::bail!(
                "the GStreamer element waylandsink is missing. It is in gstreamer1.0-plugins-bad"
            );
        }
        Ok(Self { target })
    }
}

impl VideoOutput for KioskOutput {
    fn sink(&self) -> anyhow::Result<gst::Element> {
        let display = CONNECTION
            .get()
            .context("there is no display")?
            .backend()
            .display_ptr();
        let sink = gst::ElementFactory::make("waylandsink").build()?;
        sink.set_context(&display_context(display.cast()));

        let mut target = self
            .target
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let overlay = sink
            .dynamic_cast_ref::<gst_video::VideoOverlay>()
            .context("waylandsink cannot draw into a window")?;
        // SAFETY: the surface is never destroyed while the stage runs, and it belongs to
        // the connection given above.
        unsafe { overlay.set_window_handle(target.surface.id().as_ptr() as usize) };
        overlay.set_render_rectangle(0, 0, target.view.width as i32, target.view.height as i32)?;
        target.sink = sink.downgrade();
        drop(target);

        // Compositors take the pictures of hardware decoders as they are, but none of
        // them takes the planar pictures of a software decoder from ordinary memory.
        let convert = gst::ElementFactory::make("videoconvert").build()?;
        let threads = std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(4) as u32;
        convert.set_property("n-threads", threads);
        let mut parts = vec![convert, sink];
        if gst::version() >= SINK_TURNS {
            parts[1].set_property_from_str("rotate-method", "auto");
        } else {
            // The processor does it then, and what a decoder gives is turned with a third of
            // the work that the converted picture would take.
            let turn = gst::ElementFactory::make("videoflip")
                .property_from_str("video-direction", "auto")
                .build()?;
            parts.insert(0, turn);
        }
        let bin = glib::Object::new::<sink_bin::SinkBin>();
        bin.set_up(&parts)?;
        Ok(bin.upcast())
    }
}

pub(super) fn resize(target: &Target) {
    if let Some(overlay) = target
        .sink
        .upgrade()
        .and_then(|sink| sink.dynamic_cast::<gst_video::VideoOverlay>().ok())
    {
        let _ =
            overlay.set_render_rectangle(0, 0, target.view.width as i32, target.view.height as i32);
    }
}

/// The same as `gst_wl_display_handle_context_new`, which has no Rust binding.
fn display_context(display: *mut std::ffi::c_void) -> gst::Context {
    let mut context = gst::Context::new(DISPLAY_CONTEXT, true);
    let value = glib::Value::from_type(glib::Type::POINTER);
    // SAFETY: the value was just made to hold a pointer, and the connection it points
    // to can be used from any thread and is never closed.
    let value = unsafe {
        glib::gobject_ffi::g_value_set_pointer(value.as_ptr(), display);
        glib::SendValue::unsafe_from(value.into_raw())
    };
    if let Some(context) = context.get_mut() {
        context.structure_mut().set_value("display", value);
    }
    context
}

mod sink_bin {
    //! A converter and the sink in one element, and what turns the pictures, which lets the settings of the
    //! sink through. Whoever builds the pipeline decides whether it follows the clock.

    use super::*;
    use gst::subclass::prelude::*;
    use std::sync::LazyLock;

    mod imp {
        use super::*;

        #[derive(Default)]
        pub struct SinkBin {
            pub sink: OnceLock<gst::Element>,
        }

        #[glib::object_subclass]
        impl ObjectSubclass for SinkBin {
            const NAME: &'static str = "ContrailSinkBin";
            type Type = super::SinkBin;
            type ParentType = gst::Bin;
        }

        impl ObjectImpl for SinkBin {
            fn properties() -> &'static [glib::ParamSpec] {
                static PROPERTIES: LazyLock<Vec<glib::ParamSpec>> = LazyLock::new(|| {
                    ["sync", "async"]
                        .map(|name| {
                            glib::ParamSpecBoolean::builder(name)
                                .default_value(true)
                                .build()
                        })
                        .into()
                });
                &PROPERTIES
            }

            fn set_property(&self, _: usize, value: &glib::Value, property: &glib::ParamSpec) {
                if let Some(sink) = self.sink.get() {
                    sink.set_property_from_value(property.name(), value);
                }
            }

            fn property(&self, _: usize, property: &glib::ParamSpec) -> glib::Value {
                self.sink.get().map_or_else(
                    || true.to_value(),
                    |sink| sink.property_value(property.name()),
                )
            }
        }

        impl GstObjectImpl for SinkBin {}
        impl ElementImpl for SinkBin {}
        impl BinImpl for SinkBin {}
    }

    glib::wrapper! {
        pub struct SinkBin(ObjectSubclass<imp::SinkBin>) @extends gst::Bin, gst::Element, gst::Object;
    }

    impl SinkBin {
        /// The last of them is the sink.
        pub fn set_up(&self, parts: &[gst::Element]) -> anyhow::Result<()> {
            self.add_many(parts)?;
            gst::Element::link_many(parts)?;
            let (Some(first), Some(sink)) = (parts.first(), parts.last()) else {
                anyhow::bail!("there is no sink");
            };
            let pad = first.static_pad("sink").context("the bin has no input")?;
            self.add_pad(&gst::GhostPad::with_target(&pad)?)?;
            let _ = self.imp().sink.set(sink.clone());
            Ok(())
        }
    }
}
