import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("trace", Path(__file__).with_name("trace-phrase.py"))
trace = importlib.util.module_from_spec(spec)
spec.loader.exec_module(trace)


class PrivateReading(unittest.TestCase):
    def test_escape_and_partial(self):
        hit = dict(id='a', text='x <img src=x>', role='user', scopeId='scope',
                   fields={k: dict(status='unknown', reports=[]) for k in
                           ['device', 'creator', 'inputMethod']}, links=[])
        walk = dict(status='partial', hits=[hit])
        html = ''.join(trace.render('x', walk, walk))
        self.assertIn('Partial search', html)
        self.assertIn('<mark>x</mark>', html)
        self.assertNotIn('<img', html)
        self.assertIn("default-src 'none'", html)


if __name__ == '__main__':
    unittest.main()
