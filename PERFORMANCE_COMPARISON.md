# PERFORMANCE_COMPARISON.md — Realistic 2,500-Product Multi-Trial Comparison

Generated automatically by `scripts/compare-benchmark.ts` using an isolated benchmark database (`product_catalog_bench`) so existing user data in `product_catalog` and [`BASELINE_PERFORMANCE.md`](BASELINE_PERFORMANCE.md) remain untouched.

---

## 1. Benchmark Configuration

| Parameter | Value |
| --- | --- |
| **Dataset Size** | `2,500` seeded products across `20` categories (`90%` active, `10%` inactive) |
| **Key Space Exercised** | `2,423` distinct GET keys (`2,500` product details + `-77` pagination/category/active-status list keys) |
| **Access Distribution** | Deterministic 30,000-slot Zipf/long-tail schedule: `83%` Zipf head/torso (`280` keys, `s = 1.05`), `15%` uniform long tail (`2,640` keys), `2%` rotating `PUT` updates |
| **Concurrency & Duration** | `50` concurrent connections, `15s` per trial (`pipelining: 1`) |
| **Trials per Strategy** | `3` trials (Redis flushed + deterministic warmup + `/api/metrics/reset` before every trial) |
| **Redis Memory Limit** | `64mb` (`maxmemory-policy allkeys-lru`) |
| **Strategies Compared** | 1) `5s` TTL without invalidation (`79659f2`) · 2) `300s` TTL without invalidation (`79659f2`) · 3) `300s` TTL with targeted invalidation + single-flight |

---

## 2. Median Results Across All Three Strategies (3 Trials Each)

| Metric | 5s TTL – Before (No Invalidation) | 300s TTL – Before (No Invalidation) | 300s TTL – After (Targeted Invalidation + Single-Flight) |
| --- | ---: | ---: | ---: |
| **Median throughput** | `2776.47 req/s` | `2312.00 req/s` | `2789.14 req/s` |
| **Median p50 latency** | `12.68 ms` | `17.14 ms` | `12.46 ms` |
| **Median p95 latency** | `37.88 ms` | `43.94 ms` | `33.23 ms` |
| **Median p99 latency** | `106.17 ms` | `89.24 ms` | `154.10 ms` |
| **Median cache hit rate** | `90.70%` | `100.00%` | `92.76%` |
| **Median MongoDB reads** | `3662` | `0` | `2857` |
| **Median MongoDB writes** | `774` | `647` | `777` |
| **Median Redis memory** | `1.90M` | `3.86M` | `2.22M` |
| **Median Redis evictions** | `0` | `0` | `0` |
| **Total API errors / timeouts** | `0` | `0` | `0` |

---

## 3. Individual Trial Results

| Strategy | Trial | Total Reqs | Throughput (`req/s`) | `p50` (ms) | `p95` (ms) | `p99` (ms) | Hit Rate | Mongo Reads | Mongo Writes | Redis Mem / Evictions | API / Mongo CPU (`t=10s`) | Errors / Timeouts / Non-2xx |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| 5s TTL (Before) | 1 | `31,906` | `2127.54` | `17.33` | `49.79` | `106.17` | `89.26%` | `3367` | `602` | `1.57M` / `0` | `110.92%` / `16.38%` | `0/0/0` |
| 5s TTL (Before) | 2 | `48,811` | `3254.47` | `12.03` | `30.57` | `52.48` | `90.70%` | `4458` | `910` | `2.21M` / `0` | `105.48%` / `16.73%` | `0/0/0` |
| 5s TTL (Before) | 3 | `41,639` | `2776.47` | `12.68` | `37.88` | `119.83` | `91.05%` | `3662` | `774` | `1.90M` / `0` | `113.76%` / `92.46%` | `0/0/0` |
| 300s TTL (Before) | 1 | `33,057` | `2204.27` | `17.14` | `43.65` | `91.11` | `100.00%` | `0` | `622` | `3.86M` / `0` | `110.16%` / `3.78%` | `0/0/0` |
| 300s TTL (Before) | 2 | `34,679` | `2312.00` | `16.70` | `46.02` | `89.24` | `100.00%` | `0` | `647` | `3.86M` / `0` | `113.32%` / `3.88%` | `0/0/0` |
| 300s TTL (Before) | 3 | `34,728` | `2315.60` | `17.14` | `43.94` | `83.50` | `100.00%` | `0` | `647` | `3.86M` / `0` | `111.08%` / `5.27%` | `0/0/0` |
| 300s TTL (After) | 1 | `41,830` | `2789.14` | `12.46` | `33.55` | `154.10` | `92.81%` | `2857` | `777` | `2.22M` / `0` | `112.99%` / `38.45%` | `0/0/0` |
| 300s TTL (After) | 2 | `41,085` | `2739.60` | `13.10` | `33.23` | `154.53` | `92.72%` | `2839` | `764` | `2.28M` / `0` | `116.86%` / `36.67%` | `0/0/0` |
| 300s TTL (After) | 3 | `44,191` | `2946.47` | `12.07` | `31.22` | `145.61` | `92.76%` | `3042` | `818` | `2.21M` / `0` | `109.99%` / `38.52%` | `0/0/0` |

---

## 4. Data Freshness Verification (`PUT` and `DELETE` Probes)

| Freshness Probe | 5s TTL – Before | 300s TTL – Before | 300s TTL – After |
| --- | --- | --- | --- |
| **`PUT` (`100 -> 250`) at `t=0s`** | STALE (price: 100, source: "cache") | STALE (price: 100, source: "cache") | FRESH (price: 250, source: "database") |
| **`PUT` (`100 -> 250`) at `t=6s`** | FRESH (price: 250, source: "database") | STALE (price: 100, source: "cache") | FRESH (price: 250, source: "cache") |
| **`DELETE` at `t=0s`** | STALE (200) | STALE (200) | NOT FOUND (404) |
| **`DELETE` at `t=6s`** | NOT FOUND (404) | STALE (200) | NOT FOUND (404) |
