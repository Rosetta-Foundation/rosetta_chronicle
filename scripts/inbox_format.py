from datetime import datetime
import re

MAX_BYTES = 4 * 1024 * 1024
PHONE_NAME = re.compile(
    r"^Phone-(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|"
    r"[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12})\.txt$"
)
SIRI_NAME = re.compile(r"^Siri-(\d{8})-\d{8}\.txt$")
STAMP = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$")
AUDIO_EXTS = frozenset(("m4a", "wav", "caf", "aif", "aiff", "mp3", "aac", "mp4"))
SHA256 = re.compile(r"^[0-9a-f]{64}$")
SIRI_PREFIX = "Chronicle · "


def _stamp(value: str) -> None:
    if not STAMP.fullmatch(value) or value.endswith("-00:00") or (value[-1] != "Z" and int(value[-2:]) >= 60):
        raise ValueError("invalid timestamp")
    iso = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        dt = datetime.fromisoformat(iso)
    except ValueError as exc:
        raise ValueError("invalid timestamp") from exc
    if dt.tzinfo is None:
        raise ValueError("invalid timestamp")


def _record(source, stamp, text, extension=None, audio_hash=None, mode=None):
    return {"source": source, "eventTime": stamp, "text": text, "extension": extension, "audioHash": audio_hash, "transcriptMode": mode}


def parse(name: str, raw: bytes) -> dict | None:
    if isinstance(name, str) is False or isinstance(raw, bytes) is False:
        raise ValueError("invalid input")
    if len(raw) > MAX_BYTES or raw.find(b"\x00") != -1:
        raise ValueError("invalid payload")
    siri = SIRI_NAME.fullmatch(name)
    if PHONE_NAME.fullmatch(name) is None and siri is None:
        raise ValueError("invalid name")
    # Both filename numbers are random. Only the header carries a clock.
    lf = raw.find(b"\n")
    if lf < 0:
        raise ValueError("missing newline")
    try:
        header = raw[:lf].decode("utf-8")
        text = raw[lf + 1 :].decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("invalid utf-8") from exc
    if header.endswith("\r"):
        header = header[:-1]
    if len(text.strip()) == 0:
        raise ValueError("blank body")
    if siri is not None:
        if header.startswith(SIRI_PREFIX) is False:
            raise ValueError("invalid header")
        stamp = header[len(SIRI_PREFIX) :]
        _stamp(stamp)
        return _record("Siri", stamp, text)
    parts = header.split("\t")
    if parts[0] == "Notebook" and len(parts) == 3:
        _stamp(parts[1])
        if parts[2] != "00-voice":
            return None
        return _record("Notebook", parts[1], text)
    if parts[0] == "Audio" and len(parts) == 6:
        stamp, topic, ext, digest, mode = parts[1], parts[2], parts[3], parts[4], parts[5]
        _stamp(stamp)
        if topic != "00-voice" or ext not in AUDIO_EXTS or SHA256.fullmatch(digest) is None or mode not in ("Automatic", "Reviewed"):
            raise ValueError("invalid audio")
        return _record("Audio", stamp, text, ext, digest, mode)
    raise ValueError("invalid header")
