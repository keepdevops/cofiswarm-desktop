# kill whatever brewctl already identified + any remaining listeners
pkill -f "npm start" || true
pkill -f "serve.*3000" || true
pkill -f "matrix-project/(proxy|coordinator)" || true
pkill -f "llama-server|llama_server|mlx_lm|mlx-lm" || true
pkill -f "orchestrate.*sidecar|files.*sidecar|zmq.*broker" || true
# free the ports that were still held
fuser -k 3000/tcp 3002/tcp 2>/dev/null || true
