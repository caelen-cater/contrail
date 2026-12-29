//! What a mirror says back to its sender: which packets have come, and which are missing. A slow
//! network drops many of them, and GStreamer's own rules are made for one that is quick.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use gst::prelude::*;

/// How much may be said back to the sender, in bits a second. GStreamer takes 5 per cent of
/// 64 kbit/s, which is one word every quarter of a second, and most requests for a lost packet
/// then went out when it was too late, or never. This makes it one every 20 to 40 ms, as in a
/// browser.
const FEEDBACK: f64 = 50_000.0;
/// How often the sender hears which packets have come. GStreamer says it when a picture is
/// over, and never while there is none. Browsers make no picture while too much of what they
/// sent is without an answer, so on a slow network each waited for the other.
const REPORTS: Duration = Duration::from_millis(50);

/// How long to wait for a packet of a picture. One that does not come makes the whole picture
/// useless, and every one after it. On a slow network it is a matter of seconds until a large
/// picture is there and what was lost of it has come again, and a new picture would take as
/// long. GStreamer counts from when the picture began to arrive. The sink shows each picture
/// when it is there, so the sound does not wait for this.
const PATIENCE: Duration = Duration::from_secs(5);
/// Browsers forget after this time what they have sent.
const FORGOTTEN: Duration = Duration::from_secs(3);
/// How long to wait for what the sender has forgotten.
const NO_PATIENCE: Duration = Duration::from_millis(40);

/// How much later than the last a picture may be said to have come, for each second between
/// them. When they are a second later all at once, as they are behind a large one, GStreamer
/// sets its clock anew, and from then on throws away what is sent again of any picture before.
const DRIFT: f64 = 0.02;
/// In a second, for the times on packets of video.
const CLOCK_RATE: f64 = 90_000.0;

/// When to ask again for a packet, before anybody knows how long an answer takes.
const FIRST_REPEAT: Duration = Duration::from_millis(500);
const REPEATS: (Duration, Duration) = (Duration::from_millis(40), Duration::from_secs(1));

/// The packets of the picture that are missing, and what is known of the way to the sender.
#[derive(Default)]
struct Gaps {
    /// The number of the newest packet, and when the last one came.
    newest: Option<(u16, Duration)>,
    /// When each of the missing ones was first asked for.
    asked: HashMap<u16, Duration>,
    /// How long an answer takes.
    answer: Option<Duration>,
    /// The time on the newest picture, and when it is said to have come.
    picture: Option<(u32, Duration)>,
}

impl Gaps {
    fn asked(&mut self, now: Duration, number: u16) {
        // Of those that never come, only the last few say anything.
        self.asked
            .retain(|_, &mut since| now.saturating_sub(since) < PATIENCE * 2);
        self.asked.entry(number).or_insert(now);
    }

    /// A packet has come. False when the sender no longer has what is missing before it.
    fn packet(&mut self, now: Duration, number: u16) -> bool {
        if let Some(asked) = self.asked.remove(&number) {
            let took = now.saturating_sub(asked);
            self.answer = Some(match self.answer {
                Some(answer) => (answer * 3 + took) / 4,
                None => took,
            });
        }
        let Some((newest, heard)) = self.newest else {
            self.newest = Some((number, now));
            return true;
        };
        let ahead = number.wrapping_sub(newest);
        let is_newer = ahead != 0 && ahead < 0x8000;
        self.newest = Some((if is_newer { number } else { newest }, now));
        !(is_newer && ahead > 1 && now.saturating_sub(heard) >= FORGOTTEN)
    }

    /// When a packet is said to have come that came `now` for the first time.
    fn arrival(&mut self, now: Duration, stamp: u32) -> Duration {
        let Some((newest, arrival)) = self.picture else {
            self.picture = Some((stamp, now));
            return now;
        };
        let passed = f64::from(stamp.wrapping_sub(newest) as i32) / CLOCK_RATE;
        if passed < -PATIENCE.as_secs_f64() {
            // Nobody waits for one that old, so the sender has set its own clock anew.
            self.picture = Some((stamp, now));
            return now;
        }
        if passed <= 0.0 {
            return arrival.min(now);
        }
        let arrival = (arrival + Duration::from_secs_f64(passed * (1.0 + DRIFT))).min(now);
        self.picture = Some((stamp, arrival));
        arrival
    }

    /// When to ask again for the same packet. Sooner, and it comes twice: on a slow network each
    /// answer waits behind everything that is on its way already.
    fn repeat(&self) -> Duration {
        let (least, most) = REPEATS;
        self.answer
            .map_or(FIRST_REPEAT, |answer| (answer * 3 / 2).clamp(least, most))
    }
}

/// Has the sender told what has come, and asked for what is missing. `pictures` are the payload
/// types of video in the connection. Gives how long an answer takes, in milliseconds, which
/// changes as it goes on.
pub(super) fn mend_gaps(webrtc: &gst::Element, pictures: Vec<u8>) -> Arc<AtomicU64> {
    let way = Arc::new(AtomicU64::new(FIRST_REPEAT.as_millis() as u64));
    let bin = |element: &gst::Element| element.clone().downcast::<gst::Bin>().ok();
    let Some(rtpbin) = bin(webrtc).and_then(|webrtc| bin(&webrtc.by_name("rtpbin")?)) else {
        return way;
    };
    rtpbin.connect_element_added(|_, element| {
        if element
            .factory()
            .is_some_and(|factory| factory.name() == "rtpsession")
        {
            element.set_property("rtcp-fraction", FEEDBACK);
            // It would throw away one of the first packets that comes behind a gap, having told
            // the sender that it is there. Nobody can send that one again. Only the sender can
            // write what gets this far, so there is nothing to be careful about.
            element.set_property("probation", 0u32);
            let session = element.property::<gst::glib::Object>("internal-session");
            if session.has_property("twcc-feedback-interval") {
                session.set_property("twcc-feedback-interval", REPORTS.as_nanos() as u64);
            }
        }
    });
    let found = way.clone();
    rtpbin.connect("new-jitterbuffer", false, move |values| {
        let buffer = values.get(1)?.get::<gst::Element>().ok()?;
        // webrtcbin does this too, but the one of GStreamer 1.24 mostly forgets it.
        buffer.set_property("do-retransmission", true);
        // It would guess when the packet after the last one comes, from how often there were
        // pictures, and a desktop on which nothing moves any more has fewer of them. The first
        // packet of the next one was then written off before it was sent, and thrown away when
        // it came. That picture was broken, and those after it, so the display stayed as it
        // was or black.
        buffer.set_property("rtx-next-seqnum", false);
        watch(&buffer, pictures.clone(), found.clone());
        None
    });
    way
}

/// Sets how patient a buffer is. It learns from its first packet whether it is one of pictures,
/// and one of sound stays as it is.
fn watch(buffer: &gst::Element, pictures: Vec<u8>, way: Arc<AtomicU64>) {
    let Some(packets) = buffer.static_pad("sink") else {
        return;
    };
    let started = Instant::now();
    let gaps = Arc::new(Mutex::new(Gaps::default()));
    let weak = buffer.downgrade();
    let heard = gaps.clone();
    packets.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
        let (Some(buffer), Some(gst::PadProbeData::Buffer(packet))) =
            (weak.upgrade(), &mut info.data)
        else {
            return gst::PadProbeReturn::Ok;
        };
        let Some((payload, number, stamp)) = read_packet(packet) else {
            return gst::PadProbeReturn::Ok;
        };
        let Ok(mut gaps) = heard.lock() else {
            return gst::PadProbeReturn::Ok;
        };
        let is_first = gaps.newest.is_none();
        if is_first && !pictures.contains(&payload) {
            return gst::PadProbeReturn::Remove;
        }
        let can_come = gaps.packet(started.elapsed(), number);
        let repeat = gaps.repeat().as_millis() as i32;
        if let Some(answer) = gaps.answer {
            way.store(answer.as_millis() as u64, Ordering::Relaxed);
        }
        let came = packet.dts_or_pts();
        if let Some(came) = came.filter(|_| !packet.flags().contains(SENT_AGAIN)) {
            let arrival = gaps.arrival(came.into(), stamp);
            packet
                .make_mut()
                .set_dts(gst::ClockTime::try_from(arrival).ok());
        }
        drop(gaps);
        if is_first {
            // It would hold back the first packet for as long as it waits for any other.
            buffer.set_property("faststart-min-packets", 1u32);
            be_patient(&buffer, PATIENCE);
        }
        if buffer.property::<i32>("rtx-min-retry-timeout") != repeat {
            buffer.set_property("rtx-min-retry-timeout", repeat);
        }
        if !can_come {
            tracing::debug!("nothing came for too long to ask for what is missing");
            be_patient(&buffer, NO_PATIENCE);
            // Until it has moved on.
            let weak = buffer.downgrade();
            if let Some(out) = buffer.static_pad("src") {
                out.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
                    if let Some(buffer) = weak.upgrade() {
                        be_patient(&buffer, PATIENCE);
                    }
                    gst::PadProbeReturn::Remove
                });
            }
        }
        gst::PadProbeReturn::Ok
    });
    packets.add_probe(gst::PadProbeType::EVENT_UPSTREAM, move |_, info| {
        if let Some(gst::PadProbeData::Event(event)) = &info.data
            && let Some(request) = event.structure()
            && request.name() == "GstRTPRetransmissionRequest"
            && let Ok(number) = request.get::<u32>("seqnum")
            && let Ok(mut gaps) = gaps.lock()
        {
            gaps.asked(started.elapsed(), number as u16);
        }
        gst::PadProbeReturn::Ok
    });
}

fn be_patient(buffer: &gst::Element, wait: Duration) {
    buffer.set_property("latency", wait.as_millis() as u32);
}

/// `GST_RTP_BUFFER_FLAG_RETRANSMISSION`.
const SENT_AGAIN: gst::BufferFlags = gst::BufferFlags::from_bits_retain(1 << 20);

/// From the header of an RTP packet: the type of what is in it, its number, and the time on it.
fn read_packet(packet: &gst::BufferRef) -> Option<(u8, u16, u32)> {
    let mut head = [0; 8];
    packet.copy_to_slice(0, &mut head).ok()?;
    let [_, payload, a, b, stamp @ ..] = head;
    let number = u16::from_be_bytes([a, b]);
    Some((payload & 0x7f, number, u32::from_be_bytes(stamp)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn at(ms: u64) -> Duration {
        Duration::from_millis(ms)
    }

    #[test]
    fn asks_again_when_an_answer_could_have_come() {
        let mut gaps = Gaps::default();
        assert_eq!(gaps.repeat(), FIRST_REPEAT);

        // A slow network: every answer takes most of a second.
        gaps.packet(at(0), 65_534);
        gaps.packet(at(10), 1);
        gaps.asked(at(10), 65_535);
        gaps.asked(at(12), 0);
        // Asked again, which says nothing about how long the first answer takes.
        gaps.asked(at(510), 65_535);
        gaps.packet(at(610), 65_535);
        assert_eq!(gaps.repeat(), at(900));

        // Something that nobody has asked for, or that comes a second time.
        gaps.packet(at(4000), 65_535);
        assert_eq!(gaps.repeat(), at(900));

        // It gets quick again.
        for number in (3..40).step_by(2) {
            let now = u64::from(number) * 100 + 5000;
            gaps.packet(at(now), number + 1);
            gaps.asked(at(now), number);
            gaps.packet(at(now + 10), number);
        }
        assert_eq!(gaps.repeat(), REPEATS.0);
    }

    #[test]
    fn does_not_wait_for_what_the_sender_has_forgotten() {
        let mut gaps = Gaps::default();
        assert!(gaps.packet(at(0), 65_530));
        // Lost a moment ago.
        assert!(gaps.packet(at(900), 65_535));
        // Nothing moved for a while, and nothing is missing.
        assert!(gaps.packet(at(10_000), 0));
        // An old one, sent again.
        assert!(gaps.packet(at(14_000), 65_531));
        // The network was gone.
        assert!(!gaps.packet(at(17_000), 20));
        assert!(gaps.packet(at(17_010), 21));
        assert!(gaps.packet(at(17_020), 30));
    }

    #[test]
    fn pictures_behind_a_large_one_are_late_by_and_by() {
        let mut gaps = Gaps::default();
        let picture = |n: u32| 4_294_960_000u32.wrapping_add(n * 9000);
        assert_eq!(gaps.arrival(at(1000), picture(0)), at(1000));
        assert_eq!(gaps.arrival(at(2900), picture(0)), at(1000));
        // A tenth of a second apart, and they come at once and late.
        assert_eq!(gaps.arrival(at(3000), picture(1)), at(1102));
        assert_eq!(gaps.arrival(at(3000), picture(2)), at(1204));
        // It has caught up.
        assert_eq!(gaps.arrival(at(3100), picture(21)), at(3100));
        assert_eq!(gaps.arrival(at(3150), picture(22)), at(3150));
        // One that was overtaken.
        assert_eq!(gaps.arrival(at(3160), picture(21)), at(3150));
        // Another clock, an hour back and then an hour ahead.
        assert_eq!(
            gaps.arrival(at(4000), picture(0).wrapping_sub(324_000_000)),
            at(4000)
        );
        assert_eq!(gaps.arrival(at(4100), picture(0)), at(4100));
    }

    /// A packet of video as it leaves the network. `SENT_AGAIN` makes it one that was asked for.
    fn packet(number: u16, stamp: u32, came: u64, flags: gst::BufferFlags) -> gst::Buffer {
        let mut head = vec![0x80, 96];
        head.extend(number.to_be_bytes());
        head.extend(stamp.to_be_bytes());
        head.extend([0, 0, 0, 1, 0]);
        let mut packet = gst::Buffer::from_slice(head);
        let inside = packet.make_mut();
        inside.set_dts(gst::ClockTime::from_mseconds(came));
        inside.set_flags(flags);
        packet
    }

    fn caps() -> gst::Caps {
        gst::Caps::builder("application/x-rtp")
            .field("media", "video")
            .field("payload", 96)
            .field("clock-rate", 90_000)
            .field("encoding-name", "H264")
            .build()
    }

    /// Where the packets come from.
    fn network(to: &gst::Pad) -> gst::Pad {
        let network = gst::Pad::builder(gst::PadDirection::Src)
            .name("network")
            .build();
        network.set_active(true).unwrap();
        network.link(to).unwrap();
        network.push_event(gst::event::StreamStart::new("video"));
        network.push_event(gst::event::Caps::new(&caps()));
        let segment = gst::FormattedSegment::<gst::ClockTime>::new();
        network.push_event(gst::event::Segment::new(&segment));
        network
    }

    #[test]
    fn a_loss_right_at_the_beginning_costs_one_packet_and_not_two() {
        crate::init().unwrap();
        let pipeline = gst::Pipeline::new();
        // Stands for webrtcbin, which has the same in it.
        let webrtc = gst::Bin::new();
        let rtpbin = gst::ElementFactory::make("rtpbin")
            .name("rtpbin")
            .build()
            .unwrap();
        webrtc.add(&rtpbin).unwrap();
        pipeline.add(&webrtc).unwrap();
        mend_gaps(webrtc.upcast_ref(), vec![96]);
        rtpbin.connect("request-pt-map", false, |_| Some(caps().to_value()));
        let out = Arc::new(Mutex::new(Vec::new()));
        let seen = out.clone();
        rtpbin.connect_pad_added(move |rtpbin, pad| {
            if !pad.name().starts_with("recv_rtp_src") {
                return;
            }
            let sink = gst::ElementFactory::make("fakesink").build().unwrap();
            let webrtc = rtpbin.parent().unwrap().downcast::<gst::Bin>().unwrap();
            webrtc.add(&sink).unwrap();
            sink.sync_state_with_parent().unwrap();
            let seen = seen.clone();
            pad.add_probe(gst::PadProbeType::BUFFER, move |_, info| {
                if let Some(gst::PadProbeData::Buffer(packet)) = &info.data {
                    seen.lock().unwrap().push(read_packet(packet).unwrap().1);
                }
                gst::PadProbeReturn::Ok
            });
            pad.link(&sink.static_pad("sink").unwrap()).unwrap();
        });
        let into = rtpbin.request_pad_simple("recv_rtp_sink_0").unwrap();
        let ghost = gst::GhostPad::with_target(&into).unwrap();
        webrtc.add_pad(&ghost).unwrap();
        pipeline.set_state(gst::State::Playing).unwrap();

        let network = network(ghost.upcast_ref());
        // The second is lost, and comes late.
        for (at_ms, number) in [(0, 0), (10, 2), (20, 3), (30, 4), (40, 5), (300, 1)] {
            let packet = packet(number, 0, at_ms, gst::BufferFlags::empty());
            assert!(network.push(packet).is_ok());
            std::thread::sleep(at(10));
        }
        std::thread::sleep(at(200));
        pipeline.set_state(gst::State::Null).unwrap();
        assert_eq!(*out.lock().unwrap(), [0, 1, 2, 3, 4, 5]);
    }

    #[test]
    fn a_large_picture_on_a_slow_network_comes_out_whole() {
        crate::init().unwrap();
        let pipeline = gst::Pipeline::new();
        let make = |name: &str| gst::ElementFactory::make(name).build().unwrap();
        let (buffer, sink) = (make("rtpjitterbuffer"), make("fakesink"));
        buffer.set_property("latency", 40u32);
        buffer.set_property("do-retransmission", true);
        buffer.set_property("do-lost", true);
        buffer.set_property("rtx-next-seqnum", false);
        sink.set_property("sync", false);
        sink.set_property("async", false);
        watch(&buffer, vec![96], Arc::default());
        pipeline.add_many([&buffer, &sink]).unwrap();
        buffer.link(&sink).unwrap();
        // What comes out, and where the buffer has given a packet up.
        let out = Arc::new(Mutex::new(Vec::new()));
        let seen = out.clone();
        sink.static_pad("sink").unwrap().add_probe(
            gst::PadProbeType::BUFFER | gst::PadProbeType::EVENT_DOWNSTREAM,
            move |_, info| {
                let what = match &info.data {
                    Some(gst::PadProbeData::Buffer(packet)) => read_packet(packet).map(|p| p.1),
                    Some(gst::PadProbeData::Event(event)) if event.has_name("GstRTPPacketLost") => {
                        Some(u16::MAX)
                    }
                    _ => None,
                };
                seen.lock().unwrap().extend(what);
                gst::PadProbeReturn::Ok
            },
        );
        pipeline.set_state(gst::State::Playing).unwrap();

        let network = network(&buffer.static_pad("sink").unwrap());
        let started = Instant::now();
        let send = |number: u16, picture: u32, at_ms: u64, flags| {
            std::thread::sleep(at(at_ms).saturating_sub(started.elapsed()));
            let packet = packet(number, picture * 3000, at_ms, flags);
            assert!(network.push(packet).is_ok());
        };
        let new = gst::BufferFlags::empty();
        // The second packet of the first picture is lost, and the picture takes two seconds.
        for number in (0..40).filter(|&number| number != 1) {
            send(number, 0, u64::from(number) * 50, new);
        }
        // Those behind it are all as late as that, and one of them is lost as well.
        for number in (40..60).filter(|&number| number != 45) {
            send(
                number,
                u32::from(number) - 39,
                2000 + u64::from(number),
                new,
            );
        }
        send(1, 0, 2200, SENT_AGAIN);
        send(45, 6, 2300, SENT_AGAIN);
        std::thread::sleep(at(200));
        pipeline.set_state(gst::State::Null).unwrap();
        assert_eq!(*out.lock().unwrap(), (0..60).collect::<Vec<u16>>());
    }
}
