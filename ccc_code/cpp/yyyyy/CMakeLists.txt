# Matrix Swarm native binaries — coordinator, proxy, matrix_config_service.
#
# Replaces the serial `c++` invocations in ccc_scripts/yyyyy/build_cpp_binaries.sh
# with a parallel, incremental build. Primary target is Linux (x64 / arm64);
# macOS arm64 is also supported so both lineages share one build definition.
#
#   cmake -S ccc_code/cpp/yyyyy -B build-cmake -G Ninja
#   cmake --build build-cmake
#
# ccc_scripts/yyyyy/build_cpp_cmake.sh wraps this and stages the binaries where
# install_cpp_binaries.sh expects them.
#
# MLX: no target here links MLX. The MLX probe project under cpp_core/ is Darwin
# arm64 only and is opt-in via -DMATRIX_ENABLE_MLX=ON; see the guard at the end.

cmake_minimum_required(VERSION 3.20)
project(matrix_native LANGUAGES C CXX)

set(CMAKE_C_STANDARD 99)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

# Release means -O2 with asserts left enabled, matching what
# build_cpp_binaries.sh has always produced. CMake's stock Release is
# "-O3 -DNDEBUG", and adopting it here would have made this a codegen change on
# top of a build-system change — so a runtime regression after the switch would
# have had two candidate causes instead of one. The project's own sources use no
# assert(), but the vendored httplib.h and json.hpp do, and NDEBUG would silence
# them. Opt into the stock flags with -DCMAKE_CXX_FLAGS_RELEASE="-O3 -DNDEBUG".
set(CMAKE_C_FLAGS_RELEASE   "-O2" CACHE STRING "" FORCE)
set(CMAKE_CXX_FLAGS_RELEASE "-O2" CACHE STRING "" FORCE)

# ── Options ──────────────────────────────────────────────────────────────────
set(MATRIX_VERSION "dev" CACHE STRING
    "Version stamped into the coordinator and reported by /api/version")
set(MATRIX_BUILD_DATE "" CACHE STRING
    "Build stamp reported as /api/version 'built'; build_cpp_cmake.sh passes the git commit time. Empty = unstamped")
set(MATRIX_PROMETHEUS_TAG "v1.3.0" CACHE STRING
    "prometheus-cpp git tag used when it must be fetched and built in-tree")
option(MATRIX_FETCH_PROMETHEUS
       "Build prometheus-cpp in-tree when no installed copy is found" ON)
option(MATRIX_ENABLE_MLX
       "Build the Darwin-arm64-only MLX probe project under cpp_core/" OFF)
option(MATRIX_SANITIZE_ADDRESS "Build with AddressSanitizer" OFF)
# ON matches the shipped build (build-dist.sh); turning it off makes a dev
# coordinator that differs from what customers run.
option(MATRIX_MLX_NATIVE_COORD
       "Native MLX coordinator routes + model registry (shipped default)" ON)

if(MATRIX_VERSION STREQUAL "dev")
  message(WARNING
    "MATRIX_VERSION is 'dev' — /api/version will report 'dev'. "
    "Pass -DMATRIX_VERSION=x.y.z (build_cpp_cmake.sh reads it from package.json).")
endif()
message(STATUS "MATRIX_VERSION = ${MATRIX_VERSION}")

list(APPEND CMAKE_MODULE_PATH "${CMAKE_CURRENT_SOURCE_DIR}/cmake")
include(cmake/MatrixSources.cmake)
include(cmake/MatrixDeps.cmake)

# ── Common compile settings ──────────────────────────────────────────────────
set(THREADS_PREFER_PTHREAD_FLAG ON)
find_package(Threads REQUIRED)

add_library(matrix_common INTERFACE)
target_include_directories(matrix_common INTERFACE "${MATRIX_CORE}")
target_link_libraries(matrix_common INTERFACE Threads::Threads)
# Reproducible output: the vendored httplib.h / json.hpp asserts embed __FILE__,
# which would otherwise bake this checkout's absolute path into every binary,
# so the same source built in two directories differed byte for byte.
target_compile_options(matrix_common INTERFACE
  "-ffile-prefix-map=${CMAKE_CURRENT_SOURCE_DIR}=.")
if(MATRIX_SANITIZE_ADDRESS)
  # LeakSanitizer is unavailable on macOS arm64; ASan still catches
  # use-after-free and overflows there.
  target_compile_options(matrix_common INTERFACE -fsanitize=address -fno-omit-frame-pointer -g)
  target_link_options(matrix_common INTERFACE -fsanitize=address)
  message(STATUS "AddressSanitizer ENABLED")
endif()

# ── Vendored BLAKE2b (C99) ───────────────────────────────────────────────────
add_library(matrix_blake2b OBJECT "${MATRIX_BLAKE2B_SOURCE}")
target_link_libraries(matrix_blake2b PRIVATE matrix_common)

# ── Orchestration modes ──────────────────────────────────────────────────────
# An OBJECT library, not a static archive. The bash build had to branch here —
# -Wl,-force_load on Darwin vs -Wl,--whole-archive on Linux — purely to stop the
# linker discarding the self-registering mode symbols. Object files are linked
# unconditionally, so that platform fork disappears.
add_library(matrix_modes OBJECT ${MATRIX_MODES_SOURCES})
# Via matrix_common so the modes pick up the same include path AND the same
# compile options as the executables — notably -fsanitize=address, which they
# would otherwise miss, producing a partially-instrumented binary.
target_link_libraries(matrix_modes PRIVATE matrix_common)
list(LENGTH MATRIX_MODES_SOURCES _modes_count)
message(STATUS "orchestration modes: ${_modes_count} source(s)")

# ── coordinator ──────────────────────────────────────────────────────────────
add_executable(coordinator
  ${MATRIX_COORDINATOR_SOURCES}
  $<TARGET_OBJECTS:matrix_modes>
  $<TARGET_OBJECTS:matrix_blake2b>)
target_link_libraries(coordinator PRIVATE
  matrix_common matrix::prometheus matrix::pq)
target_compile_definitions(coordinator PRIVATE MATRIX_VERSION="${MATRIX_VERSION}")
# On the one file that reads it, so a new stamp recompiles one unit, not all.
set_property(SOURCE "${MATRIX_CORE}/coordinator_routes_misc.cpp" APPEND PROPERTY
  COMPILE_DEFINITIONS MATRIX_BUILD_DATE="${MATRIX_BUILD_DATE}")
if(MATRIX_MLX_NATIVE_COORD)
  target_sources(coordinator PRIVATE ${MATRIX_MLX_NATIVE_SOURCES})
  target_compile_definitions(coordinator PRIVATE MATRIX_MLX_NATIVE_COORD=1)
  message(STATUS "MLX native coordinator routes ENABLED")
else()
  message(WARNING "MATRIX_MLX_NATIVE_COORD=OFF — coordinator differs from the shipped build")
endif()

# ── proxy ────────────────────────────────────────────────────────────────────
# Links no third-party libraries — only the standard library and pthreads.
add_executable(proxy ${MATRIX_PROXY_SOURCES})
target_link_libraries(proxy PRIVATE matrix_common)

# ── matrix_config_service ────────────────────────────────────────────────────
add_executable(matrix_config_service ${MATRIX_CONFIG_SERVICE_SOURCES})
target_link_libraries(matrix_config_service PRIVATE matrix_common)

# ── MLX probe project (opt-in, Darwin arm64 only) ────────────────────────────
# cpp_core/CMakeLists.txt is a standalone project() that hard-fails with
# FATAL_ERROR on any non-Darwin-arm64 host, so it must stay out of the default
# configure. It builds probe binaries only — nothing above depends on it.
if(MATRIX_ENABLE_MLX)
  if(APPLE AND CMAKE_SYSTEM_PROCESSOR STREQUAL "arm64")
    message(STATUS "MLX probes ENABLED (Darwin arm64)")
    add_subdirectory(cpp_core)
  else()
    message(FATAL_ERROR
      "-DMATRIX_ENABLE_MLX=ON requires Darwin arm64; found "
      "${CMAKE_SYSTEM_NAME}/${CMAKE_SYSTEM_PROCESSOR}. MLX has no Linux build.")
  endif()
endif()

message(STATUS
  "Configured matrix_native for ${CMAKE_SYSTEM_NAME}/${CMAKE_SYSTEM_PROCESSOR} "
  "(${CMAKE_BUILD_TYPE})")
