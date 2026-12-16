use super::binary;

#[test]
fn embeds_the_linux_agents_for_the_matching_architectures() {
    // The little-endian ELF e_machine field follows the 16-byte identifier and e_type.
    for (arch, machine) in [("aarch64", 183_u16), ("arm64", 183), ("x86_64", 62)] {
        let bytes = binary("Linux", arch).unwrap();
        assert_eq!(&bytes[..6], b"\x7fELF\x02\x01");
        assert_eq!(&bytes[18..20], machine.to_le_bytes());
    }
}

#[cfg(target_os = "macos")]
#[test]
fn embeds_the_macos_agents_for_the_matching_architectures() {
    // Mach-O 64-bit magic followed by the CPU type.
    for (arch, cpu) in [("arm64", 0x0100000c_u32), ("x86_64", 0x01000007)] {
        let bytes = binary("Darwin", arch).unwrap();
        assert_eq!(&bytes[..4], b"\xcf\xfa\xed\xfe");
        assert_eq!(&bytes[4..8], cpu.to_le_bytes());
    }
}

#[test]
fn rejects_unknown_platforms() {
    assert!(binary("FreeBSD", "x86_64").is_err());
    assert!(binary("Linux", "armv7l").is_err());
}
