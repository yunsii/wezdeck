"""Isolated contract tests for the managed Windows Terminal fragment."""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "wezterm-x/plugins/windows-terminal/bin/theme.py"
THEME = REPO / "wezterm-x/plugins/windows-terminal/theme.json"
PROFILE = "{d8e96812-b789-5068-a5ae-10b2fb53e95f}"


class ThemeTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.settings = self.root / "settings.json"
        self.fragment = self.root / "Fragments/WezDeck/theme.json"
        self.state = self.root / "state.json"
        self.write_settings()

    def write_settings(self, **changes):
        data = {"defaultProfile": PROFILE, "profiles": {"defaults": {"font": {"face": "Fira Code Retina"}},
                "list": [{"guid": PROFILE, "name": "Ubuntu 24.04.1 LTS"}]}, "schemes": []}
        data.update(changes)
        self.settings.write_text(json.dumps(data), encoding="utf-8")

    def invoke(self, action):
        return subprocess.run([sys.executable, str(SCRIPT), action,
                               "--settings", str(self.settings), "--fragment", str(self.fragment),
                               "--state", str(self.state), "--theme", str(THEME)],
                              capture_output=True, text=True)

    def test_install_is_idempotent_and_uninstall_preserves_settings(self):
        original = hashlib.sha256(self.settings.read_bytes()).hexdigest()
        self.assertEqual(self.invoke("install").returncode, 0)
        generated = json.loads(self.fragment.read_text())
        self.assertEqual(generated["profiles"], [{"updates": PROFILE, "colorScheme": "WezDeck"}])
        self.assertEqual(len(generated["schemes"][0]), 21)
        self.assertEqual(self.invoke("check").returncode, 0)
        before = self.fragment.stat().st_mtime_ns
        self.assertEqual(self.invoke("install").returncode, 0)
        self.assertEqual(self.fragment.stat().st_mtime_ns, before)
        self.assertEqual(self.invoke("uninstall").returncode, 0)
        self.assertFalse(self.fragment.exists())
        self.assertEqual(hashlib.sha256(self.settings.read_bytes()).hexdigest(), original)

    def test_refuses_modified_fragment(self):
        self.assertEqual(self.invoke("install").returncode, 0)
        self.fragment.write_text("{}", encoding="utf-8")
        self.assertNotEqual(self.invoke("install").returncode, 0)
        self.assertNotEqual(self.invoke("uninstall").returncode, 0)
        self.assertEqual(self.fragment.read_text(), "{}")

    def test_default_profile_drift_and_explicit_scheme_fail_check(self):
        self.assertEqual(self.invoke("install").returncode, 0)
        self.write_settings(defaultProfile="{another-profile}")
        self.assertNotEqual(self.invoke("check").returncode, 0)
        self.write_settings(profiles={"list": [{"guid": PROFILE, "name": "Ubuntu", "colorScheme": "UserTheme"}]})
        self.assertNotEqual(self.invoke("install").returncode, 0)


if __name__ == "__main__":
    unittest.main()
