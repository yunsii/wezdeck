#!/usr/bin/env python3
"""Own one Windows Terminal fragment without rewriting user settings.json."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
from pathlib import Path

COLORS = {
    "background", "foreground", "cursorColor", "selectionBackground",
    "black", "red", "green", "yellow", "blue", "purple", "cyan", "white",
    "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue",
    "brightPurple", "brightCyan", "brightWhite",
}


def read_json(path: Path) -> dict:
    with path.open(encoding="utf-8-sig") as file:
        value = json.load(file)
    if not isinstance(value, dict):
        raise ValueError(f"{path}: expected a JSON object")
    return value


def atomic_json(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    fd, temp = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as file:
            file.write(data)
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def expected(settings: dict, theme: dict) -> dict:
    profile_id = settings.get("defaultProfile")
    profiles = settings.get("profiles", {}).get("list", [])
    if not isinstance(profile_id, str) or not isinstance(profiles, list):
        raise ValueError("Windows Terminal defaultProfile or profiles.list is missing")
    profile = next((p for p in profiles if isinstance(p, dict) and
                    profile_id.lower() in {str(p.get("guid", "")).lower(), str(p.get("name", "")).lower()}), None)
    if profile is None or not isinstance(profile.get("guid"), str):
        raise ValueError(f"Windows Terminal default profile is not listed: {profile_id}")
    if profile.get("colorScheme") not in (None, theme.get("name")):
        raise ValueError("default profile already has an explicit colorScheme; leave it user-owned")
    schemes = settings.get("schemes", [])
    if any(isinstance(s, dict) and s.get("name") == theme.get("name") for s in schemes):
        raise ValueError(f"settings.json already defines color scheme {theme.get('name')!r}")
    if set(theme) != COLORS | {"name"} or not all(
        isinstance(theme[k], str) and re.fullmatch(r"#[0-9a-fA-F]{6}", theme[k]) for k in COLORS
    ):
        raise ValueError("WezDeck theme must define every ANSI color as #RRGGBB")
    return {"profiles": [{"updates": profile["guid"], "colorScheme": theme["name"]}],
            "schemes": [theme]}


def run() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("install", "check", "uninstall"))
    for name in ("settings", "fragment", "state", "theme"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    args = parser.parse_args()
    fragment, state = args.fragment, args.state
    installed = read_json(state) if state.exists() else None
    if fragment.exists() and (not installed or installed.get("sha256") != digest(fragment)):
        raise ValueError(f"{fragment}: differs from WezDeck's last install; leave user changes intact")
    if args.action == "uninstall":
        if fragment.exists():
            fragment.unlink()
        if state.exists():
            state.unlink()
        print("Windows Terminal theme removed; user settings.json unchanged")
        return 0
    candidate = expected(read_json(args.settings), read_json(args.theme))
    if args.action == "check":
        if not fragment.exists() or read_json(fragment) != candidate:
            raise ValueError("Windows Terminal theme is missing or stale; run theme install")
        print(f"Windows Terminal theme current: {fragment}")
        return 0
    if fragment.exists() and read_json(fragment) == candidate:
        print(f"Windows Terminal theme already current: {fragment}")
        return 0
    atomic_json(fragment, candidate)
    atomic_json(state, {"sha256": digest(fragment)})
    print(f"Windows Terminal theme installed: {fragment}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(run())
    except (OSError, ValueError, json.JSONDecodeError) as error:
        print(f"windows-terminal theme: {error}", file=sys.stderr)
        sys.exit(1)
