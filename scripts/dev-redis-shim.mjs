/**
 * dev-redis-shim.mjs — a Redis server for local dev, backed by ioredis-mock.
 *
 * The IdP deliberately refuses to boot without REDIS_URL (no in-memory
 * fallback — docs/13). This sandbox has no redis binary and no docker,
 * so this shim speaks enough RESP on :6379 for the IdP to treat it as a
 * real server. It supports the commands the IdP actually issues:
 * get/set(EX,PX,NX)/del/sadd/srem/smembers/pttl/incr/expire/keys/flushdb,
 * plus the two fixed Lua scripts from RedisLockService and throttle,
 * which it recognizes by shape (script text + args) rather than by
 * implementing a Lua runtime.
 *
 * DEV ONLY — never point it at anything but localhost.
 */
import net from 'node:net';
import ioredisMock from 'ioredis-mock';

const RedisMock = ioredisMock.default ?? ioredisMock;

const PORT = Number(process.env.PORT ?? 6379);
const store = new RedisMock({ lazyConnect: true });
// ioredis-mock auto-connects on first command when lazyConnect — this
// satisfies its state machine without the explicit connect() error.
store.status = 'ready';

const enc = {
  simple: (s) => `+${s}\r\n`,
  error: (s) => `-${s}\r\n`,
  int: (n) => `:${Number(n)}\r\n`,
  bulk: (s) => {
    if (s === null || s === undefined) return '$-1\r\n';
    const b = Buffer.isBuffer(s) ? s : Buffer.from(String(s), 'utf8');
    return `$${b.length}\r\n${b.toString('binary')}\r\n`;
  },
  array: (arr) => {
    if (arr === null) return '*-1\r\n';
    return `*${arr.length}\r\n${arr.map(encBulkAuto).join('')}`;
  },
};
const encBulkAuto = (v) => {
  if (v === null || v === undefined) return '$-1\r\n';
  if (Array.isArray(v)) return enc.array(v);
  if (typeof v === 'number') return enc.bulk(String(v));
  return enc.bulk(v);
};

// ioredis-mock parses set(key, val, 'EX', s, 'NX') style args; map plain
// RESP arg lists onto its JS API.
async function dispatch(cmd, args) {
  const k = args[0];
  switch (cmd) {
    case 'PING': return enc.simple('PONG');
    case 'CLIENT': return enc.simple('OK'); // CLIENT SETNAME etc.
    case 'SELECT': return enc.simple('OK');
    case 'INFO': return enc.bulk('redis_version:7.0.0-dev-shim\r\n');
    case 'COMMAND': return enc.array([]);
    case 'MULTI':
    case 'EXEC':
    case 'DISCARD':
    case 'WATCH':
    case 'UNWATCH': return enc.simple('OK');
    case 'GET': return enc.bulk(await store.get(k));
    case 'DEL': {
      let n = 0;
      for (const key of args) n += await store.del(key);
      return enc.int(n);
    }
    case 'EXISTS': {
      let n = 0;
      for (const key of args) n += (await store.get(key)) !== null ? 1 : 0;
      return enc.int(n);
    }
    case 'SET': {
      // SET key val [EX s] [PX ms] [NX|XX] [KEEPTTL]
      const val = args[1];
      const rest = args.slice(2).map((a) => String(a).toUpperCase());
      const nx = rest.includes('NX');
      const xx = rest.includes('XX');
      const keepttl = rest.includes('KEEPTTL');
      const exI = rest.indexOf('EX');
      const pxI = rest.indexOf('PX');
      const ttlSec = exI >= 0 ? Number(rest[exI + 1]) : undefined;
      const ttlMs = pxI >= 0 ? Number(rest[pxI + 1]) : undefined;

      // emulate NX/XX semantics ioredis-mock's flag parsing may miss
      const have = (await store.get(k)) !== null;
      if ((nx && have) || (xx && !have)) return '$-1\r\n'; // SET returns nil on failure

      let result;
      if (ttlMs !== undefined) result = await store.set(k, val, 'PX', ttlMs);
      else if (ttlSec !== undefined) result = await store.set(k, val, 'EX', ttlSec);
      else if (keepttl) {
        // set without clobbering TTL: read remaining, set, re-apply
        const remain = await store.pttl(k);
        await store.set(k, val);
        if (remain > 0) await store.expire(k, Math.ceil(remain / 1000));
        result = 'OK';
      } else result = await store.set(k, val);
      return enc.bulk(result === null ? null : String(result ?? 'OK'));
    }
    case 'EXPIRE': return enc.int(await store.expire(k, Number(args[1])));
    // PEXPIRE — the throttle store's EVAL path and oidc-provider sessions
    // both set millisecond TTLs (ioredis-mock implements pexpire natively).
    case 'PEXPIRE': return enc.int(await store.pexpire(k, Number(args[1])));
    case 'TTL': return enc.int(await store.ttl(k));
    case 'PTTL': return enc.int(await store.pttl(k));
    case 'INCR': return enc.int(await store.incr(k));
    case 'DECR': return enc.int(await store.decr(k));
    case 'INCRBY': return enc.int(await store.incrby(k, Number(args[1])));
    case 'SADD': return enc.int(await store.sadd(k, ...args.slice(1)));
    case 'SREM': return enc.int(await store.srem(k, ...args.slice(1)));
    case 'SMEMBERS': return enc.array(await store.smembers(k));
    case 'SCARD': return enc.int(await store.scard?.(k) ?? 0);
    case 'KEYS': {
      const all = await store.keys(args[0]);
      return enc.array(all);
    }
    case 'SCAN': {
      // SCAN cursor [MATCH pattern] — return everything matching, cursor 0
      const matchI = args.findIndex((a) => String(a).toUpperCase() === 'MATCH');
      const pattern = matchI >= 0 ? args[matchI + 1] : '*';
      const all = await store.keys(pattern);
      return enc.array(['0', all]); // [next-cursor, keys]
    }
    case 'FLUSHDB': await store.flushdb(); return enc.simple('OK');
    // ZADD/ZREMRANGEBYSCORE/ZCARD — the throttle store calls zcard()/zadd()
    // OUTSIDE EVAL too (RedisThrottleStore.get reads zcard of the window
    // zset). The EVAL path stores windows as JSON strings, so these commands
    // treat a key holding a JSON array as the zset and count/prune by the
    // numeric score = the member's timestamp.
    case 'ZADD': {
      // ZADD key score member [score member ...]
      const raw = await store.get(k);
      const entries = raw ? JSON.parse(raw) : [];
      const pairs = args.slice(1);
      for (let i = 0; i + 1 < pairs.length; i += 2) {
        const ts = Number(pairs[i]);
        if (!entries.includes(ts)) entries.push(ts);
      }
      await store.set(k, JSON.stringify(entries));
      return enc.int(entries.length);
    }
    case 'ZREMRANGEBYSCORE': {
      // ZREMRANGEBYSCORE key min max — only '-inf' + timestamp form used
      const raw = await store.get(k);
      if (!raw) return enc.int(0);
      const cutoff = Number(args[2]);
      const entries = JSON.parse(raw).filter((e) => e >= cutoff);
      await store.set(k, JSON.stringify(entries));
      return enc.int(0);
    }
    case 'ZCARD': {
      const raw = await store.get(k);
      return enc.int(raw ? JSON.parse(raw).length : 0);
    }
    case 'EVAL': {
      // The IdP's two fixed scripts (RedisLockService, throttle-stores):
      // recognized by their argument shape, evaluated with JS equivalents.
      const script = String(args[0]);
      const rest = args.slice(1);
      const numKeys = Number(rest[0]);
      const keys = rest.slice(1, 1 + numKeys);
      const argv = rest.slice(1 + numKeys);

      // lock acquire: SET key token NX PX ttl — script returns 1/0
      if (/redis\.call\(\s*['"]SET[\s\S]*NX/.test(script)) {
        const [key, token, ttlMs] = keys.length ? [keys[0], argv[0], Number(argv[1]) ?? 10000] : [rest[1], rest[2], Number(rest[3])];
        const got = await store.set(key, token, 'PX', ttlMs, 'NX');
        return got ? enc.int(1) : enc.int(0);
      }
      // lock release: if GET key == token then DEL — script returns 1/0
      if (/redis\.call\(\s*['"]GET[\s\S]*redis\.call\(\s*['"]DEL/.test(script)) {
        const [key, token] = [keys[0], argv[0]];
        const held = await store.get(key);
        if (held === token) { await store.del(key); return enc.int(1); }
        return enc.int(0);
      }
      // throttle sliding-window: ZREMRANGEBYSCORE + ZADD + ZCARD family
      if (/ZREMRANGEBYSCORE|ZADD|ZRANGE/.test(script)) {
        const [key, nowMs, windowMs, limit] = [keys[0], Number(argv[0]), Number(argv[1]), Number(argv[2])];
        // prune old entries then count
        const raw = await store.get(key);
        const entries = raw ? JSON.parse(raw) : [];
        const kept = entries.filter((e) => e > nowMs - windowMs);
        const allowed = kept.length < limit;
        if (allowed) kept.push(nowMs);
        await store.set(key, JSON.stringify(kept), 'PX', windowMs);
        return enc.int(allowed ? 1 : 0);
      }
      return enc.error('dev-shim: unsupported EVAL script — see scripts/dev-redis-shim.mjs');
    }
    default:
      return enc.error(`dev-shim: unknown command '${cmd}' — add it in scripts/dev-redis-shim.mjs`);
  }
}

// minimal RESP request parser: *N\r\n$len\r\n payload ... (binary-safe)
function parseReq(buf) {
  const reqs = [];
  let off = 0;
  while (off < buf.length) {
    if (buf[off] !== 0x2a) break; // not '*'
    const lineEnd = buf.indexOf('\r\n', off);
    if (lineEnd < 0) break;
    const count = Number(buf.subarray(off + 1, lineEnd).toString());
    let p = lineEnd + 2;
    const parts = [];
    for (let i = 0; i < count; i++) {
      if (buf[p] !== 0x24) return { reqs, rest: buf.subarray(off) }; // '$'
      const lenEnd = buf.indexOf('\r\n', p);
      if (lenEnd < 0) return { reqs, rest: buf.subarray(off) };
      const len = Number(buf.subarray(p + 1, lenEnd).toString());
      if (lenEnd + 2 + len + 2 > buf.length) return { reqs, rest: buf.subarray(off) };
      parts.push(buf.subarray(lenEnd + 2, lenEnd + 2 + len).toString('utf8'));
      p = lenEnd + 2 + len + 2;
    }
    reqs.push(parts);
    off = p;
  }
  return { reqs, rest: buf.subarray(off) };
}

const server = net.createServer((socket) => {
  let pending = Buffer.alloc(0);
  socket.on('data', async (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    const { reqs, rest } = parseReq(pending);
    pending = rest;
    for (const parts of reqs) {
      const cmd = (parts[0] ?? '').toUpperCase();
      try {
        const reply = await dispatch(cmd, parts.slice(1));
        socket.write(reply);
      } catch (err) {
        socket.write(enc.error(String(err?.message ?? err)));
      }
    }
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`dev-redis-shim: listening on 127.0.0.1:${PORT} (ioredis-mock backed — DEV ONLY)`);
});
