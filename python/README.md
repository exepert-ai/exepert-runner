# exepert-runner

Gymnasium environments over EXEPERT's deterministic research Runner.

The same seed and the same actions give the same states, rewards and state
digests on every machine. Each episode can be written as a JSON-lines
trajectory that anyone can replay and verify.

```bash
pip install exepert-runner            # the environment
pip install "exepert-runner[train]"   # plus stable-baselines3 for the PPO example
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

The worker runs locally. It does not open network connections or upload
anything.

Source, the TypeScript runtime, a PPO example and contribution notes:
https://github.com/exepert-ai/exepert-runner

MIT licensed.
