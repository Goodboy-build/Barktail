use super::*;

#[test]
fn accepts_only_web_urls() {
    for address in ["http://localhost:3000", "https://[::1]:8080/path?q=1#top"] {
        assert!(web_url(address).is_ok(), "{address}");
    }
    for address in [
        "http://",
        "file:///etc/hosts",
        "javascript:alert(1)",
        "--help",
    ] {
        assert!(web_url(address).is_err(), "{address}");
    }
}
