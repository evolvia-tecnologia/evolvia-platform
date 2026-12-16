import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("reviewer", Path(__file__).with_name("gemini-reviewer.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class Contract(unittest.TestCase):
    def test_valid(self):
        self.assertEqual(mod.validate_review({"verdict":"APROVADO","summary":"ok","findings":[],"limitations":"estático"})["verdict"], "APROVADO")
    def test_blocking_cannot_approve(self):
        with self.assertRaises(ValueError):
            mod.validate_review({"verdict":"APROVADO","summary":"ok","findings":[{"severity":"P1","file":"a","description":"falha"}],"limitations":"estático"})
    def test_invalid_contract(self):
        with self.assertRaises(ValueError):
            mod.validate_review({"verdict":"merge"})
    def test_truncated_patch_fails_closed(self):
        pr={"head":{"sha":"a"*40,"repo":{"full_name":"owner/repo"}},"base":{"sha":"b"*40,"ref":"develop"},"state":"open","draft":False,"changed_files":1,"title":"test"}
        with patch.dict("os.environ", {"GITHUB_REPOSITORY":"owner/repo"}), patch.object(mod,"github",side_effect=[pr,[{"patch":"+one","additions":2,"deletions":0}]]):
            with self.assertRaisesRegex(ValueError,"truncado"):
                mod.collect(1)
    def test_fork_rejected(self):
        pr={"head":{"sha":"a"*40,"repo":{"full_name":"other/repo"}},"base":{"sha":"b"*40,"ref":"develop"},"state":"open","draft":False}
        with patch.dict("os.environ", {"GITHUB_REPOSITORY":"owner/repo"}), patch.object(mod,"github",return_value=pr):
            with self.assertRaisesRegex(ValueError,"fork"):
                mod.collect(1)

    def test_permission_read_rejected(self):
        with patch.dict("os.environ", {"REQUESTER":"reader"}), patch.object(mod,"github",return_value={"permission":"read"}):
            with self.assertRaisesRegex(ValueError,"permissão"):
                mod.authorized_requester()

    def test_permission_write_allowed(self):
        with patch.dict("os.environ", {"REQUESTER":"maintainer"}), patch.object(mod,"github",return_value={"permission":"write"}):
            mod.authorized_requester()

    def test_duplicate_only_bot_exact_sha_and_base(self):
        head, base = "a"*40, "b"*40
        review = {"user":{"login":"github-actions[bot]"},"commit_id":head,"state":"COMMENTED","body":f"<!-- evolvia-gemini-review:{head}:{base} -->"}
        with patch.object(mod,"github",return_value=[review]):
            self.assertTrue(mod.already_reviewed(1,head,base))
            self.assertFalse(mod.already_reviewed(1,head,"c"*40))
        with patch.object(mod,"github",return_value=[{**review,"user":{"login":"human"}}]):
            self.assertFalse(mod.already_reviewed(1,head,base))

    def test_required_ci_fail_closed(self):
        good = {"name":mod.REQUIRED,"status":"completed","conclusion":"success"}
        self.assertTrue(mod.required_ci_ok([good]))
        self.assertFalse(mod.required_ci_ok([]))
        self.assertFalse(mod.required_ci_ok([good,{**good,"status":"in_progress","conclusion":None}]))
        self.assertFalse(mod.required_ci_ok([good,{**good,"conclusion":"failure"}]))

if __name__ == "__main__":
    unittest.main()
