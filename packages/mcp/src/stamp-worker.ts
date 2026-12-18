import { parentPort, workerData } from 'node:worker_threads'
import { loadDefaultStamper, type StampInput } from '@msgboard/sdk'

const stamp = await loadDefaultStamper()
if (!stamp) throw new Error('no fast proof of work engine')
parentPort!.postMessage(await stamp(workerData as StampInput))
