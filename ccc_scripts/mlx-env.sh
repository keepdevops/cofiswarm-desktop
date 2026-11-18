# MLX conda prefix. MLX_ENV_PREFIX wins. The fallback and the search list
# come from stack-defaults.sh (DATA/config/stack-defaults.json).
# shellcheck shell=bash
if [ -z "${_STACK_DEFAULTS_LOADED:-}" ]; then
  # shellcheck source=stack-defaults.sh
  . "$(dirname "${BASH_SOURCE[0]}")/stack-defaults.sh"
fi

default_mlx_env() {
  if [ -n "${MLX_ENV_PREFIX:-}" ]; then
    printf '%s\n' "$MLX_ENV_PREFIX"
    return
  fi
  printf '%s\n' "${HOME}/${MLX_PREFIX_HOME_RELATIVE}"
}

# Discovery list: each search root crossed with each env name.
# An activated CONDA_PREFIX is tried first; it is not a second copy of the list.
mlx_env_candidates() {
  local root name home="${HOME:-}"
  if [ -n "${CONDA_PREFIX:-}" ]; then
    printf '%s\n' "$CONDA_PREFIX"
  fi
  for root in "${MLX_SEARCH_ROOTS[@]}"; do
    case "$root" in
      '~/'*) root="${home}/${root#\~/}" ;;
    esac
    for name in "${MLX_ENV_NAMES[@]}"; do
      printf '%s\n' "${root}/envs/${name}"
    done
  done
}
