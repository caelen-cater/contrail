//! Being found on the real network of this machine, by a browser on it.
#![cfg(feature = "mdns")]
#![allow(clippy::unwrap_used)]

use std::time::{Duration, Instant};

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
