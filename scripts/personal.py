#!/usr/bin/env python3
"""Local operator for approved primary Codex workspaces. No network or model."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import tarfile
import tempfile
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

# -I deliberately omits the script directory. Load only installed siblings.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from mobile_inbox import Inbox

CLI = Path(__file__).resolve().parents[1] / "dist/bin/cli.js"
NAME = re.compile(r"rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl")


def private(path, directory=False):
    s = path.lstat()
    if (path != path.resolve() or s.st_uid != os.getuid() or s.st_mode & 0o077
            or not (stat.S_ISDIR(s.st_mode) if directory else
                    stat.S_ISREG(s.st_mode) and s.st_nlink == 1)):
        raise ValueError("unsafe path")


def discover(base, workspaces):
    """Read only first records for eligibility. Never traverse linked directories."""
    found = {}
    if not base.is_dir() or base.resolve() != base:
        raise ValueError("missing sessions")
    for root, dirs, files in os.walk(base, onerror=fail):
        path = Path(root)
        depth = len(path.relative_to(base).parts)
        dirs[:] = [d for d in dirs if depth < 3 and d.isdigit() and not (path / d).is_symlink()]
        if depth != 3:
            continue
        for name in files:
            match = NAME.fullmatch(name)
            if not match:
                continue
            file = path / name
            s = file.lstat()
            if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1 or s.st_uid != os.getuid():
                continue
            with file.open("rb") as stream:
                raw = stream.readline(1024 * 1024)
            if not raw.endswith(b"\n"):
                continue
            try:
                header = json.loads(raw)
            except (UnicodeError, ValueError):
                continue
            m = header.get("payload") if isinstance(header, dict) else None
            sid = match[1]
            if (not isinstance(m, dict) or header.get("type") != "session_meta"
                    or m.get("id") != sid or m.get("session_id", sid) != sid
                    or m.get("source") not in ("cli", "vscode")
                    or m.get("forked_from") is not None or m.get("history_base") is not None
                    or m.get("history_mode", "legacy") not in ("legacy", "paginated")
                    or m.get("cwd") not in workspaces):
                continue
            key = "codex-v1-" + sid
            if key in found:
                raise ValueError("ambiguous scope")
            found[key] = str(file)
    return found


def fail(error):
    raise error


def call(*args, request=None):
    proc = subprocess.run(["node", str(CLI), *args], capture_output=True,
                          input=json.dumps(request).encode())
    result = json.loads(proc.stdout)
    if proc.returncode and result.get("status") != "partial":
        raise ValueError("withheld")
    return result


def search(req, query, inbox):
    page = call("personal", "--request", "-", request=dict(req, op="search", query=query))
    if inbox:
        hits, complete = inbox.search(query)
        page["hits"].extend(hits)
        page["reports"].append(dict(scopeId=inbox.scope, status="ok", complete=complete))
        if not complete:
            page["status"] = "partial"
    return page


def walk(_home, req, terms, inbox):

    if (not isinstance(terms, list) or not 1 <= len(terms) <= 12 or
            not all(isinstance(q, str) and q.strip() and len(q) <= 1024 for q in terms)):
        raise ValueError("terms")
    events = {}
    incomplete = set()
    for term in terms:
        page = search(req, term, inbox)
        incomplete.update(r["scopeId"] for r in page["reports"] if not r["complete"])
        for h in page["hits"]:
            event = events.setdefault(h["id"], dict(h, matched=[]))
            event["matched"].append(term)
    def key(h):
        raw = h["eventTime"]
        return (raw is None, datetime.fromisoformat(raw.replace("Z", "+00:00")) if raw else None,
                h["scopeId"], h.get("sequence", 0), h.get("line", 0), h.get("block", 0), h["id"])
    return {"status": "partial" if incomplete else "ok", "incomplete": sorted(incomplete),
            "hits": sorted(events.values(), key=key)}


def add_report(home, req, spec, inbox):
    # A report is a later, operator-supplied assertion. Require two resolvable
    # citations and keep conflicts, including subsequent corrections.
    if (not isinstance(spec, dict) or set(spec) != {"subject", "evidence", "field", "value"}
            or spec["field"] not in ("device", "draftedBy", "inputMethod", "inspiredBy", "copiedFrom")
            or not isinstance(spec["value"], str) or not 0 < len(spec["value"]) <= 160):
        raise ValueError("report")
    record = dict(field=spec["field"], value=spec["value"], basis="operator-report",
                  recordedAt=datetime.now(timezone.utc).isoformat())
    for k in ("subject", "evidence"):
        ref = spec[k]
        if not isinstance(ref, dict) or set(ref) != {"id", "query"}:
            raise ValueError("reference")
        page = search(req, ref["query"], inbox)
        hits = [h for h in page["hits"] if h["id"] == ref["id"] and ref["query"] in h["text"]]
        if len(hits) != 1 or (k == "evidence" and hits[0]["role"] not in ("user", "note")):
            raise ValueError("citation")
        fields = ("id", "scopeId", "contentHash")
        fields += ("sourceFile",) if hits[0]["role"] == "note" else ("sequence", "line", "block")
        record[k] = {f: hits[0][f] for f in fields}
    with (home / "reports.jsonl").open("a") as out:
        out.write(json.dumps(record) + "\n")
        out.flush()
        os.fsync(out.fileno())
    return {"status": "ok", "report": record}


def snapshot(home, store, scopes, inbox):
    """Only encrypt for a previously pinned local recipient. No upload."""
    recipient = home / "recipient.txt"
    pin = home / "recipient.sha256"
    private(recipient)
    private(pin)
    raw = recipient.read_bytes()
    if (hashlib.sha256(raw).hexdigest() != pin.read_text().strip()
            or not re.fullmatch(rb"age1[a-z0-9]+\s*", raw)):
        raise ValueError("recipient")
    with tempfile.TemporaryDirectory(dir=home) as td:
        root = Path(td)
        bundle = root / "bundle"
        flags = [f for sid in scopes for f in ("--scope", sid)]
        call("backup", "--data-dir", str(store), "--output", str(bundle), *flags)
        # Verify the portable format and read the restored, stopped store
        # without changing the active vault or contacting the original clients.
        restored = root / "restored"
        call("restore", "--backup", str(bundle), "--data-dir", str(restored))
        for sid in scopes:
            call("codex", "--request", "-", request=dict(version=1, dataDir=str(restored),
                 scopeId=sid, op="search", query="__restore_read_check__", limit=1))
        stage = root / "new.age"
        with subprocess.Popen(["age", "-r", raw.decode().strip(), "-o", str(stage)],
                              stdin=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
            with tarfile.open(fileobj=proc.stdin, mode="w|gz") as tar:
                mobile_count = inbox.backup(tar) if inbox else 0
                tar.add(bundle, arcname="bundle")
                tar.add(home / "policy.json", arcname="policy.json")
                if (home / "reports.jsonl").exists():
                    tar.add(home / "reports.jsonl", arcname="reports.jsonl")
            proc.stdin.close()
            if proc.wait() or not stage.stat().st_size:
                raise ValueError("age")
        with stage.open("rb") as f:
            os.fsync(f.fileno())
        stage.replace(home / "latest.tar.gz.age")
    return {"status":"ok", "restoredScopes":len(scopes), "mobileEntries":mobile_count}


def run(home, op, query=None, target=None):
    private(home, True)
    policy = home / "policy.json"
    private(policy)
    spec = json.loads(policy.read_text())
    roots = spec.get("workspaces")
    if (set(spec) - {"version", "workspaces", "inbox"} or spec["version"] != 1
            or not isinstance(roots, list) or not roots
            or any(not isinstance(r, str) or not r or str(Path(r).resolve()) != r
                   or not Path(r).is_dir() or r == "/" for r in roots)):
        raise ValueError("invalid policy")
    inbox = Inbox(home, spec["inbox"]) if "inbox" in spec else None
    store = home / "store"
    if op == "capture":
        store.mkdir(exist_ok=True, mode=0o700)
    config = store / "config.json"
    if op in ("plan", "capture"):
        found = discover(Path.home() / ".codex/sessions", roots)
        if op == "plan":
            return dict(eligible=found, **({"inbox": inbox.capture(plan=True)} if inbox else {}))
    private(store, True)
    existing = {}
    if config.exists():
        private(config)
        data = json.loads(config.read_text())
        if data.get("stopped"):
            raise ValueError("paused")
        existing = {s["id"]: s for s in data["scopes"]}
    if op == "capture":
        for sid, path in found.items():
            if sid in existing:
                if existing[sid]["path"] != path:
                    raise ValueError("changed binding")
                continue
            call("observe-init", "--data-dir", str(store), "--scope", sid, "--path", path)
        if not config.exists():
            raise ValueError("no sources")
        existing = {s["id"]: s for s in json.loads(config.read_text())["scopes"]}
    # A policy edit must never accidentally leave older workspaces in the read set.
    # Revalidate eligibility on each pass, including reads from another cwd.
    else:
        found = discover(Path.home() / ".codex/sessions", roots)
    scopes = sorted(k for k, row in existing.items()
                    if k in found and row["path"] == found[k]
                    and not row["stopped"] and not row["forgotten"])
    if not scopes:
        raise ValueError("no active scopes")
    req = dict(version=1, dataDir=str(store), scopes=scopes, op=op)
    if query is not None:
        req["query"] = query
    if target is not None:
        req["target"] = target
    reports = home / "reports.jsonl"
    if reports.exists() or reports.is_symlink():
        private(reports)
    if op == "snapshot":
        if set(scopes) != set(existing) or set(scopes) != set(found):
            raise ValueError("review coverage first")
        return snapshot(home, store, scopes, inbox)
    if op in ("walk", "report"):
        del req["query"]
        result = (walk if op == "walk" else add_report)(home, req, json.loads(query), inbox)
    else:
        if op == "search":
            result = search(req, query, inbox)
        elif op == "inbox":
            if not inbox:
                raise ValueError("disabled")
            result = dict(status="ok", hits=[h for _, h, _ in inbox.entries()])
            result["hits"].sort(key=lambda h: datetime.fromisoformat(h["eventTime"].replace("Z", "+00:00")))
        else:
            result = call("personal", "--request", "-", request=req)
        if op == "capture" and inbox:
            if json.loads(policy.read_text()) != spec:
                raise ValueError("policy changed")
            stats = result["inbox"] = inbox.capture()
            if stats.get("unavailable") or stats["pending"] or stats["conflicts"]:
                result["status"] = "partial"
    if op in ("walk", "search", "inbox") and reports.exists():
        active = set(scopes) | ({inbox.scope} if inbox else set())
        by_id = {h["id"]: h for h in result["hits"]}
        for line in reports.read_text().splitlines():
            row = json.loads(line)
            if row["subject"]["id"] in by_id and row["evidence"]["scopeId"] in active:
                by_id[row["subject"]["id"]].setdefault("operatorReports", []).append(row)
    if json.loads(policy.read_text()) != spec:
        raise ValueError("policy changed")
    if op != "preview":
        result["eligibleNotEnrolled"] = len(set(found) - existing.keys())
        result["inactiveOrMissing"] = len(existing) - len(scopes)
    return result


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("home", type=Path)
    parser.add_argument("op", choices=["plan", "capture", "search", "trace", "preview", "walk", "report", "snapshot", "inbox"])
    parser.add_argument("--target")
    args = parser.parse_args()
    if bool(args.target) != (args.op in ("trace", "preview")):
        parser.error("trace and preview require --target only")
    query = None if args.op in ("plan", "capture", "snapshot", "inbox") else sys.stdin.read().rstrip("\n")
    private(args.home, True)
    lockfile = args.home / "operator.lock"
    if lockfile.exists() or lockfile.is_symlink():
        private(lockfile)
    with lockfile.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        result = run(args.home, args.op, query, args.target)
        print(json.dumps(result, ensure_ascii=False))
        return 2 if result.get("status") == "partial" else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        print('{"status":"unavailable"}')
        sys.exit(2)
