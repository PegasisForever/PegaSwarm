"""Tests for git-daemon management helpers."""

from __future__ import annotations

import unittest

from mgmt.server import normalize_github_ref


class NormalizeGithubRefTests(unittest.TestCase):
    def test_https_with_git_suffix(self) -> None:
        self.assertEqual(
            normalize_github_ref("https://github.com/Medium-AI/Dev.git"),
            "Medium-AI/Dev",
        )

    def test_https_without_git_suffix(self) -> None:
        self.assertEqual(
            normalize_github_ref("https://github.com/Medium-AI/Dev"),
            "Medium-AI/Dev",
        )

    def test_ssh_url(self) -> None:
        self.assertEqual(
            normalize_github_ref("git@github.com:Medium-AI/Dev.git"),
            "Medium-AI/Dev",
        )

    def test_shorthand(self) -> None:
        self.assertEqual(normalize_github_ref("Medium-AI/Dev"), "Medium-AI/Dev")

    def test_rejects_non_github(self) -> None:
        self.assertIsNone(normalize_github_ref("gitlab.com/foo/bar"))

    def test_rejects_empty(self) -> None:
        self.assertIsNone(normalize_github_ref("   "))


if __name__ == "__main__":
    unittest.main()
