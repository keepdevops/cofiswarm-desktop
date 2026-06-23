// observer.h — Sprint 60 step 3: Observer interface.
//
// An Observer attaches to the bus (SUB) and reacts to frames without the
// producer knowing it exists. The runtime (observer_runtime) owns the SUB
// socket, decodes each [topic, payload] frame, and fans it out to every
// registered Observer. Concrete observers: SseGateway, MetricsObserver,
// LoggerObserver (observers.h).
#pragma once

#include <string>

namespace matrix::observer {

class Observer {
public:
    virtual ~Observer() = default;

    // Called once per bus frame, in arrival order, from the runtime thread.
    // Implementations must not throw — the runtime logs and continues, but a
    // throw would tear down the fan-out for the other observers.
    virtual void on_frame(const std::string& topic,
                          const std::string& payload) = 0;

    // Short identifier for logs/metrics.
    virtual const char* name() const = 0;
};

}  // namespace matrix::observer
