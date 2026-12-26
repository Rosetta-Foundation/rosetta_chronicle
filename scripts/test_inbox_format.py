import unittest, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))

from inbox_format import parse

UUID = "123e4567-e89b-12d3-a456-426614174000"
STAMP = "2026-03-04T05:06:07+00:00"
HASH = "0123456789abcdef" * 4
PHONE = f"Phone-{UUID}.txt"


def blob(header: str, body: str = "synthetic note") -> bytes:
    return f"{header}\n{body}".encode("utf-8")


class InboxFormatTests(unittest.TestCase):
    def test_notebook_voice(self) -> None:
        got = parse(PHONE, blob(f"Notebook\t{STAMP}\t00-voice", "keep  me\n"))
        self.assertEqual(
            got,
            {
                "source": "Notebook",
                "eventTime": STAMP,
                "text": "keep  me\n",
                "extension": None,
                "audioHash": None,
                "transcriptMode": None,
            },
        )

    def test_skip_other_notebook_topic(self) -> None:
        self.assertIsNone(parse(PHONE, blob(f"Notebook\t{STAMP}\tjournal")))

    def test_audio_and_siri(self) -> None:
        audio = parse(PHONE, blob(f"Audio\t{STAMP}\t00-voice\twav\t{HASH}\tAutomatic"))
        self.assertEqual(audio["source"], "Audio")
        self.assertEqual(audio["extension"], "wav")
        self.assertEqual(audio["audioHash"], HASH)
        self.assertEqual(audio["transcriptMode"], "Automatic")
        siri = parse("Siri-89761234-12345678.txt", blob("Chronicle · 2026-03-04T05:06:07Z", "siri text"))
        self.assertEqual(siri["source"], "Siri")
        self.assertEqual(siri["eventTime"], "2026-03-04T05:06:07Z")
        self.assertIsNone(siri["extension"])

    def test_rejects_invalid(self) -> None:
        cases = [
            ("notes.txt", blob(f"Notebook\t{STAMP}\t00-voice")),
            (PHONE, b"Notebook\t" + STAMP.encode() + b"\t00-voice"),
            (PHONE, blob(f"Notebook\t{STAMP}\t00-voice", "   ")),
            (PHONE, blob("Notebook\t2026-03-04T05:06:07\t00-voice")),
            (PHONE, blob(f"Audio\t{STAMP}\t00-voice\togg\t{HASH}\tAutomatic")),
            (PHONE, blob(f"Audio\t{STAMP}\t00-voice\twav\t{HASH.upper()}\tAutomatic")),
            ("Siri-456-00000001.txt", blob("Chronicle · " + STAMP)),
            (PHONE, blob(f"Notebook\t{STAMP}\t00-voice") + b"\x00"),
        ]
        for name, raw in cases:
            with self.subTest(name=name):
                with self.assertRaises(ValueError):
                    parse(name, raw)


if __name__ == "__main__":
    unittest.main()
