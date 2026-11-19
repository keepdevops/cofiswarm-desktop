"""Pure helpers for gguf-to-mlx.py: GGUF tensor names -> Hugging Face names.

gguf-to-mlx.py dequantizes a GGUF (Q4_K_M, Q5_K_M, Q8_0, ...) to float16
under llama.cpp's tensor names. mlx_lm's model classes expect the
Hugging Face names, and for the llama architecture llama.cpp's converter also
permuted the Q and K projections for its rotary layout; this module undoes
both. Nothing here touches the disk or the network, so it is testable alone.
"""
from __future__ import annotations

import re

# Architectures whose GGUF tensors map one-to-one onto mlx_lm's model classes.
# phi3 (fused qkv / gate_up) and gemma2 (extra norms, +1 offsets) need their
# own maps; they are refused rather than converted wrongly.
SUPPORTED = ("llama", "qwen2")

# Q/K were permuted by llama.cpp's LlamaModel.permute (convert_hf_to_gguf.py);
# Qwen2Model leaves them as Hugging Face wrote them.
PERMUTED_QK = {"llama"}

_TOP = {
    "token_embd.weight": "model.embed_tokens.weight",
    "output_norm.weight": "model.norm.weight",
    "output.weight": "lm_head.weight",
}
_BLOCK = {
    "attn_norm": "input_layernorm",
    "ffn_norm": "post_attention_layernorm",
    "attn_q": "self_attn.q_proj",
    "attn_k": "self_attn.k_proj",
    "attn_v": "self_attn.v_proj",
    "attn_output": "self_attn.o_proj",
    "ffn_gate": "mlp.gate_proj",
    "ffn_up": "mlp.up_proj",
    "ffn_down": "mlp.down_proj",
}
# llama.cpp-only tensors with no Hugging Face weight: rope_freqs is the llama3
# rope scaling, which config.json carries as rope_scaling instead.
_DROP = {"rope_freqs.weight"}
_BLK_RE = re.compile(r"^blk\.(\d+)\.([a-z_]+)\.(weight|bias)$")


class ConvertError(Exception):
    """A model this converter cannot turn into a loadable MLX directory."""


def hf_name(gguf_name: str) -> str | None:
    """The Hugging Face name for a GGUF tensor, None to drop it; raises if unknown."""
    if gguf_name in _DROP:
        return None
    if gguf_name in _TOP:
        return _TOP[gguf_name]
    m = _BLK_RE.match(gguf_name)
    if m and m.group(2) in _BLOCK:
        return f"model.layers.{m.group(1)}.{_BLOCK[m.group(2)]}.{m.group(3)}"
    raise ConvertError(f"unmapped GGUF tensor {gguf_name!r}; this layout is not supported")


def unpermute(w, n_head: int):
    """Inverse of llama.cpp's permute(w, n_head) on a (n_head*head_dim, hidden) weight."""
    rows = w.shape[0]
    if rows % (n_head * 2):
        raise ConvertError(f"cannot unpermute {tuple(w.shape)} over {n_head} heads")
    rest = w.shape[1:]
    head_dim = rows // n_head
    return (w.reshape(n_head, head_dim // 2, 2, *rest)
             .swapaxes(1, 2)
             .reshape(rows, *rest))


def scalar(meta: dict, key: str):
    """A GGUF metadata number as a Python int/float (mx.load returns 0-d arrays)."""
    if key not in meta:
        raise ConvertError(f"GGUF metadata has no {key}")
    v = meta[key]
    return v.item() if hasattr(v, "item") else v


def map_weights(weights: dict, meta: dict) -> dict:
    """GGUF tensors -> Hugging Face-named tensors, Q/K unpermuted where needed."""
    arch = meta.get("general.architecture")
    if arch not in SUPPORTED:
        raise ConvertError(f"architecture {arch!r} is not supported (supported: {', '.join(SUPPORTED)})")
    n_head = int(scalar(meta, f"{arch}.attention.head_count"))
    n_kv = int(scalar(meta, f"{arch}.attention.head_count_kv"))
    out = {}
    for name, w in weights.items():
        target = hf_name(name)
        if target is None:
            continue
        if arch in PERMUTED_QK and target.endswith(("q_proj.weight", "q_proj.bias")):
            w = unpermute(w, n_head)
        elif arch in PERMUTED_QK and target.endswith(("k_proj.weight", "k_proj.bias")):
            w = unpermute(w, n_kv)
        out[target] = w
    return out


def check_config(config: dict, meta: dict, mapped: dict) -> None:
    """Fail loudly when the fetched config.json does not describe this GGUF."""
    arch = meta["general.architecture"]
    want = {
        "num_hidden_layers": f"{arch}.block_count",
        "hidden_size": f"{arch}.embedding_length",
        "intermediate_size": f"{arch}.feed_forward_length",
        "num_attention_heads": f"{arch}.attention.head_count",
        "num_key_value_heads": f"{arch}.attention.head_count_kv",
    }
    bad = [f"{k}: config.json {config.get(k)} vs GGUF {int(scalar(meta, g))}"
           for k, g in want.items() if config.get(k) != int(scalar(meta, g))]
    rows = mapped["model.embed_tokens.weight"].shape[0]
    if config.get("vocab_size") != rows:
        bad.append(f"vocab_size: config.json {config.get('vocab_size')} vs GGUF {rows}")
    tied = "lm_head.weight" not in mapped
    if tied and not config.get("tie_word_embeddings", False):
        bad.append("GGUF has no output.weight but config.json does not tie embeddings")
    if bad:
        raise ConvertError("the --hf-repo config does not match this GGUF:\n  " + "\n  ".join(bad))


def default_repo(meta: dict) -> str:
    """A non-gated Hugging Face repo holding this model's config and tokenizer."""
    # Qwen's own GGUFs say finetune "Instruct-GGUF"; the weights repo has no suffix.
    parts = [re.sub(r"-?gguf$", "", str(meta.get(k) or "").strip(), flags=re.I)
             for k in ("general.basename", "general.size_label", "general.finetune")]
    base, size, _ = parts
    if not base or not size:
        raise ConvertError("GGUF metadata names no basename/size_label; pass --hf-repo")
    name = "-".join(p for p in parts if p)
    arch = meta.get("general.architecture")
    if base.lower().startswith("deepseek-r1-distill"):
        return f"deepseek-ai/{name}"
    if arch == "qwen2" and base.lower().startswith("qwen"):
        return f"Qwen/{name}"
    # meta-llama is gated; unsloth mirrors it ungated under the same names.
    if arch == "llama" and "llama" in base.lower():
        return f"unsloth/{name}"
    raise ConvertError(f"no default repo for {name!r}; pass --hf-repo OWNER/REPO")
