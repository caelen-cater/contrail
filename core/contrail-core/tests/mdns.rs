//! Being found on the real network of this machine, by a browser on it.
#![cfg(feature = "mdns")]
#![allow(clippy::unwrap_used)]

use std::{
    net::{Ipv4Addr, Ipv6Addr, SocketAddrV4, UdpSocket},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use contrail_core::{
    address::RelayAddress,
    discovery::Advertisement,
    identity::Identity,
    mdns::{Advertiser, Browser, Nearby},
    message::Mode,
};

/// Waits for news that fits. Other receivers on the network are none of its business.
fn wait(browser: &mut Browser, fits: impl Fn(&Nearby) -> bool) -> Nearby {
    let until = Instant::now() + Duration::from_secs(15);
    while Instant::now() < until {
        match browser.next_within(Duration::from_secs(1)) {
            Some(news) if fits(&news) => return news,
            _ => {}
        }
    }
    panic!("nothing came in 15 seconds. Does this machine have a network with multicast?");
}

#[test]
fn a_receiver_is_found_followed_and_missed() {
    let identity = Identity::generate();
    let mut advertisement = Advertisement {
        id: identity.id().clone(),
        name: "St. Mary's TV \\ 2nd floor".to_owned(),
        fingerprint: identity.public().fingerprint(),
        modes: vec![Mode::Url, Mode::Mirror],
        relay: Some(RelayAddress::parse("http://192.168.1.5:8080").unwrap()),
        public_half: Some("K7".to_owned()),
    };
    let mut browser = Browser::new().unwrap();
    let mut advertiser = Advertiser::new(27_272).unwrap();
    advertiser.show(&advertisement).unwrap();
    let id = identity.id().clone();
    let news = wait(
        &mut browser,
        |news| matches!(news, Nearby::Found(found) if found.id == id),
    );
    let Nearby::Found(found) = news else {
        unreachable!()
    };
    assert_eq!(found.name, advertisement.name);
    assert_eq!(found.fingerprint.as_ref(), Some(&advertisement.fingerprint));
    assert_eq!(
        (found.modes, found.relay),
        (advertisement.modes.clone(), advertisement.relay.clone())
    );
    assert!(!found.direct.is_empty() && found.direct.iter().all(|at| at.ends_with(":27272")));

    advertisement.public_half = Some("Q3".to_owned());
    advertiser.show(&advertisement).unwrap();
    wait(
        &mut browser,
        |news| matches!(news, Nearby::Found(found) if found.id == id && found.public_half.as_deref() == Some("Q3")),
    );

    drop(advertiser);
    wait(&mut browser, |news| *news == Nearby::Lost(id.clone()));
}

const GROUP: Ipv4Addr = Ipv4Addr::new(224, 0, 0, 251);

/// A name as DNS writes it.
fn encoded(name: &str) -> Vec<u8> {
    let parts = name.trim_end_matches('.').split('.');
    let mut bytes: Vec<u8> = parts
        .flat_map(|part| [&[part.len() as u8], part.as_bytes()].concat())
        .collect();
    bytes.push(0);
    bytes
}

fn answer(records: &[(&str, u16, Vec<u8>)]) -> Vec<u8> {
    let mut packet = vec![0, 0, 0x84, 0, 0, 0, 0, records.len() as u8, 0, 0, 0, 0];
    for (name, kind, data) in records {
        packet.extend(encoded(name));
        packet.extend(kind.to_be_bytes());
        packet.extend([0, 1, 0, 0, 0, 120]);
        packet.extend((data.len() as u16).to_be_bytes());
        packet.extend(data);
    }
    packet
}

/// A receiver whose first word came over IPv6: it has said everything about itself, and
/// where it is only in a way that no URL can. It says its address when it is asked for it.
#[test]
fn an_address_that_can_be_used_is_asked_for() {
    const HOST: &str = "contrail-test.local.";
    const A: u16 = 1;
    let identity = Identity::generate();
    let advertisement = Advertisement {
        id: identity.id().clone(),
        name: "Upstairs".to_owned(),
        fingerprint: identity.public().fingerprint(),
        modes: vec![Mode::Url],
        relay: None,
        public_half: None,
    };
    let service = "Upstairs._contrail._tcp.local.";
    let txt = advertisement.txt();
    let txt = txt.iter().map(|(key, value)| format!("{key}={value}"));
    let txt = txt.flat_map(|pair| [&[pair.len() as u8], pair.as_bytes()].concat());
    let link_local = Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 1);
    let everything = answer(&[
        ("_contrail._tcp.local.", 12, encoded(service)),
        (
            service,
            33,
            [&[0, 0, 0, 0, 0x6a, 0x88][..], &encoded(HOST)].concat(),
        ),
        (service, 16, txt.collect()),
        (HOST, 28, link_local.octets().to_vec()),
    ]);
    let address = answer(&[(HOST, A, vec![192, 0, 2, 7])]);

    let socket = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::DGRAM, None).unwrap();
    socket.set_reuse_address(true).unwrap();
    #[cfg(unix)]
    socket.set_reuse_port(true).unwrap();
    let port = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 5353);
    socket.bind(&port.into()).unwrap();
    let socket = UdpSocket::from(socket);
    socket
        .join_multicast_v4(&GROUP, &Ipv4Addr::UNSPECIFIED)
        .unwrap();
    let mut browser = Browser::new().unwrap();
    let is_over = Arc::new(AtomicBool::new(false));
    let over = is_over.clone();
    let there = thread::spawn(move || {
        let question = [&encoded(HOST)[..], &A.to_be_bytes()].concat();
        let mut packet = [0; 9000];
        socket
            .set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        let mut next = Instant::now();
        while !over.load(Ordering::Relaxed) {
            if next <= Instant::now() {
                socket.send_to(&everything, (GROUP, 5353)).unwrap();
                next += Duration::from_secs(1);
            }
            let Ok((length, _)) = socket.recv_from(&mut packet) else {
                continue;
            };
            let is_question = packet[2] & 0x80 == 0;
            let mut parts = packet[12..length].windows(question.len());
            if is_question && parts.any(|part| part == question) {
                socket.send_to(&address, (GROUP, 5353)).unwrap();
            }
        }
    });
    let id = identity.id().clone();
    let news = wait(
        &mut browser,
        |news| matches!(news, Nearby::Found(found) if found.id == id && !found.direct.is_empty()),
    );
    is_over.store(true, Ordering::Relaxed);
    there.join().unwrap();
    let Nearby::Found(found) = news else {
        unreachable!()
    };
    assert_eq!(found.direct, ["192.0.2.7:27272"]);
}
