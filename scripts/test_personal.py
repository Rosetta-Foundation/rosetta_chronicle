"""Synthetic integration tests. Run after bun run build."""
import json
import shutil
import tarfile
import io
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import uuid

DRIVER = Path(__file__).with_name('personal.py').resolve()


class Personal(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.home = self.root / 'operator'
        self.home.mkdir(mode=0o700)
        self.sessions = self.root / '.codex/sessions/2026/01/01'
        self.sessions.mkdir(parents=True)
        self.workspaces = [self.root / name for name in ('a', 'b', 'outside')]
        for path in self.workspaces:
            path.mkdir()
        self.policy = self.home / 'policy.json'
        self.allow(2)

    def allow(self, n):
        self.policy.write_text(json.dumps(dict(version=1, workspaces=list(map(str, self.workspaces[:n])))))
        self.policy.chmod(0o600)

    def source(self, w, text, **extra):
        sid = str(uuid.uuid4())
        p = self.sessions / ('rollout-2026-01-01T00-00-00-' + sid + '.jsonl')
        meta = dict(id=sid, source='cli', cwd=str(self.workspaces[w]), **extra)
        event = dict(type='event_msg', timestamp='2026-01-01T00:00:0%dZ' % w,
                     payload=dict(type='user_message', message=text))
        p.write_text(json.dumps(dict(type='session_meta', payload=meta))+'\n'+json.dumps(event)+'\n')
        return p

    def invoke(self, op, data='', *flags, code=0):
        result = subprocess.run([sys.executable, '-I', str(DRIVER), str(self.home), op, *flags],
                                cwd=self.workspaces[2], env=dict(os.environ, HOME=str(self.root)),
                                capture_output=True, text=True, input=data)
        self.assertEqual(result.returncode, code, result.stdout)
        return json.loads(result.stdout)

    def mobile(self):
        folder = self.root / 'Inbox'
        folder.mkdir(mode=0o700)
        config = json.loads(self.policy.read_text())
        config["inbox"] = str(folder)
        self.policy.write_text(json.dumps(config))
        return folder

    def test_mobile(self):
        self.source(0, 'bridge on laptop')
        folder = self.mobile()
        note = folder / ('Phone-' + str(uuid.uuid4()).upper() + '.txt')
        header = "Notebook\t2025-07-04T17:10:10-05:00\t"
        note.write_text(header + "00-voice\nbridge on phone")
        other = folder / ('Phone-' + str(uuid.uuid4()) + '.txt')
        other.write_text(header + "01-topic\nbridge secret")
        siri = folder / 'Siri-55555555-66666666.txt'
        siri.write_text("Chronicle · 2025-01-01T01:02:03Z\nbridge by voice")
        originals = {p:p.read_bytes() for p in folder.iterdir()}
        self.assertEqual(self.invoke('plan')['inbox']['eligible'], 2)
        self.assertEqual(self.invoke('capture')['inbox']['stored'], 2)
        a, b = self.invoke('inbox')['hits']
        self.assertEqual(a['source'], 'Siri')
        self.assertIsNone(b['device'])
        self.assertEqual(b['eventTime'], '2025-07-04T17:10:10-05:00')
        self.assertEqual(self.invoke('capture')['inbox']['unchanged'], 2)
        self.assertEqual(self.invoke('inbox')['hits'], [a,b])
        self.assertEqual({p:p.read_bytes() for p in folder.iterdir()}, originals)
        self.assertEqual(len(self.invoke('search','bridge')['hits']), 3)
        self.assertEqual(self.invoke('walk','["bridge","phone"]')['hits'][1]['id'], b['id'])
        note.write_text(header + "00-voice\nchanged")
        self.assertEqual(self.invoke('capture',code=2)['inbox']['conflicts'],1)
        siri.unlink()
        self.assertEqual(self.invoke('inbox')['hits'], [a,b])
        self.allow(2)
        self.assertEqual(len(self.invoke('search','bridge')['hits']),1)
        self.invoke('inbox',code=2)

    def test_audio_and_links(self):
        self.source(0, 'sample')
        folder = self.mobile()
        bad = folder / 'Siri-12345678-12345678.txt'
        bad.symlink_to(self.policy)
        note = folder / ('Phone-' + str(uuid.uuid4()) + '.txt')
        media = note.with_suffix('.wav')
        checksum = hashlib.sha256(b'fixture').hexdigest()
        note.write_text('Audio\t2025-05-01T12:00:00Z\t00-voice\twav\t' + checksum + '\tReviewed\ntranscript')
        self.assertEqual(self.invoke('capture',code=2)['inbox']['pending'],2)
        self.assertEqual(self.invoke('inbox')['hits'],[])
        bad.unlink()
        media.write_bytes(b'wrong')
        self.assertEqual(self.invoke('capture',code=2)['inbox']['pending'],1)
        media.write_bytes(b'fixture')
        self.assertEqual(self.invoke('capture')['inbox']['stored'],1)
        self.assertEqual(self.invoke('inbox')['hits'][0]['audioHash'],checksum)
        next(self.home.glob('mobile-v1-*/*/*.wav')).write_bytes(b'tampered')
        self.invoke('inbox',code=2)

    @unittest.skipUnless(shutil.which("age") and shutil.which("age-keygen"), "needs age")
    def test_snapshot(self):
        self.source(0, 'backup test')
        folder = self.mobile()
        note = folder / 'Siri-45671234-12345678.txt'
        note.write_text('Chronicle · 2026-01-01T00:00:00Z\nsample note')
        self.invoke('capture')
        key = self.root / 'fixture.key'
        subprocess.run(['age-keygen', '-o', key], check=True, capture_output=True)
        recipient = subprocess.check_output(['age-keygen', '-y', key])
        for name, raw in [('recipient.txt', recipient),
                          ('recipient.sha256', hashlib.sha256(recipient).hexdigest().encode())]:
            p = self.home / name
            p.write_bytes(raw)
            p.chmod(0o600)
        self.assertEqual(self.invoke('snapshot')['restoredScopes'], 1)
        archive = self.home / 'latest.tar.gz.age'
        data = subprocess.check_output(['age', '-d', '-i', key, archive])
        with tarfile.open(fileobj=io.BytesIO(data)) as bundle:
            self.assertIn('bundle/manifest.json', bundle.getnames())
            item, = [n for n in bundle.getnames() if n.endswith('/' + note.name)]
            self.assertEqual(bundle.extractfile(item).read(), note.read_bytes())
        before = archive.read_bytes()
        (self.home / 'recipient.sha256').write_text('changed')
        self.invoke('snapshot',code=2)
        self.assertEqual(before, archive.read_bytes())

    def test_walk(self):
        self.source(0, 'blue star')
        self.source(1, 'I used a suggestion about a blue star')
        self.source(2, 'blue secret')
        self.source(0, 'blue fork', forked_from='other')
        self.assertEqual(len(self.invoke('plan')['eligible']), 2)
        self.assertEqual(len(self.invoke('capture')['reports']), 2)
        a, b = self.invoke('walk', '["star","blue"]')['hits']
        self.assertEqual(self.invoke('trace','star','--target',b['id'])['priorMatches'][0]['id'],a['id'])
        spec = dict(field='draftedBy', value='suggestion', subject=dict(id=a['id'],query='blue'),
                    evidence=dict(id=b['id'],query='suggestion'))
        self.invoke('report',json.dumps(spec))
        hit = self.invoke('search','star')['hits']
        self.assertIsNone(next(h for h in hit if h['id']==a['id'])['draftedBy'])
        self.assertEqual(next(h for h in hit if h['id']==a['id'])['operatorReports'][0]['basis'],'operator-report')
        self.assertEqual(self.invoke('preview','star','--target',a['id']),dict(status='ok',preview=dict(text='star')))
        self.allow(1)
        self.assertNotIn('operatorReports',self.invoke('search','star')['hits'][0])
        self.invoke('report',json.dumps(spec),code=2)
        self.policy.chmod(0o644)
        self.invoke('capture',code=2)


if __name__ == '__main__':
    unittest.main()
