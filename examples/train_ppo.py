"""Train PPO (stable-baselines3) on the EXEPERT Runner and record a verifiable run.

    pip install "exepert-runner[train]"
    python examples/train_ppo.py --seed 42 --timesteps 50000

Writes a run folder (default: runs/<run id>) with:

    run.json, provenance.json   what ran: seed, versions, environment manifest
    metrics.jsonl               one line per finished episode
    trajectory.jsonl            the first episode, step by step, with state digests
    trajectory-episode-*.jsonl  every later episode
    model.zip                   the trained policy
    summary.json, outcome.json  the result
    digests.json                sha256 of every file above

Environment transitions are deterministic for the same seed and actions, so the
trajectories can be replayed and checked with `npm run conformance -- --trajectory`
in runtime/. PPO weights may differ across hardware and PyTorch builds.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
from importlib.metadata import PackageNotFoundError, version as package_version
import json
from pathlib import Path
import platform
import sys
import uuid
from typing import Any

from stable_baselines3 import PPO
from stable_baselines3.common.callbacks import BaseCallback

from exepert_runner import ExepertRunnerEnv


class MetricsCallback(BaseCallback):
    def __init__(self, stream: Any) -> None:
        super().__init__()
        self.stream = stream
        self.episode_reward = 0.0
        self.episode = 0
        self.last_info: dict[str, Any] = {}

    def _on_step(self) -> bool:
        reward = float(self.locals.get("rewards", [0.0])[0])
        self.episode_reward += reward
        done = bool(self.locals.get("dones", [False])[0])
        self.last_info = dict(self.locals.get("infos", [{}])[0])
        if done:
            self.episode += 1
            info = self.last_info
            record = {
                "episode": self.episode,
                "reward": round(self.episode_reward, 6),
                "distance": info.get("distance", 0),
                "score": info.get("score", 0),
                "steps": self.num_timesteps,
                "stateDigest": info.get("state_digest"),
            }
            self.stream.write(json.dumps(record, sort_keys=True) + "\n")
            self.stream.flush()
            print(json.dumps({"event": "episode", **record}), flush=True)
            self.episode_reward = 0.0
        return True


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train PPO against the EXEPERT Runner environment.")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--timesteps", type=int, default=50_000)
    parser.add_argument("--max-episode-steps", type=int, default=10_800)
    parser.add_argument("--run-dir", type=Path, help="Where to write the run (default: runs/<run id>). Must not exist yet.")
    return parser.parse_args()


def dependency_versions() -> dict[str, str]:
    dependencies: dict[str, str] = {}
    for distribution in ("exepert-runner", "gymnasium", "numpy", "stable-baselines3", "torch"):
        try:
            dependencies[distribution] = package_version(distribution)
        except PackageNotFoundError:
            dependencies[distribution] = "unavailable"
    return dependencies


def write_digests(run_dir: Path) -> dict[str, str]:
    digests: dict[str, str] = {}
    for path in sorted(run_dir.iterdir(), key=lambda item: item.name):
        if not path.is_file() or path.name == "digests.json":
            continue
        digests[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
    (run_dir / "digests.json").write_text(
        json.dumps({"algorithm": "sha256", "artifacts": digests, "schemaVersion": 1}, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    return digests


def main() -> None:
    args = parse_args()
    run_id = args.run_dir.name if args.run_dir else f"runner-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}-{uuid.uuid4().hex[:8]}"
    run_dir = (args.run_dir or Path("runs") / run_id).resolve()
    run_dir.mkdir(parents=True, exist_ok=False)
    manifest_path = run_dir / "run.json"
    metrics_path = run_dir / "metrics.jsonl"
    trajectory_path = run_dir / "trajectory.jsonl"
    started_at = datetime.now(timezone.utc).isoformat()
    with metrics_path.open("w", encoding="utf-8", newline="\n") as metrics:
        with ExepertRunnerEnv(
            seed=args.seed,
            max_episode_steps=args.max_episode_steps,
            trajectory_path=trajectory_path,
        ) as environment:
            application_version = environment.manifest.get("applicationVersion")
            versions = dependency_versions()
            manifest = {
                "algorithm": "stable-baselines3/PPO/MlpPolicy",
                "applicationVersion": application_version,
                "dependencies": versions,
                "environmentId": environment.manifest.get("environmentId"),
                "environmentVersion": environment.manifest.get("environmentVersion"),
                "manifestSchemaVersion": environment.manifest.get("manifestSchemaVersion"),
                "maxEpisodeSteps": args.max_episode_steps,
                "protocolVersion": environment.manifest.get("protocolVersion"),
                "rewardVersion": environment.manifest.get("rewardVersion"),
                "runId": run_id,
                "schemaVersion": 1,
                "seed": args.seed,
                "startedAt": started_at,
                "timesteps": args.timesteps,
                "trajectorySchemaVersion": environment.manifest.get("trajectorySchemaVersion"),
                "worker": environment.worker,
            }
            manifest_path.write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8")
            (run_dir / "provenance.json").write_text(json.dumps({
                "applicationVersion": application_version,
                "environmentManifest": environment.manifest,
                "platform": platform.system(),
                "pythonVersion": platform.python_version(),
                "reproducibilityScope": "Environment transitions are deterministic for the same contract, seed, and actions; PPO weights may vary across hardware.",
                "runId": run_id,
                "schemaVersion": 1,
                "worker": environment.worker,
            }, indent=2, sort_keys=True) + "\n", encoding="utf-8")
            print(json.dumps({"event": "started", "runId": run_id, "runDir": str(run_dir)}), flush=True)
            model = PPO(
                "MlpPolicy",
                environment,
                seed=args.seed,
                n_steps=256,
                batch_size=64,
                learning_rate=3e-4,
                verbose=0,
            )
            callback = MetricsCallback(metrics)
            model.learn(total_timesteps=args.timesteps, callback=callback, progress_bar=False)
            model.save(run_dir / "model")

    summary = {
        **manifest,
        "completedAt": datetime.now(timezone.utc).isoformat(),
        "episodes": callback.episode,
        "finalStateDigest": callback.last_info.get("state_digest"),
        "model": "model.zip",
        "status": "complete",
    }
    (run_dir / "summary.json").write_text(json.dumps(summary, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    (run_dir / "outcome.json").write_text(json.dumps({
        "episodes": callback.episode,
        "finalStateDigest": callback.last_info.get("state_digest"),
        "runId": run_id,
        "schemaVersion": 1,
        "status": "complete",
        "timesteps": args.timesteps,
        "trajectoryScope": "first episode plus numbered subsequent episodes",
    }, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    digests = write_digests(run_dir)
    print(json.dumps({
        "event": "complete",
        "runId": run_id,
        "episodes": callback.episode,
        "finalStateDigest": callback.last_info.get("state_digest"),
        "trajectorySha256": digests.get("trajectory.jsonl"),
    }), flush=True)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print(json.dumps({"event": "stopped"}), flush=True)
        raise SystemExit(130)
    except Exception as error:
        print(json.dumps({"event": "failed", "message": str(error)[:300]}), file=sys.stderr, flush=True)
        raise
