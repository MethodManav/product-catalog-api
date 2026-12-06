import { exec, execSync } from 'child_process';
import autocannon, { AutocannonRequest, AutocannonResult } from 'autocannon';

interface ProductDTO {
  id: string;
  name: string;
  price: number;
  category: string;
  stock: number;
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  meta?: {
    source?: 'cache' | 'database';
  };
}

interface MetricsData {
  cacheHits: number;
  cacheMisses: number;
  cacheErrors: number;
  cacheHitRate: number;
  mongoReads: number;
  mongoWrites: number;
  redisConnected: boolean;
  mongoConnected: boolean;
  uptimeSeconds: number;
}

function parseLabel(): string {
  const arg = process.argv.find((a) => a.startsWith('--label='));
  return arg ? arg.slice('--label='.length) : 'Baseline';
}

function getBaseUrl(): string {
  const arg = process.argv.find((a) => a.startsWith('--url='));
  return (arg ? arg.slice('--url='.length) : 'http://localhost:3000').replace(/\/+$/, '');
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

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await safeFetch(url, init);
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

function buildWorkloadRequests(hotIds: string[]): AutocannonRequest[] {
  return [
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
    { method: 'GET', path: `/api/products/${hotIds[0]}` },
  ];
}

function getUniquePaths(requests: AutocannonRequest[]): string[] {
  return Array.from(new Set(requests.map((r) => r.path!).filter(Boolean)));
}

function computePercentile(sortedValues: number[], percentile: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const index = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  const clamped = Math.max(0, Math.min(sortedValues.length - 1, index));
  return sortedValues[clamped];
}

function runAutocannonWithSamples(
  baseUrl: string,
  requests: AutocannonRequest[],
  onMidRunSample: () => void
): Promise<{ result: AutocannonResult; responseTimesMs: number[] }> {
  return new Promise((resolve, reject) => {
    const responseTimesMs: number[] = [];
    const timer = setTimeout(onMidRunSample, 10_000);

    const instance = autocannon(
      {
        url: baseUrl,
        connections: 50,
        duration: 15,
        pipelining: 1,
        requests,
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

function runShellAsync(cmd: string): Promise<string> {
  return new Promise((resolve) => {
    exec(cmd, { encoding: 'utf8' }, (err, stdout) => {
      if (err) {
        resolve(`ERROR: ${err.message}`);
        return;
      }
      resolve(stdout.trim());
    });
  });
}

function runShell(cmd: string): string {
  try {
    return execSync(cmd, { encoding: 'utf8' }).trim();
  } catch (err) {
    return `ERROR: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function verifyStaleness(baseUrl: string): Promise<{
  initialPrice: number;
  putUpdatedPrice: number;
  getAfterUpdate0s: { status: number; price: number; source?: string };
  getAfterUpdate6s: { status: number; price: number; source?: string };
  updateStaleAt0s: boolean;
  updateStaleAt6s: boolean;
  getAfterDelete0s: { status: number; source?: string };
  getAfterDelete6s: { status: number; source?: string };
  deleteStaleAt0s: boolean;
  deleteStaleAt6s: boolean;
}> {
  // 1. Update staleness check
  const createdUpdate = await fetchJson<ApiEnvelope<ProductDTO>>(`${baseUrl}/api/products`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Benchmark Stale Update Probe',
      description: 'Temporary product used to verify update staleness during benchmark.',
      price: 100,
      category: 'office',
      stock: 10,
    }),
  });
  const updateId = createdUpdate.body.data.id;

  // Warm cache
  const warmUpdate = await fetchJson<ApiEnvelope<ProductDTO>>(`${baseUrl}/api/products/${updateId}`);
  // Update in MongoDB
  const putUpdate = await fetchJson<ApiEnvelope<ProductDTO>>(`${baseUrl}/api/products/${updateId}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ price: 250 }),
  });

  const getUpdate0s = await fetchJson<ApiEnvelope<ProductDTO>>(`${baseUrl}/api/products/${updateId}`);
  const updateStaleAt0s = getUpdate0s.body.data.price === 100;

  await sleep(6000);
  const getUpdate6s = await fetchJson<ApiEnvelope<ProductDTO>>(`${baseUrl}/api/products/${updateId}`);
  const updateStaleAt6s = getUpdate6s.body.data.price === 100;

  // Clean up update probe from MongoDB
  await safeFetch(`${baseUrl}/api/products/${updateId}`, { method: 'DELETE' });

  // 2. Delete staleness check
  const createdDelete = await fetchJson<ApiEnvelope<ProductDTO>>(`${baseUrl}/api/products`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: 'Benchmark Stale Delete Probe',
      description: 'Temporary product used to verify deletion staleness during benchmark.',
      price: 75,
      category: 'office',
      stock: 5,
    }),
  });
  const deleteId = createdDelete.body.data.id;

  // Warm cache
  await fetchJson<ApiEnvelope<ProductDTO>>(`${baseUrl}/api/products/${deleteId}`);
  // Delete in MongoDB
  await safeFetch(`${baseUrl}/api/products/${deleteId}`, { method: 'DELETE' });

  const getDelete0s = await fetchJson<ApiEnvelope<ProductDTO>>(`${baseUrl}/api/products/${deleteId}`);
  const deleteStaleAt0s = getDelete0s.status === 200;

  await sleep(6000);
  const getDelete6s = await fetchJson<ApiEnvelope<ProductDTO>>(`${baseUrl}/api/products/${deleteId}`);
  const deleteStaleAt6s = getDelete6s.status === 200;

  return {
    initialPrice: warmUpdate.body.data.price,
    putUpdatedPrice: putUpdate.body.data.price,
    getAfterUpdate0s: {
      status: getUpdate0s.status,
      price: getUpdate0s.body.data.price,
      source: getUpdate0s.body.meta?.source,
    },
    getAfterUpdate6s: {
      status: getUpdate6s.status,
      price: getUpdate6s.body.data.price,
      source: getUpdate6s.body.meta?.source,
    },
    updateStaleAt0s,
    updateStaleAt6s,
    getAfterDelete0s: {
      status: getDelete0s.status,
      source: getDelete0s.body.meta?.source,
    },
    getAfterDelete6s: {
      status: getDelete6s.status,
      source: getDelete6s.body.meta?.source,
    },
    deleteStaleAt0s,
    deleteStaleAt6s,
  };
}

export interface StalenessProbeResult {
  initialPrice: number;
  putUpdatedPrice: number;
  getAfterUpdate0s: { status: number; price: number; source?: string };
  getAfterUpdate6s: { status: number; price: number; source?: string };
  updateStaleAt0s: boolean;
  updateStaleAt6s: boolean;
  getAfterDelete0s: { status: number; source?: string };
  getAfterDelete6s: { status: number; source?: string };
  deleteStaleAt0s: boolean;
  deleteStaleAt6s: boolean;
}

export interface BaselineScenarioResult {
  label: string;
  timestamp: string;
  config: {
    connections: number;
    durationSeconds: number;
    uniqueWarmupKeys: number;
  };
  warmupMetrics: MetricsData;
  autocannon: {
    totalRequests: number;
    requestsPerSec: number;
    successful2xx: number;
    non2xx: number;
    errors: number;
    timeouts: number;
    latencyHistogramMs: {
      p50: number;
      p90: number;
      p97_5: number;
      p99: number;
      max: number;
    };
    measuredSamplesCount: number;
    measuredSamplePercentilesMs: {
      p50: number;
      p90: number;
      p95: number;
      p97_5: number;
      p99: number;
      max: number;
    };
  };
  apiMetrics: MetricsData;
  redisMemoryExcerpt: string[];
  redisStatsExcerpt: string[];
  redisKeyspace: string[];
  containerStatsDuringLoad: string;
  stalenessCheck: StalenessProbeResult;
}

export async function runBaselineScenario(
  label: string,
  baseUrl = 'http://localhost:3000'
): Promise<BaselineScenarioResult> {
  const normalizedUrl = baseUrl.replace(/\/+$/, '');
  const health = await fetchJson<ApiEnvelope<{ status: string }>>(`${normalizedUrl}/health`);
  if (health.status !== 200) {
    throw new Error(`API not healthy: status ${health.status}`);
  }

  // 1. Flush Redis first so the product ID fetch reflects freshly seeded MongoDB documents
  runShell('docker compose exec -T redis redis-cli FLUSHDB');

  // 2. Fetch deterministic list of seeded product IDs (sorted order from API)
  const listRes = await fetchJson<ApiEnvelope<ProductDTO[]>>(
    `${normalizedUrl}/api/products?page=1&limit=20`
  );
  const hotIds = listRes.body.data.slice(0, 5).map((p) => p.id);
  if (hotIds.length < 5) {
    throw new Error('Expected at least 5 seeded products before running benchmark.');
  }

  const workload = buildWorkloadRequests(hotIds);
  const uniqueWarmupPaths = getUniquePaths(workload);

  // 3. Flush Redis again and reset metrics, then run deterministic warmup pass
  runShell('docker compose exec -T redis redis-cli FLUSHDB');
  await safeFetch(`${normalizedUrl}/api/metrics/reset`, { method: 'POST' });

  for (const path of uniqueWarmupPaths) {
    const res = await safeFetch(`${normalizedUrl}${path}`);
    if (!res.ok) {
      throw new Error(`Warmup request failed for ${path}: HTTP ${res.status}`);
    }
  }

  const warmupMetrics = await fetchJson<ApiEnvelope<MetricsData>>(`${normalizedUrl}/api/metrics`);

  // 4. Reset metrics immediately before the 15s measurement run
  await safeFetch(`${normalizedUrl}/api/metrics/reset`, { method: 'POST' });

  let midRunStatsPromise: Promise<string> | null = null;
  const { result, responseTimesMs } = await runAutocannonWithSamples(
    normalizedUrl,
    workload,
    () => {
      midRunStatsPromise = runShellAsync(
        'docker stats --no-stream --format "table {{.Name}}\\t{{.CPUPerc}}\\t{{.MemUsage}}\\t{{.MemPerc}}" catalog-api catalog-redis catalog-mongo'
      );
    }
  );

  const midRunStats = midRunStatsPromise ? await midRunStatsPromise : 'not captured';

  const postRunMetrics = await fetchJson<ApiEnvelope<MetricsData>>(`${normalizedUrl}/api/metrics`);
  const redisMemory = runShell('docker compose exec -T redis redis-cli INFO memory').replace(
    /\r/g,
    ''
  );
  const redisStats = runShell('docker compose exec -T redis redis-cli INFO stats').replace(
    /\r/g,
    ''
  );
  const redisKeyspace = runShell('docker compose exec -T redis redis-cli INFO keyspace').replace(
    /\r/g,
    ''
  );

  const sortedLatencies = [...responseTimesMs].sort((a, b) => a - b);
  const exactP50 = computePercentile(sortedLatencies, 50);
  const exactP90 = computePercentile(sortedLatencies, 90);
  const exactP95 = computePercentile(sortedLatencies, 95);
  const exactP975 = computePercentile(sortedLatencies, 97.5);
  const exactP99 = computePercentile(sortedLatencies, 99);
  const exactMax = sortedLatencies.length > 0 ? sortedLatencies[sortedLatencies.length - 1] : 0;

  // 5. Verify stale data after update and deletion (at t=0s and t=6s)
  const staleness = await verifyStaleness(normalizedUrl);

  return {
    label,
    timestamp: new Date().toISOString(),
    config: {
      connections: 50,
      durationSeconds: 15,
      uniqueWarmupKeys: uniqueWarmupPaths.length,
    },
    warmupMetrics: warmupMetrics.body.data,
    autocannon: {
      totalRequests: result.requests.total,
      requestsPerSec: Number(result.requests.average.toFixed(2)),
      successful2xx: result['2xx'],
      non2xx: result.non2xx,
      errors: result.errors,
      timeouts: result.timeouts,
      latencyHistogramMs: {
        p50: result.latency.p50,
        p90: result.latency.p90,
        p97_5: result.latency.p97_5,
        p99: result.latency.p99,
        max: result.latency.max,
      },
      measuredSamplesCount: sortedLatencies.length,
      measuredSamplePercentilesMs: {
        p50: Number(exactP50.toFixed(2)),
        p90: Number(exactP90.toFixed(2)),
        p95: Number(exactP95.toFixed(2)),
        p97_5: Number(exactP975.toFixed(2)),
        p99: Number(exactP99.toFixed(2)),
        max: Number(exactMax.toFixed(2)),
      },
    },
    apiMetrics: postRunMetrics.body.data,
    redisMemoryExcerpt: redisMemory
      .split('\n')
      .filter((l) =>
        /^(used_memory:|used_memory_human:|used_memory_rss_human:|used_memory_peak_human:|used_memory_dataset:|maxmemory:|maxmemory_policy:)/.test(
          l
        )
      ),
    redisStatsExcerpt: redisStats
      .split('\n')
      .filter((l) => /^(keyspace_hits:|keyspace_misses:|evicted_keys:|expired_keys:)/.test(l)),
    redisKeyspace: redisKeyspace.split('\n').filter((l) => l.startsWith('db0:')),
    containerStatsDuringLoad: midRunStats,
    stalenessCheck: staleness,
  };
}

if (require.main === module) {
  const label = parseLabel();
  const baseUrl = getBaseUrl();
  runBaselineScenario(label, baseUrl)
    .then((output) => {
      console.log(JSON.stringify(output, null, 2));
    })
    .catch((err) => {
      const cause =
        err && typeof err === 'object' && 'cause' in err
          ? String((err as { cause?: unknown }).cause)
          : '';
      console.error('Baseline benchmark failed:', err instanceof Error ? err.message : String(err), cause);
      process.exit(1);
    });
}

