//! What the compositor offers, and the one black pixel that is stretched into
//! everything black.

use anyhow::Context;
use smithay_client_toolkit::compositor::CompositorState;
use smithay_client_toolkit::dispatch2::Dispatch2;
use smithay_client_toolkit::reexports::client::globals::GlobalList;
use smithay_client_toolkit::reexports::client::protocol::{wl_buffer::WlBuffer, wl_shm};
use smithay_client_toolkit::reexports::client::{Connection, Proxy, QueueHandle};
use smithay_client_toolkit::reexports::protocols::ext::idle_notify::v1::client::ext_idle_notifier_v1::ExtIdleNotifierV1;
use smithay_client_toolkit::reexports::protocols::wp::single_pixel_buffer::v1::client::wp_single_pixel_buffer_manager_v1::WpSinglePixelBufferManagerV1;
use smithay_client_toolkit::reexports::protocols::wp::viewporter::client::wp_viewport::WpViewport;
use smithay_client_toolkit::reexports::protocols::wp::viewporter::client::wp_viewporter::WpViewporter;
use smithay_client_toolkit::reexports::protocols_wlr::layer_shell::v1::client::zwlr_layer_shell_v1::ZwlrLayerShellV1;
use smithay_client_toolkit::shm::Shm;
use smithay_client_toolkit::shm::slot::{Buffer, SlotPool};
use smithay_client_toolkit::subcompositor::SubcompositorState;

use super::Kiosk;

/// For objects that say nothing, or nothing of interest.
pub(super) struct NoEvents;

macro_rules! no_events {
    ($($interface:ty),*) => {$(
        impl Dispatch2<$interface, Kiosk> for NoEvents {
            fn event(&self, _: &mut Kiosk, _: &$interface, _: <$interface as Proxy>::Event, _: &Connection, _: &QueueHandle<Kiosk>) {}
        }
    )*};
}
no_events!(
    ZwlrLayerShellV1,
    WpViewporter,
    WpViewport,
    WpSinglePixelBufferManagerV1,
    WlBuffer,
    ExtIdleNotifierV1
);

pub(super) struct Globals {
    pub compositor: CompositorState,
    pub subcompositor: SubcompositorState,
    pub shm: Shm,
    pub shell: ZwlrLayerShellV1,
    pub viewporter: WpViewporter,
    pub idle: Option<ExtIdleNotifierV1>,
    pub black: Black,
}

impl Globals {
    pub fn bind(globals: &GlobalList, queue: &QueueHandle<Kiosk>) -> anyhow::Result<Self> {
        let compositor = CompositorState::bind(globals, queue)?;
        let subcompositor =
            SubcompositorState::bind(compositor.wl_compositor().clone(), globals, queue)?;
        let shm = Shm::bind(globals, queue)?;
        let shell = globals
            .bind(queue, 1..=4, NoEvents)
            .context("this compositor has no wlr-layer-shell. The kiosk is made for labwc")?;
        let viewporter = globals
            .bind(queue, 1..=1, NoEvents)
            .context("this compositor has no wp-viewporter")?;
        let idle = globals.bind(queue, 1..=1, NoEvents).ok();
        let black = match globals.bind::<WpSinglePixelBufferManagerV1, _, _>(queue, 1..=1, NoEvents)
        {
            Ok(manager) => {
                Black::Single(manager.create_u32_rgba_buffer(0, 0, 0, u32::MAX, queue, NoEvents))
            }
            Err(_) => {
                let mut pool = SlotPool::new(4, &shm)?;
                let (buffer, pixel) = pool.create_buffer(1, 1, 4, wl_shm::Format::Xrgb8888)?;
                pixel.fill(0);
                Black::Memory {
                    buffer,
                    _pool: pool,
                }
            }
        };
        Ok(Self {
            compositor,
            subcompositor,
            shm,
            shell,
            viewporter,
            idle,
            black,
        })
    }
}

pub(super) enum Black {
    Single(WlBuffer),
    Memory { buffer: Buffer, _pool: SlotPool },
}

impl Black {
    pub fn pixel(&self) -> &WlBuffer {
        match self {
            Self::Single(buffer) => buffer,
            Self::Memory { buffer, .. } => buffer.wl_buffer(),
        }
    }
}
