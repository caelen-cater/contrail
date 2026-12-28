//! A film over real sockets, as a player asks for it.
#![allow(clippy::unwrap_used)]

use std::net::IpAddr;

use contrail_interop_serve::FileServer;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

const HERE: IpAddr = IpAddr::V4(std::net::Ipv4Addr::LOCALHOST);

async fn ask(url: &str, method: &str, headers: &str) -> (String, Vec<u8>) {
    let (host, path) = url
        .strip_prefix("http://")
        .unwrap()
        .split_once('/')
        .unwrap();
    let mut stream = TcpStream::connect(host).await.unwrap();
    let request =
        format!("{method} /{path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n{headers}\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer).await.unwrap();
    let end = answer
        .windows(4)
        .position(|part| part == b"\r\n\r\n")
        .unwrap();
    let head = String::from_utf8(answer[..end].to_vec()).unwrap();
    (head.to_lowercase(), answer.split_off(end + 4))
}

#[tokio::test]
async fn a_film_in_parts_and_not_a_word_about_its_name() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("My holiday.MP4");
    let film: Vec<u8> = (0..300_000_u32).map(|byte| byte as u8).collect();
    std::fs::write(&path, &film).unwrap();
    let server = FileServer::start().await.unwrap();
    let offer = server.offer(&path).unwrap();
    let url = offer.url(HERE).unwrap();
    assert_eq!(offer.mime(), "video/mp4");
    assert!(url.ends_with("/file.mp4"), "{url}");
    assert_eq!(url.split('/').nth(3).unwrap().len(), 32);

    let guess = url.replace(url.split('/').nth(3).unwrap(), &"0".repeat(32));
    let (head, body) = ask(&guess, "GET", "").await;
    assert!(head.starts_with("http/1.1 404"), "{head}");
    assert!(body.is_empty() && !offer.was_asked_for());
    let (head, body) = ask(&url, "GET", "").await;
    assert!(offer.was_asked_for());
    assert!(head.starts_with("http/1.1 200"), "{head}");
    assert!(head.contains("content-type: video/mp4") && head.contains("accept-ranges: bytes"));
    assert!(head.contains("access-control-allow-origin: *"));
    assert_eq!(body, film);

    let (head, body) = ask(&url, "GET", "Range: bytes=100000-200000\r\n").await;
    assert!(head.starts_with("http/1.1 206"), "{head}");
    assert!(head.contains("content-range: bytes 100000-200000/300000"));
    assert_eq!(body, film[100_000..=200_000]);
    let (head, _) = ask(&url, "GET", "Range: bytes=300000-\r\n").await;
    assert!(head.starts_with("http/1.1 416") && head.contains("bytes */300000"));
    let (head, body) = ask(&url, "HEAD", "").await;
    assert!(head.contains("content-length: 300000") && body.is_empty());
    let (head, _) = ask(&url, "OPTIONS", "").await;
    assert!(head.starts_with("http/1.1 204") && head.contains("access-control-allow-headers"));
    let (head, _) = ask(&url, "POST", "").await;
    assert!(head.starts_with("http/1.1 405"), "{head}");

    drop(offer);
    let (head, _) = ask(&url, "GET", "").await;
    assert!(head.starts_with("http/1.1 404"), "{head}");
}

#[tokio::test]
async fn a_folder_and_a_file_that_is_not_there() {
    let server = FileServer::start().await.unwrap();
    assert!(server.offer(std::env::temp_dir()).is_err());
    assert!(server.offer("/nowhere/film.mp4").is_err());
}
