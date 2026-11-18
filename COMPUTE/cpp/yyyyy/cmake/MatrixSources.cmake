# Source lists for the Matrix native binaries.
#
# The paths live in ccc_scripts/yyyyy/native-sources.list, which the bash
# build reads as well. They are explicit rather than globbed on purpose:
# cpp_core/src holds sources the coordinator and the proxy must not both
# link, and mlx_embed.cpp must never be linked into either (it is the only
# source that includes real MLX headers and it is Darwin-arm64 only). A glob
# would silently pull it in and break the Linux build.
#
# The modes/ directory IS globbed, matching the bash build, so a newly added
# orchestration mode is picked up without editing the list.

set(MATRIX_CORE "${CMAKE_CURRENT_SOURCE_DIR}/cpp_core/src")

file(GLOB MATRIX_MODES_SOURCES CONFIGURE_DEPENDS "${MATRIX_CORE}/modes/*.cpp")
if(NOT MATRIX_MODES_SOURCES)
  message(FATAL_ERROR "No sources under cpp_core/src/modes/*.cpp")
endif()

set(_NATIVE_LIST "${CMAKE_CURRENT_LIST_DIR}/../../../../ccc_scripts/yyyyy/native-sources.list")
if(NOT EXISTS "${_NATIVE_LIST}")
  message(FATAL_ERROR "native source list missing: ${_NATIVE_LIST}")
endif()
# Re-run configure when the list changes, or a new source is missing at link time.
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${_NATIVE_LIST}")
file(STRINGS "${_NATIVE_LIST}" _NATIVE_LINES)
foreach(_line IN LISTS _NATIVE_LINES)
  if(_line MATCHES "^[ \t]*#" OR _line MATCHES "^[ \t]*$")
    continue()
  endif()
  if(NOT _line MATCHES "^([a-z-]+)[ \t]+([^ \t]+)$")
    message(FATAL_ERROR "bad native source line: ${_line}")
  endif()
  set(_path "${MATRIX_CORE}/${CMAKE_MATCH_2}")
  if(CMAKE_MATCH_1 STREQUAL "coordinator")
    list(APPEND MATRIX_COORDINATOR_SOURCES "${_path}")
  elseif(CMAKE_MATCH_1 STREQUAL "proxy")
    list(APPEND MATRIX_PROXY_SOURCES "${_path}")
  elseif(CMAKE_MATCH_1 STREQUAL "mlx-native")
    list(APPEND MATRIX_MLX_NATIVE_SOURCES "${_path}")
  else()
    message(FATAL_ERROR "unknown native source role '${CMAKE_MATCH_1}' in: ${_line}")
  endif()
endforeach()

# Vendored BLAKE2b. Compiled as C99 — the header wraps its declarations in
# extern "C" for the C++ callers.
set(MATRIX_BLAKE2B_SOURCE "${MATRIX_CORE}/blake2b.c")
