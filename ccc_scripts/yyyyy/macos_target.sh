# macos_target.sh — sourced: the oldest macOS the shipped build runs on, and the
# prefix holding the third-party libraries built for it (see macos_deps.sh).
# The one place either default is written.
MATRIX_MACOS_MIN="${MATRIX_MACOS_MIN:-14.0}"
# Under the install root, not $HOME: conda writes this path into the dylibs that
# ship, so it must not name the person who built them.
MATRIX_MACOS_DEPS_ROOT="${MATRIX_MACOS_DEPS_ROOT:-${MATRIX_PREFIX:-/opt/cofiswarm-desktop}/build-deps}"
