import { Worker } from 'node:worker_threads'
import type { Stamp, Stamper } from '@msgboard/sdk'

/**
 * Does the proof of work on its own thread, so the server keeps answering and its sockets stay alive.
 * The engine cannot be interrupted, so cancelling ends the thread.
 */
export const stampInWorker =
  (signal: AbortSignal): Stamper =>
  async (input) => {
    signal.throwIfAborted()
    return new Promise<Stamp>((resolve, reject) => {
      const worker = new Worker(new URL('./stamp-worker.js', import.meta.url), { workerData: input })
      const stop = () => void worker.terminate()
      signal.addEventListener('abort', stop, { once: true })
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.once('exit', () => {
        signal.removeEventListener('abort', stop)
        reject(new Error('the proof of work was stopped'))
      })
    })
  }
