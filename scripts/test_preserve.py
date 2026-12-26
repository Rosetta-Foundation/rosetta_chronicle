import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import preserve


class Preservation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "story"
        self.source.write_text("Two viewpoints 🖖\n")
        self.output = self.root / "latest.tar.gz.age"
        self.identity = self.root / "identity"
        self.key = self.keypair(self.identity)
        self.approval = preserve.preview(self.source, self.key)[2]

    def keypair(self, path):
        subprocess.run(["age-keygen", "-o", path], stderr=subprocess.DEVNULL, check=True)
        return subprocess.check_output(["age-keygen", "-y", path], text=True).strip()

    def decrypt(self, key):
        return subprocess.run(["age", "-d", "-i", key, self.output], capture_output=True)

    def test_release(self):
        preserve.seal(self.source, self.key, self.approval, self.output)
        self.assertEqual(self.decrypt(self.identity).stdout, self.source.read_bytes())
        with self.assertRaises(FileExistsError):
            preserve.seal(self.source, self.key, self.approval, self.output)
        wrong = self.root / "other"
        self.keypair(wrong)
        self.assertNotEqual(self.decrypt(wrong).returncode, 0)
        self.output.write_bytes(self.output.read_bytes()[:-1])
        self.assertNotEqual(self.decrypt(self.identity).returncode, 0)

    def test_review(self):
        link = self.root / "link"
        link.symlink_to(self.source)
        for path in (link, self.root):
            with self.assertRaises((OSError, ValueError)):
                preserve.preview(path, self.key)
        with self.assertRaises(ValueError):
            preserve.seal(self.source, self.keypair(self.root / "other"), self.approval, self.output)
        self.source.write_text("changed")
        with self.assertRaises(ValueError):
            preserve.seal(self.source, self.key, self.approval, self.output)
        self.assertFalse(self.output.exists())

    def test_retain(self):
        preserve.seal(self.source, self.key, self.approval, self.output)
        old = preserve.retain(self.root)
        self.assertEqual(old, preserve.retain(self.root))
        self.output.unlink()
        preserve.seal(self.source, self.key, self.approval, self.output)
        self.assertEqual(old, preserve.retain(self.root))
        self.assertNotEqual(old, preserve.retain(self.root, pin=True))
        os.utime(self.output, (1, 1))
        preserve.retain(self.root)
        self.assertEqual(preserve.retain(self.root, verify=True), 3)
        (self.root / "generations" / old).write_bytes(b"broken")
        with self.assertRaises(ValueError):
            preserve.retain(self.root, verify=True)


if __name__ == "__main__":
    unittest.main()
