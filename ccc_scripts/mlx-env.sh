# MLX conda prefix. MLX_ENV_PREFIX wins. The miniforge path is the one
# fallback, shared with cpp_core/src/mlx_env_prefix.h.
default_mlx_env() {
  if [ -n "${MLX_ENV_PREFIX:-}" ]; then
    printf '%s\n' "$MLX_ENV_PREFIX"
    return
  fi
  printf '%s\n' "${HOME}/miniforge3/envs/mlx-env"
}

# Discovery list for build scripts that can try more than one install.
mlx_env_candidates() {
  printf '%s\n' \
    "${CONDA_PREFIX:-}" \
    "${HOME}/miniforge3/envs/mlx-env" \
    "${HOME}/miniconda3/envs/mlx-env" \
    "${HOME}/opt/miniconda3/envs/mlx-env"
}
