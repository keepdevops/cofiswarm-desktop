# Orchestration modes (`src2/modes`)

Modes implement `modes::register_mode` ([mode.h](mode.h)) and return envelopes `{ mode, agents, final, meta }`.

## Build artifact

`CMakeLists.txt` globs every `*.cpp` here into the **`matrix_modes` OBJECT library**, whose objects are linked into the coordinator unconditionally. That keeps the **static initializers** that register each mode from being dropped by the linker (the legacy `build_cpp_binaries.sh` gets the same effect with a whole-archive `build/libmatrix_modes.a`).

Coordinator HTTP, dispatch, agents, `mode_module`, and synthesis helpers stay **outside** this archive — modes depend on them, not the reverse.
