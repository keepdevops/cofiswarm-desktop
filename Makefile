# Top-level convenience targets. Most build/test logic lives in scripts/.

.PHONY: observer-zmq-parity

# Sprint 60 step-5 gate: build + run the ZMQ Subject→Observer suite and render
# docs/OBSERVER-ZMQ-SIGNOFF.md. Parity (/api/architect ZMQ == HTTP) is the pass
# condition. REMOTE_REQUIRE=0 (default) runs the harness without a live
# coordinator; REMOTE_REQUIRE=1 additionally requires a reachable coordinator.
observer-zmq-parity:
	@bash ccc_scripts/observer_zmq_parity.sh
