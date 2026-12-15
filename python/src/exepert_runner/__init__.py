from gymnasium.envs.registration import register, registry

from .environment import (
    MIN_NODE_MAJOR,
    ExepertRunnerEnv,
    NodeUnavailable,
    WorkerProtocolError,
    WorkerUnavailable,
    resolve_node,
)
from .rendering import render_ansi, render_rgb

__all__ = [
    "ENV_ID",
    "MIN_NODE_MAJOR",
    "ExepertRunnerEnv",
    "NodeUnavailable",
    "WorkerProtocolError",
    "WorkerUnavailable",
    "render_ansi",
    "render_rgb",
    "resolve_node",
]
__version__ = "0.4.0a1"

ENV_ID = "exepert/Runner-v1"

if ENV_ID not in registry:
    register(id=ENV_ID, entry_point="exepert_runner.environment:ExepertRunnerEnv")
