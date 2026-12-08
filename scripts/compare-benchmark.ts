import { exec, execSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import autocannon, { AutocannonRequest, AutocannonResult } from 'autocannon';
import mongoose from 'mongoose';
import { Product } from '../src/models/Product';

const PROJECT_ROOT = path.resolve(__dirname, '..');
const COMPARISON_PATH = path.join(PROJECT_ROOT, 'PERFORMANCE_COMPARISON.md');
const BASELINE_WORKTREE = '/tmp/catalog-baseline-wt';
const BASELINE_IMAGE = 'product-catalog-api-baseline';
const BASELINE_CONTAINER = 'catalog-api-baseline';
const DOCKER_NETWORK = 'product-catalog-api_catalog-net';
const BENCH_MONGO_HOST_URI = 'mongodb://localhost:27017/product_catalog_bench';
const BENCH_MONGO_DOCKER_URI = 'mongodb://mongo:27017/product_catalog_bench';

const CATEGORIES = [
  'electronics',
  'accessories',
  'audio',
  'office',
  'home',
  'storage',
  'networking',
  'monitors',
  'keyboards',
  'mice',
  'cables',
  'lighting',
  'furniture',
  'webcams',
  'microphones',
  'docking',
  'chargers',
  'bags',
  'stands',
  'software',
];

const CONNECTIONS = 50;
const DURATION_SECONDS = 15;
const TRIALS_PER_STRATEGY = 3;
const TOTAL_PRODUCTS = 2500;
const SCHEDULE_SIZE = 30000;

interface MetricsData {
  cacheHits: number;
  cacheMisses: number;
  cacheErrors: number;
  cacheHitRate: number;
  mongoReads: number;
  mongoWrites: number;
  redisConnected: boolean;
  mongoConnected: boolean;
}

interface WorkloadEntry {
  method: 'GET' | 'PUT';
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

interface TrialMetrics {
  strategy: string;
  trial: number;
  timestamp: string;
  totalRequests: number;
  requestsPerSec: number;
  successful2xx: number;
  non2xx: number;
  errors: number;
  timeouts: number;
  p50: number;
  p90: number;
  p95: number;
  p97_5: number;
  p99: number;
  max: number;
  cacheHits: number;
  cacheMisses: number;
  cacheHitRate: number;
  mongoReads: number;
  mongoWrites: number;
  redisUsedMemoryHuman: string;
  redisUsedMemoryBytes: string;
  redisEvictions: string;
  apiCpu: string;
  apiMem: string;
  redisCpu: string;
  redisMem: string;
  mongoCpu: string;
  mongoMem: string;
}

interface StalenessResult {
  putAt0s: string;
  putAt6s: string;
  deleteAt0s: string;
  deleteAt6s: string;
}

interface StrategySummary {
  name: string;
  trials: TrialMetrics[];
  medianThroughput: number;
  medianP50: number;
  medianP95: number;
  medianP99: number;
  medianHitRate: number;
  medianMongoReads: number;
  medianMongoWrites: number;
  medianRedisMemoryHuman: string;
  medianEvictions: string;
  totalErrors: number;
  staleness: StalenessResult;
}

function runCommand(
  command: string,
  args: string[],
  envOverrides?: Record<string, string>,
  cwd = PROJECT_ROOT
): void {
  console.log(`> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, ...envOverrides },
  });
  if (result.error) {
    throw new Error(`Failed to execute "${command}": ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Command "${command} ${args.join(' ')}" exited with ${result.status ?? 1}`);
  }
}

function runShell(cmd: string): string {
  try {
    return execSync(cmd, { cwd: PROJECT_ROOT, encoding: 'utf8' }).trim();
  } catch (err) {
    return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function runShellAsync(cmd: string): Promise<string> {
  return new Promise((resolve) => {
    exec(cmd, { cwd: PROJECT_ROOT, encoding: 'utf8' }, (err, stdout) => {
      resolve(err ? `ERROR: ${err.message}` : stdout.trim());
    });
  });
}

async function safeFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: {
      connection: 'close',
      ...(init?.headers ?? {}),
    },
  });
}

async function waitForApiHealthy(baseUrl: string, timeoutMs = 45000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await safeFetch(`${baseUrl}/health`);
      if (res.ok) {
        return;
      }
    } catch {
      // Wait for startup
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`API at ${baseUrl} did not become healthy within ${timeoutMs}ms`);
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
}

function computePercentile(sortedValues: number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const idx = Math.max(0, Math.min(sortedValues.length - 1, Math.ceil((percentile / 100) * sortedValues.length) - 1));
  return sortedValues[idx];
}

async function seedRealisticCatalog(): Promise<string[]> {
  await mongoose.connect(BENCH_MONGO_HOST_URI, { serverSelectionTimeoutMS: 5000 });
  try {
    await Product.deleteMany({});
    const docs = Array.from({ length: TOTAL_PRODUCTS }, (_, i) => {
      const category = CATEGORIES[i % CATEGORIES.length];
      return {
        name: `Catalog Item ${String(i + 1).padStart(4, '0')} (${category})`,
        description: `Realistic product catalog entry #${i + 1} in ${category} for benchmark testing.`,
        price: Number((15 + ((i * 7) % 485) + 0.99).toFixed(2)),
        category,
        stock: 10 + (i % 190),
        isActive: i % 10 !== 0,
      };
    });
    const inserted = await Product.insertMany(docs, { ordered: false });
    return inserted.map((d) => d._id.toString());
  } finally {
    await mongoose.disconnect();
  }
}

function buildZipfWorkload(productIds: string[]): {
  schedule: WorkloadEntry[];
  uniqueWarmupGets: string[];
  uniqueKeyCount: number;
} {
  // Build distinct list query paths: 20 categories * pages 1..5 * limits 10,20 * isActive = 400 + unfiltered 20 = 420 list paths
  const listPaths: string[] = [];
  for (const page of [1, 2, 3, 4, 5]) {
    for (const limit of [10, 20]) {
      listPaths.push(`/api/products?page=${page}&limit=${limit}`);
      listPaths.push(`/api/products?page=${page}&limit=${limit}&isActive=true`);
    }
  }
  for (const category of CATEGORIES) {
    for (const page of [1, 2, 3, 4, 5]) {
      for (const limit of [10, 20]) {
        listPaths.push(`/api/products?page=${page}&limit=${limit}&category=${category}`);
        listPaths.push(
          `/api/products?page=${page}&limit=${limit}&category=${category}&isActive=true`
        );
      }
    }
  }

  // Head/torso hot keys (first 280 keys: 180 hot/warm detail IDs + 100 hot/warm list paths)
  const headDetailIds = productIds.slice(0, 180);
  const headListPaths = listPaths.slice(0, 100);
  const headEntries: WorkloadEntry[] = [
    ...headDetailIds.map((id) => ({ method: 'GET' as const, path: `/api/products/${id}` })),
    ...headListPaths.map((p) => ({ method: 'GET' as const, path: p })),
  ];

  // Build Zipf CDF over headEntries (rank 1..280, exponent s = 1.05)
  const weights = headEntries.map((_, idx) => 1 / Math.pow(idx + 1, 1.05));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const cdf: number[] = [];
  let cumulative = 0;
  for (const w of weights) {
    cumulative += w / totalWeight;
    cdf.push(cumulative);
  }

  // Long tail keys: remaining 2,320 detail IDs + remaining 320 list paths = 2,640 keys
  const tailEntries: WorkloadEntry[] = [
    ...productIds.slice(180).map((id) => ({ method: 'GET' as const, path: `/api/products/${id}` })),
    ...listPaths.slice(100).map((p) => ({ method: 'GET' as const, path: p })),
  ];

  const rng = createRng(20261207);
  const schedule: WorkloadEntry[] = [];

  // Deterministic 30,000-slot workload:
  // - 83% Zipf head/torso reads (280 keys)
  // - 15% long-tail uniform reads across 2,640 keys (inter-arrival > 5s at 2,500-4,000 req/s)
  // - 2% background PUT updates across rotating products
  for (let i = 0; i < SCHEDULE_SIZE; i += 1) {
    const roll = rng();
    if (roll < 0.02) {
      const targetId = productIds[Math.floor(rng() * 500)];
      const newStock = 10 + (i % 150);
      schedule.push({
        method: 'PUT',
        path: `/api/products/${targetId}`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stock: newStock }),
      });
    } else if (roll < 0.17) {
      const idx = Math.floor(rng() * tailEntries.length);
      schedule.push(tailEntries[idx]);
    } else {
      const u = rng();
      let lo = 0;
      let hi = cdf.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cdf[mid] < u) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      schedule.push(headEntries[lo]);
    }
  }

  const uniqueGets = Array.from(
    new Set(schedule.filter((s) => s.method === 'GET').map((s) => s.path))
  );

  return {
    schedule,
    uniqueWarmupGets: uniqueGets,
    uniqueKeyCount: uniqueGets.length,
  };
}

async function warmupCache(baseUrl: string, paths: string[]): Promise<void> {
  const batchSize = 50;
  for (let i = 0; i < paths.length; i += batchSize) {
    const batch = paths.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (p) => {
        const res = await fetch(`${baseUrl}${p}`);
        if (!res.ok) {
          throw new Error(`Warmup failed for ${p}: HTTP ${res.status}`);
        }
      })
    );
  }
}

function runAutocannonSchedule(
  baseUrl: string,
  schedule: WorkloadEntry[],
  apiContainerName: string,
  onStatsCaptured: (statsText: string) => void
): Promise<{ result: AutocannonResult; responseTimesMs: number[] }> {
  return new Promise((resolve, reject) => {
    const responseTimesMs: number[] = [];
    let cursor = 0;

    const timer = setTimeout(() => {
      void runShellAsync(
        `docker stats --no-stream --format "table {{.Name}}\\t{{.CPUPerc}}\\t{{.MemUsage}}\\t{{.MemPerc}}" ${apiContainerName} catalog-redis catalog-mongo`
      ).then(onStatsCaptured);
    }, 10_000);

    const requestTemplate: AutocannonRequest = {
      method: 'GET',
      path: '/api/products?page=1&limit=10',
      setupRequest: (req) => {
        const entry = schedule[cursor % schedule.length];
        cursor += 1;
        return {
          ...req,
          method: entry.method,
          path: entry.path,
          headers: entry.headers ? { ...entry.headers } : {},
          body: entry.body ?? Buffer.alloc(0),
        };
      },
    };

    const instance = autocannon(
      {
        url: baseUrl,
        connections: CONNECTIONS,
        duration: DURATION_SECONDS,
        pipelining: 1,
        requests: [requestTemplate],
      },
      (err, result) => {
        clearTimeout(timer);
        if (err) {
          reject(err);
          return;
        }
        resolve({ result, responseTimesMs });
      }
    );

    instance.on('response', (_client, _statusCode, _resBytes, responseTime) => {
      responseTimesMs.push(responseTime);
    });
  });
}

function parseRedisField(text: string, key: string): string {
  const line = text
    .replace(/\r/g, '')
    .split('\n')
    .find((l) => l.startsWith(`${key}:`));
  return line ? line.slice(key.length + 1).trim() : 'N/A';
}

function parseContainerRow(
  tableText: string,
  name: string
): { cpu: string; mem: string } {
  const line = tableText
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith(name));
  if (!line) {
    return { cpu: 'N/A', mem: 'N/A' };
  }
  const parts = line.split(/\s{2,}/);
  return {
    cpu: parts[1] ?? 'N/A',
    mem: parts[2] ? `${parts[2]} (${parts[3] ?? ''})` : 'N/A',
  };
}

async function verifyStaleness(baseUrl: string): Promise<StalenessResult> {
  const createUpd = await safeFetch(`${baseUrl}/api/products`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Benchmark Staleness Update Probe',
      description: 'Probe item for verifying update freshness.',
      price: 100,
      category: 'office',
      stock: 10,
    }),
  }).then((r) => r.json() as Promise<{ data: { id: string } }>);
  const updId = createUpd.data.id;

  await safeFetch(`${baseUrl}/api/products/${updId}`);
  await safeFetch(`${baseUrl}/api/products/${updId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ price: 250 }),
  });

  const upd0 = (await safeFetch(`${baseUrl}/api/products/${updId}`).then((r) => r.json())) as {
    data: { price: number };
    meta?: { source?: string };
  };
  await new Promise((r) => setTimeout(r, 6000));
  const upd6 = (await safeFetch(`${baseUrl}/api/products/${updId}`).then((r) => r.json())) as {
    data: { price: number };
    meta?: { source?: string };
  };
  await safeFetch(`${baseUrl}/api/products/${updId}`, { method: 'DELETE' });

  const createDel = await safeFetch(`${baseUrl}/api/products`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Benchmark Staleness Delete Probe',
      description: 'Probe item for verifying deletion freshness.',
      price: 75,
      category: 'office',
      stock: 5,
    }),
  }).then((r) => r.json() as Promise<{ data: { id: string } }>);
  const delId = createDel.data.id;

  await safeFetch(`${baseUrl}/api/products/${delId}`);
  await safeFetch(`${baseUrl}/api/products/${delId}`, { method: 'DELETE' });

  const del0 = await safeFetch(`${baseUrl}/api/products/${delId}`);
  await new Promise((r) => setTimeout(r, 6000));
  const del6 = await safeFetch(`${baseUrl}/api/products/${delId}`);

  const fmtUpd = (r: { data: { price: number }; meta?: { source?: string } }) =>
    `${r.data.price === 250 ? 'FRESH' : 'STALE'} (price: ${r.data.price}, source: "${r.meta?.source}")`;
  const fmtDel = (status: number) =>
    status === 404 ? 'NOT FOUND (404)' : `STALE (${status})`;

  return {
    putAt0s: fmtUpd(upd0),
    putAt6s: fmtUpd(upd6),
    deleteAt0s: fmtDel(del0.status),
    deleteAt6s: fmtDel(del6.status),
  };
}

async function runStrategyTrials(
  strategyName: string,
  baseUrl: string,
  apiContainerName: string,
  schedule: WorkloadEntry[],
  uniqueWarmupGets: string[]
): Promise<StrategySummary> {
  const trials: TrialMetrics[] = [];

  for (let trial = 1; trial <= TRIALS_PER_STRATEGY; trial += 1) {
    console.log(`\n--- ${strategyName} | Trial ${trial}/${TRIALS_PER_STRATEGY} ---`);
    runShell('docker compose exec -T redis redis-cli FLUSHDB');
    await warmupCache(baseUrl, uniqueWarmupGets);
    await safeFetch(`${baseUrl}/api/metrics/reset`, { method: 'POST' });

    let statsText = '';
    const { result, responseTimesMs } = await runAutocannonSchedule(
      baseUrl,
      schedule,
      apiContainerName,
      (captured) => {
        statsText = captured;
      }
    );

    const postMetrics = (await safeFetch(`${baseUrl}/api/metrics`).then((r) => r.json())) as {
      data: MetricsData;
    };
    const redisMem = runShell('docker compose exec -T redis redis-cli INFO memory');
    const redisStats = runShell('docker compose exec -T redis redis-cli INFO stats');

    const sorted = [...responseTimesMs].sort((a, b) => a - b);
    const apiRow = parseContainerRow(statsText, apiContainerName);
    const redisRow = parseContainerRow(statsText, 'catalog-redis');
    const mongoRow = parseContainerRow(statsText, 'catalog-mongo');

    trials.push({
      strategy: strategyName,
      trial,
      timestamp: new Date().toISOString(),
      totalRequests: result.requests.total,
      requestsPerSec: Number(result.requests.average.toFixed(2)),
      successful2xx: result['2xx'],
      non2xx: result.non2xx,
      errors: result.errors,
      timeouts: result.timeouts,
      p50: Number(computePercentile(sorted, 50).toFixed(2)),
      p90: Number(computePercentile(sorted, 90).toFixed(2)),
      p95: Number(computePercentile(sorted, 95).toFixed(2)),
      p97_5: Number(computePercentile(sorted, 97.5).toFixed(2)),
      p99: Number(computePercentile(sorted, 99).toFixed(2)),
      max: Number((sorted.length > 0 ? sorted[sorted.length - 1] : 0).toFixed(2)),
      cacheHits: postMetrics.data.cacheHits,
      cacheMisses: postMetrics.data.cacheMisses,
      cacheHitRate: postMetrics.data.cacheHitRate,
      mongoReads: postMetrics.data.mongoReads,
      mongoWrites: postMetrics.data.mongoWrites,
      redisUsedMemoryHuman: parseRedisField(redisMem, 'used_memory_human'),
      redisUsedMemoryBytes: parseRedisField(redisMem, 'used_memory'),
      redisEvictions: parseRedisField(redisStats, 'evicted_keys'),
      apiCpu: apiRow.cpu,
      apiMem: apiRow.mem,
      redisCpu: redisRow.cpu,
      redisMem: redisRow.mem,
      mongoCpu: mongoRow.cpu,
      mongoMem: mongoRow.mem,
    });
  }

  const staleness = await verifyStaleness(baseUrl);
  const medianTrialByMem = [...trials].sort(
    (a, b) => Number(a.redisUsedMemoryBytes) - Number(b.redisUsedMemoryBytes)
  )[1];

  return {
    name: strategyName,
    trials,
    medianThroughput: median(trials.map((t) => t.requestsPerSec)),
    medianP50: median(trials.map((t) => t.p50)),
    medianP95: median(trials.map((t) => t.p95)),
    medianP99: median(trials.map((t) => t.p99)),
    medianHitRate: median(trials.map((t) => t.cacheHitRate)),
    medianMongoReads: median(trials.map((t) => t.mongoReads)),
    medianMongoWrites: median(trials.map((t) => t.mongoWrites)),
    medianRedisMemoryHuman: medianTrialByMem.redisUsedMemoryHuman,
    medianEvictions: String(median(trials.map((t) => Number(t.redisEvictions) || 0))),
    totalErrors: trials.reduce((acc, t) => acc + t.errors + t.timeouts + t.non2xx, 0),
    staleness,
  };
}

function startBaselineContainer(ttlSeconds: number): void {
  runCommand('docker', ['rm', '-f', BASELINE_CONTAINER], undefined, PROJECT_ROOT);
  runCommand('docker', [
    'run',
    '-d',
    '--name',
    BASELINE_CONTAINER,
    '--network',
    DOCKER_NETWORK,
    '-p',
    '3000:3000',
    '-e',
    'NODE_ENV=development',
    '-e',
    'PORT=3000',
    '-e',
    'LOG_LEVEL=info',
    '-e',
    `MONGO_URI=${BENCH_MONGO_DOCKER_URI}`,
    '-e',
    'REDIS_HOST=redis',
    '-e',
    'REDIS_PORT=6379',
    '-e',
    `REDIS_TTL_SECONDS=${ttlSeconds}`,
    '-e',
    'REDIS_CONNECT_TIMEOUT_MS=1000',
    '-e',
    'REDIS_COMMAND_TIMEOUT_MS=500',
    BASELINE_IMAGE,
  ]);
}

function buildComparisonMarkdown(
  uniqueKeyCount: number,
  s1: StrategySummary,
  s2: StrategySummary,
  s3: StrategySummary
): string {
  const allTrials = [...s1.trials, ...s2.trials, ...s3.trials];
  const trialRows = allTrials
    .map(
      (t) =>
        `| ${t.strategy} | ${t.trial} | \`${t.totalRequests.toLocaleString('en-US')}\` | \`${t.requestsPerSec.toFixed(2)}\` | \`${t.p50.toFixed(2)}\` | \`${t.p95.toFixed(2)}\` | \`${t.p99.toFixed(2)}\` | \`${t.cacheHitRate.toFixed(2)}%\` | \`${t.mongoReads}\` | \`${t.mongoWrites}\` | \`${t.redisUsedMemoryHuman}\` / \`${t.redisEvictions}\` | \`${t.apiCpu}\` / \`${t.mongoCpu}\` | \`${t.errors}/${t.timeouts}/${t.non2xx}\` |`
    )
    .join('\n');

  return `# PERFORMANCE_COMPARISON.md — Realistic 2,500-Product Multi-Trial Comparison

Generated automatically by \`scripts/compare-benchmark.ts\` using an isolated benchmark database (\`product_catalog_bench\`) so existing user data in \`product_catalog\` and [\`BASELINE_PERFORMANCE.md\`](BASELINE_PERFORMANCE.md) remain untouched.

---

## 1. Benchmark Configuration

| Parameter | Value |
| --- | --- |
| **Dataset Size** | \`${TOTAL_PRODUCTS.toLocaleString('en-US')}\` seeded products across \`${CATEGORIES.length}\` categories (\`90%\` active, \`10%\` inactive) |
| **Key Space Exercised** | \`${uniqueKeyCount.toLocaleString('en-US')}\` distinct GET keys (\`2,500\` product details + \`${uniqueKeyCount - TOTAL_PRODUCTS}\` pagination/category/active-status list keys) |
| **Access Distribution** | Deterministic 30,000-slot Zipf/long-tail schedule: \`83%\` Zipf head/torso (\`280\` keys, \`s = 1.05\`), \`15%\` uniform long tail (\`2,640\` keys), \`2%\` rotating \`PUT\` updates |
| **Concurrency & Duration** | \`${CONNECTIONS}\` concurrent connections, \`${DURATION_SECONDS}s\` per trial (\`pipelining: 1\`) |
| **Trials per Strategy** | \`${TRIALS_PER_STRATEGY}\` trials (Redis flushed + deterministic warmup + \`/api/metrics/reset\` before every trial) |
| **Redis Memory Limit** | \`64mb\` (\`maxmemory-policy allkeys-lru\`) |
| **Strategies Compared** | 1) \`5s\` TTL without invalidation (\`79659f2\`) · 2) \`300s\` TTL without invalidation (\`79659f2\`) · 3) \`300s\` TTL with targeted invalidation + single-flight |

---

## 2. Median Results Across All Three Strategies (3 Trials Each)

| Metric | 5s TTL – Before (No Invalidation) | 300s TTL – Before (No Invalidation) | 300s TTL – After (Targeted Invalidation + Single-Flight) |
| --- | ---: | ---: | ---: |
| **Median throughput** | \`${s1.medianThroughput.toFixed(2)} req/s\` | \`${s2.medianThroughput.toFixed(2)} req/s\` | \`${s3.medianThroughput.toFixed(2)} req/s\` |
| **Median p50 latency** | \`${s1.medianP50.toFixed(2)} ms\` | \`${s2.medianP50.toFixed(2)} ms\` | \`${s3.medianP50.toFixed(2)} ms\` |
| **Median p95 latency** | \`${s1.medianP95.toFixed(2)} ms\` | \`${s2.medianP95.toFixed(2)} ms\` | \`${s3.medianP95.toFixed(2)} ms\` |
| **Median p99 latency** | \`${s1.medianP99.toFixed(2)} ms\` | \`${s2.medianP99.toFixed(2)} ms\` | \`${s3.medianP99.toFixed(2)} ms\` |
| **Median cache hit rate** | \`${s1.medianHitRate.toFixed(2)}%\` | \`${s2.medianHitRate.toFixed(2)}%\` | \`${s3.medianHitRate.toFixed(2)}%\` |
| **Median MongoDB reads** | \`${s1.medianMongoReads}\` | \`${s2.medianMongoReads}\` | \`${s3.medianMongoReads}\` |
| **Median MongoDB writes** | \`${s1.medianMongoWrites}\` | \`${s2.medianMongoWrites}\` | \`${s3.medianMongoWrites}\` |
| **Median Redis memory** | \`${s1.medianRedisMemoryHuman}\` | \`${s2.medianRedisMemoryHuman}\` | \`${s3.medianRedisMemoryHuman}\` |
| **Median Redis evictions** | \`${s1.medianEvictions}\` | \`${s2.medianEvictions}\` | \`${s3.medianEvictions}\` |
| **Total API errors / timeouts** | \`${s1.totalErrors}\` | \`${s2.totalErrors}\` | \`${s3.totalErrors}\` |

---

## 3. Individual Trial Results

| Strategy | Trial | Total Reqs | Throughput (\`req/s\`) | \`p50\` (ms) | \`p95\` (ms) | \`p99\` (ms) | Hit Rate | Mongo Reads | Mongo Writes | Redis Mem / Evictions | API / Mongo CPU (\`t=10s\`) | Errors / Timeouts / Non-2xx |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
${trialRows}

---

## 4. Data Freshness Verification (\`PUT\` and \`DELETE\` Probes)

| Freshness Probe | 5s TTL – Before | 300s TTL – Before | 300s TTL – After |
| --- | --- | --- | --- |
| **\`PUT\` (\`100 -> 250\`) at \`t=0s\`** | ${s1.staleness.putAt0s} | ${s2.staleness.putAt0s} | ${s3.staleness.putAt0s} |
| **\`PUT\` (\`100 -> 250\`) at \`t=6s\`** | ${s1.staleness.putAt6s} | ${s2.staleness.putAt6s} | ${s3.staleness.putAt6s} |
| **\`DELETE\` at \`t=0s\`** | ${s1.staleness.deleteAt0s} | ${s2.staleness.deleteAt0s} | ${s3.staleness.deleteAt0s} |
| **\`DELETE\` at \`t=6s\`** | ${s1.staleness.deleteAt6s} | ${s2.staleness.deleteAt6s} | ${s3.staleness.deleteAt6s} |
`;
}

async function main(): Promise<void> {
  console.log('=== Realistic 2,500-Product 3-Strategy Benchmark ===');
  const baseUrl = 'http://localhost:3000';
  let failedError: unknown = null;

  try {
    // 1. Start MongoDB & Redis cleanly and seed 2,500 products into product_catalog_bench
    runCommand('docker', ['compose', 'up', '-d', '--wait', 'mongo', 'redis']);
    runCommand('docker', ['compose', 'stop', 'api']);

    console.log('\nSeeding 2,500 realistic products into product_catalog_bench...');
    const productIds = await seedRealisticCatalog();
    console.log(`Seeded ${productIds.length} benchmark products.`);
    await new Promise((r) => setTimeout(r, 4000));

    const { schedule, uniqueWarmupGets, uniqueKeyCount } = buildZipfWorkload(productIds);
    console.log(`Built ${schedule.length}-slot Zipf workload across ${uniqueKeyCount} distinct GET keys.`);

    // 2. Prepare temporary git worktree at baseline commit 79659f2 and build baseline Docker image
    if (fs.existsSync(BASELINE_WORKTREE)) {
      runCommand('git', ['worktree', 'remove', '--force', BASELINE_WORKTREE]);
    }
    runCommand('git', ['worktree', 'add', '--detach', BASELINE_WORKTREE, '79659f2']);
    runCommand('docker', ['build', '-t', BASELINE_IMAGE, BASELINE_WORKTREE]);

    // Strategy 1: 5s TTL without targeted invalidation
    startBaselineContainer(5);
    await waitForApiHealthy(baseUrl);
    await new Promise((r) => setTimeout(r, 3000));
    const strategy1 = await runStrategyTrials(
      '5s TTL (Before)',
      baseUrl,
      BASELINE_CONTAINER,
      schedule,
      uniqueWarmupGets
    );

    // Strategy 2: 300s TTL without targeted invalidation
    startBaselineContainer(300);
    await waitForApiHealthy(baseUrl);
    await new Promise((r) => setTimeout(r, 3000));
    const strategy2 = await runStrategyTrials(
      '300s TTL (Before)',
      baseUrl,
      BASELINE_CONTAINER,
      schedule,
      uniqueWarmupGets
    );

    // Remove baseline container & worktree before starting fixed API
    runCommand('docker', ['rm', '-f', BASELINE_CONTAINER]);
    runCommand('git', ['worktree', 'remove', '--force', BASELINE_WORKTREE]);

    // Strategy 3: 300s TTL with targeted invalidation + single-flight
    runCommand('docker', ['compose', 'up', '-d', '--build', '--wait', 'api'], {
      DOCKER_MONGO_URI: BENCH_MONGO_DOCKER_URI,
      REDIS_TTL_SECONDS: '300',
    });
    await new Promise((r) => setTimeout(r, 4000));
    const strategy3 = await runStrategyTrials(
      '300s TTL (After)',
      baseUrl,
      'catalog-api',
      schedule,
      uniqueWarmupGets
    );

    console.log('\n=== Raw Multi-Trial Benchmark Results ===');
    console.log(JSON.stringify({ strategy1, strategy2, strategy3 }, null, 2));

    fs.writeFileSync(
      COMPARISON_PATH,
      buildComparisonMarkdown(uniqueKeyCount, strategy1, strategy2, strategy3),
      'utf8'
    );
    console.log(`\nSaved realistic comparison report to ${COMPARISON_PATH}`);
  } catch (err) {
    failedError = err;
    console.error('\n[ERROR] Benchmark failed:', err instanceof Error ? err.message : String(err));
  } finally {
    console.log('\n[Cleanup] Restoring default catalog-api (product_catalog, 300s TTL)...');
    try {
      spawnSync('docker', ['rm', '-f', BASELINE_CONTAINER], { cwd: PROJECT_ROOT, stdio: 'ignore' });
      if (fs.existsSync(BASELINE_WORKTREE)) {
        spawnSync('git', ['worktree', 'remove', '--force', BASELINE_WORKTREE], {
          cwd: PROJECT_ROOT,
          stdio: 'ignore',
        });
      }
      runCommand('docker', ['compose', 'up', '-d', '--wait', 'api'], {
        REDIS_TTL_SECONDS: '300',
      });
      runCommand('docker', ['compose', 'exec', '-T', 'redis', 'redis-cli', 'FLUSHDB']);
      await safeFetch(`${baseUrl}/api/metrics/reset`, { method: 'POST' });
    } catch (cleanupErr) {
      console.error(
        '[WARN] Cleanup error:',
        cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)
      );
    }
  }

  if (failedError) {
    process.exit(1);
  }
}

void main();
