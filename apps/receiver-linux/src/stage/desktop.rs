//! A window on a normal desktop. One window holds, from bottom to top: the home
//! page someone chose, the video, a page from the local API, and our own UI on a
//! clear background. GTK draws them together, so the UI can fade over live video.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::sync::Arc;

use anyhow::Context;
use gst::prelude::*;
use gtk::{gdk, gio, glib, prelude::*};
use webkit::prelude::*;

use super::{Layering, Order, StageEvent, StageOptions, Started};
use crate::media::VideoOutput;

const APP_ID: &str = "sh.contrail.Receiver";

/// How many seconds the program may take to end after its window has been closed.
const LAST_WORDS: u32 = 10;

pub(super) fn run(options: StageOptions) -> anyhow::Result<()> {
    gstgtk4::plugin_register_static().context("could not register the video sink")?;
    // WebKit names its sandboxes after us, and a Flatpak may only use names of its own.
    let id = std::env::var("FLATPAK_ID").unwrap_or_else(|_| APP_ID.into());
    let app = gtk::Application::builder()
        .application_id(id)
        .flags(gio::ApplicationFlags::NON_UNIQUE)
        .build();
    let options = RefCell::new(Some(options));
    app.connect_activate(move |app| {
        if let Some(options) = options.take() {
            build(app, options);
        }
    });
    app.run_with_args::<&str>(&[]);
    Ok(())
}

fn build(app: &gtk::Application, options: StageOptions) {
    let video = video_layer::VideoLayer::default();
    video.set_visible(false);
    let ui = web_view(true);
    ui.load_uri(&options.ui_url);

    let layers = gtk::Overlay::new();
    layers.add_css_class("contrail-stage");
    layers.add_overlay(&video);
    layers.add_overlay(&ui);

    let window = gtk::ApplicationWindow::builder()
        .application(app)
        .title("Contrail")
        .default_width(1280)
        .default_height(720)
        .child(&layers)
        .build();
    let css = gtk::CssProvider::new();
    css.load_from_string("window, .contrail-stage { background: #000; }");
    gtk::style_context_add_provider_for_display(
        &gtk::prelude::WidgetExt::display(&window),
        &css,
        gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
    );
    window.set_cursor_from_name(Some("none"));

    watch_input(&window, &options);
    if options.fullscreen {
        window.fullscreen();
    }
    window.present();

    let (orders, mut inbox) = tokio::sync::mpsc::unbounded_channel::<Order>();
    let stage = Stage {
        layers,
        video: video.clone(),
        ui,
        home: None,
        show: None,
        events: options.events.clone(),
    };
    glib::spawn_future_local(glib::clone!(
        #[weak]
        app,
        async move {
            let mut stage = stage;
            while let Some(order) = inbox.recv().await {
                if order == Order::Quit {
                    app.quit();
                    return;
                }
                stage.follow(order);
            }
        }
    ));

    let size = monitor_size(&window).unwrap_or((1920, 1080));
    let output = Arc::new(PaintableOutput {
        layer: glib::SendWeakRef::from(video.downgrade()),
    });
    let control = Arc::new(move |order| {
        let _ = orders.send(order);
    });
    (options.ready)(Started {
        control,
        output,
        layering: Layering::VideoBelowUi,
        size,
        other_pages: super::sandbox::is_on(),
    });
}

fn watch_input(window: &gtk::ApplicationWindow, options: &StageOptions) {
    let keys = gtk::EventControllerKey::new();
    keys.set_propagation_phase(gtk::PropagationPhase::Capture);
    let events = options.events.clone();
    keys.connect_key_pressed(move |controller, key, _, modifiers| {
        let _ = events.send(StageEvent::Input);
        let Some(window) = controller.widget().and_downcast::<gtk::Window>() else {
            return glib::Propagation::Proceed;
        };
        match key {
            gdk::Key::F11 => {
                window.set_fullscreened(!window.is_fullscreen());
                glib::Propagation::Stop
            }
            gdk::Key::q if modifiers.contains(gdk::ModifierType::CONTROL_MASK) => {
                window.close();
                glib::Propagation::Stop
            }
            _ => glib::Propagation::Proceed,
        }
    });
    window.add_controller(keys);

    let presses = gtk::GestureClick::builder()
        .button(0)
        .propagation_phase(gtk::PropagationPhase::Capture)
        .build();
    let events = options.events.clone();
    presses.connect_pressed(move |_, _, _, _| {
        let _ = events.send(StageEvent::Input);
    });
    window.add_controller(presses);

    let events = options.events.clone();
    window.connect_close_request(move |window| {
        if events.send(StageEvent::Closed).is_err() {
            return glib::Propagation::Proceed;
        }
        // The app says goodbye to everyone, stops the player and then says `Order::Quit`.
        // Until then this thread has to run: a player lets go of its picture here.
        window.set_visible(false);
        glib::timeout_add_seconds_local_once(LAST_WORDS, || {
            tracing::error!("the display did not end by itself");
            std::process::exit(1);
        });
        glib::Propagation::Stop
    });
}

fn monitor_size(window: &gtk::ApplicationWindow) -> Option<(u32, u32)> {
    let monitor = gtk::prelude::WidgetExt::display(window)
        .monitors()
        .item(0)
        .and_downcast::<gdk::Monitor>()?;
    let area = monitor.geometry();
    let scale = monitor.scale();
    let pixels = |length: i32| (f64::from(length) * scale).round() as u32;
    Some((pixels(area.width()), pixels(area.height())))
}

fn web_view(clear: bool) -> webkit::WebView {
    let settings = webkit::Settings::new();
    settings.set_enable_developer_extras(cfg!(debug_assertions));
    settings.set_media_playback_requires_user_gesture(false);
    settings.set_hardware_acceleration_policy(webkit::HardwareAccelerationPolicy::Always);
    let view = webkit::WebView::builder().settings(&settings).build();
    if clear {
        view.set_background_color(&gdk::RGBA::TRANSPARENT);
    }
    view.connect_context_menu(|_, _, _| true);
    view.connect_permission_request(|_, request| {
        request.deny();
        true
    });
    view.connect_web_process_terminated(|view, reason| {
        tracing::warn!(?reason, "a page crashed, loading it again");
        view.reload();
    });
    view
}

struct Stage {
    layers: gtk::Overlay,
    video: video_layer::VideoLayer,
    ui: webkit::WebView,
    home: Option<webkit::WebView>,
    show: Option<webkit::WebView>,
    events: tokio::sync::mpsc::UnboundedSender<StageEvent>,
}

impl Stage {
    fn follow(&mut self, order: Order) {
        match order {
            Order::Home(url) => {
                self.layers.set_child(None::<&gtk::Widget>);
                let events = self.events.clone();
                let tell = move |loaded| {
                    let _ = events.send(StageEvent::HomePage { loaded });
                };
                self.home = url.map(|url| page(&url, tell));
                self.layers.set_child(self.home.as_ref());
            }
            Order::ReloadHome => {
                if let Some(home) = &self.home {
                    home.reload();
                }
            }
            Order::Show(url) => {
                if let Some(old) = self.show.take() {
                    self.layers.remove_overlay(&old);
                }
                if let Some(url) = url {
                    let page = page(&url, |_| {});
                    // The UI stays on top, so it is taken off and put back.
                    self.layers.remove_overlay(&self.ui);
                    self.layers.add_overlay(&page);
                    self.layers.add_overlay(&self.ui);
                    self.show = Some(page);
                }
            }
            Order::Video(on) => {
                self.video.go_on();
                self.video.set_visible(on);
                // Nothing under the video needs to keep drawing.
                if let Some(home) = &self.home {
                    home.set_visible(!on);
                }
            }
            Order::Overlay(_) | Order::Quit => {}
        }
        self.ui.grab_focus();
    }
}

/// Someone else's page. `tell` hears when it is there, and when there is nothing of it.
fn page(url: &str, tell: impl Fn(bool) + 'static) -> webkit::WebView {
    let view = web_view(false);
    view.set_can_focus(false);
    // White is what a page without a colour of its own expects. Before there is one, it
    // would be a bright display with nothing on it.
    view.set_background_color(&gdk::RGBA::BLACK);
    let is_there = Rc::new(Cell::new(false));
    let tell = Rc::new(tell);
    let retry = Rc::new(Cell::new(None::<glib::SourceId>));

    let gone = is_there.clone();
    view.connect_web_process_terminated(move |view, _| {
        gone.set(false);
        view.set_background_color(&gdk::RGBA::BLACK);
    });
    let (waiting, there, told) = (retry.clone(), is_there.clone(), tell.clone());
    view.connect_load_failed(move |view, _, url, error| {
        // Something newer took its place.
        if error.matches(webkit::NetworkError::Cancelled) {
            return true;
        }
        tracing::warn!(%error, "a page did not load, trying again in 15 seconds");
        // A page that was there stays there.
        if !there.get() {
            told(false);
        }
        let (view, url, done) = (view.downgrade(), url.to_owned(), waiting.clone());
        let next = glib::timeout_add_seconds_local_once(15, move || {
            done.take();
            if let Some(view) = view.upgrade() {
                view.load_uri(&url);
            }
        });
        if let Some(last) = waiting.replace(Some(next)) {
            last.remove();
        }
        true
    });
    view.connect_load_changed(move |view, event| {
        if event != webkit::LoadEvent::Committed {
            return;
        }
        if let Some(last) = retry.take() {
            last.remove();
        }
        view.set_background_color(&gdk::RGBA::WHITE);
        is_there.set(true);
        tell(true);
    });
    view.load_uri(url);
    view
}

/// For the tests, which have no graphics card: the way that people with one have.
const ALWAYS_GL: &str = "CONTRAIL_ALWAYS_GL";

struct PaintableOutput {
    layer: glib::SendWeakRef<video_layer::VideoLayer>,
}

impl VideoOutput for PaintableOutput {
    fn sink(&self) -> anyhow::Result<gst::Element> {
        let layer = self.layer.clone();
        let make = move || -> anyhow::Result<gst::Element> {
            let sink = gst::ElementFactory::make("gtk4paintablesink").build()?;
            let paintable = sink.property::<gdk::Paintable>("paintable");
            let gl = paintable.property::<Option<gdk::GLContext>>("gl-context");
            let has_gl = gl.is_some_and(|gl| draws_fast(&gl));
            if let Some(layer) = layer.upgrade() {
                layer.take(paintable);
            }
            let wrapper = if has_gl {
                gst::ElementFactory::make("glsinkbin")
                    .property("sink", &sink)
                    .build()?
            } else {
                with_converter(&sink)?
            };
            Ok(wrapper)
        };
        on_main_thread(make)
    }
}

/// Whether a graphics card does the drawing. Where the processor does it, GTK waits behind
/// everything that OpenGL has to do for the pictures to come, and the window stayed black for
/// seconds while the film was playing.
fn draws_fast(context: &gdk::GLContext) -> bool {
    if std::env::var_os(ALWAYS_GL).is_some() {
        return true;
    }
    context.make_current();
    let renderer = renderer();
    gdk::GLContext::clear_current();
    tracing::debug!(?renderer, "what draws");
    let is_software = |renderer: &String| {
        ["llvmpipe", "softpipe", "swrast", "software"]
            .iter()
            .any(|name| renderer.to_lowercase().contains(name))
    };
    !renderer.as_ref().is_some_and(is_software)
}

/// What the OpenGL of this thread calls itself.
fn renderer() -> Option<String> {
    const GL_RENDERER: u32 = 0x1f01;
    type GetString = unsafe extern "C" fn(u32) -> *const std::ffi::c_char;
    // SAFETY: GTK draws through epoxy, which has a variable of this name with the function of
    // OpenGL in it, or with one that looks it up first. What that gives is text, or null.
    unsafe {
        let variable = libc::dlsym(libc::RTLD_DEFAULT, c"epoxy_glGetString".as_ptr());
        let get = variable.cast::<Option<GetString>>().as_ref()?.as_ref()?;
        let text = get(GL_RENDERER);
        (!text.is_null()).then(|| {
            std::ffi::CStr::from_ptr(text)
                .to_string_lossy()
                .into_owned()
        })
    }
}

/// Without a graphics card the picture is converted before GTK takes it.
fn with_converter(sink: &gst::Element) -> anyhow::Result<gst::Element> {
    let bin = gst::Bin::new();
    let convert = gst::ElementFactory::make("videoconvert").build()?;
    bin.add_many([&convert, sink])?;
    convert.link(sink)?;
    let pad = convert.static_pad("sink").context("no pad")?;
    bin.add_pad(&gst::GhostPad::with_target(&pad)?)?;
    Ok(bin.upcast())
}

/// GTK objects may only be touched on the main thread. Pipelines are built elsewhere.
fn on_main_thread<T: Send + 'static>(
    run: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> anyhow::Result<T> {
    let context = glib::MainContext::default();
    if context.is_owner() {
        return run();
    }
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    context.invoke(move || {
        let _ = sender.send(run());
    });
    receiver.recv().context("the window is gone")?
}

mod video_layer {
    //! The picture, fitted into the window on black. It comes in with a slight
    //! zoom, so that the video seems to arrive from the black the UI left.

    use super::*;
    use gtk::subclass::prelude::*;
    use std::cell::Cell;

    const ZOOM_FROM: f64 = 0.965;
    const ZOOM_TIME: i64 = 420_000;

    mod imp {
        use super::*;

        #[derive(Default)]
        pub struct VideoLayer {
            pub paintable: RefCell<Option<gdk::Paintable>>,
            pub handlers: RefCell<Vec<glib::SignalHandlerId>>,
            /// That of the next cast, while the last picture of this one is still there.
            pub next: RefCell<Option<gdk::Paintable>>,
            pub shown_at: Rc<Cell<Option<i64>>>,
        }

        #[glib::object_subclass]
        impl ObjectSubclass for VideoLayer {
            const NAME: &'static str = "ContrailVideoLayer";
            type Type = super::VideoLayer;
            type ParentType = gtk::Widget;
        }

        impl ObjectImpl for VideoLayer {}

        impl WidgetImpl for VideoLayer {
            fn map(&self) {
                self.parent_map();
                self.shown_at.set(None);
                self.obj().add_tick_callback(|widget, clock| {
                    let imp = widget.imp();
                    let start = imp.shown_at.get().unwrap_or(clock.frame_time());
                    imp.shown_at.set(Some(start));
                    widget.queue_draw();
                    if clock.frame_time() - start < ZOOM_TIME {
                        glib::ControlFlow::Continue
                    } else {
                        glib::ControlFlow::Break
                    }
                });
            }

            fn snapshot(&self, snapshot: &gtk::Snapshot) {
                let widget = self.obj();
                let (width, height) = (f64::from(widget.width()), f64::from(widget.height()));
                let bounds = gtk::graphene::Rect::new(0.0, 0.0, width as f32, height as f32);
                snapshot.append_color(&gdk::RGBA::BLACK, &bounds);
                let paintable = self.paintable.borrow();
                let Some(paintable) = paintable.as_ref() else {
                    return;
                };

                let ratio = paintable.intrinsic_aspect_ratio();
                let ratio = if ratio > 0.0 { ratio } else { 16.0 / 9.0 };
                let zoom = self.zoom(&widget);
                let fit = (width / ratio).min(height) * zoom;
                let (w, h) = (fit * ratio, fit);
                snapshot.save();
                snapshot.translate(&gtk::graphene::Point::new(
                    ((width - w) / 2.0) as f32,
                    ((height - h) / 2.0) as f32,
                ));
                paintable.snapshot(snapshot, w, h);
                snapshot.restore();
            }
        }

        impl VideoLayer {
            fn zoom(&self, widget: &super::VideoLayer) -> f64 {
                let (Some(start), Some(clock)) = (self.shown_at.get(), widget.frame_clock()) else {
                    return 1.0;
                };
                let along =
                    ((clock.frame_time() - start) as f64 / ZOOM_TIME as f64).clamp(0.0, 1.0);
                let eased = 1.0 - (1.0 - along).powi(4);
                ZOOM_FROM + (1.0 - ZOOM_FROM) * eased
            }
        }
    }

    glib::wrapper! {
        pub struct VideoLayer(ObjectSubclass<imp::VideoLayer>)
            @extends gtk::Widget,
            @implements gtk::Accessible, gtk::Buildable, gtk::ConstraintTarget;
    }

    impl Default for VideoLayer {
        fn default() -> Self {
            glib::Object::builder()
                .property("hexpand", true)
                .property("vexpand", true)
                .property("can-target", false)
                .build()
        }
    }

    impl VideoLayer {
        /// Takes the pictures of a pipeline that is being made. What is on stays until
        /// `go_on`, or until its own pipeline is gone.
        pub fn take(&self, pictures: gdk::Paintable) {
            let imp = self.imp();
            imp.next.replace(Some(pictures));
            if !self.is_visible() || !self.has_picture() {
                self.go_on();
            }
        }

        /// Lets go of the last cast if there is another one. The pictures belong to whoever
        /// brought them, so a cast that ends never takes away those of the next.
        pub fn go_on(&self) {
            let imp = self.imp();
            let Some(next) = imp.next.take() else { return };
            if let Some(old) = imp.paintable.take() {
                for handler in imp.handlers.take() {
                    old.disconnect(handler);
                }
            }
            let changed = |widget: glib::WeakRef<Self>| {
                move |_: &gdk::Paintable| {
                    if let Some(widget) = widget.upgrade() {
                        widget.queue_draw();
                        if !widget.has_picture() {
                            widget.go_on();
                        }
                    }
                }
            };
            imp.handlers.replace(vec![
                next.connect_invalidate_contents(changed(self.downgrade())),
                next.connect_invalidate_size(changed(self.downgrade())),
            ]);
            imp.paintable.replace(Some(next));
            self.queue_draw();
        }

        fn has_picture(&self) -> bool {
            let paintable = self.imp().paintable.borrow();
            paintable
                .as_ref()
                .is_some_and(|pictures| pictures.intrinsic_width() > 0)
        }
    }
}
