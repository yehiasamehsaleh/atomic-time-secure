# Atomic Time Secure

A Next.js clock that gets the time from three independent servers and proves that each reply is genuine. It uses Network Time Security (NTS, RFC 8915), the secured form of the protocol computers use to set their clocks.

![The clock on a desktop screen](docs/clock.png)

## Why not plain NTP or a web API

Plain NTP replies are not signed, so anyone on the network path can change them. A web time API is protected in transit, but does not measure network delay well. NTS keeps NTP's precision and authenticates every reply.

## Run it

You need Node.js 22.12 or newer and a network that allows outgoing TCP port 4460 and UDP port 123.

```
npm install
npm run build
npm start
```

Open http://127.0.0.1:3000. The app listens only on your own computer by default.

To check your network without the page, run `npm run test:live`. One run printed:

```
agrees    time.cloudflare.com  delay 30.3 ms, error at most 33.0 ms, stratum 3
agrees    ptbtime1.ptb.de      delay 85.7 ms, error at most 42.9 ms, stratum 1
agrees    nts.netnod.se        delay 84.3 ms, error at most 42.2 ms, stratum 1

Trusted time  2026-12-25T17:55:13.163Z (error at most 33.0 ms)
This computer is ahead by 90.2 ms
```

Stratum 1 means the server is attached directly to a reference clock. Stratum 3 means it is two servers away from one.

## How it works

1. **Key exchange.** A TLS 1.3 connection to each server checks its certificate and produces two keys and some one-time cookies.
2. **Time request.** One NTP packet is sent over UDP, authenticated with those keys. Forged, altered or unsigned replies are ignored.
3. **Agreement.** Each reply gives a time range. The result is the range shared by the most servers, and at least two must share it. Otherwise no time is shown.
4. **Display.** The page counts forward from that result with a steady timer, so changing the computer's clock does not affect it. It asks again every minute, and after the computer wakes from sleep.

| Server | Operator |
| --- | --- |
| `time.cloudflare.com` | Cloudflare |
| `ptbtime1.ptb.de` | PTB, the German national metrology institute |
| `nts.netnod.se` | Netnod, Sweden |

Node.js has no AES-SIV cipher, which NTS requires. `lib/aes-siv.js` builds it from Node's own AES and is tested against the vectors published in RFC 5297 and RFC 4493. It has not been reviewed by an outside cryptographer.

## Limits

- It shows how far off your clock is. It does not change the system clock.
- If your computer's date is very wrong, certificate checks fail. The app says so and does not fall back to unsecured time.
- It needs a normal Node.js server. It cannot run on an Edge runtime, and it has not been tested on hosted platforms, some of which block outgoing UDP.
- An attacker on the network can delay or block replies. Delay increases the margin of error shown, and blocking results in no time being shown.

## Tests

```
npm test
```

The tests start a complete NTS server on your computer and make it misbehave: unsigned replies, wrong keys, lost packets, untrusted and expired certificates, and invalid key exchanges.

## Licence

MIT
