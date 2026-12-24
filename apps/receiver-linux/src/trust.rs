//! Which relays to believe.
//!
//! A relay on the internet needs a certificate like any website. One at home
//! cannot get such a certificate and makes its own, so any is taken there. That
//! gives little away: a relay is not trusted with anything in the first place.
//! It sees who talks to whom, and cannot read, change or fake what they say
//! (PROTOCOL.md, section 17). Someone who wants certainty sets `relay_ca`.

use std::net::IpAddr;
use std::path::Path;
use std::sync::Arc;

use anyhow::Context;
use tokio_rustls::rustls::client::WebPkiServerVerifier;
use tokio_rustls::rustls::client::danger::{
    HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier,
};
use tokio_rustls::rustls::crypto::{
    CryptoProvider, ring, verify_tls12_signature, verify_tls13_signature,
};
use tokio_rustls::rustls::pki_types::pem::PemObject;
use tokio_rustls::rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use tokio_rustls::rustls::{
    ClientConfig, DigitallySignedStruct, Error, RootCertStore, SignatureScheme,
};

pub fn client_config(relay_host: Option<&str>, ca: Option<&Path>) -> anyhow::Result<ClientConfig> {
    // The other provider needs a C compiler for every target, the Raspberry Pi included.
    #[allow(deprecated)]
    let provider = Arc::new(ring::default_provider());
    let builder = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()?;
    if ca.is_none() && relay_host.is_some_and(is_private) {
        tracing::info!("the relay is on this network, so its own certificate is accepted");
        return Ok(builder
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(AnyCertificate(provider)))
            .with_no_client_auth());
    }
    let mut roots = RootCertStore::empty();
    let system = rustls_native_certs::load_native_certs();
    roots.add_parsable_certificates(system.certs);
    if let Some(path) = ca {
        for certificate in CertificateDer::pem_file_iter(path)
            .with_context(|| format!("could not read {}", path.display()))?
        {
            roots
                .add(certificate?)
                .with_context(|| format!("{} is not a certificate to trust", path.display()))?;
        }
    }
    let verifier = WebPkiServerVerifier::builder_with_provider(roots.into(), provider)
        .build()
        .context("this machine trusts no certificates at all")?;
    Ok(builder.with_webpki_verifier(verifier).with_no_client_auth())
}

/// Whether a host is one that no certificate authority would vouch for.
pub fn is_private(host: &str) -> bool {
    let host = host
        .rsplit_once(':')
        .filter(|(_, port)| port.bytes().all(|b| b.is_ascii_digit()))
        .map_or(host, |(name, _)| name);
    let name = host.trim_matches(['[', ']']);
    match name.parse::<IpAddr>().map(|ip| ip.to_canonical()) {
        Ok(IpAddr::V4(ip)) => {
            ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || (ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64)
        }
        Ok(IpAddr::V6(ip)) => {
            ip.is_loopback() || ip.is_unique_local() || ip.is_unicast_link_local()
        }
        Err(_) => {
            !name.contains('.')
                || [".local", ".lan", ".home", ".internal", ".home.arpa"]
                    .iter()
                    .any(|end| name.ends_with(end))
        }
    }
}

/// Takes any certificate, and still checks that the other side holds its key.
#[derive(Debug)]
struct AnyCertificate(Arc<CryptoProvider>);

impl ServerCertVerifier for AnyCertificate {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_home_networks_are_private() {
        for host in [
            "192.168.1.5:8443",
            "10.0.0.7",
            "172.20.1.1:8443",
            "localhost:8080",
            "127.0.0.1",
            "[::1]:8443",
            "[fd00::1]:8443",
            "100.64.3.2",
            "nas.local:8443",
            "relay.lan",
            "box",
        ] {
            assert!(is_private(host), "{host}");
        }
        for host in [
            "contrail.sh",
            "relay.example.org:8443",
            "8.8.8.8:443",
            "172.32.0.1",
            "[2001:db8::1]:443",
            "local.example.org",
            "100.128.0.1",
        ] {
            assert!(!is_private(host), "{host}");
        }
    }

    #[test]
    fn a_missing_certificate_file_is_an_error() {
        assert!(client_config(Some("192.168.1.5"), Some(Path::new("/nowhere/ca.pem"))).is_err());
        assert!(client_config(Some("192.168.1.5"), None).is_ok());
    }
}
