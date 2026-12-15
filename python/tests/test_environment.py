from __future__ import annotations

import json
from pathlib import Path
import time

from gymnasium.utils.env_checker import check_env
import numpy as np

from exepert_runner import ExepertRunnerEnv


def test_runner_passes_gymnasium_checker() -> None:
    environment = ExepertRunnerEnv(seed=7, max_episode_steps=32)
    try:
        check_env(environment, skip_render_check=True)
    finally:
        environment.close()


def test_same_seed_and_actions_are_reproducible() -> None:
    actions = [0, 0, 1, 0, 0, 0, 1] * 12

    def run() -> tuple[list[np.ndarray], list[str | None]]:
        observations: list[np.ndarray] = []
        digests: list[str | None] = []
        with ExepertRunnerEnv(seed=91, max_episode_steps=256) as environment:
            observation, info = environment.reset(seed=91)
            observations.append(observation)
            digests.append(info["state_digest"])
            for action in actions:
                observation, _, terminated, truncated, info = environment.step(action)
                observations.append(observation)
                digests.append(info["state_digest"])
                if terminated or truncated:
                    break
        return observations, digests

    first_observations, first_digests = run()
    second_observations, second_digests = run()
    assert first_digests == second_digests
    assert all(np.array_equal(a, b) for a, b in zip(first_observations, second_observations, strict=True))


def test_close_finalizes_an_incomplete_trajectory(tmp_path: Path) -> None:
    trajectory_path = tmp_path / "trajectory.jsonl"
    environment = ExepertRunnerEnv(seed=19, trajectory_path=trajectory_path)
    environment.reset(seed=19)
    environment.step(0)
    environment.close()

    records = [json.loads(line) for line in trajectory_path.read_text(encoding="utf-8").splitlines()]
    assert records[0]["kind"] == "trajectory-header"
    assert records[-1]["kind"] == "trajectory-end"
    assert records[-1]["aborted"] is True
    assert records[-1]["terminated"] is False
    assert records[-1]["truncated"] is True


def test_worker_recovers_before_the_next_step() -> None:
    with ExepertRunnerEnv(seed=31) as recovered, ExepertRunnerEnv(seed=31) as baseline:
        recovered.reset(seed=31)
        baseline.reset(seed=31)
        assert recovered._process is not None
        recovered._process.kill()
        recovered._process.wait(timeout=5)
        time.sleep(0.05)

        recovered_observation, recovered_reward, _, _, recovered_info = recovered.step(0)
        baseline_observation, baseline_reward, _, _, baseline_info = baseline.step(0)

        assert recovered_info["state_digest"] == baseline_info["state_digest"]
        assert recovered_reward == baseline_reward
        assert np.array_equal(recovered_observation, baseline_observation)
