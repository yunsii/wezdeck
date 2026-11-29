from __future__ import annotations

import json
import subprocess
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

from habit_report.git_churn import (
    ChurnConfig,
    collect_git_churn,
    discover_repos,
    load_config,
    repo_in_scope,
)


class GitChurnScopeTests(unittest.TestCase):
    def test_config_loads_remote_host_rule(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "git-churn.json"
            config.write_text(json.dumps({
                "roots": [directory],
                "include_remote_hosts": ["CNB.COOL"],
                "exclude_repos": ["personal"],
            }), encoding="utf-8")
            with patch.dict("os.environ", {"HABIT_GIT_CHURN_CONFIG": str(config)}):
                loaded = load_config()
            self.assertEqual(loaded.roots, [directory])
            self.assertEqual(loaded.include_remote_hosts, ["cnb.cool"])
            self.assertEqual(loaded.exclude_repos, ["personal"])

    def test_work_root_and_origin_host_filter(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            work = home / "work"
            github = home / "github"
            work.mkdir()
            github.mkdir()
            included = self._repo(work / "product", "git@cnb.cool:team/product.git")
            web = self._repo(work / "demo", "https://github.com/team/demo.git")
            personal = self._repo(work / "wezterm-config", "https://cnb.cool/me/wezterm-config.git")
            outside = self._repo(github / "product", "https://cnb.cool/team/product.git")
            cfg = ChurnConfig(
                roots=[str(work)], include_remote_hosts=["cnb.cool"],
                exclude_repos=["wezterm-config"], exclude_repo_globs=[],
            )

            self.assertEqual(discover_repos(cfg), [included])
            self.assertTrue(repo_in_scope(included, cfg))
            for repo in (web, personal, outside):
                self.assertFalse(repo_in_scope(repo, cfg))
            report = collect_git_churn(
                start=date(2026, 11, 23), end=date(2026, 11, 29),
                cfg=cfg,
            )
            self.assertEqual(report["roots"], [str(work)])
            self.assertEqual(report["include_remote_hosts"], ["cnb.cool"])
            self.assertEqual(report["repos_scanned"], 1)

    @staticmethod
    def _repo(path: Path, remote: str) -> Path:
        path.mkdir()
        subprocess.run(
            ["git", "-C", str(path), "init", "-q"], check=True,
            stdout=subprocess.DEVNULL,
        )
        subprocess.run(
            ["git", "-C", str(path), "remote", "add", "origin", remote],
            check=True, stdout=subprocess.DEVNULL,
        )
        return path


if __name__ == "__main__":
    unittest.main()
