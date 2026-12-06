/**
 * Ask whether the msgboard code we depend on has moved under us.
 *
 *   npm run drift --workspace=@msgboard/node-check
 *
 * Checks every pin in UPSTREAM_PINS. Exit codes are distinct on purpose:
 * 0 ok, 1 drift, 2 cannot check, 3 pin invalid, 4 a watched path vanished.
 * The job exits with the first failure. A primary pin that could not look
 * never exits 0; a pin marked onUnreadable 'notice' reports and passes.
 */
import { checkDrift } from './drift.js'
import { fetchUpstream } from './drift-fetch.js'
import { UPSTREAM_PINS } from './upstream-pin.js'

let exit = 0
for (const pin of UPSTREAM_PINS) {
  const result = await checkDrift(pin, fetchUpstream)
  if (result.exit === 0) console.log(result.report)
  else console.error(result.report)
  if (exit === 0) exit = result.exit
}
process.exit(exit)
