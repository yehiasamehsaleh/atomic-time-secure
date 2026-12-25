'use client';

import { useCallback, useEffect, useState } from 'react';
import { describeDeviceClock, formatDuration, formatInstant, placeOnPageClock } from '../lib/format.js';

const REFRESH_MS = 60_000;
// Some systems pause the page's steady clock during sleep, so a jump means the shown time is old.
const MAX_CLOCK_JUMP_MS = 1_000;
const STATUS_TEXT = { agrees: 'Agrees', disagrees: 'Not counted', failed: 'No valid reply' };

async function fetchTime() {
  const sent = performance.now();
  const response = await fetch('/api/time', { cache: 'no-store' });
  const received = performance.now();
  const deviceMs = Date.now();
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) {
    throw new Error(`The time service answered with status ${response.status}.`);
  }
  const body = await response.json();
  if (!body.ok) return body;
  return { ...body, ...placeOnPageClock(body, sent, received), received, deviceMs };
}

function Source({ source }) {
  return (
    <li data-status={source.status}>
      <div className="source-name">
        <strong>{source.operator}</strong>
        <span>{source.place}</span>
      </div>
      <p className="source-status">{STATUS_TEXT[source.status]}</p>
      {source.reason ? (
        <p className="source-reason">{source.reason}</p>
      ) : (
        <dl>
          <div>
            <dt>Network delay</dt>
            <dd>{formatDuration(source.delayMs)}</dd>
          </div>
          <div>
            <dt>Margin of error</dt>
            <dd>± {formatDuration(source.uncertaintyMs)}</dd>
          </div>
          <div>
            <dt>Stratum</dt>
            <dd>{source.stratum}</dd>
          </div>
        </dl>
      )}
      <code>{source.host}</code>
    </li>
  );
}

export default function Clock() {
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState('');
  const [loading, setLoading] = useState(true);
  const [zone, setZone] = useState('local');
  const [now, setNow] = useState(0);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchTime();
      setResult(next);
      setFailure(next.ok ? '' : next.error);
    } catch (error) {
      setResult(null);
      setFailure(error.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const synced = result?.ok === true;
  useEffect(() => {
    if (!synced) return undefined;
    let frame = requestAnimationFrame(function tick() {
      const moment = performance.now();
      const jump = Date.now() - result.deviceMs - (moment - result.received);
      if (Math.abs(jump) > MAX_CLOCK_JUMP_MS) {
        setResult(null);
        refresh();
        return;
      }
      setNow(moment);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [synced, result, refresh]);

  const shown = synced && now > 0 ? formatInstant(result.unixAtPageZero + now, zone) : null;
  const agreeing = result?.sources?.filter((source) => source.status === 'agrees').length ?? 0;

  return (
    <>
      <section className="face" aria-label="Current time">
        <p className="time" role="timer">
          {shown ? shown.time : '--:--:--'}
          <span className="tenth">.{shown ? shown.tenth : '-'}</span>
        </p>
        <p className="date">{shown ? shown.date : loading ? 'Contacting the time servers' : 'No trusted time to show'}</p>
        <div className="controls">
          <fieldset>
            <legend>Time zone</legend>
            {['local', 'utc'].map((value) => (
              <label key={value}>
                <input type="radio" name="zone" value={value} checked={zone === value} onChange={() => setZone(value)} />
                <span>{value === 'utc' ? 'UTC' : 'Local'}</span>
              </label>
            ))}
          </fieldset>
          <button type="button" onClick={refresh} disabled={loading}>
            {loading ? 'Checking' : 'Check again'}
          </button>
        </div>
      </section>

      <div aria-live="polite">
        {failure && (
          <p className="failure">
            {failure} This page never falls back to unsecured time.
          </p>
        )}
        {synced && (
          <dl className="summary">
            <div>
              <dt>This device</dt>
              <dd>{describeDeviceClock(result.unixAtPageZero + result.received - result.deviceMs, result.uncertaintyMs)}</dd>
            </div>
            <div>
              <dt>Margin of error</dt>
              <dd>± {formatDuration(result.uncertaintyMs)}</dd>
            </div>
            <div>
              <dt>Servers in agreement</dt>
              <dd>
                {agreeing} of {result.sources.length}
              </dd>
            </div>
          </dl>
        )}
      </div>

      {result?.sources && (
        <section aria-labelledby="sources-title">
          <h2 id="sources-title">Where this time came from</h2>
          <ul className="sources">
            {result.sources.map((source) => (
              <Source key={source.host} source={source} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
