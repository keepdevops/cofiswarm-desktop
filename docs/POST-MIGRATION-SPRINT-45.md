# Post-migration Sprint 45 — sidecars in stack

**After CI sign-off (Sprint 44).**

```bash
cd ~/cofiswarm/repos/cofiswarm-deploy
CGO_ENABLED=0 make build-convert
make up
make sidecars
```

Wires **convert :8015** and **rag-worker :8018** into `stack-up.sh`.
