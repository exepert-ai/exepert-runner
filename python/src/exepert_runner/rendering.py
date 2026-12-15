"""Draw Runner snapshots as RGB frames or text, with numpy only.

Every function here is pure: the same snapshot always gives the same pixels or
the same string. They read the snapshot that each ``reset`` and ``step``
returns (``info["snapshot"]``), so they also work on snapshots read back from a
recorded trajectory, without a worker.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import numpy as np

__all__ = [
    "ANSI_COLUMNS",
    "ANSI_ROWS",
    "GROUND_Y",
    "WORLD_HEIGHT",
    "WORLD_WIDTH",
    "blank_snapshot",
    "render_ansi",
    "render_rgb",
]

# World constants in pixels, mirrored from runtime/src/runner-kernel.ts.
# The kernel stores positions in units of 1/1000 pixel; a test checks these
# still match the TypeScript source.
UNITS_PER_PIXEL = 1_000
WORLD_WIDTH = 320
WORLD_HEIGHT = 180
PLAYER_X = 60  # the player's centre; obstacles and pickups also store their centre x
PLAYER_WIDTH = 12
PLAYER_HEIGHT = 24

# Presentation only: the kernel puts the ground at y = 0, with y growing upward.
# Frames draw that ground line on row 150. The highest jump lifts the player
# about 112 pixels, so its 24-pixel body stays inside the frame.
GROUND_Y = 150

BACKGROUND = (8, 8, 13)
GROUND = (20, 21, 26)
GROUND_MARK = (40, 42, 52)
GROUND_LINE = (200, 240, 0)
PLAYER = (85, 185, 255)
PLAYER_HIT = (255, 84, 84)
OBSTACLE = (255, 158, 74)
PICKUP = (200, 240, 0)
HUD = (183, 188, 198)

# Text mode: a status line, then 25 rows of 6 pixels above the ground, then the
# ground: 27 lines of 80 columns, each column 4 pixels wide.
ANSI_COLUMNS = 80
ANSI_SKY_ROWS = 25
ANSI_ROWS = ANSI_SKY_ROWS + 2
_CELL_WIDTH = WORLD_WIDTH // ANSI_COLUMNS
_CELL_HEIGHT = GROUND_Y // ANSI_SKY_ROWS

# A 3x5 pixel font with just the characters the score line needs.
_GLYPHS = {
    "0": ("###", "#.#", "#.#", "#.#", "###"),
    "1": (".#.", "##.", ".#.", ".#.", "###"),
    "2": ("###", "..#", "###", "#..", "###"),
    "3": ("###", "..#", "###", "..#", "###"),
    "4": ("#.#", "#.#", "###", "..#", "..#"),
    "5": ("###", "#..", "###", "..#", "###"),
    "6": ("###", "#..", "###", "#.#", "###"),
    "7": ("###", "..#", "..#", "..#", "..#"),
    "8": ("###", "#.#", "###", "#.#", "###"),
    "9": ("###", "#.#", "###", "..#", "###"),
    "C": (".##", "#..", "#..", "#..", ".##"),
    "E": ("###", "#..", "##.", "#..", "###"),
    "I": ("###", ".#.", ".#.", ".#.", "###"),
    "K": ("#.#", "#.#", "##.", "#.#", "#.#"),
    "O": (".#.", "#.#", "#.#", "#.#", ".#."),
    "R": ("##.", "#.#", "##.", "#.#", "#.#"),
    "S": (".##", "#..", ".#.", "..#", "##."),
    "T": ("###", ".#.", ".#.", ".#.", ".#."),
    " ": ("...", "...", "...", "...", "..."),
}
_FONT = {
    character: np.array([[cell == "#" for cell in row] for row in rows], dtype=bool)
    for character, rows in _GLYPHS.items()
}


def blank_snapshot() -> dict[str, Any]:
    """An empty world: the player on the ground, no obstacle and no pickup."""
    empty = {"height": 0, "present": False, "width": 0, "x": 0, "y": 0}
    return {
        "distance": 0,
        "obstacle": dict(empty),
        "pickup": dict(empty),
        "pickupsCollected": 0,
        "playerVelocityY": 0,
        "playerY": 0,
        "score": 0,
        "tick": 0,
    }


def _integer(snapshot: Mapping[str, Any], key: str) -> int:
    value = snapshot.get(key, 0)
    if isinstance(value, bool) or not isinstance(value, int):
        raise TypeError(f"snapshot[{key!r}] must be an integer.")
    return value


def _box(x: int, y: int, width: int, height: int) -> tuple[int, int, int, int]:
    """(left, top, right, bottom) in frame pixels for a world box with centre x and bottom y."""
    left = (2 * x - width) // (2 * UNITS_PER_PIXEL)
    right = (2 * x + width) // (2 * UNITS_PER_PIXEL)
    top = GROUND_Y - (y + height) // UNITS_PER_PIXEL
    bottom = GROUND_Y - y // UNITS_PER_PIXEL
    return left, top, right, bottom


def _object_box(snapshot: Mapping[str, Any], key: str) -> tuple[int, int, int, int] | None:
    state = snapshot.get(key)
    if not isinstance(state, Mapping) or not state.get("present"):
        return None
    return _box(
        _integer(state, "x"),
        _integer(state, "y"),
        _integer(state, "width"),
        _integer(state, "height"),
    )


def _player_box(snapshot: Mapping[str, Any]) -> tuple[int, int, int, int]:
    return _box(
        PLAYER_X * UNITS_PER_PIXEL,
        _integer(snapshot, "playerY"),
        PLAYER_WIDTH * UNITS_PER_PIXEL,
        PLAYER_HEIGHT * UNITS_PER_PIXEL,
    )


def _fill(frame: np.ndarray, box: tuple[int, int, int, int], colour: tuple[int, int, int]) -> None:
    height, width = frame.shape[:2]
    left, top, right, bottom = box
    left, top = max(left, 0), max(top, 0)
    right, bottom = min(right, width), min(bottom, height)
    if left < right and top < bottom:
        frame[top:bottom, left:right] = colour


def _text(frame: np.ndarray, x: int, y: int, text: str, colour: tuple[int, int, int]) -> None:
    for character in text:
        if 0 <= x and x + 3 <= frame.shape[1]:  # glyphs that do not fit are left out
            frame[y : y + 5, x : x + 3][_FONT[character]] = colour
        x += 4


def render_rgb(snapshot: Mapping[str, Any], *, scale: int = 2, collision: bool = False) -> np.ndarray:
    """Draw a snapshot as a ``(180 * scale, 320 * scale, 3)`` uint8 RGB frame.

    ``collision`` paints the player red, as on the step that ended an episode.
    """
    if isinstance(scale, bool) or not isinstance(scale, int) or not 1 <= scale <= 8:
        raise ValueError("scale must be an integer from 1 to 8.")
    frame = np.empty((WORLD_HEIGHT, WORLD_WIDTH, 3), dtype=np.uint8)
    frame[:] = BACKGROUND
    frame[GROUND_Y:] = GROUND
    frame[GROUND_Y] = GROUND_LINE

    # Marks on the ground scroll with the distance run, so motion shows in stills too.
    travelled = _integer(snapshot, "distance") // UNITS_PER_PIXEL
    for row, spacing, length in ((GROUND_Y + 9, 16, 6), (GROUND_Y + 25, 40, 10)):
        start = -(travelled % spacing)
        for mark in range(start, WORLD_WIDTH, spacing):
            _fill(frame, (mark, row, mark + length, row + 1), GROUND_MARK)

    pickup = _object_box(snapshot, "pickup")
    if pickup is not None:
        _fill(frame, pickup, PICKUP)
    obstacle = _object_box(snapshot, "obstacle")
    if obstacle is not None:
        _fill(frame, obstacle, OBSTACLE)
    _fill(frame, _player_box(snapshot), PLAYER_HIT if collision else PLAYER)

    # Top right, clear of the player's highest jump.
    hud = f"SCORE {_integer(snapshot, 'score')}  TICK {_integer(snapshot, 'tick')}"
    _text(frame, WORLD_WIDTH - 6 - (4 * len(hud) - 1), 6, hud, HUD)

    if scale == 1:
        return frame
    return np.ascontiguousarray(frame.repeat(scale, axis=0).repeat(scale, axis=1))


def render_ansi(snapshot: Mapping[str, Any], *, collision: bool = False) -> str:
    """Draw a snapshot as 27 lines of plain text, at most 80 columns wide.

    ``@`` is the player (``X`` after a collision), ``#`` the obstacle, ``o`` the
    pickup and ``=`` the ground. Trailing spaces are trimmed.
    """
    grid = [[" "] * ANSI_COLUMNS for _ in range(ANSI_SKY_ROWS)]

    def mark(box: tuple[int, int, int, int] | None, character: str) -> None:
        if box is None:
            return
        left, top, right, bottom = box
        if right <= left or bottom <= top:
            return
        first_column = max(left // _CELL_WIDTH, 0)
        last_column = min((right - 1) // _CELL_WIDTH, ANSI_COLUMNS - 1)
        first_row = max(top // _CELL_HEIGHT, 0)
        last_row = min((bottom - 1) // _CELL_HEIGHT, ANSI_SKY_ROWS - 1)
        for row in range(first_row, last_row + 1):
            for column in range(first_column, last_column + 1):
                grid[row][column] = character

    mark(_object_box(snapshot, "pickup"), "o")
    mark(_object_box(snapshot, "obstacle"), "#")
    mark(_player_box(snapshot), "X" if collision else "@")

    status = (
        f"tick {_integer(snapshot, 'tick')}"
        f"  score {_integer(snapshot, 'score')}"
        f"  pickups {_integer(snapshot, 'pickupsCollected')}"
    )
    lines = [status, *("".join(row).rstrip() for row in grid), "=" * ANSI_COLUMNS]
    return "\n".join(lines)
