# Translation units for the native binaries, sourced by build_cpp_binaries.sh
# after it sets CPP_SRC. The file names live in native-sources.list, which
# cmake/MatrixSources.cmake reads too. Optional in-process MLX sources are
# appended by the build script itself, since they depend on its flags.

COORDINATOR_SRCS=()
PROXY_SRCS=()
MLX_NATIVE_SRCS=()

_native_list="$(dirname "${BASH_SOURCE[0]}")/native-sources.list"
[ -f "$_native_list" ] || { echo "native-sources.list missing next to ${BASH_SOURCE[0]}" >&2; return 1 2>/dev/null || exit 1; }

while read -r _role _rel; do
  case "$_role" in
    ''|\#*) continue ;;
    coordinator) COORDINATOR_SRCS+=("$CPP_SRC/$_rel") ;;
    proxy)       PROXY_SRCS+=("$CPP_SRC/$_rel") ;;
    mlx-native)  MLX_NATIVE_SRCS+=("$CPP_SRC/$_rel") ;;
    config-service) ;;
    *) echo "unknown role in native-sources.list: $_role" >&2; return 1 2>/dev/null || exit 1 ;;
  esac
done < "$_native_list"

unset _native_list _role _rel
