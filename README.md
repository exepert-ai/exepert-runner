# exepert-runner

Gymnasium environments over EXEPERT's deterministic research Runner.

The same seed and the same actions give the same states, rewards and state
digests on every machine and every operating system. Every episode can be
written as a JSON-lines trajectory, and anyone can replay it and check each
step against its digest. That makes results easy to reproduce, compare and
share.

The simulation is written in TypeScript (`runtime/`). The Python package
(`python/`) ships it as one bundled file and talks to it over stdin and stdout,
so the environment you train against in Python is the same code that runs in
a browser.

## Install

```bash
pip install exepert-runner            # the environment
pip install "exepert-runner[train]"   # plus stable-baselines3 for the PPO example
```

You also need [Node.js](https://nodejs.org) 20 or newer on `PATH`. Nothing
else: no npm install, no build step. To use a specific `node`, set
`EXEPERT_NODE` or pass `node=` to the environment.

## Quick start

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

## The Runner environment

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

All game state is integers, and the only randomness is a seeded generator whose
state is part of every snapshot. `state_digest` is an FNV-1a 64 hash of the
canonical state, so two runs agree exactly when their digests agree.

## Reproducible runs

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

## How it works

```
Python (gymnasium.Env)  --JSON lines on stdin-->   node worker.mjs
                        <--JSON lines on stdout--  (Runner kernel)
```

Each request is one line, `{"id", "method", "params", "protocolVersion"}`, and
each response is one line, `{"id", "ok", "result" | "error", "protocolVersion"}`.
The methods are `hello`, `ping`, `reset`, `step`, `snapshot`, `restore` and
`close`; the protocol version is `1.0.0`. If the worker dies, the environment
starts a new one and restores the last snapshot before the next step.

The worker runs locally. It opens no network connections and uploads nothing.

## Repository layout

```
runtime/                    TypeScript: the Runner kernel, the worker and its tests
  src/                      kernel, trajectories, digests, manifest, entitlements, world/
  src/worker.ts             the stdio JSON-lines worker
  scripts/conformance.ts    kernel = browser adapter = worker = replay, over 10 seeds
  build.mjs                 bundles the worker into python/src/exepert_runner/_worker/worker.mjs
python/                     the exepert-runner package (Gymnasium environment) and its tests
examples/train_ppo.py       PPO with stable-baselines3
```

`runtime/src/world/` is a second, independent kernel (a voxel world with an
embodied agent). It is not exposed through Gymnasium yet.

## Development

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

## Contributing

Contributions are welcome: new environments, baselines, benchmark results and
bug reports. Every environment must stay deterministic and pass the
conformance check. The `EntitlementProvider` interface in
`runtime/src/entitlements.ts` decides which environments can be used; its
default, `OpenEnvironmentProvider`, allows every environment marked `open`, and
every environment in this repository is open.

Sign off every commit (`git commit -s`) to certify the
[Developer Certificate of Origin](https://developercertificate.org/). CI checks
it on every pull request.

## License

[MIT](LICENSE) © EXEPERTLABS
