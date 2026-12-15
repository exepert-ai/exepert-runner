# exepert-runner

[![CI](https://github.com/exepert-ai/exepert-runner/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/exepert-ai/exepert-runner/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/exepert-ai/exepert-runner/blob/main/LICENSE)
[![Python 3.11 | 3.12 | 3.13](https://img.shields.io/badge/python-3.11%20%7C%203.12%20%7C%203.13-blue.svg)](https://github.com/exepert-ai/exepert-runner/blob/main/python/pyproject.toml)

Gymnasium environments over EXEPERT's deterministic research Runner.

<p align="center">
  <img src="https://raw.githubusercontent.com/exepert-ai/exepert-runner/main/docs/media/runner.gif" width="640" alt="The Runner game: a blue player jumps over orange obstacles and collects lime pickups while the ground scrolls. A caption reads: Scripted policy: jump when the obstacle is near. Not a trained agent.">
</p>
<p align="center"><sub>A scripted policy on seed 21, not a trained agent. Its code is below.</sub></p>

The same seed and the same actions give the same states, rewards, frames and
state digests on every machine. Each episode can be written as a JSON-lines
trajectory that anyone can replay and verify.

```bash
pip install exepert-runner            # the environment
pip install "exepert-runner[train]"   # plus stable-baselines3 for the PPO example
pip install moviepy                   # only to save videos with RecordVideo
```

You also need [Node.js](https://nodejs.org) 20 or newer on `PATH`: the
environment runs in a small worker (`exepert_runner/_worker/worker.mjs`, shipped
inside the wheel) that Python talks to over stdin and stdout. Set
`EXEPERT_NODE` to use a specific `node` executable.

```python
import gymnasium as gym
import exepert_runner  # registers exepert/Runner-v1

env = gym.make("exepert/Runner-v1", seed=42)
observation, info = env.reset(seed=42)
observation, reward, terminated, truncated, info = env.step(1)  # 0 = wait, 1 = jump
print(info["state_digest"])
env.close()
```

## Watch an agent play

With `render_mode="rgb_array"`, `env.render()` returns each step as a
`(360, 640, 3)` `uint8` frame, so Gymnasium's `RecordVideo` wrapper can save
episodes as video. This is the scripted policy from the GIF above. It is not
trained: it jumps whenever the next obstacle is less than 45 pixels ahead.

```python
import gymnasium as gym
import exepert_runner

env = gym.make("exepert/Runner-v1", render_mode="rgb_array")
env = gym.wrappers.RecordVideo(env, "videos")  # needs: pip install moviepy
observation, info = env.reset(seed=21)
for _ in range(600):
    obstacle_ahead = observation[3]  # (obstacle x - player x) / 320
    action = 1 if 0 < obstacle_ahead < 0.14 else 0
    observation, reward, terminated, truncated, info = env.step(action)
    if terminated or truncated:
        break
env.close()  # writes videos/rl-video-episode-0.mp4
```

`render_scale=1` gives 320 × 180 frames and `3` gives 960 × 540.
`render_mode="ansi"` returns 27 lines of text instead. Frames are drawn with
numpy from the step's snapshot, so the same seed and actions give
byte-identical frames. `exepert_runner.render_rgb(snapshot)` and
`render_ansi(snapshot)` draw any snapshot without a worker, including the
ones in a recorded trajectory.

## How it works

<p align="center">
  <img src="https://raw.githubusercontent.com/exepert-ai/exepert-runner/main/docs/media/how-it-works.svg" width="100%" alt="Python's ExepertRunnerEnv sends JSON lines on stdin to the bundled Node.js worker and reads JSON lines back on stdout. The worker runs the deterministic kernel, which returns a snapshot and a state digest. With trajectory_path set, every step is written to trajectory.jsonl, and npm run conformance replays it through the kernel and checks each digest.">
</p>

The worker runs locally. It does not open network connections or upload
anything.

Source, the TypeScript runtime, a PPO example and contribution notes:
https://github.com/exepert-ai/exepert-runner

MIT licensed.
