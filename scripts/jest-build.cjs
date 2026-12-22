const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

// CLI suites share dist. A compiler in one worker can truncate a module
// while another worker is launching it. Finish the build before dispatch.
module.exports = () => {
  execFileSync('bun', ['run', 'build'], {
    cwd: join(__dirname, '..'),
    stdio: 'inherit',
  });
};
