"""Regenerate the README images in docs/media.

Development only. Needs this package and Pillow, which the package itself does
not depend on. From the repository root:

    uv run --project python --with "pillow>=11" python scripts/readme_media.py

Writes:
    docs/media/runner.gif         a scripted policy playing seed 21 (the README hero)
    docs/media/how-it-works.svg   the architecture diagram
    docs/media/social.png         the 1280x640 social preview for the repository

Every output is a pure function of the environment, so running this again on an
unchanged checkout rewrites the same bytes.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from exepert_runner import ExepertRunnerEnv, rendering

ROOT = Path(__file__).resolve().parents[1]

SEED = 21
TICKS = 390  # 6.5 simulated seconds
FRAME_EVERY = 2  # keep every second tick: 30 frames a second
FRAME_MS = 30  # GIF delays count in hundredths, so 30 fps plays a little fast
JUMP_DISTANCE = 0.14  # jump when the obstacle's centre is less than 0.14 * 320 = 45 px ahead
CAPTION = "Scripted policy: jump when the obstacle is near. Not a trained agent."

INK = (230, 237, 243)
MUTED = (139, 148, 158)
PANEL = (13, 17, 23)
BLUE = "#{:02x}{:02x}{:02x}".format(*rendering.PLAYER)
LIME = "#{:02x}{:02x}{:02x}".format(*rendering.GROUND_LINE)
ORANGE = "#{:02x}{:02x}{:02x}".format(*rendering.OBSTACLE)


def scripted_action(observation: np.ndarray) -> int:
    """The policy in the GIF and in the README: jump when the obstacle is near."""
    obstacle_ahead = float(observation[3])  # (obstacle x - player x) / 320, centre to centre
    return 1 if 0 < obstacle_ahead < JUMP_DISTANCE else 0


def play() -> tuple[list[np.ndarray], list[dict]]:
    """Frames at scale 2 and the snapshot behind each, one per tick."""
    frames: list[np.ndarray] = []
    snapshots: list[dict] = []
    with ExepertRunnerEnv(seed=SEED, render_mode="rgb_array", render_scale=2) as env:
        observation, info = env.reset(seed=SEED)
        frames.append(env.render())
        snapshots.append(info["snapshot"])
        for _ in range(TICKS):
            observation, _, terminated, truncated, info = env.step(scripted_action(observation))
            frames.append(env.render())
            snapshots.append(info["snapshot"])
            if terminated or truncated:
                break
    return frames, snapshots


def font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    return ImageFont.load_default(size=size)


def write_gif(frames: list[np.ndarray], path: Path) -> None:
    height, width = frames[0].shape[:2]
    strip = 40
    caption = Image.new("RGB", (width, strip), PANEL)
    draw = ImageDraw.Draw(caption)
    draw.text((14, strip // 2), CAPTION, font=font(14), fill=INK, anchor="lm")
    draw.text((width - 14, strip // 2), f"seed {SEED}", font=font(14), fill=MUTED, anchor="rm")

    images = []
    for frame in frames[::FRAME_EVERY] + [frames[-1]] * 20:  # hold the last frame for 0.6 s
        image = Image.new("RGB", (width, height + strip))
        image.paste(Image.fromarray(frame), (0, 0))
        image.paste(caption, (0, height))
        images.append(image)

    # One palette for every frame: the game's colours exactly, then the caption's
    # anti-aliased text, so neither shifts nor flickers from frame to frame.
    game = [
        rendering.BACKGROUND, rendering.GROUND, rendering.GROUND_MARK, rendering.GROUND_LINE,
        rendering.PLAYER, rendering.PLAYER_HIT, rendering.OBSTACLE, rendering.PICKUP, rendering.HUD,
    ]
    text = caption.quantize(colors=48, method=Image.Quantize.MEDIANCUT).getpalette()[: 48 * 3]
    entries = [channel for colour in game for channel in colour] + text
    palette = Image.new("P", (1, 1))
    palette.putpalette(entries + entries[:3] * (256 - len(entries) // 3))
    indexed = [image.quantize(palette=palette, dither=Image.Dither.NONE) for image in images]
    indexed[0].save(
        path,
        save_all=True,
        append_images=indexed[1:],
        duration=FRAME_MS,
        loop=0,
        optimize=False,
        disposal=1,
    )


def best_still(snapshots: list[dict]) -> int:
    """The tick where the player is highest while the obstacle is under it."""
    best, best_height = 0, -1
    for index, snapshot in enumerate(snapshots):
        obstacle = snapshot["obstacle"]
        under = abs(obstacle["x"] - rendering.PLAYER_X * rendering.UNITS_PER_PIXEL) < 20_000
        if under and snapshot["playerY"] > best_height:
            best, best_height = index, snapshot["playerY"]
    return best


def write_social(frames: list[np.ndarray], snapshots: list[dict], path: Path) -> None:
    width, height = 1280, 640
    image = Image.new("RGB", (width, height), rendering.BACKGROUND)
    draw = ImageDraw.Draw(image)

    frame = Image.fromarray(frames[best_still(snapshots)])  # 640 x 360
    left, top = width - 64 - frame.width, (height - frame.height) // 2
    draw.rectangle((left - 3, top - 3, left + frame.width + 2, top + frame.height + 2), outline=rendering.GROUND_LINE, width=3)
    image.paste(frame, (left, top))

    x = 64
    draw.text((x, 150), "exepert-runner", font=font(60), fill=INK)
    draw.text((x, 236), "A deterministic Gymnasium", font=font(30), fill=INK)
    draw.text((x, 276), "environment for RL research", font=font(30), fill=INK)
    draw.text((x, 340), "Same seed, same actions:", font=font(22), fill=MUTED)
    draw.text((x, 370), "the same state digests on", font=font(22), fill=MUTED)
    draw.text((x, 400), "every machine.", font=font(22), fill=MUTED)
    draw.text((x, 466), "pip install exepert-runner", font=font(24), fill=rendering.GROUND_LINE)
    image.save(path, optimize=True)


def svg_text(x: int, y: int, text: str, *, size: int = 13, fill: str = "#8b949e", weight: str = "400", mono: bool = False, anchor: str = "start") -> str:
    family = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" if mono else "system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"
    return (
        f'<text x="{x}" y="{y}" font-family="{family}" font-size="{size}" font-weight="{weight}" '
        f'fill="{fill}" text-anchor="{anchor}">{text}</text>'
    )


def svg_box(x: int, y: int, width: int, height: int, accent: str, title: str, lines: list[tuple[str, bool]]) -> str:
    parts = [
        f'<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="10" fill="#161b22" stroke="{accent}" stroke-width="1.5"/>',
        f'<rect x="{x}" y="{y}" width="6" height="{height}" rx="3" fill="{accent}"/>',
        svg_text(x + 22, y + 32, title, size=16, fill="#e6edf3", weight="600"),
    ]
    for index, (line, mono) in enumerate(lines):
        colour = "#e6edf3" if mono else "#8b949e"
        parts.append(svg_text(x + 22, y + 60 + index * 22, line, mono=mono, fill=colour))
    return "\n  ".join(parts)


def svg_arrow(x1: int, y1: int, x2: int, y2: int) -> str:
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="#8b949e" stroke-width="1.5" marker-end="url(#head)"/>'


def write_svg(path: Path) -> None:
    width, height = 1000, 420
    box_width, box_top, box_height = 240, 76, 150
    a, b, c = 32, 380, 728  # left edges of the three boxes
    upper, lower = box_top + 56, box_top + 104
    body = [
        f'<rect width="{width}" height="{height}" rx="16" fill="#0d1117" stroke="#30363d"/>',
        svg_text(32, 44, "How exepert-runner works", size=18, fill="#e6edf3", weight="600"),
        svg_box(a, box_top, box_width, box_height, BLUE, "Python", [
            ("gymnasium.Env", True),
            ("ExepertRunnerEnv", True),
            ("reset · step · render", False),
        ]),
        svg_box(b, box_top, box_width, box_height, LIME, "Node.js worker", [
            ("_worker/worker.mjs", True),
            ("bundled inside the wheel", False),
            ("local only, no network", False),
        ]),
        svg_box(c, box_top, box_width, box_height, ORANGE, "Deterministic kernel", [
            ("integer state", False),
            ("seeded RNG in every snapshot", False),
            ("fixed 60 Hz step", False),
        ]),
        # Python <-> worker
        svg_arrow(a + box_width + 8, upper, b - 10, upper),
        svg_text((a + box_width + b) // 2, upper - 10, "JSON line, stdin", size=12, anchor="middle"),
        svg_arrow(b - 8, lower, a + box_width + 10, lower),
        svg_text((a + box_width + b) // 2, lower + 22, "JSON line, stdout", size=12, anchor="middle"),
        # worker <-> kernel
        svg_arrow(b + box_width + 8, upper, c - 10, upper),
        svg_text((b + box_width + c) // 2, upper - 10, "reset · step", size=12, anchor="middle"),
        svg_arrow(c - 8, lower, b + box_width + 10, lower),
        svg_text((b + box_width + c) // 2, lower + 22, "snapshot + digest", size=12, anchor="middle"),
        # recording and replay
        svg_arrow(a + box_width // 2, box_top + box_height + 6, a + box_width // 2, 296),
        svg_text(a + box_width // 2 + 10, 278, "trajectory_path=", size=12, mono=True),
        f'<rect x="{a}" y="300" width="{box_width}" height="76" rx="10" fill="#161b22" stroke="#30363d"/>',
        svg_text(a + 22, 332, "trajectory.jsonl", size=14, fill="#e6edf3", mono=True),
        svg_text(a + 22, 356, "every step and its state digest", size=12),
        svg_arrow(a + box_width + 8, 338, b - 10, 338),
        f'<rect x="{b}" y="300" width="{c + box_width - b}" height="76" rx="10" fill="#161b22" stroke="#30363d"/>',
        svg_text(b + 22, 332, "npm run conformance -- --trajectory ...", size=14, fill="#e6edf3", mono=True),
        svg_text(b + 22, 356, "replays every step through the kernel and checks each digest", size=12),
    ]
    svg = "\n".join([
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-labelledby="title">',
        "  <title id=\"title\">Python calls a bundled Node.js worker over JSON lines on stdin and stdout; the worker runs the deterministic kernel. Recorded trajectories replay through the kernel to check every state digest.</title>",
        '  <defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#8b949e"/></marker></defs>',
        "  " + "\n  ".join(body),
        "</svg>",
        "",
    ])
    path.write_text(svg, encoding="utf-8", newline="\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=ROOT / "docs" / "media")
    out = parser.parse_args().out
    out.mkdir(parents=True, exist_ok=True)

    frames, snapshots = play()
    write_gif(frames, out / "runner.gif")
    write_social(frames, snapshots, out / "social.png")
    write_svg(out / "how-it-works.svg")
    last = snapshots[-1]
    print(f"seed {SEED}: {len(frames) - 1} ticks, score {last['score']}, pickups {last['pickupsCollected']}")
    for name in ("runner.gif", "how-it-works.svg", "social.png"):
        print(f"{out / name}  {(out / name).stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
