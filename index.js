#!/usr/bin/env node
// Fake SSH decoy: listens on port 22 and returns a minimal, static SSH banner.
// Security posture:
//   - No client input is ever read, echoed, logged, or reflected back.
//   - No stack traces or error details reach stdout/stderr.
//   - Connections are closed after a short drain so a real ssh client
//     gets a clean EOF (not a RST), matching real sshd behavior.
//   - Per-connection timeout + soft concurrent-connection cap to blunt
//     naive connection-flood abuse.
//   - The banner is a compile-time constant, not read from any file.
//
// IP statistics:
//   - Every new connection increments a per-IP counter.
//   - Counts are persisted to ip-stats.json (atomic write, every 5s).
//   - Entries older than 24h are pruned on flush.
//   - Top-N are written to stderr for easy monitoring.

const net = require('net');
const fs = require('fs');
const path = require('path');

const PORT = 22;
const BANNER = 'SSH-2.0-OpenSSH_8.9\n';

const MAX_CONCURRENT = 50;
const SOCKET_TIMEOUT = 10000;
const DRAIN_AFTER_BANNER = 1500;

const STATS_FILE = path.join(__dirname, 'ip-stats.json');
const TOP_N = 10;
const FLUSH_INTERVAL_MS = 5000;
const STATS_MAX_AGE_MS = 24 * 60 * 60 * 1000; // prune entries older than 24h

let active = 0;
const stats = new Map(); // ip -> { count, lastSeen }

function loadStats() {
  try {
    const raw = fs.readFileSync(STATS_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (Array.isArray(data)) {
      for (const entry of data) {
        if (entry && typeof entry.ip === 'string' && typeof entry.count === 'number') {
          stats.set(entry.ip, { count: entry.count, lastSeen: entry.lastSeen || 0 });
        }
      }
    }
  } catch {
    // Corrupt or missing file — start fresh.
  }
}

function flushStats() {
  try {
    const now = Date.now();
    const entries = [];
    for (const [ip, s] of stats) {
      if (now - s.lastSeen > STATS_MAX_AGE_MS) {
        stats.delete(ip);
      } else {
        entries.push({ ip, count: s.count, lastSeen: s.lastSeen });
      }
    }
    entries.sort((a, b) => b.count - a.count);
    const tmp = STATS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(entries, null, 2));
    fs.renameSync(tmp, STATS_FILE);
  } catch (err) {
    process.stderr.write(`fake-ssh: stats flush failed: ${err.message}\n`);
  }
}

function bumpIp(ip) {
  const now = Date.now();
  const entry = stats.get(ip);
  if (entry) {
    entry.count += 1;
    entry.lastSeen = now;
  } else {
    stats.set(ip, { count: 1, lastSeen: now });
  }
}

function logTopIp() {
  const entries = [...stats.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, TOP_N);
  if (entries.length === 0) return;
  const line = entries
    .map(([ip, s]) => `${ip}:${s.count}`)
    .join(' ');
  process.stderr.write(`fake-ssh [top-ip] ${line}\n`);
}

loadStats();

const server = net.createServer((socket) => {
  if (active >= MAX_CONCURRENT) {
    socket.destroy();
    return;
  }
  active += 1;
  const release = () => { active = Math.max(0, active - 1); };

  socket.on('error', () => {});
  socket.on('close', release);
  socket.on('end', release);
  socket.setTimeout(SOCKET_TIMEOUT, () => socket.destroy());

  // Track this connection's source IP.
  const ip = socket.remoteAddress || 'unknown';
  bumpIp(ip);

  socket.write(BANNER);
  setTimeout(() => socket.end(), DRAIN_AFTER_BANNER).unref();
});

server.on('clientError', (err, socket) => {
  if (socket) socket.destroy();
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    process.stderr.write('fake-ssh: port 22 in use, exiting\n');
    flushStats();
    process.exit(1);
  }
  process.stderr.write('fake-ssh: server error, exiting\n');
  flushStats();
  process.exit(1);
});

server.on('close', () => {
  flushStats();
  process.stderr.write('fake-ssh: server closed\n');
});

// Periodic flush + top-IP log.
const flushTimer = setInterval(() => {
  flushStats();
  logTopIp();
}, FLUSH_INTERVAL_MS);
flushTimer.unref();

server.listen(PORT, () => {
  process.stderr.write(`fake-ssh: decoy listening on port ${PORT}\n`);
});
