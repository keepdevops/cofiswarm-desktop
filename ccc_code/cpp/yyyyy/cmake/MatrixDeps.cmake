# Third-party dependency resolution for the Matrix native binaries.
#
# Exposes three imported INTERFACE targets so the target definitions in the
# top-level CMakeLists stay free of platform branching:
#
#   matrix::prometheus  prometheus-cpp core   (required — coordinator /metrics)
#   matrix::pq          libpq                 (required — RAG retrieval path)
#   matrix::zmq         libzmq                (required — MATRIX_ZMQ_BUS=1 bus)
#
# Resolution order for each is: CMake config package → pkg-config → (prometheus
# only) FetchContent. The bash build's final fallback of "link bare -l<name> and
# hope the default search path finds it" is deliberately NOT reproduced: it turns
# a missing dependency into a link error 110 translation units later, with no
# indication of which library is absent.

include(FetchContent)
find_package(PkgConfig QUIET)

# ── prometheus-cpp ───────────────────────────────────────────────────────────
# Packaged on Fedora/openSUSE; absent from Debian/Ubuntu/Arch. Rather than the
# old shell path (git clone + cmake + `sudo make install` into /usr/local), fall
# back to FetchContent: no sudo, no distro package map, no ldconfig, and the
# version is pinned here instead of being whatever HEAD happened to be.
add_library(matrix_prometheus INTERFACE)
add_library(matrix::prometheus ALIAS matrix_prometheus)

set(_prom_found FALSE)
find_package(prometheus-cpp CONFIG QUIET)
if(prometheus-cpp_FOUND)
  target_link_libraries(matrix_prometheus INTERFACE prometheus-cpp::core)
  set(_prom_found TRUE)
  message(STATUS "prometheus-cpp: CMake config package")
elseif(PKG_CONFIG_FOUND)
  foreach(_mod prometheus-cpp-core libprometheus-cpp-core)
    pkg_check_modules(PROM QUIET IMPORTED_TARGET ${_mod})
    if(PROM_FOUND)
      target_link_libraries(matrix_prometheus INTERFACE PkgConfig::PROM)
      set(_prom_found TRUE)
      message(STATUS "prometheus-cpp: pkg-config (${_mod})")
      break()
    endif()
  endforeach()
endif()

if(NOT _prom_found)
  if(NOT MATRIX_FETCH_PROMETHEUS)
    message(FATAL_ERROR
      "prometheus-cpp not found and -DMATRIX_FETCH_PROMETHEUS=OFF was set.\n"
      "  Install it (dnf install prometheus-cpp-devel / zypper install prometheus-cpp-devel),\n"
      "  or re-configure with -DMATRIX_FETCH_PROMETHEUS=ON to build it in-tree.")
  endif()
  message(STATUS "prometheus-cpp: not installed — fetching ${MATRIX_PROMETHEUS_TAG} and building in-tree")
  # Only the core library is linked (the bash build used -lprometheus-cpp-core
  # alone). With PULL and PUSH off, prometheus-cpp needs neither its civetweb nor
  # its curl submodule, so a shallow clone with no submodules is sufficient.
  set(ENABLE_PULL        OFF CACHE BOOL "" FORCE)
  set(ENABLE_PUSH        OFF CACHE BOOL "" FORCE)
  set(ENABLE_COMPRESSION OFF CACHE BOOL "" FORCE)
  set(ENABLE_TESTING     OFF CACHE BOOL "" FORCE)
  set(BUILD_SHARED_LIBS  OFF CACHE BOOL "" FORCE)
  FetchContent_Declare(prometheus-cpp
    GIT_REPOSITORY https://github.com/jupp0r/prometheus-cpp.git
    GIT_TAG        ${MATRIX_PROMETHEUS_TAG}
    GIT_SHALLOW    TRUE)
  FetchContent_MakeAvailable(prometheus-cpp)
  target_link_libraries(matrix_prometheus INTERFACE prometheus-cpp::core)
endif()

# ── libpq ────────────────────────────────────────────────────────────────────
add_library(matrix_pq INTERFACE)
add_library(matrix::pq ALIAS matrix_pq)

set(_pq_found FALSE)
if(PKG_CONFIG_FOUND)
  pkg_check_modules(PQ QUIET IMPORTED_TARGET libpq)
  if(PQ_FOUND)
    target_link_libraries(matrix_pq INTERFACE PkgConfig::PQ)
    set(_pq_found TRUE)
    message(STATUS "libpq: pkg-config")
  endif()
endif()
if(NOT _pq_found AND APPLE)
  # Homebrew keeps libpq keg-only, so it is off the default pkg-config path.
  execute_process(COMMAND brew --prefix libpq
    OUTPUT_VARIABLE _brew_pq OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
  if(_brew_pq AND EXISTS "${_brew_pq}/include/libpq-fe.h")
    target_include_directories(matrix_pq INTERFACE "${_brew_pq}/include")
    target_link_libraries(matrix_pq INTERFACE "-L${_brew_pq}/lib" pq)
    set(_pq_found TRUE)
    message(STATUS "libpq: Homebrew keg (${_brew_pq})")
  endif()
endif()
if(NOT _pq_found)
  message(FATAL_ERROR
    "libpq not found. Install the development package:\n"
    "  apt install libpq-dev | dnf install libpq-devel | pacman -S postgresql-libs\n"
    "  zypper install postgresql-devel | brew install libpq")
endif()

# ── libzmq ───────────────────────────────────────────────────────────────────
# Required, not optional: ccc_scripts/matrix-env.sh exports MATRIX_ZMQ_BUS=1, so
# the coordinator publishes every token frame onto the Subject→Observer bus.
add_library(matrix_zmq INTERFACE)
add_library(matrix::zmq ALIAS matrix_zmq)

set(_zmq_found FALSE)
if(PKG_CONFIG_FOUND)
  pkg_check_modules(ZMQ QUIET IMPORTED_TARGET libzmq)
  if(ZMQ_FOUND)
    target_link_libraries(matrix_zmq INTERFACE PkgConfig::ZMQ)
    set(_zmq_found TRUE)
    message(STATUS "libzmq: pkg-config")
  endif()
endif()
if(NOT _zmq_found)
  message(FATAL_ERROR
    "libzmq not found. Install the development package:\n"
    "  apt install libzmq3-dev | dnf install zeromq-devel | pacman -S zeromq\n"
    "  zypper install zeromq-devel | brew install zeromq")
endif()

# cppzmq — the header-only C++ binding (zmq.hpp), used by zmq_event_publisher.cpp
# and zmq_synthesis_reducer.cpp.
#
# This needs its own check: pkg-config libzmq describes the C library, and it
# resolves happily when zmq.hpp is absent. On Debian/Ubuntu the header lives in
# cppzmq-dev, which is only a *Recommends* of libzmq3-dev — so any
# --no-install-recommends install (containers, CI, minimal images) satisfies
# every pkg-config probe and then dies at the first #include <zmq.hpp>.
find_path(MATRIX_CPPZMQ_INCLUDE_DIR zmq.hpp
  HINTS ${ZMQ_INCLUDE_DIRS} ${ZMQ_INCLUDEDIR}
  PATHS /usr/include /usr/local/include)
if(NOT MATRIX_CPPZMQ_INCLUDE_DIR)
  message(FATAL_ERROR
    "zmq.hpp (cppzmq) not found — libzmq alone is not enough.\n"
    "  apt install cppzmq-dev | dnf install cppzmq-devel | pacman -S cppzmq\n"
    "  zypper install cppzmq-devel | brew install cppzmq\n"
    "  On Debian/Ubuntu note that cppzmq-dev is only a Recommends of libzmq3-dev,\n"
    "  so --no-install-recommends installs will not have pulled it in.")
endif()
message(STATUS "cppzmq: ${MATRIX_CPPZMQ_INCLUDE_DIR}/zmq.hpp")
target_include_directories(matrix_zmq INTERFACE "${MATRIX_CPPZMQ_INCLUDE_DIR}")

# Shared topic schema for the ZMQ bus lives in the sibling zmq-bridge component.
set(_zmq_bridge_include "${CMAKE_CURRENT_SOURCE_DIR}/../zmq-bridge/include")
if(NOT EXISTS "${_zmq_bridge_include}")
  message(FATAL_ERROR
    "zmq-bridge headers not found at ${_zmq_bridge_include} — incomplete checkout?")
endif()
target_include_directories(matrix_zmq INTERFACE "${_zmq_bridge_include}")
