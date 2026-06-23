cmake_minimum_required(VERSION 3.20)
project(matrix_observer CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# WASI SDK env vars can poison the native compiler probe (see cpp_core).
set(CMAKE_C_FLAGS   "" CACHE STRING "" FORCE)
set(CMAKE_CXX_FLAGS "" CACHE STRING "" FORCE)

find_package(PkgConfig REQUIRED)
pkg_check_modules(ZMQ REQUIRED libzmq)
message(STATUS "libzmq ${ZMQ_VERSION}")

find_path(CPPZMQ_INCLUDE_DIR zmq.hpp
  HINTS ${ZMQ_INCLUDE_DIRS} /opt/homebrew/include /usr/local/include)
if(NOT CPPZMQ_INCLUDE_DIR)
  message(FATAL_ERROR "cppzmq (zmq.hpp) not found — brew install cppzmq")
endif()

# Shared topic schema lives in the sibling zmq-bridge component.
set(ZMQ_TOPICS_INCLUDE ${CMAKE_CURRENT_SOURCE_DIR}/../zmq-bridge/include)

set(OBSERVER_INCLUDES
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  ${ZMQ_TOPICS_INCLUDE}
  ${CPPZMQ_INCLUDE_DIR}
  ${ZMQ_INCLUDE_DIRS})

# ── Runtime library (SUB fan-out) ─────────────────────────────────────────────
add_library(observer_runtime STATIC src/observer_runtime.cpp)
target_include_directories(observer_runtime PUBLIC ${OBSERVER_INCLUDES})
target_link_directories(observer_runtime PUBLIC ${ZMQ_LIBRARY_DIRS})
target_link_libraries(observer_runtime PUBLIC ${ZMQ_LIBRARIES})

# ── Standalone bus-tap binary ─────────────────────────────────────────────────
add_executable(observer src/observer_main.cpp)
target_link_libraries(observer PRIVATE observer_runtime)

# ── Gate test ─────────────────────────────────────────────────────────────────
add_executable(observer_test tests/observer_test.cpp)
target_link_libraries(observer_test PRIVATE observer_runtime)

# ── Step-5 parity gate ────────────────────────────────────────────────────────
# Real production components end-to-end: the coordinator's EventPublisher +
# SynthesisReducer (cpp_core) over the broker into SseGateway. Asserts the ZMQ
# path reproduces the HTTP/SSE path byte-for-byte.
set(CPP_CORE_SRC ${CMAKE_CURRENT_SOURCE_DIR}/../yyyyy/cpp_core/src)
add_executable(parity_test
  tests/parity_test.cpp
  ${CPP_CORE_SRC}/zmq_event_publisher.cpp
  ${CPP_CORE_SRC}/zmq_synthesis_reducer.cpp)
target_include_directories(parity_test PRIVATE
  ${OBSERVER_INCLUDES}
  ${CPP_CORE_SRC})            # json.hpp + publisher/reducer headers
target_link_libraries(parity_test PRIVATE observer_runtime)

enable_testing()
add_test(NAME observer COMMAND observer_test)
add_test(NAME parity COMMAND parity_test)
