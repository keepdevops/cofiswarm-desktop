cmake_minimum_required(VERSION 3.20)
project(matrix_zmq_bridge CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# WASI SDK env vars can poison the native compiler probe (see cpp_core).
set(CMAKE_C_FLAGS   "" CACHE STRING "" FORCE)
set(CMAKE_CXX_FLAGS "" CACHE STRING "" FORCE)

# ── libzmq via pkg-config (Sprint 60 step 0 prereq) ───────────────────────────
find_package(PkgConfig REQUIRED)
pkg_check_modules(ZMQ REQUIRED libzmq)
message(STATUS "libzmq ${ZMQ_VERSION} (${ZMQ_LIBRARY_DIRS})")

# cppzmq is header-only (zmq.hpp). Locate it; brew installs to the libzmq prefix.
find_path(CPPZMQ_INCLUDE_DIR zmq.hpp
  HINTS ${ZMQ_INCLUDE_DIRS} /opt/homebrew/include /usr/local/include)
if(NOT CPPZMQ_INCLUDE_DIR)
  message(FATAL_ERROR "cppzmq (zmq.hpp) not found — brew install cppzmq")
endif()

# ── Broker ────────────────────────────────────────────────────────────────────
add_executable(zmq_broker src/broker.cpp)
target_include_directories(zmq_broker PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  ${CPPZMQ_INCLUDE_DIR}
  ${ZMQ_INCLUDE_DIRS})
target_link_directories(zmq_broker PRIVATE ${ZMQ_LIBRARY_DIRS})
target_link_libraries(zmq_broker PRIVATE ${ZMQ_LIBRARIES})

# ── Topic-schema + round-trip smoke test ──────────────────────────────────────
add_executable(zmq_topics_test tests/zmq_topics_test.cpp)
target_include_directories(zmq_topics_test PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  ${CPPZMQ_INCLUDE_DIR}
  ${ZMQ_INCLUDE_DIRS})
target_link_directories(zmq_topics_test PRIVATE ${ZMQ_LIBRARY_DIRS})
target_link_libraries(zmq_topics_test PRIVATE ${ZMQ_LIBRARIES})

enable_testing()
add_test(NAME zmq_topics COMMAND zmq_topics_test)
