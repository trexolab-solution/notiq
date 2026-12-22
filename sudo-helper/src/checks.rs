//! Whether someone other than root could change what a path leads to.

/// `mode` as `stat` gives it. A folder with the sticky bit (like /tmp) lets others add files but not replace root's.
pub fn others_can_change(uid: u32, mode: u32, is_dir: bool) -> bool {
    uid != 0 || (mode & 0o022 != 0 && !(is_dir && mode & 0o1000 != 0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_root_s_own_unshared_files_are_safe() {
        assert!(!others_can_change(0, 0o100755, false));
        assert!(!others_can_change(0, 0o040755, true));
        assert!(!others_can_change(0, 0o041777, true));
        assert!(others_can_change(1000, 0o100755, false));
        assert!(others_can_change(0, 0o100775, false));
        assert!(others_can_change(0, 0o100757, false));
        assert!(others_can_change(0, 0o040777, true));
        // The sticky bit means nothing on a file.
        assert!(others_can_change(0, 0o101777, false));
    }
}
