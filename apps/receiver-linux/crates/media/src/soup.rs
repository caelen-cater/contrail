//! Faults of libsoup that take the whole display with them, mended from outside.
//!
//! GStreamer fetches films with libsoup, which works in a thread of its own, and gives up a
//! request from another thread when somebody seeks or stops. Libsoup before 3.6.6 is not
//! made for that. In the moments between the answer and its collection
//! (`soup_session_send_finish`) it ends the request twice, or ends it and closes its stream
//! after that, and goes through a null pointer. In a moment while it connects the request
//! never ends, and neither does whoever waits for it. Ubuntu 24.04 and Debian 13 have such a
//! libsoup.
//!
//! So a request is given up here in the thread of libsoup, where none of these moments can be
//! cut in two. Streams of HLS and DASH come to libsoup by another way, and for them a stream
//! whose request is over is left alone when it is closed, as in newer versions. All of it
//! goes through what is public: signals of libsoup, and the classes of GStreamer and GIO.

use std::ffi::{CStr, c_uint, c_void};
use std::sync::atomic::{AtomicPtr, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Once, OnceLock, PoisonError};
use std::time::Duration;

use gst::glib::prelude::*;
use gst::glib::{ffi as glib, gobject_ffi as gobject};
use gst_base::ffi::{GstBaseSrc, GstBaseSrcClass};

/// The first version without the faults.
const MENDED: (c_uint, c_uint) = (6, 6);
const LIBRARY: &CStr = c"libsoup-3.0.so.0";
const OVER: &CStr = c"contrail-request-is-over";
/// How long the thread of libsoup may take to give up a request.
const PATIENCE: Duration = Duration::from_secs(1);

type Close =
    unsafe extern "C" fn(*mut c_void, *mut c_void, *mut *mut glib::GError) -> glib::gboolean;
type Unlock = unsafe extern "C" fn(*mut GstBaseSrc) -> glib::gboolean;

/// The beginning of GInputStreamClass, which is as public and as fixed as a function.
#[repr(C)]
struct InputStreamClass {
    parent: gobject::GObjectClass,
    read: *mut c_void,
    skip: *mut c_void,
    close: AtomicPtr<c_void>,
}

/// What closes a stream in libsoup, and what gives up a request in GStreamer.
static CLOSE: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
static UNLOCK: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

/// The requests that are under way, and the context in whose thread each of them is.
static REQUESTS: Mutex<Vec<Request>> = Mutex::new(Vec::new());

struct Request {
    message: *mut gobject::GObject,
    context: gst::glib::MainContext,
}

// SAFETY: the message is only compared, or asked for its signals while libsoup holds it.
unsafe impl Send for Request {}

fn requests() -> MutexGuard<'static, Vec<Request>> {
    REQUESTS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Loads libsoup before there are other threads. While it is loaded an older one asks GLib
/// for modules, and stands still for good if another thread loads a plugin at that moment.
pub(super) fn load() {
    static LOADED: Once = Once::new();
    // SAFETY: nothing else happens in the program yet, and GStreamer would load it too.
    LOADED.call_once(|| unsafe {
        libc::dlopen(LIBRARY.as_ptr(), libc::RTLD_LAZY);
    });
}

/// Mends libsoup if it needs that. `source` is what fetches the film, and has not begun yet.
pub(super) fn mend(source: &gst::Element) {
    static OLD: OnceLock<bool> = OnceLock::new();
    if source.type_().name() != "GstSoupHTTPSrc" || !*OLD.get_or_init(watch) {
        return;
    }
    // SAFETY: that type comes from GstBaseSrc, and a class is there as long as it has objects.
    unsafe {
        let source: *mut gst::ffi::GstElement = source.as_ptr();
        let class = (*source.cast::<gobject::GTypeInstance>()).g_class;
        let unlock = &raw mut (*class.cast::<GstBaseSrcClass>()).unlock;
        put_before(&*unlock.cast(), &UNLOCK, give_up as Unlock as *mut c_void);
    }
}

/// Puts a function of ours in the place of another one in a class.
fn put_before(place: &AtomicPtr<c_void>, theirs: &AtomicPtr<c_void>, ours: *mut c_void) {
    let found = place.load(Ordering::Acquire);
    if found != ours {
        theirs.store(found, Ordering::Release);
        place.store(ours, Ordering::Release);
    }
}

/// Listens to the libsoup that GStreamer has loaded. False when it needs no help.
fn watch() -> bool {
    // SAFETY: the library is only looked for, and never unloaded, because its types stay
    // registered. The functions have these signatures in every libsoup 3.
    unsafe {
        let library = libc::dlopen(LIBRARY.as_ptr(), libc::RTLD_LAZY | libc::RTLD_NOLOAD);
        if library.is_null() {
            return false;
        }
        let find = |name: &CStr| {
            let found = libc::dlsym(library, name.as_ptr());
            (!found.is_null()).then_some(found)
        };
        let (Some(minor), Some(micro), Some(message), Some(session)) = (
            find(c"soup_get_minor_version"),
            find(c"soup_get_micro_version"),
            find(c"soup_message_get_type"),
            find(c"soup_session_get_type"),
        ) else {
            return false;
        };
        let minor: extern "C" fn() -> c_uint = std::mem::transmute(minor);
        let micro: extern "C" fn() -> c_uint = std::mem::transmute(micro);
        let message: extern "C" fn() -> glib::GType = std::mem::transmute(message);
        let session: extern "C" fn() -> glib::GType = std::mem::transmute(session);
        if (minor(), micro()) >= MENDED {
            return false;
        }
        let hooks: [(glib::GType, &CStr, gobject::GSignalEmissionHook); 4] = [
            (session(), c"request-queued", Some(queued)),
            (session(), c"request-unqueued", Some(unqueued)),
            (message(), c"starting", Some(starting)),
            (message(), c"finished", Some(finished)),
        ];
        for (of, signal, hook) in hooks {
            // A class has to be there before its signals can be found.
            let class = gobject::g_type_class_ref(of);
            let signal = gobject::g_signal_lookup(signal.as_ptr(), of);
            gobject::g_signal_add_emission_hook(signal, 0, hook, std::ptr::null_mut(), None);
            gobject::g_type_class_unref(class);
        }
        tracing::debug!(version = %format!("3.{}.{}", minor(), micro()), "mended libsoup");
        true
    }
}

/// Seeking and stopping come through here, before GStreamer waits for the request to end.
unsafe extern "C" fn give_up(source: *mut GstBaseSrc) -> glib::gboolean {
    // SAFETY: this is only in the class after the function of GStreamer has been put aside.
    let theirs: Unlock = unsafe { std::mem::transmute(UNLOCK.load(Ordering::Acquire)) };
    let requests = requests();
    // GStreamer listens to its messages with the source in hand.
    let context = requests.iter().find_map(|request| unsafe {
        let its = gobject::g_signal_handler_find(
            request.message,
            gobject::G_SIGNAL_MATCH_DATA,
            0,
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            source.cast(),
        );
        (its != 0).then(|| request.context.clone())
    });
    let Some(context) = context else {
        // Nothing is under way, and nothing begins while this has the list.
        return unsafe { theirs(source) };
    };
    drop(requests);
    if context.is_owner() {
        return unsafe { theirs(source) };
    }

    let done = Arc::new((Mutex::new(None), Condvar::new()));
    let (answer, address) = (done.clone(), source as usize);
    // After everything that is ready: an answer that has been read and not been handed over
    // yet is one of the bad moments, and it comes before this.
    let asked = gst::glib::idle_source_new(None, gst::glib::Priority::LOW, move || {
        let (done, changed) = &*answer;
        let mut done = done.lock().unwrap_or_else(PoisonError::into_inner);
        if done.is_none() {
            // SAFETY: whoever asked still has the source, or it would say so in `done`.
            *done = Some(unsafe { theirs(address as *mut GstBaseSrc) });
            changed.notify_all();
        }
        gst::glib::ControlFlow::Break
    });
    asked.attach(Some(&context));
    let (done, changed) = &*done;
    let (mut done, _) = changed
        .wait_timeout_while(
            done.lock().unwrap_or_else(PoisonError::into_inner),
            PATIENCE,
            |done| done.is_none(),
        )
        .unwrap_or_else(PoisonError::into_inner);
    *done.get_or_insert_with(|| {
        tracing::warn!("libsoup takes long to give up a request");
        unsafe { theirs(source) }
    })
}

/// The object that is the value of a signal with this number.
unsafe fn object(values: *const gobject::GValue, number: usize) -> *mut gobject::GObject {
    unsafe { gobject::g_value_get_object(values.add(number)) }
}

unsafe extern "C" fn queued(
    _: *mut gobject::GSignalInvocationHint,
    _: c_uint,
    values: *const gobject::GValue,
    _: *mut c_void,
) -> glib::gboolean {
    if let Some(context) = gst::glib::MainContext::thread_default() {
        let message = unsafe { object(values, 1) };
        requests().push(Request { message, context });
    }
    glib::GTRUE
}

unsafe extern "C" fn unqueued(
    _: *mut gobject::GSignalInvocationHint,
    _: c_uint,
    values: *const gobject::GValue,
    _: *mut c_void,
) -> glib::gboolean {
    let message = unsafe { object(values, 1) };
    requests().retain(|request| request.message != message);
    glib::GTRUE
}

fn over() -> glib::GQuark {
    unsafe { glib::g_quark_from_static_string(OVER.as_ptr()) }
}

unsafe extern "C" fn starting(
    _: *mut gobject::GSignalInvocationHint,
    _: c_uint,
    values: *const gobject::GValue,
    _: *mut c_void,
) -> glib::gboolean {
    unsafe { gobject::g_object_set_qdata(object(values, 0), over(), std::ptr::null_mut()) };
    glib::GTRUE
}

/// Remembers that a request is over, and sees to it that somebody asks. The class of its
/// stream is there by now, if it has had one.
unsafe extern "C" fn finished(
    _: *mut gobject::GSignalInvocationHint,
    _: c_uint,
    values: *const gobject::GValue,
    _: *mut c_void,
) -> glib::gboolean {
    unsafe {
        let message = object(values, 0);
        gobject::g_object_set_qdata(message, over(), message.cast());
        let stream = gobject::g_type_from_name(c"SoupClientInputStream".as_ptr());
        if stream != 0
            && let Some(class) = gobject::g_type_class_peek(stream)
                .cast::<InputStreamClass>()
                .as_ref()
        {
            put_before(&class.close, &CLOSE, close as Close as *mut c_void);
        }
    }
    glib::GTRUE
}

unsafe extern "C" fn close(
    stream: *mut c_void,
    cancellable: *mut c_void,
    error: *mut *mut glib::GError,
) -> glib::gboolean {
    // SAFETY: this is only in the class of streams that have a `message`, and only after
    // the function of libsoup has been put aside.
    unsafe {
        let mut message: *mut gobject::GObject = std::ptr::null_mut();
        gobject::g_object_get(
            stream.cast(),
            c"message".as_ptr(),
            &mut message as *mut _,
            std::ptr::null::<c_void>(),
        );
        if !message.is_null() {
            let is_over = !gobject::g_object_get_qdata(message, over()).is_null();
            gobject::g_object_unref(message);
            if is_over {
                return glib::GTRUE;
            }
        }
        let theirs: Close = std::mem::transmute(CLOSE.load(Ordering::Acquire));
        theirs(stream, cancellable, error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gst::glib;
    use gst::prelude::*;
    use std::ffi::{CString, c_char, c_int};
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::Instant;

    type Sent = unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void);

    struct Soup(*mut c_void);

    impl Soup {
        /// A function of libsoup, or of GLib below it.
        fn find(&self, name: &CStr) -> *mut c_void {
            // SAFETY: it is loaded, and only looked at.
            let found = unsafe { libc::dlsym(self.0, name.as_ptr()) };
            assert!(!found.is_null(), "no {name:?}");
            found
        }
    }

    struct Asked {
        soup: Soup,
        context: glib::MainLoop,
        cancellable: *mut c_void,
        gives_up: bool,
        length: Option<usize>,
    }

    /// What GStreamer does with an answer. With `gives_up` somebody has cancelled between
    /// the answer and this.
    unsafe extern "C" fn sent(session: *mut c_void, result: *mut c_void, request: *mut c_void) {
        unsafe {
            let request = &mut *request.cast::<Asked>();
            let find = |name| request.soup.find(name);
            if request.gives_up {
                let cancel: extern "C" fn(*mut c_void) =
                    std::mem::transmute(find(c"g_cancellable_cancel"));
                cancel(request.cancellable);
            }
            type Finish =
                extern "C" fn(*mut c_void, *mut c_void, *mut *mut glib::ffi::GError) -> *mut c_void;
            let finish: Finish = std::mem::transmute(find(c"soup_session_send_finish"));
            let mut error = std::ptr::null_mut();
            let stream = finish(session, result, &mut error);
            glib::ffi::g_clear_error(&mut error);
            if !stream.is_null() {
                type ReadAll = extern "C" fn(
                    *mut c_void,
                    *mut u8,
                    usize,
                    *mut usize,
                    *mut c_void,
                    *mut c_void,
                ) -> c_int;
                let read: ReadAll = std::mem::transmute(find(c"g_input_stream_read_all"));
                let (mut buffer, mut length) = ([0; 64], 0);
                let none = std::ptr::null_mut();
                let read = read(stream, buffer.as_mut_ptr(), 64, &mut length, none, none);
                request.length = (read != 0).then_some(length);
                gobject::g_object_unref(stream.cast());
            }
            request.context.quit();
        }
    }

    /// Without help the first bad moment comes within half a second here.
    #[test]
    fn whoever_seeks_may_do_so_at_any_moment_of_a_request() {
        const LENGTH: u64 = 100_000_000;
        crate::init().unwrap();
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/film.mp4", server.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in server.incoming() {
                std::thread::spawn(move || {
                    let mut stream = stream.unwrap();
                    let mut head = [0; 4096];
                    let length = stream.read(&mut head).unwrap_or(0);
                    let head = String::from_utf8_lossy(&head[..length]);
                    let start = head
                        .split_once("bytes=")
                        .and_then(|(_, range)| range.split('-').next()?.parse().ok())
                        .unwrap_or(0);
                    let answer = format!(
                        "HTTP/1.1 206 Partial Content\r\nAccept-Ranges: bytes\r\n\
                         Content-Length: {}\r\nContent-Range: bytes {start}-{}/{LENGTH}\r\n\r\n",
                        LENGTH - start,
                        LENGTH - 1
                    );
                    let mut left = stream.write_all(answer.as_bytes()).is_ok();
                    while left {
                        left = stream.write_all(&[0; 65536]).is_ok();
                    }
                });
            }
        });
        let films: Vec<_> = (0..3u64)
            .map(|film| {
                let address = address.clone();
                std::thread::spawn(move || {
                    let source = gst::ElementFactory::make("souphttpsrc")
                        .property("location", address)
                        .build()
                        .unwrap();
                    mend(&source);
                    let sink = gst::ElementFactory::make("fakesink").build().unwrap();
                    let pipeline = gst::Pipeline::new();
                    pipeline.add_many([&source, &sink]).unwrap();
                    source.link(&sink).unwrap();
                    pipeline.set_state(gst::State::Playing).unwrap();
                    let _ = pipeline.state(gst::ClockTime::from_seconds(5));
                    let until = Instant::now() + Duration::from_secs(2);
                    let mut number = film;
                    while Instant::now() < until {
                        number += 3;
                        source.send_event(gst::event::Seek::new(
                            1.0,
                            gst::SeekFlags::FLUSH,
                            gst::SeekType::Set,
                            gst::format::Bytes::from_u64(number * 7919 % LENGTH),
                            gst::SeekType::None,
                            gst::format::Bytes::ZERO,
                        ));
                        let next = Instant::now() + Duration::from_micros(number * 7 % 1200);
                        while Instant::now() < next {
                            std::hint::spin_loop();
                        }
                    }
                    pipeline.set_state(gst::State::Null).unwrap();
                })
            })
            .collect();
        for film in films {
            film.join().unwrap();
        }
    }

    #[test]
    fn a_request_that_is_given_up_as_its_answer_comes_does_no_harm() {
        crate::init().unwrap();
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/film.mp4", server.local_addr().unwrap());
        let address = CString::new(address).unwrap();
        std::thread::spawn(move || {
            for stream in server.incoming() {
                std::thread::spawn(move || {
                    let mut stream = stream.unwrap();
                    while stream.read(&mut [0; 4096]).is_ok_and(|length| length > 0) {
                        let answer = b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nfilm";
                        let _ = stream.write_all(answer);
                    }
                });
            }
        });
        let context = glib::MainContext::new();
        let mut request = Asked {
            // SAFETY: GStreamer loads the same one.
            soup: Soup(unsafe { libc::dlopen(LIBRARY.as_ptr(), libc::RTLD_LAZY) }),
            context: glib::MainLoop::new(Some(&context), false),
            cancellable: std::ptr::null_mut(),
            gives_up: false,
            length: None,
        };
        mend(&gst::ElementFactory::make("souphttpsrc").build().unwrap());
        context
            .with_thread_default(|| unsafe {
                let find = |name| request.soup.find(name);
                let new: extern "C" fn() -> *mut c_void =
                    std::mem::transmute(find(c"soup_session_new"));
                let message: extern "C" fn(*const c_char, *const c_char) -> *mut c_void =
                    std::mem::transmute(find(c"soup_message_new"));
                let cancellable: extern "C" fn() -> *mut c_void =
                    std::mem::transmute(find(c"g_cancellable_new"));
                type Send =
                    extern "C" fn(*mut c_void, *mut c_void, c_int, *mut c_void, Sent, *mut c_void);
                let send: Send = std::mem::transmute(find(c"soup_session_send_async"));
                let session = new();
                // GStreamer asks for another part of a film with the same message.
                let message = message(c"GET".as_ptr(), address.as_ptr());
                for gives_up in [true, false, false, true, false] {
                    request.gives_up = gives_up;
                    request.length = None;
                    request.cancellable = cancellable();
                    let to = (&raw mut request).cast();
                    send(session, message, 0, request.cancellable, sent, to);
                    request.context.run();
                    while context.iteration(false) {}
                    gobject::g_object_unref(request.cancellable.cast());
                    assert_eq!(request.length, (!gives_up).then_some(4));
                }
                gobject::g_object_unref(message.cast());
                gobject::g_object_unref(session.cast());
            })
            .unwrap();
    }
}
