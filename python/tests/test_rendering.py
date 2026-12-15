from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
from typing import Any

import gymnasium as gym
from gymnasium.utils.env_checker import check_env
import numpy as np
import pytest

import exepert_runner
from exepert_runner import ExepertRunnerEnv, rendering

KERNEL_SOURCE = Path(__file__).resolve().parents[2] / "runtime" / "src" / "runner-kernel.ts"
ACTIONS = [0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0] * 10


def known_snapshot(**changes: Any) -> dict[str, Any]:
    snapshot = {
        "distance": 140_000,
        "obstacle": {"height": 30_000, "present": True, "width": 20_000, "x": 200_000, "y": 0},
        "pickup": {"height": 10_000, "present": True, "width": 10_000, "x": 120_000, "y": 40_000},
        "pickupsCollected": 1,
        "playerVelocityY": 0,
        "playerY": 0,
        "score": 7,
        "tick": 42,
    }
    snapshot.update(changes)
    return snapshot


def play(render_mode: str, seed: int = 23, **kwargs: Any) -> list[Any]:
    with ExepertRunnerEnv(seed=seed, render_mode=render_mode, **kwargs) as environment:
        environment.reset(seed=seed)
        frames = [environment.render()]
        for action in ACTIONS:
            _, _, terminated, truncated, _ = environment.step(action)
            frames.append(environment.render())
            if terminated or truncated:
                break
    return frames


def test_rgb_frames_have_a_fixed_shape_and_dtype() -> None:
    env = gym.make(exepert_runner.ENV_ID, render_mode="rgb_array", seed=4)
    try:
        assert env.metadata["render_fps"] == 60
        env.reset(seed=4)
        frames = [env.render()]
        env.step(1)
        frames.append(env.render())
    finally:
        env.close()
    # gym.make refuses render() before reset(); the bare environment draws an empty world.
    with ExepertRunnerEnv(seed=4, render_mode="rgb_array") as bare:
        frames.append(bare.render())
    for frame in frames:
        assert isinstance(frame, np.ndarray)
        assert frame.shape == (360, 640, 3)
        assert frame.dtype == np.uint8
        assert frame.flags.c_contiguous

    with ExepertRunnerEnv(seed=4, render_mode="rgb_array", render_scale=1) as small:
        small.reset(seed=4)
        assert small.render().shape == (180, 320, 3)


def test_the_same_seed_and_actions_give_byte_identical_frames() -> None:
    first = play("rgb_array")
    second = play("rgb_array")
    assert len(first) == len(second) > 1
    assert [frame.tobytes() for frame in first] == [frame.tobytes() for frame in second]
    # Frames change as the world scrolls.
    assert len({hashlib.sha256(frame.tobytes()).hexdigest() for frame in first}) == len(first)


def test_ansi_draws_a_known_snapshot() -> None:
    expected = "\n".join([
        "tick 42  score 7  pickups 1",
        *[""] * 16,
        *[" " * 28 + "oooo"] * 3,
        "",
        " " * 47 + "######",
        *[" " * 13 + "@@@@" + " " * 30 + "######"] * 4,
        "=" * 80,
    ])
    assert rendering.render_ansi(known_snapshot()) == expected
    assert rendering.render_ansi(known_snapshot(), collision=True) == expected.replace("@", "X")


def test_ansi_mode_returns_text_from_the_environment() -> None:
    frames = play("ansi")
    assert all(isinstance(frame, str) for frame in frames)
    assert all(len(frame.splitlines()) == rendering.ANSI_ROWS for frame in frames)
    assert frames[0].splitlines()[0] == "tick 0  score 0  pickups 0"
    assert frames == play("ansi")


def test_rgb_pixels_sit_where_the_snapshot_says() -> None:
    frame = rendering.render_rgb(known_snapshot(), scale=1)
    ground = rendering.GROUND_Y
    assert tuple(frame[ground, 0]) == rendering.GROUND_LINE
    # The player stands on the ground at x = 60, its centre.
    assert tuple(frame[ground - 1, 54]) == rendering.PLAYER
    assert tuple(frame[ground - 24, 65]) == rendering.PLAYER
    assert tuple(frame[ground - 25, 60]) == rendering.BACKGROUND
    # The obstacle spans x 190..209 and rises 30 pixels.
    assert tuple(frame[ground - 1, 190]) == rendering.OBSTACLE
    assert tuple(frame[ground - 30, 209]) == rendering.OBSTACLE
    assert tuple(frame[ground - 1, 210]) == rendering.BACKGROUND
    # The pickup floats 40 pixels up.
    assert tuple(frame[ground - 41, 120]) == rendering.PICKUP
    assert tuple(frame[ground - 40, 120]) == rendering.BACKGROUND

    hit = rendering.render_rgb(known_snapshot(), scale=1, collision=True)
    assert tuple(hit[ground - 1, 54]) == rendering.PLAYER_HIT

    jumped = rendering.render_rgb(known_snapshot(playerY=50_500), scale=1)
    assert tuple(jumped[ground - 1, 54]) == rendering.BACKGROUND
    assert tuple(jumped[ground - 51, 54]) == rendering.PLAYER

    large = rendering.render_rgb(known_snapshot(), scale=3)
    assert np.array_equal(large[::3, ::3], frame)


def test_recorded_trajectories_render_the_same_frames(tmp_path: Path) -> None:
    trajectory = tmp_path / "trajectory.jsonl"
    live = play("rgb_array", trajectory_path=trajectory)
    records = [json.loads(line) for line in trajectory.read_text(encoding="utf-8").splitlines()]
    steps = [record["result"] for record in records if record["kind"] == "trajectory-step"]
    replayed = [rendering.render_rgb(step["snapshot"], collision=step["terminated"]) for step in steps]
    assert [frame.tobytes() for frame in replayed] == [frame.tobytes() for frame in live[1:]]


def test_render_modes_pass_the_gymnasium_checker() -> None:
    env = gym.make(exepert_runner.ENV_ID, render_mode="rgb_array", seed=7)
    try:
        check_env(env.unwrapped)
    finally:
        env.close()


def test_render_without_a_mode_warns_and_returns_none() -> None:
    with ExepertRunnerEnv(seed=2) as environment:
        environment.reset(seed=2)
        with pytest.warns(UserWarning, match="without a render mode"):
            assert environment.render() is None


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"render_mode": "human"}, "render_mode must be None or one of"),
        ({"render_mode": "rgb_array", "render_scale": 0}, "render_scale"),
        ({"render_mode": "rgb_array", "render_scale": 2.0}, "render_scale"),
    ],
)
def test_bad_render_settings_are_refused(kwargs: dict[str, Any], message: str) -> None:
    with pytest.raises(ValueError, match=message):
        ExepertRunnerEnv(**kwargs)


def test_record_video_writes_an_episode(tmp_path: Path) -> None:
    pytest.importorskip("moviepy")
    env = gym.make(exepert_runner.ENV_ID, render_mode="rgb_array", seed=11, max_episode_steps=90)
    env = gym.wrappers.RecordVideo(env, str(tmp_path / "videos"), episode_trigger=lambda episode: episode == 0)
    try:
        env.reset(seed=11)
        terminated = truncated = False
        while not (terminated or truncated):
            _, _, terminated, truncated, _ = env.step(0)
    finally:
        env.close()
    videos = list((tmp_path / "videos").glob("*.mp4"))
    assert len(videos) == 1
    assert videos[0].stat().st_size > 0


@pytest.mark.skipif(not KERNEL_SOURCE.is_file(), reason="needs the runtime/ sources of a repository checkout")
def test_world_constants_match_the_kernel() -> None:
    source = KERNEL_SOURCE.read_text(encoding="utf-8")
    constants = {
        name: int(number.replace("_", "")) * (rendering.UNITS_PER_PIXEL if scaled else 1)
        for name, number, scaled in re.findall(
            r"^const (\w+) = ([\d_]+)( \* UNITS_PER_PIXEL)?$", source, flags=re.MULTILINE
        )
    }
    assert constants["UNITS_PER_PIXEL"] == rendering.UNITS_PER_PIXEL
    for name in ("WORLD_WIDTH", "WORLD_HEIGHT", "PLAYER_X", "PLAYER_WIDTH", "PLAYER_HEIGHT"):
        assert constants[name] == getattr(rendering, name) * rendering.UNITS_PER_PIXEL, name
