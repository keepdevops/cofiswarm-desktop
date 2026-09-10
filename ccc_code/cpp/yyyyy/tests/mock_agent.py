"""Minimal mock of llama-server's /v1/chat/completions for integration tests.

Each MockAgent runs a stdlib HTTP server on a dedicated port. It responds
with a canned message string that includes the agent name so tests can
verify which agent produced which output.

Failure injection: pass `fail=True` to make every request return HTTP 500.
Useful for exercising the circuit breaker.

Records the prompts it received in `.prompts_received` for assertion.

KV pressure support: set `.kv` to a KvState instance to serve realistic
/props, /slots, and /metrics responses for pressure_snapshot tests."""
import json
import threading
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import List


@dataclass
class SlotState:
    """Per-slot KV cache state, mirrors llama-server /slots response fields."""
    is_processing: bool = False
    cache_tokens: int = 0
    # `current` schema only: llama-server no longer reports whole-slot
    # occupancy, just the prompt resident in the slot and the tokens decoded
    # for its current/last task. `prompt_tokens=None` means the slot has never
    # served a request, so it reports neither field.
    prompt_tokens: int | None = None
    decoded_tokens: int = 0


@dataclass
class KvState:
    """Configurable KV pressure state served on /props, /slots, /metrics.

    `schema` selects which llama-server generation to imitate:
      legacy  — /slots carries `cache_tokens`, /metrics carries
                `llamacpp:kv_cache_usage_ratio` + `llamacpp:kv_cache_tokens`
      current — neither exists; occupancy must be derived from
                `n_prompt_tokens` + `next_token[].n_decoded`
    """
    n_ctx: int = 4096
    slots: List[SlotState] = field(default_factory=lambda: [SlotState()])
    schema: str = "legacy"

    @property
    def total_slots(self) -> int:
        return len(self.slots)

    @property
    def slots_busy(self) -> int:
        return sum(1 for s in self.slots if s.is_processing)

    @property
    def kv_used_tokens(self) -> int:
        if self.schema == "current":
            return sum((s.prompt_tokens or 0) + s.decoded_tokens for s in self.slots)
        return sum(s.cache_tokens for s in self.slots)

    @property
    def usage_ratio(self) -> float:
        total_capacity = self.n_ctx * self.total_slots
        if total_capacity == 0:
            return 0.0
        return min(1.0, self.kv_used_tokens / total_capacity)

    def props_json(self) -> dict:
        return {
            "total_slots": self.total_slots,
            "default_generation_settings": {"n_ctx": self.n_ctx},
        }

    def slots_json(self) -> list:
        if self.schema == "current":
            out = []
            for i, s in enumerate(self.slots):
                slot = {"id": i, "n_ctx": self.n_ctx, "speculative": False,
                        "is_processing": s.is_processing}
                if s.prompt_tokens is not None:
                    slot["n_prompt_tokens"] = s.prompt_tokens
                    slot["n_prompt_tokens_cache"] = 0
                    slot["next_token"] = [{"n_decoded": s.decoded_tokens}]
                out.append(slot)
            return out
        return [
            {"is_processing": s.is_processing, "cache_tokens": s.cache_tokens}
            for s in self.slots
        ]

    def metrics_text(self) -> str:
        lines = []
        if self.schema != "current":
            lines += [
                f"llamacpp:kv_cache_usage_ratio {self.usage_ratio:.6f}",
                f"llamacpp:kv_cache_tokens {self.kv_used_tokens}",
            ]
        lines += [
            f"llamacpp:requests_processing {self.slots_busy}",
            "llamacpp:n_decode_total 0",
            "llamacpp:prompt_tokens_total 0",
            "llamacpp:tokens_predicted_total 0",
        ]
        return "\n".join(lines) + "\n"


@dataclass
class VllmKvState:
    """Configurable vLLM /metrics response, mirrors what
    pressure_snapshot_vllm.cpp expects from a live vLLM (OpenAI-compatible)
    server: vllm:-prefixed series, with engine config carried as LABELS on
    the `cache_config_info` gauge rather than as a numeric value.

    `use_v0_metric_name` emits the legacy `vllm:gpu_cache_usage_perc` name
    instead of the current `vllm:kv_cache_usage_perc`, to exercise the
    fallback. `omit_usage_metric` drops both, to exercise the "neither name
    found" error path.
    """
    usage: float = 0.0
    use_v0_metric_name: bool = False
    omit_usage_metric: bool = False
    kv_cache_size_tokens: float | None = 16384.0
    num_gpu_blocks: float | None = None
    block_size: float | None = None
    kv_cache_max_concurrency: float | None = None
    requests_running: float = 0.0
    requests_waiting: float = 0.0
    prompt_tokens_total: float = 0.0
    generation_tokens_total: float = 0.0
    prompt_tokens_cached_total: float | None = None
    prefix_cache_hits_total: float | None = None
    prefix_cache_queries_total: float | None = None
    num_preemptions_total: float | None = None
    model_name: str = "test-model"

    def metrics_text(self) -> str:
        labels = f'engine="0",model_name="{self.model_name}"'
        lines = []
        if not self.omit_usage_metric:
            name = "vllm:gpu_cache_usage_perc" if self.use_v0_metric_name \
                else "vllm:kv_cache_usage_perc"
            lines.append(f'{name}{{{labels}}} {self.usage:.6f}')

        cfg_labels = [labels]
        if self.kv_cache_size_tokens is not None:
            cfg_labels.append(f'kv_cache_size_tokens="{self.kv_cache_size_tokens:g}"')
        if self.num_gpu_blocks is not None:
            cfg_labels.append(f'num_gpu_blocks="{self.num_gpu_blocks:g}"')
        if self.block_size is not None:
            cfg_labels.append(f'block_size="{self.block_size:g}"')
        if self.kv_cache_max_concurrency is not None:
            cfg_labels.append(f'kv_cache_max_concurrency="{self.kv_cache_max_concurrency:g}"')
        if len(cfg_labels) > 1:
            lines.append(f'vllm:cache_config_info{{{",".join(cfg_labels)}}} 1.0')

        lines.append(f'vllm:num_requests_running{{{labels}}} {self.requests_running:.1f}')
        lines.append(f'vllm:num_requests_waiting{{{labels}}} {self.requests_waiting:.1f}')
        lines.append(f'vllm:prompt_tokens_total{{{labels}}} {self.prompt_tokens_total:.1f}')
        lines.append(f'vllm:generation_tokens_total{{{labels}}} {self.generation_tokens_total:.1f}')
        if self.prompt_tokens_cached_total is not None:
            lines.append(f'vllm:prompt_tokens_cached_total{{{labels}}} {self.prompt_tokens_cached_total:.1f}')
        if self.prefix_cache_hits_total is not None:
            lines.append(f'vllm:prefix_cache_hits_total{{{labels}}} {self.prefix_cache_hits_total:.1f}')
        if self.prefix_cache_queries_total is not None:
            lines.append(f'vllm:prefix_cache_queries_total{{{labels}}} {self.prefix_cache_queries_total:.1f}')
        if self.num_preemptions_total is not None:
            lines.append(f'vllm:num_preemptions_total{{{labels}}} {self.num_preemptions_total:.1f}')
        return "\n".join(lines) + "\n"


class MockAgent:
    def __init__(self, name: str, port: int, fail: bool = False,
                 reply_template: str = "[{name}] received: {prompt_excerpt}"):
        self.name = name
        self.port = port
        self.fail = fail
        self.reply_template = reply_template
        self.prompts_received: list[str] = []
        # `fail_first_n`: fail the next N requests, then succeed. Resets to 0
        # when consumed. Used to test retry-on-transient-failure: e.g. set to
        # 1 and verify the second attempt succeeds without surfacing an error.
        self.fail_first_n: int = 0
        # Optional KV pressure state — if set, /props /slots /metrics are served.
        self.kv: KvState | None = None
        # Optional vLLM-flavored /metrics state — takes priority over `kv` on
        # that one path, since a vLLM agent never serves /props or /slots.
        self.vllm_kv: VllmKvState | None = None
        # KV-clear tracking: coordinator_kv_ops.cpp posts /reset_prefix_cache
        # for a vllm-engine port and /slots/N?action=erase per-slot otherwise
        # — these record which path actually fired.
        self.reset_prefix_cache_calls: int = 0
        self.fail_reset_prefix_cache: bool = False
        self.slots_erase_calls: list[int] = []
        self.fail_slots_erase: bool = False
        self._server: HTTPServer | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        agent = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args, **kwargs):
                pass  # silence default access log

            def _send_json(self, obj, status=200):
                body = json.dumps(obj).encode('utf-8')
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                if self.path == '/metrics' and agent.vllm_kv is not None:
                    body = agent.vllm_kv.metrics_text().encode('utf-8')
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/plain')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                kv = agent.kv
                if kv is None:
                    self.send_response(404)
                    self.end_headers()
                    return
                if self.path == '/props':
                    self._send_json(kv.props_json())
                elif self.path == '/slots':
                    self._send_json(kv.slots_json())
                elif self.path == '/metrics':
                    body = kv.metrics_text().encode('utf-8')
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/plain')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                elif self.path == '/v1/models':
                    self._send_json({"object": "list", "data": [{"id": agent.name}]})
                else:
                    self.send_response(404)
                    self.end_headers()

            def do_POST(self):
                if self.path == '/reset_prefix_cache':
                    agent.reset_prefix_cache_calls += 1
                    self.send_response(500 if agent.fail_reset_prefix_cache else 200)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    self.wfile.write(b'{}')
                    return
                if self.path.startswith('/slots/') and 'action=erase' in self.path:
                    slot_idx = int(self.path.split('/slots/', 1)[1].split('?', 1)[0])
                    agent.slots_erase_calls.append(slot_idx)
                    self.send_response(500 if agent.fail_slots_erase else 200)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    self.wfile.write(b'{}')
                    return
                length = int(self.headers.get('Content-Length', 0))
                body = self.rfile.read(length).decode('utf-8', errors='replace')
                try:
                    payload = json.loads(body)
                except json.JSONDecodeError:
                    payload = {}
                if not isinstance(payload, dict):
                    payload = {}
                # Extract last user message for the reply template.
                user_msg = ''
                messages = payload.get('messages', [])
                if isinstance(messages, list):
                    for m in reversed(messages):
                        if isinstance(m, dict) and m.get('role') == 'user':
                            content = m.get('content', '')
                            user_msg = content if isinstance(content, str) else ''
                            break
                agent.prompts_received.append(user_msg)

                should_fail = agent.fail or agent.fail_first_n > 0
                if agent.fail_first_n > 0:
                    agent.fail_first_n -= 1
                if should_fail:
                    self.send_response(500)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    self.wfile.write(b'{"error":{"message":"injected failure"}}')
                    return

                excerpt = user_msg[:60].replace('\n', ' ')
                content = agent.reply_template.format(name=agent.name, prompt_excerpt=excerpt)

                # Streaming mode mirrors llama-server's OpenAI-compatible
                # SSE: one `data: {choices:[{delta:{content:...}}]}` chunk per
                # token, terminated by `data: [DONE]`. We buffer the full
                # response and send Content-Length up front because httplib's
                # receiver-mode client expects the framing — Python's stdlib
                # http.server doesn't speak chunked transfer-encoding by
                # default, and an open-ended HTTP/1.0 close gets treated as a
                # connect failure on the C++ side.
                if payload.get('stream'):
                    parts = []
                    for tok in content.split(' '):
                        chunk = {'choices': [{'delta': {'content': tok + ' '}}]}
                        parts.append(f'data: {json.dumps(chunk)}\n\n'.encode('utf-8'))
                    parts.append(b'data: [DONE]\n\n')
                    full = b''.join(parts)
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/event-stream')
                    self.send_header('Content-Length', str(len(full)))
                    self.end_headers()
                    self.wfile.write(full)
                    self.wfile.flush()
                    return

                resp = {
                    'choices': [{'message': {'role': 'assistant', 'content': content}}],
                    'usage': {'completion_tokens': len(content.split())},
                }
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps(resp).encode('utf-8'))

        self._server = HTTPServer(('127.0.0.1', self.port), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        if self._server:
            self._server.shutdown()
            self._server.server_close()
        if self._thread:
            self._thread.join(timeout=2)

    def reset(self) -> None:
        self.prompts_received.clear()
