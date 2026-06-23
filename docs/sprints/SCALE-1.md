# SCALE-1 — Load sprint (full roster)

**Date:** _fill on first run_  
**Hardware:** M3 Max 36 GB  
**Roster:** 13 agents (no new agents — **load sprint** per SCALE-GATES §4)  
**Change:** Post-SCALE-0 baseline; measure KV peak under nominal workload before raising `parallel` / `ctx_cap`.

## Prerequisite

SCALE-0 signed off (`make test-scale0-signoff-gate`).

## Target

Document peak `usage` from slot-manager during nominal workload. **PASS** if peak &lt; 0.60 (SCALE-GATES §3.1).

## Commands

```bash
make up
CONFIGURE_LIVE=1 make test-configure-live   # if llama not running
make test-scale1-gate
```

Artifacts: `var/lib/cofiswarm/deploy/scale1-workload.json`

## Results

| Mode | Prompt | Pass | Wall s | kv_pressure peak | Notes |
|------|--------|------|--------|------------------|-------|
| | | | | | |

## Gate verdict

- [ ] Peak KV &lt; 0.60 during nominal workload
- [ ] All modes infer pass
- [ ] **Advance to SCALE-2:** YES / NO

## Next tuning (if WARN/FAIL)

See SCALE-GATES §5 — reduce `max_tokens`, tighten router `max_select`, or lower `ctx_cap` before raising load.
