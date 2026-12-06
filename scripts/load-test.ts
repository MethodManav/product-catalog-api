import autocannon, { AutocannonRequest } from 'autocannon';

interface ProductListApiResponse {
  success: boolean;
  data: Array<{ id: string; name: string; price: number; category: string; stock: number }>;
}

interface MetricsApiResponse {
  success: boolean;
  data: {
    cacheHits: number;
    cacheMisses: number;
    cacheErrors: number;
    cacheHitRate: number;
    mongoReads: number;
    mongoWrites: number;
    redisConnected: boolean;
    mongoConnected: boolean;
    uptimeSeconds: number;
  };
}

interface LoadTestConfig {
  baseUrl: string;
  connections: number;
  durationSeconds: number;
  mix: 'read-heavy' | 'mixed';
}

function parseArgs(): LoadTestConfig {
  const args = process.argv.slice(2);
  let baseUrl = process.env.LOAD_TEST_URL || 'http://localhost:3000';
  let connections = Number.parseInt(process.env.LOAD_TEST_CONNECTIONS || '50', 10);
  let durationSeconds = Number.parseInt(process.env.LOAD_TEST_DURATION || '15', 10);
  let mix: 'read-heavy' | 'mixed' = 'read-heavy';

  for (const arg of args) {
    if (arg.startsWith('--url=')) {
      baseUrl = arg.slice('--url='.length);
    } else if (arg.startsWith('--connections=')) {
      connections = Number.parseInt(arg.slice('--connections='.length), 10);
    } else if (arg.startsWith('--duration=')) {
      durationSeconds = Number.parseInt(arg.slice('--duration='.length), 10);
    } else if (arg === '--mix=mixed') {
      mix = 'mixed';
    } else if (arg === '--mix=read-heavy') {
      mix = 'read-heavy';
    }
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    connections: Number.isFinite(connections) && connections > 0 ? connections : 50,
    durationSeconds: Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 15,
    mix,
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return (await res.json()) as T;
}

function buildRequests(productIds: string[], mix: 'read-heavy' | 'mixed'): AutocannonRequest[] {
  const hotIds = productIds.slice(0, Math.min(5, productIds.length));

  // 20-step deterministic request sequence so every run executes the exact same mix:
  // - 14 list reads (70%): page 1, page 2, and category filters
  // - 6 detail reads (30%) in read-heavy mode, or 5 detail reads + 1 PUT update in mixed mode
  const requests: AutocannonRequest[] = [
    { method: 'GET', path: '/api/products?page=1&limit=10' },
    { method: 'GET', path: `/api/products/${hotIds[0]}` },
    { method: 'GET', path: '/api/products?page=1&limit=10' },
    { method: 'GET', path: '/api/products?page=1&limit=10&category=electronics' },
    { method: 'GET', path: `/api/products/${hotIds[1 % hotIds.length]}` },
    { method: 'GET', path: '/api/products?page=1&limit=10' },
    { method: 'GET', path: '/api/products?page=2&limit=10' },
    { method: 'GET', path: `/api/products/${hotIds[2 % hotIds.length]}` },
    { method: 'GET', path: '/api/products?page=1&limit=10&category=office' },
    { method: 'GET', path: '/api/products?page=1&limit=10' },
    { method: 'GET', path: `/api/products/${hotIds[3 % hotIds.length]}` },
    { method: 'GET', path: '/api/products?page=1&limit=10&category=accessories' },
    { method: 'GET', path: '/api/products?page=1&limit=10' },
    { method: 'GET', path: `/api/products/${hotIds[4 % hotIds.length]}` },
    { method: 'GET', path: '/api/products?page=1&limit=10&category=audio' },
    { method: 'GET', path: '/api/products?page=2&limit=10' },
    { method: 'GET', path: '/api/products?page=1&limit=10' },
    { method: 'GET', path: '/api/products?page=1&limit=10&category=electronics' },
    { method: 'GET', path: '/api/products?page=1&limit=10' },
  ];

  if (mix === 'mixed') {
    requests.push({
      method: 'PUT',
      path: `/api/products/${hotIds[0]}`,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stock: 42 }),
    });
  } else {
    requests.push({ method: 'GET', path: `/api/products/${hotIds[0]}` });
  }

  return requests;
}

async function main(): Promise<void> {
  const config = parseArgs();

  console.log('Checking API health...');
  await fetchJson(`${config.baseUrl}/health`);

  const listResponse = await fetchJson<ProductListApiResponse>(
    `${config.baseUrl}/api/products?page=1&limit=20`
  );
  const productIds = listResponse.data.map((p) => p.id);

  if (productIds.length === 0) {
    console.error('No products found in catalog. Run "npm run seed" before load testing.');
    process.exit(1);
  }

  console.log('Resetting API metrics before load test...');
  await fetchJson(`${config.baseUrl}/api/metrics/reset`, { method: 'POST' });

  console.log(
    `Running autocannon: url=${config.baseUrl}, connections=${config.connections}, duration=${config.durationSeconds}s, mix=${config.mix}`
  );

  const result = await autocannon({
    url: config.baseUrl,
    connections: config.connections,
    duration: config.durationSeconds,
    pipelining: 1,
    requests: buildRequests(productIds, config.mix),
  });

  const metricsAfter = await fetchJson<MetricsApiResponse>(`${config.baseUrl}/api/metrics`);
  const m = metricsAfter.data;

  console.log('\n=== Load Test Summary ===');
  console.log(`Target URL         : ${config.baseUrl}`);
  console.log(`Concurrency        : ${config.connections} connections`);
  console.log(`Duration           : ${config.durationSeconds}s`);
  console.log(`Workload Mix       : ${config.mix}`);
  console.log(`Total Requests     : ${result.requests.total}`);
  console.log(`2xx Responses      : ${result['2xx']}`);
  console.log(`Non-2xx / Errors   : ${result.non2xx} / ${result.errors} (timeouts: ${result.timeouts})`);
  console.log(`Throughput (req/s) : ${result.requests.average.toFixed(2)}`);
  console.log(`Latency p50 (ms)   : ${result.latency.p50}`);
  console.log(`Latency p90 (ms)   : ${result.latency.p90}`);
  console.log(`Latency p97.5 (ms) : ${result.latency.p97_5} (upper bound for p95)`);
  console.log(`Latency p99 (ms)   : ${result.latency.p99}`);
  console.log(`Latency max (ms)   : ${result.latency.max}`);

  console.log('\n=== API Cache & Database Metrics ===');
  console.log(`Redis Connected    : ${m.redisConnected}`);
  console.log(`MongoDB Connected  : ${m.mongoConnected}`);
  console.log(`Cache Hits         : ${m.cacheHits}`);
  console.log(`Cache Misses       : ${m.cacheMisses}`);
  console.log(`Cache Errors       : ${m.cacheErrors}`);
  console.log(`Cache Hit Rate     : ${m.cacheHitRate}%`);
  console.log(`MongoDB Reads      : ${m.mongoReads}`);
  console.log(`MongoDB Writes     : ${m.mongoWrites}`);
}

main().catch((err) => {
  console.error('Load test failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
