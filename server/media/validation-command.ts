import { spawnManaged as spawn, stopChild } from '../child-processes.ts';

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export function runMediaCommand(
  binary: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
  stallMs?: number,
  streamStdout?: boolean,
): Promise<{ stdout: string; stderr: string; exitCode: number | null; stdoutBytes: number }> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stdoutStoredBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let aborted = false;
    const terminateChild = () => { void stopChild(child); };

    const onTimeout = () => {
      timedOut = true;
      terminateChild();
    };
    const timer = setTimeout(onTimeout, timeoutMs);
    timer.unref?.();
    const stallTimer = stallMs ? setTimeout(onTimeout, stallMs) : undefined;

    const onAbort = () => {
      aborted = true;
      terminateChild();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      if (stallTimer) clearTimeout(stallTimer);
      signal?.removeEventListener('abort', onAbort);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stallTimer?.refresh();
      stdoutBytes += chunk.length;
      if (streamStdout || stdoutStoredBytes >= MAX_OUTPUT_BYTES) return;
      const slice = chunk.subarray(0, MAX_OUTPUT_BYTES - stdoutStoredBytes);
      stdoutChunks.push(slice);
      stdoutStoredBytes += slice.length;
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= MAX_OUTPUT_BYTES) return;
      const slice = chunk.subarray(0, MAX_OUTPUT_BYTES - stderrBytes);
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    child.once('error', (err) => {
      cleanup();
      reject(err);
    });

    child.once('close', (code) => {
      cleanup();
      if (aborted || signal?.aborted) {
        const abortErr = signal?.reason instanceof Error
          ? signal.reason
          : Object.assign(new Error('Media validation aborted'), { name: 'AbortError' });
        reject(abortErr);
        return;
      }
      if (timedOut) {
        reject(new Error(`Media validation command timed out after ${timeoutMs}ms`));
        return;
      }
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode: code,
        stdoutBytes,
      });
    });
  });
}
