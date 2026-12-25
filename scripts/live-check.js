// Contacts the real servers once. Exits with 1 when no trusted time was obtained.
import { getTime } from '../lib/time-service.js';

const result = await getTime();
const deviceOffset = result.ok ? (result.unixMs - Date.now()).toFixed(1) : null;
for (const source of result.sources) {
  const detail = source.reason ?? `delay ${source.delayMs.toFixed(1)} ms, error at most ${source.uncertaintyMs.toFixed(1)} ms, stratum ${source.stratum}`;
  console.log(`${source.status.padEnd(9)} ${source.host.padEnd(20)} ${detail}`);
}
if (result.ok) {
  console.log(`\nTrusted time  ${new Date(result.unixMs).toISOString()} (error at most ${result.uncertaintyMs.toFixed(1)} ms)`);
  console.log(`This computer ${deviceOffset > 0 ? 'is behind' : 'is ahead'} by ${Math.abs(deviceOffset)} ms`);
} else {
  console.error(`\n${result.error}`);
  process.exitCode = 1;
}
