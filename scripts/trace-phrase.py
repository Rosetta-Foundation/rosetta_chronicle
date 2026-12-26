#!/usr/bin/env python3
"""Read one private phrase from stdin. Never pass text in command arguments."""
import html
import json
from pathlib import Path
import subprocess
import sys


def request(command, body):
    proc = subprocess.run(command, input=json.dumps(body).encode(),
                          capture_output=True)
    result = json.loads(proc.stdout)
    if (proc.returncode not in (0, 2) or result["status"] not in ("partial", "ok")
            or (proc.returncode and result["status"] != "partial")):
        raise ValueError()
    return result


def render(phrase, walk, trace):
    esc = html.escape
    items = {h["id"]: h for h in walk["hits"]}
    yield """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<title>Follow a sentence</title>
<style>body{background:#102224;color:#faf2dd;font:18px/1.55 system-ui;max-width:42rem;margin:5vh auto;padding:1rem;overflow-wrap:anywhere}
h1,blockquote{font-family:Georgia}small,summary{color:#84dcc6}summary{cursor:pointer}
blockquote{margin:1em 0;color:#ffc18a;font-size:1.35em}article{border-top:1px solid #416261;padding:1rem 0}
pre{font:inherit;white-space:pre-wrap}mark{background:#ffc18a;color:#102224}</style>
<small>PRIVATE · LOCAL ONLY</small><h1>Follow a sentence</h1>"""
    yield '<blockquote>' + esc(phrase) + '</blockquote>'
    if trace['status'] == 'partial' or walk['status'] == 'partial':
        yield '<p><strong>Partial search.</strong> Some evidence may be missing.</p>'
    yield '<p>Exact matches in the returned records. Order alone cannot establish authorship or influence. Expand a turn to read its private text.</p>'
    if not trace['hits']:
        yield '<p>No exact matches returned.</p>'
    for hit in trace['hits']:
        source = items[hit['id']]
        label = f'{hit["role"]} · {source.get("eventTime") or "undated"}'
        line = hit.get("line")
        if line is not None:
            label += f' · line {line}'
        yield '<article><small>' + esc(label) + '</small>'
        for name in ('device', 'creator', 'inputMethod'):
            field = hit['fields'][name]
            yield '<div>' + esc(name + ' · ' + field['status']) + '</div>'
            for report in field['reports']:
                yield '<small>' + esc(report['value']) + '</small>'
        for link in hit['links']:
            yield '<p>' + esc(link['kind'] + ' · ' + link['note']) + '</p>'
        yield '<details><summary>Read this turn</summary><pre>'
        yield ('<mark>' + esc(phrase) + '</mark>').join(
            esc(piece) for piece in source['text'].split(phrase))
        yield '</pre><small>' + esc(hit['scopeId'] + ' · ' + hit['id']) + '</small></details></article>'
    yield '</html>'


def main():
    phrase = sys.stdin.read(1026).rstrip('\n')
    if not phrase.strip() or len(phrase) > 1024:
        raise ValueError()
    walk = request(['chronicle-personal', 'walk'], [phrase])
    cli = Path(__file__).resolve().parents[1] / 'dist/bin/cli.js'
    trace = request(['node', str(cli), 'origin', '--request', '-'],
                    dict(walk, phrase=phrase))
    if sys.argv[1:] == ['--html']:
        print(''.join(render(phrase, walk, trace)))
    elif not sys.argv[1:]:
        print(json.dumps(trace))
    else:
        raise ValueError()
    return 2 if trace['status'] == 'partial' else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, TypeError, KeyError):
        sys.exit('Trace unavailable. Check the local build, input and private walk installation.')
