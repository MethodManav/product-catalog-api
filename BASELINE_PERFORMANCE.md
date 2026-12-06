# BASELINE_PERFORMANCE.md — Baseline Performance Analysis

Generated automatically by `npm run baseline` ([scripts/baseline.ts](scripts/baseline.ts)).

This report documents two comparable baseline performance scenarios for the **initial** `product-catalog-api` implementation, retaining the intentional cache-invalidation weakness without modifying application logic in `src/`.

---

## 1. Commands Executed

```bash
npm run baseline
```

Internally, `npm run baseline` executes the following sequence from `product-catalog-api/` and always restores `REDIS_TTL_SECONDS=300` in a `finally` block even if a step fails:

1. **Scenario 1 (Default 300s TTL)**:
   - `REDIS_TTL_SECONDS=300 docker compose up -d --wait`
   - `docker compose exec -T api npm run seed`
   - `runBaselineScenario('Scenario 1 (300s TTL)')`
2. **Scenario 2 (Temporary 5s TTL)**:
   - `REDIS_TTL_SECONDS=5 docker compose up -d --wait api`
   - `docker compose exec -T api npm run seed`
   - `runBaselineScenario('Scenario 2 (5s TTL)')`
3. **Restore Default State**:
   - `REDIS_TTL_SECONDS=300 docker compose up -d --wait api`
   - `docker compose exec -T redis redis-cli FLUSHDB`
   - `POST http://localhost:3000/api/metrics/reset`

---

## 2. Identical Test Conditions & Measurement Notes

- **Dataset**: 25 freshly seeded products (`npm run seed`) before each scenario.
- **Workload Mix**: Identical 20-request deterministic sequence targeting **11 unique cache keys** (`70%` paginated/category-filtered `GET /api/products` queries across 6 query combinations; `30%` `GET /api/products/:id` lookups across 5 seeded product IDs).
- **Concurrency & Duration**: `50` concurrent connections, `15` seconds duration, `pipelining: 1`.
- **Warmup & Metrics Reset**:
  1. Flushed Redis (`FLUSHDB`) prior to fetching product IDs so newly seeded IDs came directly from MongoDB.
  2. Flushed Redis (`FLUSHDB`), reset `/api/metrics`, and warmed all 11 unique request paths once (`11` misses, `11` MongoDB reads).
  3. Reset `/api/metrics` immediately before the 15-second `autocannon` measurement window.
- **Measured vs. Estimated Values**:
  - All throughput, request counts, error/timeout counts, latency percentiles (`p50`–`max`), `/api/metrics` counters, `docker stats` snapshots, and staleness probes in Sections 3 and 4 are **directly measured**.
  - Latency percentiles (`p50`, `p90`, `p95`, `p97.5`, `p99`, `max`) are computed directly from all recorded `autocannon` `response` event durations (`69423` samples in Scenario 1; `67254` samples in Scenario 2) and cross-checked against `autocannon`'s HDR histogram.
  - Note: `apiMetrics.cacheHits + cacheMisses` can slightly exceed `autocannon.totalRequests` due to up to 50 in-flight requests completing on the server just as `autocannon` closes connections at `t = 15s`.
  - Section 5 explicitly labels analytical expectations for larger catalogs as **estimates**.

---

## 3. Comparable Scenario Results (Measured)

| Metric | Scenario 1: `300s` TTL | Scenario 2: `5s` TTL | Comparison (2 vs 1) |
| --- | --- | --- | --- |
| **Run Timestamp (UTC)** | `2026-12-06T09:42:28.077Z` | `2026-12-06T09:43:30.431Z` | — |
| **Total Requests (`autocannon`)** | `69,423` | `67,254` | `-3.1%` |
| **Throughput** | `4628.67 req/s` | `4484.07 req/s` | `-3.1%` |
| **2xx / Non-2xx / Errors / Timeouts** | `69,423` / `0` / `0` / `0` | `67,254` / `0` / `0` / `0` | `0` failures in both |
| **Latency `p50`** | `9.97 ms` *(hist: `9`)* | `10.07 ms` *(hist: `10`)* | `+1.0%` |
| **Latency `p90`** | `13.30 ms` *(hist: `13`)* | `13.82 ms` *(hist: `13`)* | `+3.9%` |
| **Latency `p95`** | `15.45 ms` | `16.44 ms` | `+6.4%` |
| **Latency `p97.5`** | `18.12 ms` *(hist: `18`)* | `20.62 ms` *(hist: `20`)* | `+13.8%` |
| **Latency `p99`** | `21.65 ms` *(hist: `21`)* | `28.15 ms` *(hist: `28`)* | `+30.0%` |
| **Latency `max`** | `65.84 ms` *(hist: `65`)* | `227.68 ms` *(hist: `227`)* | `+245.8%` |
| **Redis Cache Hits (15s run)** | `69,473` | `66,906` | `-3.7%` |
| **Redis Cache Misses (15s run)** | `0` | `398` | `+398` |
| **Redis Cache Hit Rate (15s run)** | `100.00%` | `99.41%` | `-0.59 pp` |
| **MongoDB Reads (15s run)** | `0` *(+11 warmup)* | `398` *(+11 warmup)* | `+398 DB reads` |
| **Redis `used_memory_human`** | `1.22M` (`1278496 B`) | `1.20M` (`1260688 B`) | — |
| **`catalog-api` CPU / Mem (`t=10s`)** | `112.20%` / `88.97MiB / 3.827GiB` (`2.27%`) | `111.90%` / `90.3MiB / 3.827GiB` (`2.30%`) | — |
| **`catalog-redis` CPU / Mem (`t=10s`)** | `13.29%` / `9.805MiB / 3.827GiB` (`0.25%`) | `11.67%` / `9.867MiB / 3.827GiB` (`0.25%`) | — |
| **`catalog-mongo` CPU / Mem (`t=10s`)** | `0.30%` / `127.5MiB / 3.827GiB` (`3.25%`) | `68.94%` / `295.2MiB / 3.827GiB` (`7.53%`) | — |

### Redis Memory & Keyspace Details (Measured Post-Run)

- **Scenario 1 (`300s` TTL)**: `used_memory_dataset: 278248` bytes, `used_memory_rss_human: 14.89M`, `used_memory_peak_human: 1.28M`, `evicted_keys: 0`, keyspace: `db0:keys=11,expires=11,avg_ttl=283936,subexpiry=0`.
- **Scenario 2 (`5s` TTL)**: `used_memory_dataset: 261336` bytes, `used_memory_rss_human: 14.77M`, `used_memory_peak_human: 1.30M`, `evicted_keys: 0`, keyspace: `expired before post-run INFO keyspace`.

---

## 4. Stale-Cache Behaviour After Update and Deletion (Measured)

After each 15-second load run, `runBaselineScenario` executed live HTTP probes against `http://localhost:3000`:

1. **Update Probe (`POST` price `100` → warm `GET` → `PUT` price `250` → `GET` at `t=0s` and `t=6s`)**:

| Check | Scenario 1 (`300s` TTL) | Scenario 2 (`5s` TTL) |
| --- | --- | --- |
| `GET` at `t = 0s` | `200`, `price: 100`, `source: "cache"` (**STALE**) | `200`, `price: 100`, `source: "cache"` (**STALE**) |
| `GET` at `t = 6s` | `200`, `price: 100`, `source: "cache"` (**STALE**) | `200`, `price: 250`, `source: "database"` (**FRESH**) |

2. **Delete Probe (`POST` → warm `GET` → `DELETE` → `GET` at `t=0s` and `t=6s`)**:

| Check | Scenario 1 (`300s` TTL) | Scenario 2 (`5s` TTL) |
| --- | --- | --- |
| `GET` at `t = 0s` | `200`, `source: "cache"` (**STALE ghost record**) | `200`, `source: "cache"` (**STALE ghost record**) |
| `GET` at `t = 6s` | `200`, `source: "cache"` (**STALE ghost record**) | `404` (**NOT FOUND (expired)**) |

---

## 5. Analysis & Acceptance Target Assessment

### Measured Findings
1. **MongoDB Read Amplification (Cache Stampede Under 5s TTL)**:
   - Under Scenario 2 (`5s` TTL), the 11 warmed keys expire roughly twice in 15 seconds (`t ≈ 5s` and `t ≈ 10s`), which would require ~22 MongoDB reads under single-flight refreshes. Instead, Scenario 2 recorded **`398` MongoDB reads** (vs. **`0`** in Scenario 1) because multiple concurrent connections out of 50 miss Redis at the same instant on key expiry before the first MongoDB query repopulates Redis.
2. **Latency & Throughput Impact**:
   - In both scenarios, `p95` latency (`15.45 ms` in Scenario 1; `16.44 ms` in Scenario 2) stays well below the `< 250 ms` target.
3. **Staleness Trade-Off**:
   - Scenario 1 (`300s` TTL) fails the `<= 5s` staleness target (stale up to 5 minutes after `PUT` or `DELETE`).
   - Scenario 2 (`5s` TTL) bounds worst-case staleness to 5 seconds (fresh by `t = 6s`), **but still serves stale updates and deleted records for up to 5 seconds** (`t = 0s` probes).

### Analytical Estimate / Caveat (Not Measured Here)
- **Why Scenario 2 Hit Rate Measured `99.41%`**: The synthetic benchmark repeatedly hammered only 11 hot keys at `> 3,000 req/s` (hundreds of hits per key inside each 5-second window).
- **Expected Production Behaviour (Estimate)**: In a larger production catalog with thousands of products and filter permutations accessed less frequently than once per 5 seconds, a `5s` TTL is expected to cause frequent expirations between reads, pushing cache hit rate below `90%` and shifting substantially more read load onto MongoDB.

### Acceptance Targets Summary

| Target | Scenario 1 (`300s` TTL) | Scenario 2 (`5s` TTL) |
| --- | --- | --- |
| **Max Data Staleness `<= 5s`** | **FAIL** (stale up to `300s`) | **PASS at boundary** (stale `0–5s`, fresh at `t=6s`) |
| **API `p95` Latency `< 250 ms` @ 50 conn** | **PASS** (`15.45 ms`) | **PASS** (`16.44 ms`) |
| **Cache Hit Rate `>= 90%`** | **PASS** (`100.00%`) | **PASS on 11-key hot set** (`99.41%`; expected to drop on larger keysets) |
