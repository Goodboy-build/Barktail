use super::*;

#[test]
fn remote_paths_round_trip_literal_git_names() {
    let path = Path::new("/Users/demo/checkout #1/%22/what?\n.git");
    let location = qualify("dev@Build-A", path).unwrap();
    assert_eq!(
        location.to_str().unwrap(),
        "ssh://dev@Build-A/Users/demo/checkout #1/%22/what?\n.git"
    );
    assert_eq!(split(&location).unwrap(), Some(("dev@Build-A", path)));
    assert_eq!(split(Path::new("/tmp/ssh://alias")).unwrap(), None);
    assert!(split(Path::new("ssh://host")).is_err());
    assert!(split(Path::new("ssh:///tmp")).is_err());
    assert!(split(Path::new("ssh://-v/tmp")).is_err());
    assert!(qualify("host", Path::new("relative/path")).is_err());
}
