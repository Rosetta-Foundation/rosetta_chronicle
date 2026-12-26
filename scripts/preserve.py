#!/usr/bin/env python3
"""Local preservation and one-excerpt family handoff. No network or vault queries."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile


def regular(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("expected a regular file")
        return f.read(262145)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def publish(stage, target):
    with stage.open("rb") as f:
        os.fsync(f.fileno())
    os.link(stage, target)  # same filesystem, never replace an existing file
    fd = os.open(target.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def check(path):
    if path.is_symlink() or not path.is_file() or digest(path) != path.name.split(".")[0]:
        raise ValueError("missing or damaged preserved file")


def retain(home, verify=False, pin=False):
    root = home / "generations"
    if not verify:
        root.mkdir(mode=0o700, exist_ok=True)
    st = root.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise ValueError("private generations directory required")
    if verify:
        files = list(root.glob("*.tar.gz.age"))
        if not files:
            raise ValueError("no generations")
        for file in files:
            check(file)
        return len(files)
    source = home / "latest.tar.gz.age"
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or f.readline(40) != b"age-encryption.org/v1\n":
            raise ValueError("expected encrypted snapshot")
        day = datetime.datetime.fromtimestamp(info.st_mtime, datetime.timezone.utc).date()
        existing = list(root.glob(f"*.{day}.tar.gz.age"))
        if existing and not pin:
            for file in existing:
                check(file)
            return existing[0].name
        with tempfile.TemporaryDirectory(dir=root) as td:
            tmp = Path(td) / "copy"
            f.seek(0)
            with tmp.open("wb") as out:
                shutil.copyfileobj(f, out)
            f.seek(0)
            checksum = hashlib.file_digest(f, "sha256").hexdigest()
            if digest(tmp) != checksum:
                raise ValueError("copy failed")
            target = root / f"{checksum}.{day}.tar.gz.age"
            if target.exists():
                check(target)
            else:
                publish(tmp, target)
            return target.name


def preview(source, recipient):
    if not re.fullmatch(r"age1([a-z0-9]{58}|pq1[a-z0-9]{1952})", recipient):
        raise ValueError("one native age public key required")
    data = regular(source)
    if not data.strip() or len(data) > 262144 or b"\0" in data:
        raise ValueError("expected 1 to 262144 bytes of UTF-8 text")
    content = data.decode("utf-8")
    review = json.dumps(dict(version=1, recipient=recipient, text=content), ensure_ascii=True)
    return data, review, hashlib.sha256(review.encode()).hexdigest()


def seal(source, recipient, approval, target):
    data, _, expected = preview(source, recipient)
    if approval != expected:
        raise ValueError("review the exact text and recipient first")
    with tempfile.TemporaryDirectory(dir=target.parent) as td:
        tmp = Path(td) / "excerpt.age"
        subprocess.run(["age", "-r", recipient, "-o", str(tmp)], input=data, check=True)
        publish(tmp, target)
        return digest(target)


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__)
    commands = p.add_subparsers(dest="action", required=True)
    for name in ("retain", "verify", "pin"):
        commands.add_parser(name).add_argument("home", type=Path)
    for name in ("preview", "seal"):
        c = commands.add_parser(name)
        c.add_argument("excerpt", type=Path)
        c.add_argument("recipient")
        if name == "seal":
            c.add_argument("--approve", required=True)
            c.add_argument("output", type=Path)
    a = p.parse_args()
    if a.action == "preview":
        _, review, approval = preview(a.excerpt, a.recipient)
        print(review, approval, sep="\n")
    elif a.action == "seal":
        print(seal(a.excerpt, a.recipient, a.approve, a.output))
    else:
        print(retain(a.home, a.action == "verify", a.action == "pin"))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error))
