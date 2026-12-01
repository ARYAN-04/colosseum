// Runs the Vite dev server and the Go signalling router together.
//
//   pnpm dev
//
// Vite proxies /ws to the router, so the laptop and both phones share one
// origin and the QR link needs no port juggling.
const root = `${import.meta.dir}/..`;

const run = (argv: string[]) =>
  Bun.spawn(argv, {
    cwd: root,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });

let goProcess: ReturnType<typeof run>;
try {
  goProcess = run(['go', '-C', 'server', 'run', '.']);
} catch (error) {
  console.error('could not start the Go router:', error);
  process.exit(1);
}

const webProcess = run(['pnpm', '--filter', '@colosseum/play', 'dev']);

let stopping = false;
function stop(code: number): never {
  if (!stopping) {
    stopping = true;
    goProcess.kill();
    webProcess.kill();
  }
  process.exit(code);
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

const exited = await Promise.race([goProcess.exited, webProcess.exited]);
stop(exited);
