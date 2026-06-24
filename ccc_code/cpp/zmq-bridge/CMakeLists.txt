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

# ── Publisher-seam test (step 2) ──────────────────────────────────────────────
# Compiles the coordinator's publisher (cpp_core/src) against this schema, so the
# seam mapping is gated without building the whole MLX coordinator.
set(CPP_CORE_SRC ${CMAKE_CURRENT_SOURCE_DIR}/../yyyyy/cpp_core/src)
add_executable(publisher_seam_test
  tests/publisher_seam_test.cpp
  ${CPP_CORE_SRC}/zmq_event_publisher.cpp)
target_include_directories(publisher_seam_test PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  ${CPP_CORE_SRC}                       # json.hpp + zmq_event_publisher.h
  ${CPPZMQ_INCLUDE_DIR}
  ${ZMQ_INCLUDE_DIRS})
target_link_directories(publisher_seam_test PRIVATE ${ZMQ_LIBRARY_DIRS})
target_link_libraries(publisher_seam_test PRIVATE ${ZMQ_LIBRARIES})

# ── Synthesis-reducer test (step 4) ───────────────────────────────────────────
add_executable(synthesis_reducer_test
  tests/synthesis_reducer_test.cpp
  ${CPP_CORE_SRC}/zmq_synthesis_reducer.cpp)
target_include_directories(synthesis_reducer_test PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  ${CPP_CORE_SRC}
  ${CPPZMQ_INCLUDE_DIR}
  ${ZMQ_INCLUDE_DIRS})
target_link_directories(synthesis_reducer_test PRIVATE ${ZMQ_LIBRARY_DIRS})
target_link_libraries(synthesis_reducer_test PRIVATE ${ZMQ_LIBRARIES})

enable_testing()
add_test(NAME zmq_topics COMMAND zmq_topics_test)
add_test(NAME publisher_seam COMMAND publisher_seam_test)
add_test(NAME synthesis_reducer COMMAND synthesis_reducer_test)
