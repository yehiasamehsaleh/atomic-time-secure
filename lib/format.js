/** Splits an instant into the date and time text for UTC or the viewer's own zone. */
export function formatInstant(unixMs, zone) {
  const timeZone = zone === 'utc' ? 'UTC' : undefined;
  const date = new Date(unixMs);
  return {
    time: date.toLocaleTimeString('en-GB', { timeZone, hour12: false }),
    date: date.toLocaleDateString('en-GB', { timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
    tenth: Math.floor(date.getUTCMilliseconds() / 100),
  };
}

/**
 * Ties the server's answer to the page's own steady clock. The time spent on the
 * network is split evenly between both directions, and that half is added to the
 * margin of error.
 */
export function placeOnPageClock({ unixMs, tookMs, uncertaintyMs }, sent, received) {
  const oneWay = Math.max(0, received - sent - tookMs) / 2;
  return { unixAtPageZero: unixMs + oneWay - received, uncertaintyMs: uncertaintyMs + oneWay };
}

export function formatDuration(ms) {
  const size = Math.abs(ms);
  if (size < 1000) return `${size.toFixed(size < 10 ? 1 : 0)} ms`;
  if (size < 60_000) return `${(size / 1000).toFixed(2)} s`;
  if (size < 86_400_000) return `${(size / 60_000).toFixed(1)} min`;
  return `${(size / 86_400_000).toFixed(1)} days`;
}

/** `offsetMs` is true time minus device time, so a positive value means the device is behind. */
export function describeDeviceClock(offsetMs, uncertaintyMs) {
  if (Math.abs(offsetMs) <= uncertaintyMs) return 'matches, within the margin of error';
  return `${formatDuration(offsetMs)} ${offsetMs > 0 ? 'behind' : 'ahead'}`;
}
