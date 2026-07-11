"""
configure_models.py
Reads models-config.toml and auto-generates/updates swarm-config.json
"""
import tomllib
import json
from pathlib import Path
from typing import Dict, Any
def load_toml_config(toml_path: str = "models-config.toml") -> Dict:
    toml_path = Path(toml_path)
    if not toml_path.exists():
        raise FileNotFoundError(f"Config file not found: {toml_path}")
    with open(toml_path, "rb") as f:
        return tomllib.load(f)
def build_swarm_config(toml_config: Dict) -> Dict:
    swarm = {
        "version": "1.0",
        "general": {
            "models_dir": toml_config["general"]["models_dir"],
            "default_backend": toml_config["general"]["default_backend"],
            "max_context": toml_config["general"]["max_context"],
        },
        "backends": {},
        "models": []
    }
    if toml_config.get("mlx", {}).get("enabled", False):
        swarm["backends"]["mlx"] = {
            "enabled": True,
            "type": "mlx",
            "quantization": toml_config["mlx"].get("default_quant", "4bit")
        }
        for model in toml_config.get("mlx", {}).get("models", []):
            swarm["models"].append({
                "name": model["name"],
                "backend": "mlx",
                "path": model["path"],
                "context_length": model.get("context_length", 8192),
                "preferred": model.get("preferred", False)
            })
    if toml_config.get("vllm", {}).get("enabled", False):
        swarm["backends"]["vllm"] = {
            "enabled": True,
            "type": "vllm",
            "base_url": toml_config["vllm"]["base_url"],
            "api_key": toml_config["vllm"]["api_key"]
        }
        for model in toml_config.get("vllm", {}).get("models", []):
            swarm["models"].append({
                "name": model["name"],
                "backend": "vllm",
                "endpoint": model["endpoint"],
                "context_length": model.get("context_length", 8192)
            })
    if toml_config.get("llamacpp", {}).get("enabled", False):
        swarm["backends"]["llamacpp"] = {
            "enabled": True,
            "type": "llamacpp",
            "server_host": toml_config["llamacpp"]["server_host"],
            "server_port": toml_config["llamacpp"]["server_port"]
        }
        for model in toml_config.get("llamacpp", {}).get("models", []):
            swarm["models"].append({
                "name": model["name"],
                "backend": "llamacpp",
                "path": model["path"],
                "context_length": model.get("context_length", 8192),
                "n_gpu_layers": model.get("n_gpu_layers", -1)
            })
    return swarm
def main():
    print("🔧 Cofiswarm Model Configurator")
    print("Reading models-config.toml...")
    config = load_toml_config("models-config.toml")
    swarm_config = build_swarm_config(config)
    output_path = "swarm-config.json"
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(swarm_config, f, indent=2)
    print(f"✅ Successfully generated {output_path}")
    print(f"   Default backend: {swarm_config['general']['default_backend']}")
    print(f"   Total models configured: {len(swarm_config['models'])}")
if __name__ == "__main__":
    main()
