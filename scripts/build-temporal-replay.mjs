// Emit one self-contained offline demo to stdout. Bundle the production reducer.
import { readFile } from 'node:fs/promises';
const result = await Bun.build({
  entrypoints: ['examples/temporal-replay.js'],
  target: 'browser',
  minify: true,
});
if (!result.success) throw new AggregateError(result.logs);
const code = await result.outputs[0].text();
const template = await readFile('examples/temporal-replay.html', 'utf8');
process.stdout.write(
  template.replace('/* replay */', () =>
    code.replace(/<\/script/gi, '<\\/script'),
  ),
);
