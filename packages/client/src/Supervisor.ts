import { spawn, type ChildProcess } from "node:child_process";

// Keeps `serve` running: a crashed server is started again on the same socket and directory,
// so the local tier survives. SIGTERM stops the server (which flushes) and then the supervisor.
export const supervise = (serveArgs: ReadonlyArray<string>, options: { readonly maxRestarts: number } = { maxRestarts: 20 }) =>
  new Promise<number>((resolve) => {
    let child: ChildProcess | undefined;
    let stopping = false;
    let restarts = 0;
    const start = () => {
      child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, "serve", ...serveArgs], { stdio: "inherit" });
      child.on("exit", (code, signal) => {
        if (stopping) return resolve(code ?? 0);
        restarts++;
        console.error(`warmbuild: server exited (${signal ?? code}); restart ${restarts}/${options.maxRestarts}`);
        if (restarts > options.maxRestarts) return resolve(1);
        setTimeout(start, Math.min(250 * 2 ** Math.min(restarts, 4), 4000));
      });
    };
    for (const sig of ["SIGTERM", "SIGINT"] as const) {
      process.on(sig, () => {
        stopping = true;
        if (child && child.exitCode === null) child.kill("SIGTERM");
        else resolve(0);
      });
    }
    start();
  });
