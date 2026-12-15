from __future__ import annotations

from pathlib import Path
import re

import gymnasium as gym
import numpy as np
import pytest

import exepert_runner
from exepert_runner import environment


def semver(version: str) -> str:
    match = re.fullmatch(r"(\d+\.\d+\.\d+)(?:(a|b|rc)(\d+))?", version)
    assert match, version
    base, stage, number = match.groups()
    if stage is None:
        return base
    label = {"a": "alpha", "b": "beta", "rc": "rc"}[stage]
    return f"{base}-{label}.{number}"


def test_gymnasium_make_reset_step_close() -> None:
    env = gym.make(exepert_runner.ENV_ID, seed=5, max_episode_steps=64)
    try:
        observation, info = env.reset(seed=5)
        assert observation.shape == (12,)
        assert observation.dtype == np.float32
        assert info["state_digest"].startswith("fnv1a64:")
        observation, reward, terminated, truncated, info = env.step(1)
        assert env.observation_space.contains(observation)
        assert isinstance(reward, float)
        assert info["tick"] == 1
        assert not terminated
        assert not truncated
    finally:
        env.close()


def test_worker_ships_inside_the_package() -> None:
    assert environment.WORKER_PATH.is_file()
    assert environment.WORKER_PATH.parent.name == "_worker"
    assert environment.WORKER_PATH.parent.parent == Path(exepert_runner.__file__).resolve().parent


def test_worker_reports_the_package_version() -> None:
    with exepert_runner.ExepertRunnerEnv() as env:
        assert env.manifest["applicationVersion"] == semver(exepert_runner.__version__)
        assert env.manifest["access"] == "open"
        assert env.worker["name"] == "exepert-runner-node"


def test_missing_node_on_path_has_a_clear_error(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("EXEPERT_NODE", raising=False)
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(exepert_runner.NodeUnavailable, match=r"not found on PATH.*Node\.js 20 or newer"):
        exepert_runner.ExepertRunnerEnv()


def test_configured_node_that_does_not_exist(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    missing = tmp_path / "no-node-here"
    monkeypatch.setenv("EXEPERT_NODE", str(missing))
    with pytest.raises(exepert_runner.NodeUnavailable, match="not found at"):
        exepert_runner.resolve_node()
    monkeypatch.delenv("EXEPERT_NODE")
    with pytest.raises(exepert_runner.NodeUnavailable, match="not found at"):
        exepert_runner.resolve_node(missing)


def test_old_node_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("EXEPERT_NODE", raising=False)
    monkeypatch.setattr(environment, "node_version", lambda _executable: (18, 20, 4))
    with pytest.raises(exepert_runner.NodeUnavailable, match=r"Node\.js 18\.20\.4 .* too old"):
        exepert_runner.resolve_node()


def test_an_executable_that_is_not_node_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("EXEPERT_NODE", raising=False)
    monkeypatch.setattr(environment, "node_version", lambda _executable: None)
    with pytest.raises(exepert_runner.NodeUnavailable, match="did not report a Node.js version"):
        exepert_runner.resolve_node()


def test_node_version_reads_the_running_node() -> None:
    executable = exepert_runner.resolve_node()
    version = environment.node_version(executable)
    assert version is not None
    assert version[0] >= exepert_runner.MIN_NODE_MAJOR
