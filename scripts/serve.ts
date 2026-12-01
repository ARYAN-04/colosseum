// Builds the web app, then serves the static bundle and the signalling router
// from a single Go process:
//
//   pnpm preview
//
// Open the printed address on the laptop; phones scan the QR code on the host
// page. Everything is same-origin, so no proxy is involved.
const root = `${import.meta.dir}/..`;

const build = Bun.spawnSync(
  ['pnpm', '--filter', '@colosseum/play', 'build'],
  {
    cwd: root,
    stdout: 'inherit',
    stderr: 'inherit',
  },
);

if (build.exitCode !== 0) {
  process.exit(build.exitCode ?? 1);
}

const goProcess = Bun.spawn(
  [
    'go',
    '-C',
    'server',
    'run',
    '.',
    '-dist',
    '../apps/play/dist',
    ...process.argv.slice(2),
  ],
  {
    cwd: root,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  },
);

process.on('SIGINT', () => {
  goProcess.kill();
  process.exit(0);
});
process.on('SIGTERM', () => {
  goProcess.kill();
  process.exit(0);
});

process.exit(await goProcess.exited);
