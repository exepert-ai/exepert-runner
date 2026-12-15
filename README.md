<p align="center">
  <img src="https://raw.githubusercontent.com/exepert-ai/exepert-runner/main/docs/media/banner.svg" width="100%" alt="exepert-runner: same seed, same actions, same state digests. A pixel runner jumps an obstacle on a neon ground line.">
</p>

<p align="center">
  Gymnasium environments over EXEPERT's deterministic research Runner.
</p>

<p align="center">
  <a href="https://github.com/exepert-ai/exepert-runner/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/exepert-ai/exepert-runner/ci.yml?branch=main&style=for-the-badge&label=CI&labelColor=0b0c10&color=c8f000"></a>
  <a href="https://pypi.org/project/exepert-runner/"><img alt="PyPI" src="https://img.shields.io/pypi/v/exepert-runner?style=for-the-badge&labelColor=0b0c10&color=c8f000"></a>
  <a href="python/pyproject.toml"><img alt="Python 3.11 | 3.12 | 3.13" src="https://img.shields.io/badge/PYTHON-3.11%20%7C%203.12%20%7C%203.13-2de2e6?style=for-the-badge&labelColor=0b0c10"></a>
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/LICENSE-MIT-2de2e6?style=for-the-badge&labelColor=0b0c10"></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/exepert-ai/exepert-runner/main/docs/media/runner.gif" width="640" alt="The Runner game: a blue player jumps over orange obstacles and collects lime pickups while the ground scrolls. A caption reads: Scripted policy: jump when the obstacle is near. Not a trained agent.">
</p>
<p align="center"><sub>A scripted policy on seed 21, not a trained agent. <a href="#-watch-an-agent-play">Its code is below.</a></sub></p>

The same seed and the same actions give the same states, rewards and state
digests on every machine and every operating system. Every episode can be
written as a JSON-lines trajectory, and anyone can replay it and check each
step against its digest. That makes results easy to reproduce, compare and
share.

The simulation is written in TypeScript (`runtime/`). The Python package
(`python/`) ships it as one bundled file and talks to it over stdin and stdout,
so the environment you train against in Python is the same code that runs in
a browser.

## `// install`

```bash
pip install exepert-runner            # the environment
pip install "exepert-runner[train]"   # plus stable-baselines3 for the PPO example
```

You also need [Node.js](https://nodejs.org) 20 or newer on `PATH`. Nothing
else: no npm install, no build step. To use a specific `node`, set
`EXEPERT_NODE` or pass `node=` to the environment.

To save videos with `gymnasium.wrappers.RecordVideo`, also
`pip install moviepy`.

## `// quick start`

```python
import gymnasium as gym
import exepert_runner  # registers exepert/Runner-v1

env = gym.make("exepert/Runner-v1", seed=42)
observation, info = env.reset(seed=42)
for _ in range(1_000):
    action = env.action_space.sample()  # 0 = wait, 1 = jump
    observation, reward, terminated, truncated, info = env.step(action)
    if terminated or truncated:
        observation, info = env.reset()
print(info["state_digest"])  # e.g. fnv1a64:...
env.close()
```

`exepert_runner.ExepertRunnerEnv` is the same environment without `gym.make`.
It also accepts `trajectory_path=` to record every episode.

## `// the runner environment`

A side-scrolling runner at a fixed 60 Hz. The player jumps over obstacles and
collects pickups while the speed slowly rises.

| | |
|---|---|
| Actions | `Discrete(2)`: 0 wait, 1 jump (applies only on the ground) |
| Observation | `Box(-1, 1, (12,), float32)`: player height, vertical velocity, grounded, obstacle distance, height, width and presence, pickup distance, height and presence, game speed |
| Reward | +0.01 per step, +1 per pickup, -1 on collision |
| Termination | collision with an obstacle |
| Truncation | `max_episode_steps` (default and maximum 10,800 steps, three simulated minutes) |
| `info` | `state_digest`, `score`, `distance`, `tick`, `transition`, `snapshot` |
| Render modes | `"rgb_array"` and `"ansi"`, at `render_fps` 60 |

All game state is integers, and the only randomness is a seeded generator whose
state is part of every snapshot. `state_digest` is an FNV-1a 64 hash of the
canonical state, so two runs agree exactly when their digests agree.

## `// watch an agent play`

Pass `render_mode="rgb_array"` and `env.render()` returns each step as a
picture, so Gymnasium's own `RecordVideo` wrapper can save episodes as video.
This is the scripted policy from the GIF at the top. It is not trained: it
jumps whenever the next obstacle is less than 45 pixels ahead.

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

| `render_mode` | `env.render()` returns |
|---|---|
| `"rgb_array"` | a `(360, 640, 3)` `uint8` frame. `render_scale=1` gives 320 × 180, `3` gives 960 × 540 |
| `"ansi"` | 27 lines of text: `@` the player, `#` the obstacle, `o` the pickup, `=` the ground |

Frames are drawn with numpy from the step's snapshot, so the same seed and
actions give byte-identical frames too. `print(env.render())` in `"ansi"`
mode, mid-jump on seed 21:

```text
tick 106  score 35  pickups 0







             @@@@
             @@@@
             @@@@
             @@@@
             @@@@



                                 ooo
                                 ooo



                ######
                ######
                ######
                ######
                ######
================================================================================
```

`exepert_runner.render_rgb(snapshot)` and `render_ansi(snapshot)` draw any
snapshot without a worker, including the ones in a recorded trajectory:

```python
import json
from exepert_runner import render_rgb

with open("runs/ppo-seed-42/trajectory.jsonl", encoding="utf-8") as file:
    records = [json.loads(line) for line in file]
frames = [
    render_rgb(record["result"]["snapshot"], collision=record["result"]["terminated"])
    for record in records
    if record["kind"] == "trajectory-step"
]
```

## `// reproducible runs`

[`examples/train_ppo.py`](examples/train_ppo.py) trains PPO and writes a run
folder with the configuration, per-episode metrics, the trajectories, the model
and a `digests.json` with the sha256 of every file:

```bash
pip install "exepert-runner[train]"
python examples/train_ppo.py --seed 42 --timesteps 50000 --run-dir runs/ppo-seed-42
```

Environment transitions are deterministic for the same seed and actions. PPO
weights, and so the actions it picks, can differ across hardware and PyTorch
builds.

Replay and verify recorded trajectories with the runtime's conformance check:

```bash
cd runtime
npm ci
npm run conformance -- --trajectory ../runs/ppo-seed-42/trajectory*.jsonl
```

## `// how it works`

<p align="center">
  <img src="https://raw.githubusercontent.com/exepert-ai/exepert-runner/main/docs/media/how-it-works.svg" width="100%" alt="Python's ExepertRunnerEnv sends JSON lines on stdin to the bundled Node.js worker and reads JSON lines back on stdout. The worker runs the deterministic kernel, which returns a snapshot and a state digest. With trajectory_path set, every step is written to trajectory.jsonl, and npm run conformance replays it through the kernel and checks each digest.">
</p>

Each request is one line, `{"id", "method", "params", "protocolVersion"}`, and
each response is one line, `{"id", "ok", "result" | "error", "protocolVersion"}`.
The methods are `hello`, `ping`, `reset`, `step`, `snapshot`, `restore` and
`close`; the protocol version is `1.0.0`. If the worker dies, the environment
starts a new one and restores the last snapshot before the next step.

The worker runs locally. It opens no network connections and uploads nothing.

## `// repository layout`

```
runtime/                    TypeScript: the Runner kernel, the worker and its tests
  src/                      kernel, trajectories, digests, manifest, entitlements, world/
  src/worker.ts             the stdio JSON-lines worker
  scripts/conformance.ts    kernel = browser adapter = worker = replay, over 10 seeds
  build.mjs                 bundles the worker into python/src/exepert_runner/_worker/worker.mjs
python/                     the exepert-runner package (Gymnasium environment) and its tests
  src/exepert_runner/rendering.py   rgb_array and ansi frames, drawn with numpy
examples/train_ppo.py       PPO with stable-baselines3
scripts/readme_media.py     regenerates the images in docs/media
```

`runtime/src/world/` is a second, independent kernel (a voxel world with an
embodied agent). It is not exposed through Gymnasium yet.

## `// development`

```bash
# runtime
cd runtime
npm ci
npm test
npm run typecheck
npm run build          # rebuild the bundled worker after changing runtime/src
npm run conformance

# python
cd python
uv sync --extra test
uv run pytest
```

The bundled worker is committed so that `pip install` from a git checkout works
without Node tooling. CI rebuilds it and fails if the committed file differs.

The README images come from the environment itself. After a change to the
renderer, regenerate them (this needs Pillow, which the package does not):

```bash
uv run --project python --with "pillow>=11" python scripts/readme_media.py
```

### Releases

Pushing a tag `v<version>` that matches `python/src/exepert_runner/__init__.py`
runs [`release.yml`](.github/workflows/release.yml). It builds the wheel and
sdist with uv, checks them, publishes them to PyPI through trusted publishing
(the `pypi` environment, no API token), and creates a GitHub Release with both
files.

## `// contributing`

Contributions are welcome: new environments, baselines, benchmark results and
bug reports. Every environment must stay deterministic and pass the
conformance check. The `EntitlementProvider` interface in
`runtime/src/entitlements.ts` decides which environments can be used; its
default, `OpenEnvironmentProvider`, allows every environment marked `open`, and
every environment in this repository is open.

Sign off every commit (`git commit -s`) to certify the
[Developer Certificate of Origin](https://developercertificate.org/). CI checks
it on every pull request.

## `// license`

[MIT](LICENSE) © EXEPERTLABS
