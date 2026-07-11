from pydantic import BaseModel, Field
from pathlib import Path
from typing import List, Optional, Literal
import tomllib
import json
class ModelConfig(BaseModel):
    name: str
    backend: Literal["mlx", "vllm", "llamacpp"]
    path: Optional[str] = None
    endpoint: Optional[str] = None
    context_length: int = 8192
    preferred: bool = False
    n_gpu_layers: int = -1
class MLXConfig(BaseModel):
    enabled: bool = True
    default_quant: str = "4bit"
    models: List[ModelConfig] = Field(default_factory=list)
class VLLMConfig(BaseModel):
    enabled: bool = True
    base_url: str = "http://localhost:8080/v1"
    api_key: str = "EMPTY"
    models: List[ModelConfig] = Field(default_factory=list)
class LlamaCppConfig(BaseModel):
    enabled: bool = True
    server_host: str = "127.0.0.1"
    server_port: int = 8082
    models: List[ModelConfig] = Field(default_factory=list)
class GeneralConfig(BaseModel):
    models_dir: str = "~/Shared/llama/models"
    default_backend: Literal["mlx", "vllm", "llamacpp", "hybrid"] = "mlx"
    max_context: int = 8192
class HybridConfig(BaseModel):
    default_routing: bool = True
class CofiswarmConfig(BaseModel):
    general: GeneralConfig
    mlx: MLXConfig
    vllm: VLLMConfig
    llamacpp: LlamaCppConfig
    hybrid: HybridConfig = Field(default_factory=HybridConfig)
    @classmethod
    def from_toml(cls, path: str = "models-config.toml"):
        path = Path(path)
        with open(path, "rb") as f:
            data = tomllib.load(f)
        return cls.model_validate(data)
    def to_swarm_json(self, output_path: str = "swarm-config.json"):
        """Export to swarm-config.json format"""
        swarm = {
            "version": "1.0",
            "general": self.general.model_dump(),
            "backends": {},
            "models": [m.model_dump() for m in 
                       self.mlx.models + self.vllm.models + self.llamacpp.models]
        }
        if self.mlx.enabled:
            swarm["backends"]["mlx"] = self.mlx.model_dump(exclude={"models"})
        if self.vllm.enabled:
            swarm["backends"]["vllm"] = self.vllm.model_dump(exclude={"models"})
        if self.llamacpp.enabled:
            swarm["backends"]["llamacpp"] = self.llamacpp.model_dump(exclude={"models"})
        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(swarm, f, indent=2)
        print(f"✅ Generated {output_path} with {len(swarm['models'])} models")
if __name__ == "__main__":
    config = CofiswarmConfig.from_toml()
    config.to_swarm_json()
    print("Default backend:", config.general.default_backend)
