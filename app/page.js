import Clock from './clock.js';

export default function Page() {
  return (
    <main>
      <header>
        <h1>Atomic Time Secure</h1>
        <p>Time from three independent servers, each reply checked with Network Time Security.</p>
      </header>
      <Clock />
    </main>
  );
}
