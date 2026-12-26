"""Immutable, local mobile evidence. The caller holds the operator lock."""
from datetime import datetime, timezone
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import stat
import tarfile
import tempfile

from inbox_format import parse

TEXT_LIMIT = 4 * 1024 * 1024
MEDIA_LIMIT = 64 * 1024 * 1024
ENTRY = re.compile(r'(?:Phone-[a-fA-F0-9-]{36}|Siri-\d{8}-\d{8})\.txt')


def digest(raw):
    return sha256(raw).hexdigest()


def directory(path):
    st = path.lstat()
    if (path.resolve() != path or not stat.S_ISDIR(st.st_mode)
            or st.st_uid != os.getuid() or st.st_mode & 0o077):
        raise ValueError('unsafe directory')


def read(path, limit):
    """No links or device files. Reject changes observed during a read."""
    def identity(st):
        if (not stat.S_ISREG(st.st_mode) or st.st_nlink != 1
                or st.st_uid != os.getuid() or not 0 < st.st_size <= limit):
            raise ValueError('invalid entry')
        return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns
    before = identity(path.lstat())
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        if identity(os.fstat(fd)) != before:
            raise ValueError('changed')
        raw = stream.read(limit + 1)
        if (len(raw) != before[2] or identity(os.fstat(fd)) != before
                or identity(path.lstat()) != before):
            raise ValueError('changed')
        return raw


def write(path, raw):
    with path.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def load_note(folder, name):
    if not ENTRY.fullmatch(name):
        raise ValueError('filename')
    raw = read(folder / name, TEXT_LIMIT)
    note = parse(name, raw)
    if note is None:
        return None, {}
    files = {name: raw}
    if note['extension']:
        media = Path(name).with_suffix('.' + note['extension']).name
        audio = read(folder / media, MEDIA_LIMIT)
        if digest(audio) != note['audioHash']:
            raise ValueError('audio mismatch')
        files[media] = audio
    return note, files


class Inbox:
    def __init__(self, home, root):
        if not isinstance(root, str) or not root.startswith('/') or Path(root).name != 'Inbox':
            raise ValueError('expected absolute Inbox')
        self.root = Path(root)
        if str(self.root) != root or '..' in self.root.parts:
            raise ValueError('noncanonical path')
        self.scope = 'mobile-v1-' + digest(root.encode())
        self.archive = home / self.scope

    def verified(self, path):
        directory(path)
        metadata = read(path / 'receipt.json', 2048)
        receipt = json.loads(metadata)
        name = receipt['file']
        captured = receipt['capturedAt']
        if (path.name != digest(name.lower().encode()) or receipt['scope'] != self.scope
                or datetime.fromisoformat(captured).tzinfo is None):
            raise ValueError('receipt')
        note, files = load_note(path, name)
        if note is None or digest(files[name]) != receipt['hash']:
            raise ValueError('invalid evidence')
        files['receipt.json'] = metadata
        hit = dict(note, id=digest((self.scope + path.name + receipt['hash']).encode()),
                   scopeId=self.scope, contentHash=receipt['hash'], capturedAt=captured,
                   sourceFile=name, role='note', device=None, account=None, submittedBy=None,
                   draftedBy=None, inputMethod=None, readAt=None, eventTimeStatus='dated')
        return hit, files

    def entries(self):
        directory(self.archive)
        for path in sorted(self.archive.iterdir()):
            if re.fullmatch('[0-9a-f]{64}', path.name):
                yield path, *self.verified(path)

    def capture(self, plan=False):
        stats = dict(stored=0, unchanged=0, pending=0, conflicts=0, eligible=0)
        try:
            directory(self.root)
            if not plan:
                self.archive.mkdir(mode=0o700, exist_ok=True)
                directory(self.archive)
            paths = sorted(self.root.iterdir())
        except (OSError, ValueError):
            return dict(stats, unavailable=True)
        for path in paths:
            if not ENTRY.fullmatch(path.name):
                if path.name.endswith('.txt.icloud'):
                    stats['pending'] += 1
                continue
            try:
                directory(self.root)
                note, files = load_note(self.root, path.name)
                if note is None:
                    continue
                stats['eligible'] += 1
                if plan:
                    continue
                target = self.archive / digest(path.name.lower().encode())
                sha = digest(files[path.name])
                if target.exists() or target.is_symlink():
                    prev, _ = self.verified(target)
                    same = prev['contentHash'] == sha and prev['sourceFile'] == path.name
                    stats['unchanged' if same else 'conflicts'] += 1
                    continue
                receipt = dict(scope=self.scope, file=path.name, hash=sha,
                               capturedAt=datetime.now(timezone.utc).isoformat())
                with tempfile.TemporaryDirectory(dir=self.archive) as td:
                    stage = Path(td)
                    for name, raw in files.items():
                        write(stage / name, raw)
                    write(stage / 'receipt.json', json.dumps(receipt).encode())
                    sync_dir(stage)
                    stage.rename(target)
                    sync_dir(self.archive)
                stats['stored'] += 1
            except (OSError, ValueError, KeyError, TypeError):
                stats['pending'] += 1
        return stats

    def search(self, query):
        if not query.strip() or len(query) > 4096:
            raise ValueError('query')
        hits = []
        size = 0
        for _, hit, _files in self.entries():
            if query.casefold() in hit['text'].casefold():
                size += len(hit['text'])
                if len(hits) >= 100 or size > 8 * 1024 * 1024:
                    return hits, False
                hits.append(hit)
        return hits, True

    def backup(self, tar):
        count = 0
        for path, _, files in self.entries():
            for name, raw in files.items():
                entry = tarfile.TarInfo(f'{self.scope}/{path.name}/{name}')
                entry.size = len(raw)
                entry.mode = 0o600
                tar.addfile(entry, io.BytesIO(raw))
            count += 1
        return count
