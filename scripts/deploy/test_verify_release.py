import copy
import unittest
from urllib.parse import parse_qs, urlsplit

from verify_release import GateError, verify_release

SHA = "a" * 40


def fixture():
    names = ["docker-release", "windows-launcher", "typecheck"]
    protection = {
        "required_pull_request_reviews": {},
        "enforce_admins": {"enabled": True},
        "required_status_checks": {"strict": True, "checks": [
            {"context": name, "app_id": 15368} for name in names]},
        "allow_force_pushes": {"enabled": False},
        "allow_deletions": {"enabled": False},
    }
    run = {"head_sha": SHA, "head_branch": "main", "event": "push",
           "status": "completed", "conclusion": "success", "id": 11, "run_attempt": 2}
    jobs = [{"name": name, "status": "completed", "conclusion": "success"} for name in names]
    return protection, run, jobs


class ReleaseGateTest(unittest.TestCase):
    def setUp(self):
        self.protection, self.run, self.jobs = fixture()
        self.calls = []

    def get(self, path):
        self.calls.append(path)
        if path == "/branches/main/protection":
            return copy.deepcopy(self.protection)
        url = urlsplit(path)
        if url.path.startswith("/actions/workflows/"):
            self.assertEqual(parse_qs(url.query), {
                "branch": ["main"], "event": ["push"], "head_sha": [SHA], "per_page": ["1"]})
            return {"workflow_runs": [copy.deepcopy(self.run)]}
        self.assertEqual(path, "/actions/runs/11/attempts/2/jobs?per_page=100")
        return {"jobs": copy.deepcopy(self.jobs), "total_count": len(self.jobs)}

    def test_exact_push_and_required_jobs(self):
        self.assertTrue(verify_release(SHA, self.get))
        self.assertEqual(len(self.calls), 5)

    def test_invalid_sha(self):
        with self.assertRaises(GateError):
            verify_release("main", self.get)
        self.assertEqual(self.calls, [])

    def test_failed_or_wrong_run(self):
        for key, value in [("head_sha", "b"*40), ("head_branch", "feature"),
                           ("event", "pull_request"), ("status", "in_progress"),
                           ("conclusion", "failure"), ("run_attempt", None)]:
            with self.subTest(key=key):
                _, self.run, _ = fixture()
                self.run[key] = value
                with self.assertRaises(GateError):
                    verify_release(SHA, self.get)

    def test_missing_run(self):
        def get(path):
            return self.protection if path.endswith("/protection") else {"workflow_runs": []}
        with self.assertRaises(GateError):
            verify_release(SHA, get)

    def test_protection_drift(self):
        for key, value in [
            ("required_pull_request_reviews", None), ("enforce_admins", {"enabled": False}),
            ("allow_force_pushes", {"enabled": True}), ("allow_deletions", {}),
            ("required_status_checks", {"strict": True, "checks": [
                {"context": name, "app_id": 1} for name in
                ("docker-release", "windows-launcher", "typecheck")]})
        ]:
            with self.subTest(key=key):
                self.protection, _, _ = fixture()
                self.protection[key] = value
                with self.assertRaises(GateError):
                    verify_release(SHA, self.get)

    def test_required_job_failure_skip_or_missing(self):
        for value in ("failure", "skipped", None):
            with self.subTest(value=value):
                _, _, self.jobs = fixture()
                if value is None:
                    self.jobs.pop(0)
                else:
                    self.jobs[0]["conclusion"] = value
                with self.assertRaises(GateError):
                    verify_release(SHA, self.get)

    def test_duplicate_job(self):
        self.jobs.append(copy.deepcopy(self.jobs[0]))
        with self.assertRaises(GateError):
            verify_release(SHA, self.get)

    def test_incomplete_listing(self):
        def get(path):
            result = self.get(path)
            if "jobs" in result:
                result["total_count"] += 1
            return result
        with self.assertRaises(GateError):
            verify_release(SHA, get)

    def test_api_unavailable(self):
        def get(_):
            raise OSError("synthetic transport failure")
        with self.assertRaises(OSError):
            verify_release(SHA, get)


if __name__ == "__main__":
    unittest.main()
