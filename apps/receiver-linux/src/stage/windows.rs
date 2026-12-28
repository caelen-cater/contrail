//! The display on Windows. From bottom to top there are the home page someone chose, the
//! video, a page from the local API, and our own UI on a clear background. The first two
//! are in one window, and the others in a clear one that lies exactly over it: Windows
//! blends whole windows with each other, and not the parts of one, so this way the UI can
//! fade over live video. Pages are drawn by the browser that is part of Windows.

use std::sync::mpsc::{SyncSender, sync_channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use anyhow::{Context, anyhow};
use gst::glib;
use gst::prelude::*;
use gst_video::prelude::*;
use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::run_return::EventLoopExtRunReturn;
use tao::platform::windows::{
    EventLoopBuilderExtWindows, WindowBuilderExtWindows, WindowExtWindows,
};
use tao::window::{Fullscreen, Icon, Window, WindowBuilder};
use webview2_com::NavigationCompletedEventHandler;
use webview2_com::ProcessFailedEventHandler;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Power::{
    ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, HWND_BOTTOM, HWND_TOP, SET_WINDOW_POS_FLAGS, SW_HIDE,
    SW_SHOWNA, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SetWindowPos, ShowWindow,
    WINDOW_EX_STYLE, WINDOW_STYLE, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
};
use windows::core::{BOOL, w};
use wry::http::Request;
use wry::{
    PermissionResponse, Rect, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows,
    WebViewExtWindows,
};

use super::{Layering, Order, StageEvent, StageOptions, Started};
use crate::folders;
use crate::media::VideoOutput;

/// How long to wait before a page that did not load is tried again.
const AGAIN: Duration = Duration::from_secs(15);

/// Our page is on top and has every key and every touch, so it has to pass them on.
const LISTEN: &str = "
addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style')
  style.textContent = '* { cursor: none !important }'
  document.head.append(style)
})
for (const kind of ['keydown', 'pointerdown'])
  addEventListener(kind, event => {
    const quit = event.ctrlKey && event.key === 'q'
    ipc.postMessage(event.key === 'F11' ? 'fullscreen' : quit ? 'quit' : 'input')
  }, { capture: true, passive: true })
";

enum Asked {
    Order(Order),
    Input,
    Fullscreen,
    Close,
    /// Whether the page with this number has loaded.
    Page(u32, bool),
    /// A window for the pictures of this element.
    Pane(
        glib::WeakRef<gst::Element>,
        SyncSender<anyhow::Result<usize>>,
    ),
}

pub(super) fn run(options: StageOptions) -> anyhow::Result<()> {
    let mut events = EventLoopBuilder::<Asked>::with_user_event()
        .with_any_thread(true)
        .build();
    let asks = events.create_proxy();
    let mut stage = Stage::build(&events, &options, asks.clone())?;
    // For as long as this thread runs, Windows neither sleeps nor turns the display off.
    // SAFETY: the call takes flags and nothing else.
    unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED) };

    let StageOptions {
        ready, events: out, ..
    } = options;
    let output = Arc::new(WindowOutput(Mutex::new(asks.clone())));
    let control = {
        let asks = Mutex::new(asks);
        Arc::new(move |order| {
            if let Ok(asks) = asks.lock() {
                let _ = asks.send_event(Asked::Order(order));
            }
        })
    };
    ready(Started {
        control,
        output,
        layering: Layering::VideoBelowUi,
        size: stage.display_size(),
        // The browser keeps every page in a sandbox of its own.
        other_pages: true,
    });

    events.run_return(move |event, _, flow| {
        *flow = stage
            .next_try()
            .map_or(ControlFlow::Wait, ControlFlow::WaitUntil);
        match event {
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) => stage.try_again(),
            Event::UserEvent(Asked::Order(Order::Quit)) => *flow = ControlFlow::Exit,
            Event::UserEvent(Asked::Order(order)) => {
                if let Err(error) = stage.follow(order) {
                    tracing::error!(%error, "the window did not do what it was told");
                }
            }
            Event::UserEvent(Asked::Input) => {
                let _ = out.send(StageEvent::Input);
            }
            Event::UserEvent(Asked::Fullscreen) => stage.toggle_fullscreen(),
            Event::UserEvent(Asked::Page(page, loaded)) => {
                if let Some(loaded) = stage.heard_of(page, loaded) {
                    let _ = out.send(StageEvent::HomePage { loaded });
                }
            }
            Event::UserEvent(Asked::Pane(sink, reply)) => {
                let _ = reply.send(stage.video.pane(sink));
            }
            Event::UserEvent(Asked::Close)
            | Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                let _ = out.send(StageEvent::Closed);
            }
            Event::WindowEvent {
                event: WindowEvent::Resized(_) | WindowEvent::Moved(_),
                window_id,
                ..
            } if window_id == stage.window.id() => stage.arrange(),
            Event::WindowEvent {
                event: WindowEvent::Focused(true),
                ..
            } => {
                stage.pages.set_focus();
                let _ = stage.ui.focus();
            }
            _ => {}
        }
    });
    Ok(())
}

struct Stage {
    window: Window,
    /// The clear one over it.
    pages: Window,
    video: Video,
    ui: WebView,
    home: Option<Page>,
    show: Option<Page>,
    context: WebContext,
    asks: EventLoopProxy<Asked>,
    last_page: u32,
}

/// Someone else's page, or one of the local API's.
struct Page {
    number: u32,
    url: String,
    view: WebView,
    again: Option<Instant>,
    is_there: bool,
}

/// The window for the video, and in it one for each cast: GStreamer ends the whole program
/// when two players are given the same one.
struct Video {
    window: isize,
    size: PhysicalSize<u32>,
    /// The newest is the last.
    panes: Vec<Pane>,
}

struct Pane {
    window: isize,
    sink: glib::WeakRef<gst::Element>,
}

impl Pane {
    /// Whether nothing plays in it any more.
    fn is_over(&self) -> bool {
        self.sink
            .upgrade()
            .is_none_or(|sink| sink.current_state() == gst::State::Null)
    }
}

fn show(window: isize, on: bool) {
    // SAFETY: the window is one of ours, and is only taken down where this is called.
    let _ = unsafe { ShowWindow(HWND(window as _), if on { SW_SHOWNA } else { SW_HIDE }) };
}

impl Video {
    /// The last picture of the last cast stays until `go_on`, if there is one.
    fn pane(&mut self, sink: glib::WeakRef<gst::Element>) -> anyhow::Result<usize> {
        let window = make_video(HWND(self.window as _), self.size)?.0 as isize;
        let is_alone = self.panes.iter().all(Pane::is_over);
        self.panes.push(Pane { window, sink });
        if is_alone {
            self.go_on();
        }
        Ok(window as usize)
    }

    /// Shows the newest cast, and lets go of the others.
    fn go_on(&mut self) {
        let Some(newest) = self.panes.pop() else {
            return;
        };
        show(newest.window, true);
        self.panes.retain(|pane| {
            show(pane.window, false);
            let is_used = pane.sink.upgrade().is_some();
            if !is_used {
                // SAFETY: the window is ours, and nobody else knows it any more.
                let _ = unsafe { DestroyWindow(HWND(pane.window as _)) };
            }
            is_used
        });
        self.panes.push(newest);
    }

    fn resize(&mut self, size: PhysicalSize<u32>) -> bool {
        self.size = size;
        let mut done = true;
        let panes = self.panes.iter().map(|pane| pane.window);
        for window in panes.chain([self.window]) {
            // SAFETY: the windows are ours and are still there.
            let moved = unsafe {
                SetWindowPos(
                    HWND(window as _),
                    None,
                    0,
                    0,
                    size.width as i32,
                    size.height as i32,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOZORDER,
                )
            };
            done &= moved.is_ok();
        }
        done
    }
}

impl Stage {
    fn build(
        events: &EventLoopWindowTarget<Asked>,
        options: &StageOptions,
        asks: EventLoopProxy<Asked>,
    ) -> anyhow::Result<Self> {
        let fullscreen = options.fullscreen.then_some(Fullscreen::Borderless(None));
        let window = WindowBuilder::new()
            .with_title("Contrail")
            .with_window_icon(icon())
            .with_inner_size(LogicalSize::new(1280.0, 720.0))
            .with_background_color((0, 0, 0, 255))
            .with_fullscreen(fullscreen)
            .build(events)?;
        window.set_cursor_visible(false);
        let size = window.inner_size();
        let pages = WindowBuilder::new()
            // It goes where the other one goes, and is not in the taskbar next to it.
            .with_owner_window(window.hwnd())
            .with_title("Contrail pages")
            .with_decorations(false)
            .with_undecorated_shadow(false)
            .with_transparent(true)
            .with_resizable(false)
            .with_inner_size(size)
            .with_position(window.inner_position()?)
            .build(events)?;
        pages.set_cursor_visible(false);
        let video = make_video(HWND(window.hwnd() as _), size)?;
        let mut context = WebContext::new(folders::state().map(|folder| folder.join("Browser")));
        let ui = {
            let asks = asks.clone();
            web_view(&mut context, size)
                .with_transparent(true)
                .with_initialization_script(LISTEN)
                .with_ipc_handler(move |request: Request<String>| {
                    let _ = asks.send_event(match request.body().as_str() {
                        "fullscreen" => Asked::Fullscreen,
                        "quit" => Asked::Close,
                        _ => Asked::Input,
                    });
                })
                .with_url(&options.ui_url)
                .build_as_child(&pages)
                .context("the pages of this display need WebView2, which is part of Windows 11. On Windows 10, install it from microsoft.com/edge/webview2")?
        };
        reload_after_a_crash(&ui);
        let _ = ui.focus();
        Ok(Self {
            window,
            pages,
            video: Video {
                window: video.0 as isize,
                size,
                panes: Vec::new(),
            },
            ui,
            home: None,
            show: None,
            context,
            asks,
            last_page: 0,
        })
    }

    fn display_size(&self) -> (u32, u32) {
        self.window
            .current_monitor()
            .map_or((1920, 1080), |monitor| monitor.size().into())
    }

    fn follow(&mut self, order: Order) -> anyhow::Result<()> {
        match order {
            Order::Home(url) => {
                self.home = None;
                if let Some(url) = url {
                    let page = self.page(url, false)?;
                    place(page.view.hwnd(), HWND_BOTTOM);
                    self.home = Some(page);
                }
            }
            Order::ReloadHome => {
                if let Some(home) = &self.home {
                    home.view.reload()?;
                }
            }
            Order::Show(url) => {
                self.show = None;
                if let Some(url) = url {
                    self.show = Some(self.page(url, true)?);
                    place(self.ui.hwnd(), HWND_TOP);
                }
            }
            Order::Video(on) => {
                self.video.go_on();
                show(self.video.window, on);
                // Nothing under the video needs to keep drawing.
                if let Some(home) = &self.home {
                    home.view.set_visible(!on)?;
                }
            }
            Order::Overlay(_) | Order::Quit => return Ok(()),
        }
        self.ui.focus()?;
        Ok(())
    }

    fn page(&mut self, url: String, over_the_video: bool) -> anyhow::Result<Page> {
        self.last_page += 1;
        let number = self.last_page;
        let window = if over_the_video {
            &self.pages
        } else {
            &self.window
        };
        let view = web_view(&mut self.context, self.window.inner_size())
            .with_background_color((0, 0, 0, 255))
            // What they keep has nothing to do with our own page.
            .with_profile_name("pages")
            .with_url(&url)
            .build_as_child(window)?;
        reload_after_a_crash(&view);
        say_how_it_went(&view, number, self.asks.clone());
        Ok(Page {
            number,
            url,
            view,
            again: None,
            is_there: false,
        })
    }

    /// Puts everything where the window is now, in its size.
    fn arrange(&mut self) {
        let size = self.window.inner_size();
        // It is on the taskbar, and has none.
        if size.width == 0 || size.height == 0 {
            return;
        }
        if let Ok(corner) = self.window.inner_position() {
            self.pages.set_outer_position(corner);
        }
        self.pages.set_inner_size(size);
        let mut done = self.video.resize(size);
        let pages = [&self.home, &self.show].into_iter().flatten();
        for view in pages.map(|page| &page.view).chain([&self.ui]) {
            done &= view.set_bounds(whole(size)).is_ok();
        }
        if !done {
            tracing::warn!("a part of the window kept its size");
        }
    }

    fn toggle_fullscreen(&self) {
        let now = self.window.fullscreen().is_some();
        self.window
            .set_fullscreen((!now).then_some(Fullscreen::Borderless(None)));
    }

    fn others(&mut self) -> impl Iterator<Item = &mut Page> {
        [&mut self.home, &mut self.show].into_iter().flatten()
    }

    /// Gives what is new about the home screen: that somebody's page is there, or nothing
    /// of it.
    fn heard_of(&mut self, number: u32, loaded: bool) -> Option<bool> {
        let page = self.others().find(|page| page.number == number)?;
        if loaded {
            page.is_there = true;
            // White is what a page without a colour of its own expects. Before there is
            // one, it would be a bright display with nothing on it.
            let _ = page.view.set_background_color((255, 255, 255, 255));
        } else {
            tracing::warn!("a page did not load, trying again in 15 seconds");
            page.again = Some(Instant::now() + AGAIN);
        }
        let is_there = page.is_there;
        let is_home = self.home.as_ref().is_some_and(|home| home.number == number);
        is_home.then_some(is_there)
    }

    fn next_try(&self) -> Option<Instant> {
        let pages = [&self.home, &self.show].into_iter().flatten();
        pages.filter_map(|page| page.again).min()
    }

    fn try_again(&mut self) {
        let now = Instant::now();
        for page in self.others() {
            if page.again.take_if(|at| *at <= now).is_some()
                && let Err(error) = page.view.load_url(&page.url)
            {
                tracing::warn!(%error, "a page could not be tried again");
            }
        }
    }
}

fn icon() -> Option<Icon> {
    // The build puts it into the program.
    use tao::platform::windows::IconExtWindows;
    Icon::from_resource(1, None).ok()
}

fn whole(size: PhysicalSize<u32>) -> Rect {
    Rect {
        position: PhysicalPosition::new(0, 0).into(),
        size: size.into(),
    }
}

fn web_view(context: &mut WebContext, size: PhysicalSize<u32>) -> WebViewBuilder<'_> {
    WebViewBuilder::new_with_web_context(context)
        .with_bounds(whole(size))
        .with_autoplay(true)
        .with_devtools(cfg!(debug_assertions))
        .with_browser_accelerator_keys(false)
        .with_default_context_menus(false)
        .with_hotkeys_zoom(false)
        .with_focused(false)
        .with_permission_handler(|_| PermissionResponse::Deny)
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
}

/// Black until something is drawn in it.
fn make_video(parent: HWND, size: PhysicalSize<u32>) -> anyhow::Result<HWND> {
    const SS_BLACKRECT: WINDOW_STYLE = WINDOW_STYLE(4);
    // SAFETY: `Static` is a class of the system's, and the parent outlives the child.
    let made = unsafe {
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            w!("Static"),
            None,
            WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | SS_BLACKRECT,
            0,
            0,
            size.width as i32,
            size.height as i32,
            Some(parent),
            None,
            None,
            None,
        )
    };
    made.context("there is no window for the video")
}

/// Puts one of our windows above or below the others.
fn place(window: HWND, where_to: HWND) {
    let only_the_order: SET_WINDOW_POS_FLAGS = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE;
    // SAFETY: the window belongs to a view that is alive.
    let placed = unsafe { SetWindowPos(window, Some(where_to), 0, 0, 0, 0, only_the_order) };
    if let Err(error) = placed {
        tracing::warn!(%error, "a page is not where it belongs");
    }
}

fn reload_after_a_crash(view: &WebView) {
    let handler = ProcessFailedEventHandler::create(Box::new(|page, _| {
        tracing::warn!("a page crashed, loading it again");
        page.map_or(Ok(()), |page| {
            // SAFETY: the browser calls this on the thread that the page belongs to.
            unsafe { page.Reload() }
        })
    }));
    let mut token = 0;
    // SAFETY: as above, and the handler belongs to the page from now on.
    let _ = unsafe { view.webview().add_ProcessFailed(&handler, &mut token) };
}

fn say_how_it_went(view: &WebView, number: u32, asks: EventLoopProxy<Asked>) {
    let handler = NavigationCompletedEventHandler::create(Box::new(move |_, about| {
        let mut worked = BOOL::from(true);
        if let Some(about) = about {
            // SAFETY: the browser calls this on the thread that the page belongs to.
            unsafe { about.IsSuccess(&mut worked)? };
        }
        let _ = asks.send_event(Asked::Page(number, worked.as_bool()));
        Ok(())
    }));
    let mut token = 0;
    // SAFETY: as above, and the handler belongs to the page from now on.
    let _ = unsafe { view.webview().add_NavigationCompleted(&handler, &mut token) };
}

struct WindowOutput(Mutex<EventLoopProxy<Asked>>);

impl VideoOutput for WindowOutput {
    fn sink(&self) -> anyhow::Result<gst::Element> {
        let sink = gst::ElementFactory::make("d3d11videosink")
            .property("force-aspect-ratio", true)
            // The page is on top and takes the keys and the mouse.
            .property("enable-navigation-events", false)
            .build()?;
        // Windows belong to the thread that makes them.
        let (reply, answer) = sync_channel(1);
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .send_event(Asked::Pane(sink.downgrade(), reply))
            .map_err(|_| anyhow!("the window is gone"))?;
        let window = answer
            .recv_timeout(Duration::from_secs(5))
            .context("the window does not answer")??;
        let overlay = sink
            .dynamic_cast_ref::<gst_video::VideoOverlay>()
            .context("the video cannot be put into a window")?;
        // SAFETY: the window stays for as long as this element does.
        unsafe { overlay.set_window_handle(window) };
        Ok(sink)
    }
}
