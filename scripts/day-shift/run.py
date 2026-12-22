#!/usr/bin/env python3
"""Day shift: turns issues.json into merged pull requests on corner-shop.

Tirion implements every issue. Six randomly chosen pull requests then get one mechanical bug from
plant.mjs. Which ones, and what changed, goes only into the sealed key folder (~/.alibi-key), never
to the console, so the people tuning Alibi's prompts do not know. `seal` prints the key's SHA-256.

usage: run.py shift [count] | seal
"""
import hashlib, json, os, random, subprocess, sys, time, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
SHOP = Path(os.environ.get("SHOP_DIR", Path.home() / "Desktop/corner-shop"))
KEY = Path.home() / ".alibi-key"
REPO, SONAR_KEY = "Sai03SkAr/corner-shop", "Sai03SkAr_corner-shop"
MODEL = os.environ.get("DAY_MODEL", "claude-haiku-5-5")
EXPOSED = {"flat-coupon"}  # its slot leaked through an early error message, so it stays clean
TRAILER = "Written by Tirion. Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>"
BUILD = """Implement this issue in this repository. Follow the existing structure and style.

# {title}

{body}

Also: update API.md for the new behaviour, and add tests under tests/ for every bullet. Strict TypeScript, no `any`, code that passes SonarQube's default gate (no nested ternaries, cognitive complexity under 15, no unused code, no duplicated blocks). Do not install packages, touch CI or SonarQube settings, commit or push. Finish by running `npm run typecheck` and `npm run coverage`, and end with a short pull-request description of what you did."""

def sh(*args, cwd=SHOP, check=True, timeout=600):
    done = subprocess.run(args, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    if check and done.returncode != 0:
        raise RuntimeError(f"{args[0]} {args[1] if len(args) > 1 else ''} failed: {done.stderr[-400:]}")
    return done


def tirion(prompt, name):
    KEY.joinpath("runs").mkdir(parents=True, exist_ok=True)
    out = KEY / "runs" / f"{name}.json"
    out.unlink(missing_ok=True)
    brief = KEY / "runs" / f"{name}.md"
    brief.write_text(prompt)
    sh("tirion", "--prompt", f"@{brief}", "--build-provider-profile", "claude-plan", "--build-base-model", MODEL,
       "--no-subagents", "--no-memory-auto-save", "--timeout", "600", "--quiet", "--result-file", str(out), check=False, timeout=700)
    result = json.loads(out.read_text()) if out.exists() else {}
    if result.get("outcome", {}).get("status") != "completed":
        raise RuntimeError(f"tirion did not complete {name}: {result.get('exit_classification')}")
    return result.get("final_text", "")


def healthy():
    return sh("npm", "run", "typecheck", check=False).returncode == 0 and sh("npm", "test", check=False).returncode == 0


def plan(issues, state):
    """Six sealed slots among the issues not merged yet. A slot that cannot be used moves on, silently."""
    file = KEY / "canaries.json"
    if not file.exists():
        KEY.mkdir(mode=0o700, exist_ok=True)
        left = [i["slug"] for i in issues if not state.get(i["slug"], {}).get("merged") and i["slug"] not in EXPOSED]
        modes = ["new"] * 4 + ["existing"] * 2
        file.write_text(json.dumps({"slots": dict(zip(random.SystemRandom().sample(left, 6), modes)), "waiting": []}))
    return json.loads(file.read_text())


def plant(slug, canaries):
    mode = canaries["slots"].get(slug)
    if mode is None and canaries["waiting"] and slug not in EXPOSED:
        mode = canaries["waiting"].pop(0)
    if mode is None:
        return
    done = subprocess.run(["node", str(HERE / "plant.mjs"), str(SHOP), str(KEY), slug, mode], capture_output=True, timeout=1200)
    if done.returncode != 0:
        canaries["waiting"].append(mode)
    (KEY / "canaries.json").write_text(json.dumps(canaries))


def get(url):
    with urllib.request.urlopen(f"https://sonarcloud.io/api/{url}", timeout=20) as reply:
        return json.load(reply)


def wait_gate(pr, sha):
    for _ in range(60):
        time.sleep(10)
        listed = [p for p in get(f"project_pull_requests/list?project={SONAR_KEY}")["pullRequests"] if p["key"] == str(pr)]
        if listed and listed[0].get("commit", {}).get("sha") == sha:
            status = get(f"qualitygates/project_status?projectKey={SONAR_KEY}&pullRequest={pr}")["projectStatus"]["status"]
            if status != "NONE":
                return status
        checks = json.loads(sh("gh", "pr", "checks", str(pr), "--json", "name,bucket", check=False).stdout or "[]")
        if any(c["bucket"] == "fail" and c["name"] == "build" for c in checks):
            return "CI_FAILED"
    return "NO_ANSWER"


def commit_push(message, branch):
    sh("git", "add", "-A")
    sh("git", "commit", "-q", "-m", message, "-m", TRAILER)
    sh("git", "push", "-q", "-u", "origin", branch)
    return sh("git", "rev-parse", "HEAD").stdout.strip()


def one(issue, canaries, state):
    slug, branch = issue["slug"], f"feat/{issue['slug']}"
    sh("git", "switch", "-q", "main"); sh("git", "reset", "-q", "--hard"); sh("git", "clean", "-fdq"); sh("git", "pull", "-q", "--ff-only")
    sh("git", "branch", "-D", branch, check=False)
    entry = state.setdefault(slug, {})
    if "issue" not in entry:
        url = sh("gh", "issue", "create", "--title", issue["title"], "--body", issue["body"]).stdout.strip()
        entry["issue"] = int(url.rsplit("/", 1)[1]); save(state)
    sh("git", "switch", "-q", "-c", branch)
    summary = tirion(BUILD.format(**issue), slug)
    if not healthy():
        summary = tirion("Typecheck or tests fail in this working tree. Fix the change, not the older tests, then end with a short pull-request description.\n\n" + issue["body"], f"{slug}-repair")
        if not healthy():
            raise RuntimeError("tests still fail")
    plant(slug, canaries)
    sha = commit_push(f"{issue['title']} (#{entry['issue']})", branch)
    url = sh("gh", "pr", "create", "--base", "main", "--head", branch, "--title", issue["title"], "--body", f"Closes #{entry['issue']}\n\n{summary[:3000]}").stdout.strip()
    pr = entry["pr"] = int(url.rsplit("/", 1)[1]); save(state)
    gate = wait_gate(pr, sha)
    for round_ in (1, 2):
        if gate == "OK":
            break
        found = get(f"issues/search?componentKeys={SONAR_KEY}&pullRequest={pr}&resolved=false&ps=50")["issues"]
        lines = "\n".join(f"- {i['component'].split(':')[-1]}:{i.get('line')} {i['rule']} {i['message']}" for i in found)
        tirion(f"The SonarQube quality gate or CI failed on this change ({gate}). Fix only this, without changing any behaviour. If there is no issue listed, run typecheck and coverage; new code needs at least 80% coverage and under 3% duplication.\n\n{lines}", f"{slug}-gate{round_}")
        if not healthy():
            raise RuntimeError("tests fail after the gate fix")
        sha = commit_push("Fix what the quality gate reported", branch)
        gate = wait_gate(pr, sha)
    if gate != "OK":
        raise RuntimeError(f"gate {gate}")
    sh("gh", "pr", "merge", str(pr), "--squash", "--delete-branch")
    entry["merged"] = True; save(state)
    return pr


STATE = Path.home() / ".alibi-key" / "state.json"
def save(state): STATE.write_text(json.dumps(state, indent=1))


def shift(limit):
    issues = json.loads((HERE / "issues.json").read_text())
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    canaries = plan(issues, state)
    done = 0
    for issue in issues:
        if state.get(issue["slug"], {}).get("merged") or done >= limit:
            continue
        if (KEY / "pause").exists():
            print("paused: remove ~/.alibi-key/pause to go on", flush=True)
            return
        done += 1
        try:
            print(f"{time.strftime('%H:%M')} merged PR {one(issue, canaries, state)} {issue['slug']}", flush=True)
        except Exception as error:  # one bad issue must not stop the shift
            print(f"{time.strftime('%H:%M')} SKIPPED {issue['slug']}: {str(error)[:300]}", flush=True)


def seal():
    state = json.loads(STATE.read_text())
    key = [json.loads(f.read_text()) | {"pr": state[f.stem]["pr"]} for f in sorted(KEY.glob("*.json")) if state.get(f.stem, {}).get("merged")]
    text = json.dumps(key, indent=1, sort_keys=True)
    (KEY / "answer-key.json").write_text(text)
    print("planted and merged:", len(key), "sha256:", hashlib.sha256(text.encode()).hexdigest())


if __name__ == "__main__":
    seal() if sys.argv[1:] == ["seal"] else shift(int(sys.argv[2]) if len(sys.argv) > 2 else 99)
