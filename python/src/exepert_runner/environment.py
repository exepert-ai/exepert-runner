from __future__ import annotations

import json
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess
import threading
from typing import Any, TextIO

import gymnasium as gym
import numpy as np

from .rendering import blank_snapshot, render_ansi, render_rgb


PROTOCOL_VERSION = "1.0.0"
MIN_NODE_MAJOR = 20
WORKER_PATH = Path(__file__).resolve().parent / "_worker" / "worker.mjs"
_NODE_HINT = (
    f"exepert-runner runs its environment in Node.js {MIN_NODE_MAJOR} or newer. "
    "Install it from https://nodejs.org and make sure `node` is on PATH, "
    "or set EXEPERT_NODE to the node executable."
)


class WorkerProtocolError(RuntimeError):
    pass


class WorkerUnavailable(WorkerProtocolError):
    pass


class NodeUnavailable(RuntimeError):
    """Node.js is missing, or older than the worker needs."""


def node_version(executable: str) -> tuple[int, int, int] | None:
    """Return the version `executable --version` reports, or None if it is not Node.js."""
    try:
        completed = subprocess.run(
            [executable, "--version"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)\S*", completed.stdout.strip())
    if completed.returncode != 0 or match is None:
        return None
    major, minor, patch = (int(part) for part in match.groups())
    return major, minor, patch


def resolve_node(node: str | os.PathLike[str] | None = None) -> str:
    """Find a Node.js executable that can run the bundled worker.

    Looks at `node`, then the EXEPERT_NODE environment variable, then `node` on PATH.
    """
    configured = node if node is not None else os.environ.get("EXEPERT_NODE") or None
    if configured is not None:
        candidate = str(configured)
        executable = shutil.which(candidate) or (candidate if Path(candidate).is_file() else None)
        if executable is None:
            raise NodeUnavailable(f"Node.js was not found at {candidate}. {_NODE_HINT}")
    else:
        executable = shutil.which("node")
        if executable is None:
            raise NodeUnavailable(f"Node.js was not found on PATH. {_NODE_HINT}")
    version = node_version(executable)
    if version is None:
        raise NodeUnavailable(f"{executable} did not report a Node.js version. {_NODE_HINT}")
    if version[0] < MIN_NODE_MAJOR:
        found = ".".join(str(part) for part in version)
        raise NodeUnavailable(f"Found Node.js {found} at {executable}, which is too old. {_NODE_HINT}")
    return executable


class ExepertRunnerEnv(gym.Env[np.ndarray, int]):
    metadata = {"render_modes": ["rgb_array", "ansi"], "render_fps": 60}

    def __init__(
        self,
        *,
        seed: int = 0,
        max_episode_steps: int = 10_800,
        request_timeout: float = 10.0,
        node: str | os.PathLike[str] | None = None,
        trajectory_path: str | Path | None = None,
        render_mode: str | None = None,
        render_scale: int = 2,
    ) -> None:
        super().__init__()
        if render_mode is not None and render_mode not in self.metadata["render_modes"]:
            modes = ", ".join(repr(mode) for mode in self.metadata["render_modes"])
            raise ValueError(f"render_mode must be None or one of {modes}, not {render_mode!r}.")
        if isinstance(render_scale, bool) or not isinstance(render_scale, int) or not 1 <= render_scale <= 8:
            raise ValueError("render_scale must be an integer from 1 to 8.")
        self.render_mode = render_mode
        self.render_scale = render_scale
        self.action_space = gym.spaces.Discrete(2)
        self.observation_space = gym.spaces.Box(
            low=-1.0,
            high=1.0,
            shape=(12,),
            dtype=np.float32,
        )
        self._seed = int(seed)
        self._max_episode_steps = int(max_episode_steps)
        self._request_timeout = float(request_timeout)
        self._node = node
        self._trajectory_path = Path(trajectory_path).resolve() if trajectory_path else None
        self._trajectory_index = 0
        self._active_trajectory_path: Path | None = None
        self._trajectory_file: TextIO | None = None
        self._process: subprocess.Popen[str] | None = None
        self._responses: queue.Queue[str | None] = queue.Queue()
        self._stderr_lines: list[str] = []
        self._request_id = 0
        self._last_result: dict[str, Any] | None = None
        self._start_worker()

    def _start_worker(self) -> None:
        if not WORKER_PATH.is_file():
            raise WorkerUnavailable("The bundled EXEPERT worker is missing from this installation of exepert-runner.")
        node = resolve_node(self._node)
        self._process = subprocess.Popen(
            [node, str(WORKER_PATH)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        assert self._process.stdout is not None
        assert self._process.stderr is not None
        response_queue = self._responses
        threading.Thread(target=self._read_stdout, args=(self._process.stdout, response_queue), daemon=True).start()
        threading.Thread(target=self._read_stderr, args=(self._process.stderr,), daemon=True).start()
        hello = self._request("hello")
        manifest = hello.get("manifest", {})
        if manifest.get("protocolVersion") != PROTOCOL_VERSION:
            self.close()
            raise WorkerProtocolError("Worker protocol version mismatch.")
        self.manifest = dict(manifest)
        self.worker = {
            "name": hello.get("worker"),
            "node_version": hello.get("nodeVersion"),
            "protocol_version": hello.get("protocolVersion"),
        }

    def _read_stdout(self, stream: TextIO, response_queue: queue.Queue[str | None]) -> None:
        try:
            for line in stream:
                response_queue.put(line)
        finally:
            response_queue.put(None)

    def _read_stderr(self, stream: TextIO) -> None:
        for line in stream:
            sanitized = line.strip().replace(str(WORKER_PATH.parent), "<exepert_runner/_worker>")
            if sanitized:
                self._stderr_lines.append(sanitized[:500])
                del self._stderr_lines[:-20]

    def _request(self, method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
        process = self._process
        if process is None or process.poll() is not None or process.stdin is None:
            detail = self._stderr_lines[-1] if self._stderr_lines else "worker exited"
            raise WorkerUnavailable(f"EXEPERT worker is unavailable: {detail}")
        self._request_id += 1
        request = {
            "id": self._request_id,
            "method": method,
            "params": params or {},
            "protocolVersion": PROTOCOL_VERSION,
        }
        process.stdin.write(json.dumps(request, separators=(",", ":")) + "\n")
        process.stdin.flush()
        try:
            line = self._responses.get(timeout=self._request_timeout)
        except queue.Empty as exc:
            self._terminate_worker()
            raise TimeoutError(f"EXEPERT worker timed out during {method}.") from exc
        if line is None:
            raise WorkerProtocolError("EXEPERT worker closed its output stream.")
        response = json.loads(line)
        if response.get("id") != self._request_id:
            raise WorkerProtocolError("EXEPERT worker returned an unexpected request id.")
        if not response.get("ok"):
            error = response.get("error", {})
            raise WorkerProtocolError(f"{error.get('code', 'worker_failure')}: {error.get('message', 'Worker request failed.')}")
        result = response.get("result")
        if not isinstance(result, dict):
            raise WorkerProtocolError("EXEPERT worker result must be an object.")
        return result

    def reset(
        self,
        *,
        seed: int | None = None,
        options: dict[str, Any] | None = None,
    ) -> tuple[np.ndarray, dict[str, Any]]:
        super().reset(seed=seed)
        self._finalize_trajectory(aborted=True)
        if seed is not None:
            self._seed = int(seed)
        params = {
            "gameplaySeed": self._seed,
            "maxEpisodeSteps": int((options or {}).get("max_episode_steps", self._max_episode_steps)),
        }
        try:
            result = self._request("reset", params)
        except WorkerUnavailable:
            self._restart_worker()
            result = self._request("reset", params)
        self._last_result = result
        self._open_trajectory(result, params)
        return self._observation(result), self._info(result)

    def step(self, action: int) -> tuple[np.ndarray, float, bool, bool, dict[str, Any]]:
        if not self.action_space.contains(action):
            raise ValueError("Runner action must be 0 (wait) or 1 (jump).")
        try:
            result = self._request("step", {"action": int(action)})
        except WorkerUnavailable:
            snapshot = self._last_result.get("snapshot") if self._last_result else None
            if not isinstance(snapshot, dict):
                raise
            self._restart_worker(snapshot)
            result = self._request("step", {"action": int(action)})
        self._last_result = result
        self._write_trajectory({"kind": "trajectory-step", "schemaVersion": 1, "action": int(action), "result": result})
        terminated = bool(result.get("terminated"))
        truncated = bool(result.get("truncated"))
        if terminated or truncated:
            self._finalize_trajectory(aborted=False)
        return self._observation(result), float(result["reward"]), terminated, truncated, self._info(result)

    def render(self) -> np.ndarray | str | None:
        """Draw the latest snapshot.

        ``rgb_array`` gives a ``(180 * render_scale, 320 * render_scale, 3)`` uint8
        frame; ``ansi`` gives 27 lines of text. Before the first reset both show
        an empty world.
        """
        if self.render_mode is None:
            gym.logger.warn(
                "render() was called without a render mode. "
                'Create the environment with render_mode="rgb_array" or render_mode="ansi".'
            )
            return None
        result = self._last_result or {}
        snapshot = result.get("snapshot")
        if not isinstance(snapshot, dict):
            snapshot = blank_snapshot()
        collision = bool(result.get("terminated"))
        if self.render_mode == "ansi":
            return render_ansi(snapshot, collision=collision)
        return render_rgb(snapshot, scale=self.render_scale, collision=collision)

    def _observation(self, result: dict[str, Any]) -> np.ndarray:
        observation = np.asarray(result.get("observation"), dtype=np.float32)
        if observation.shape != (12,) or not self.observation_space.contains(observation):
            raise WorkerProtocolError("Worker returned an invalid Runner observation.")
        return observation

    @staticmethod
    def _info(result: dict[str, Any]) -> dict[str, Any]:
        snapshot = result.get("snapshot", {})
        return {
            "state_digest": result.get("stateDigest"),
            "transition": result.get("transition"),
            "score": snapshot.get("score", 0),
            "distance": snapshot.get("distance", 0),
            "tick": snapshot.get("tick", 0),
            "snapshot": snapshot,
        }

    def _open_trajectory(self, result: dict[str, Any], reset: dict[str, Any]) -> None:
        self._close_trajectory()
        if self._trajectory_path is None:
            return
        self._trajectory_index += 1
        if self._trajectory_index == 1:
            active_path = self._trajectory_path
        else:
            active_path = self._trajectory_path.with_name(
                f"{self._trajectory_path.stem}-episode-{self._trajectory_index:06d}{self._trajectory_path.suffix}"
            )
        active_path.parent.mkdir(parents=True, exist_ok=True)
        self._active_trajectory_path = active_path
        self._trajectory_file = active_path.open("w", encoding="utf-8", newline="\n")
        self._write_trajectory({
            "kind": "trajectory-header",
            "schemaVersion": 1,
            "manifest": result.get("manifest"),
            "reset": reset,
            "resetDigest": result.get("stateDigest"),
        })

    def _write_trajectory(self, record: dict[str, Any]) -> None:
        if self._trajectory_file is None:
            return
        self._trajectory_file.write(json.dumps(record, sort_keys=True, separators=(",", ":")) + "\n")
        self._trajectory_file.flush()

    def _close_trajectory(self) -> None:
        if self._trajectory_file is not None:
            self._trajectory_file.close()
            self._trajectory_file = None
            self._active_trajectory_path = None

    def _finalize_trajectory(self, *, aborted: bool) -> None:
        if self._trajectory_file is None:
            return
        result = self._last_result or {}
        snapshot = result.get("snapshot", {})
        self._write_trajectory({
            "kind": "trajectory-end",
            "schemaVersion": 1,
            "finalDigest": result.get("stateDigest"),
            "steps": snapshot.get("tick", 0),
            "terminated": bool(result.get("terminated")) and not aborted,
            "truncated": bool(result.get("truncated")) or aborted,
            "aborted": aborted,
        })
        self._close_trajectory()

    def _restart_worker(self, snapshot: dict[str, Any] | None = None) -> None:
        self._terminate_worker()
        self._responses = queue.Queue()
        self._stderr_lines = []
        self._start_worker()
        if snapshot is not None:
            self._request("restore", {"snapshot": snapshot})

    def _terminate_worker(self) -> None:
        process = self._process
        self._process = None
        if process is None:
            return
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=2)
        for stream in (process.stdin, process.stdout, process.stderr):
            if stream is not None:
                stream.close()

    def close(self, force: bool = False) -> None:
        self._finalize_trajectory(aborted=True)
        process = self._process
        if process is None:
            return
        if not force and process.poll() is None:
            try:
                self._request("close")
            except Exception:
                pass
        self._terminate_worker()

    def __enter__(self) -> "ExepertRunnerEnv":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()
