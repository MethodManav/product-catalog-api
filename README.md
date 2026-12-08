# Product Catalog API

A brownfield Node.js + Express + TypeScript REST API backed by MongoDB (Mongoose) and Redis (`ioredis`) using a cache-aside read pattern.

This repository is intentionally built as a realistic inherited service with a working cache-aside layer and an unfixed cache invalidation weakness so you can investigate, benchmark, and improve caching behaviour locally using Docker Desktop.

---

## 1. Project Architecture

```text
Client / curl / autocannon
          │
          ▼
┌──────────────────────────────────────────────────────────┐
│  catalog-api (Node.js 22 + Express + TypeScript) :3000   │
│                                                          │
│  Routes ─► Validation ─► Controllers ─► ProductService   │
│                                           │       │      │
│                            Cache-Aside    │       │      │
│                          ┌────────────────┘       │      │
│                          ▼                        ▼      │
│                    CacheService             Mongoose ODM │
│                (Redis get/set + fallback)   (MongoDB)    │
└──────────────────────────┼───────────────────────┼───────┘
                           │                       │
                Docker Compose bridge (catalog-net)│
                           ▼                       ▼
           ┌────────────────────────┐   ┌──────────────────┐
           │ catalog-redis (Redis 7)│   │ catalog-mongo    │
           │ :6379                  │   │ (MongoDB 7)      │
           │ redis/redis.conf       │   │ :27017           │
           │ maxmemory 64mb / LRU   │   │ volume:mongo_data│
           └────────────────────────┘   └──────────────────┘
```

- **Routes & Validation**: [`src/routes/`](src/routes/productRoutes.ts), [`src/middleware/validate.ts`](src/middleware/validate.ts)
- **Controllers**: [`src/controllers/productController.ts`](src/controllers/productController.ts), [`src/controllers/healthController.ts`](src/controllers/healthController.ts)
- **Services**: [`src/services/productService.ts`](src/services/productService.ts), [`src/services/cacheService.ts`](src/services/cacheService.ts), [`src/services/metricsService.ts`](src/services/metricsService.ts)
- **Model**: [`src/models/Product.ts`](src/models/Product.ts)
- **Infrastructure**: [`src/config/db.ts`](src/config/db.ts), [`src/config/redis.ts`](src/config/redis.ts), [`redis/redis.conf`](redis/redis.conf), [`docker-compose.yml`](docker-compose.yml)

---

## 2. Prerequisites

- **Docker Desktop** (with Docker Compose v2)
- **Node.js 20+** and **npm** (for running automated tests and the load-testing script locally)

---

## 3. Environment Configuration

Copy `.env.example` to `.env` if you want to customize local settings:

```bash
cp .env.example .env
```

| Variable | Default (Local) | Default (Docker Compose) | Purpose |
| --- | --- | --- | --- |
| `NODE_ENV` | `development` | `development` | Runtime environment |
| `PORT` | `3000` | `3000` | HTTP port exposed on host |
| `LOG_LEVEL` | `info` | `info` | `debug`, `info`, `warn`, or `error` |
| `MONGO_URI` | `mongodb://localhost:27017/product_catalog` | `mongodb://mongo:27017/product_catalog` | MongoDB connection URI |
| `REDIS_HOST` | `localhost` | `redis` | Redis hostname |
| `REDIS_PORT` | `6379` | `6379` | Redis port |
| `REDIS_PASSWORD` | _(empty)_ | _(empty)_ | Optional Redis password |
| `REDIS_TTL_SECONDS` | `300` | `300` | TTL for cached product entries (seconds) |
| `REDIS_CONNECT_TIMEOUT_MS` | `1000` | `1000` | Redis TCP connect timeout |
| `REDIS_COMMAND_TIMEOUT_MS` | `500` | `500` | Redis per-command timeout |

Redis memory limit and eviction policy are configured in [`redis/redis.conf`](redis/redis.conf):

```conf
maxmemory 64mb
maxmemory-policy allkeys-lru
```

---

## 4. How to Start the Application

Start MongoDB, Redis, and the API together using Docker Compose:

```bash
docker compose up -d --build
```

Check container status and health:

```bash
docker compose ps
curl http://localhost:3000/health
```

Stop the stack (preserving the `mongo_data` volume):

```bash
docker compose down
```

### Quick End-to-End Verification (`npm run verify`)

Once Docker Desktop is running, you can run the entire startup, seeding, testing, load-testing, and resource-snapshot workflow with one command:

```bash
npm run verify
```

This runs the following steps in order and stops immediately if any step fails:
1. Starts `mongo`, `redis`, and `api` via `docker compose up -d --wait` until all health checks pass.
2. Seeds MongoDB only if empty (`docker compose exec -T api npm run seed -- --if-empty`).
3. Runs the automated test suite (`npm test`).
4. Runs the default `autocannon` load test (`npm run load-test`) and prints API cache/MongoDB metrics.
5. Prints a `docker stats --no-stream` CPU and memory snapshot for `catalog-api`, `catalog-redis`, and `catalog-mongo`.

### Full Baseline Comparison (`npm run baseline`)

To run both baseline scenarios (`300s` default TTL vs. temporary `5s` TTL), execute the stale-cache probes, regenerate `BASELINE_PERFORMANCE.md`, and automatically restore the default `300s` TTL afterwards:

```bash
npm run baseline
```

---

## 5. How to Seed MongoDB

The seed script inserts 25 sample products across `electronics`, `accessories`, `audio`, `office`, and `home` (23 active, 2 inactive).

Run inside the running `api` container:

```bash
docker compose exec api npm run seed
```

Or run from your host machine against `MONGO_URI` in `.env`:

```bash
npm run seed
```

Pass `--if-empty` to skip seeding if products already exist:

```bash
docker compose exec api npm run seed -- --if-empty
```

---

## 6. Available API Endpoints

All responses use a consistent JSON envelope:
- Success: `{ "success": true, "data": ..., "meta": { ... } }`
- Error: `{ "success": false, "error": { "code": "...", "message": "...", "details": ... } }`

### Products

| Method | Path | Description | Cache Behaviour |
| --- | --- | --- | --- |
| `GET` | `/api/products` | List products with `page`, `limit`, `category`, `isActive` query params | Cache-aside (`X-Cache: HIT` / `MISS`) |
| `GET` | `/api/products/:id` | Fetch single product by MongoDB ObjectId | Cache-aside (`X-Cache: HIT` / `MISS`) |
| `POST` | `/api/products` | Create a new product (`201 Created`) | Writes to MongoDB only (no invalidation) |
| `PUT` | `/api/products/:id` | Update product fields (`200 OK`) | Writes to MongoDB only (no invalidation) |
| `DELETE` | `/api/products/:id` | Delete a product (`200 OK`) | Deletes from MongoDB only (no invalidation) |

### Health & Observability

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health` | Reports `status` (`healthy`, `degraded`, or `unhealthy`), `mongodb`, `redis`, and `uptimeSeconds` |
| `GET` | `/api/metrics` | Returns `cacheHits`, `cacheMisses`, `cacheErrors`, `cacheHitRate`, `mongoReads`, `mongoWrites`, `redisConnected`, `mongoConnected` |
| `POST` | `/api/metrics/reset` | Resets in-memory counters to `0` |

---

## 7. Redis Cache Key Strategy

Key builders live in [`src/utils/cacheKeys.ts`](src/utils/cacheKeys.ts):

- **Product detail key**:
  ```text
  catalog:product:<id>
  ```
- **Product listing key**:
  ```text
  catalog:products:list:page=<page>:limit=<limit>:category=<category|all>:active=<isActive|all>
  ```

Examples:
- `catalog:product:6752a1b4e1b0a1234567890a`
- `catalog:products:list:page=1:limit=10:category=all:active=all`
- `catalog:products:list:page=1:limit=10:category=electronics:active=true`

Inspect keys directly in Redis:

```bash
docker compose exec redis redis-cli KEYS "catalog:*"
```

---

## 8. How Cache-Aside, Targeted Invalidation & Single-Flight Work

1. On `GET /api/products` or `GET /api/products/:id`, `productService` builds the deterministic key and calls `cacheService.getJson(key)`.
2. **Cache HIT**: If Redis returns a value, the API increments `cacheHits`, sets `X-Cache: HIT` and `meta.source: "cache"`, and returns immediately without querying MongoDB.
3. **Cache MISS + Single-Flight Stampede Protection**: If Redis returns `null`, concurrent requests for the exact same key are coalesced via an in-memory `inFlightReads` map (`runSingleFlight`) so only **1** MongoDB query runs per key refresh. An epoch guard ensures an in-flight read that started before a write cannot overwrite Redis with stale pre-mutation data.
4. **Category-Aware Targeted Write Invalidation**:
   - `POST /api/products`: invalidates only `category=all` and `category=<created.category>` list keys via non-blocking `SCAN` + `UNLINK`, preserving unrelated category caches.
   - `PUT /api/products/:id`: unlinks `catalog:product:<id>` and scans+unlinks `category=all` plus the product's current category (and previous category if `category` changed), preserving unrelated category and detail keys.
   - `DELETE /api/products/:id`: unlinks `catalog:product:<id>` and scans+unlinks `category=all` plus `category=<deleted.category>`, preserving unrelated caches.
5. **Redis Unavailable**: `ioredis` is configured with `enableOfflineQueue: false` and short timeouts (`REDIS_CONNECT_TIMEOUT_MS=1000`, `REDIS_COMMAND_TIMEOUT_MS=500`). If Redis is down or times out, `cacheService` logs a warning, increments `cacheErrors`, and falls back to MongoDB for reads while allowing writes to complete without failing the HTTP request.

---

## 9. Verifying Freshness After Mutations

With the stack running and seeded:

1. **Pick a product ID** from the catalog (`GET /api/products?page=1&limit=1`) and warm its cache (`GET /api/products/<PRODUCT_ID>` twice: `MISS` → `HIT`).
2. **Update the product (`PUT /api/products/<PRODUCT_ID>`)**: the next `GET /api/products/<PRODUCT_ID>` returns `X-Cache: MISS` (`source: "database"`) with the updated fields immediately, and the following `GET` returns `X-Cache: HIT` with the fresh data. Unrelated categories remain cached (`HIT`).
3. **Delete the product (`DELETE /api/products/<PRODUCT_ID>`)**: the next `GET /api/products/<PRODUCT_ID>` immediately returns `404 NOT_FOUND`.
4. **Create a product (`POST /api/products`)**: affected `GET /api/products?...` pages (`category=all` and matching category) are invalidated and immediately reflect the new item and updated `totalItems`.

*(See [`INITIAL_STATE.md`](INITIAL_STATE.md), [`BASELINE_PERFORMANCE.md`](BASELINE_PERFORMANCE.md), and [`PERFORMANCE_COMPARISON.md`](PERFORMANCE_COMPARISON.md) for the before-and-after analysis.)*

---

## 10. How to Run Automated Tests

The test suite uses Vitest + Supertest against a separate test database (`product_catalog_test` by default) and clears `catalog:*` keys in Redis before/after tests.

Ensure MongoDB and Redis are running (for example via `docker compose up -d mongo redis`):

```bash
npm test
```

Test files in `tests/`:
- [`tests/products.crud.test.ts`](tests/products.crud.test.ts) — CRUD operations, pagination, filtering, validation, 404 handling.
- [`tests/products.cache.test.ts`](tests/products.cache.test.ts) — Cache hit/miss counters and targeted cache invalidation on `POST`, `PUT`, and `DELETE`.
- [`tests/products.resilience.test.ts`](tests/products.resilience.test.ts) — Graceful fallback to MongoDB on reads, write tolerance on Redis invalidation errors, and `/health` degraded state.

---

## 11. How to Run Load Tests

Make sure the stack is running and seeded (`docker compose exec api npm run seed`), then run:

```bash
npm run load-test
```

Default workload: `50` concurrent connections for `15` seconds across a deterministic 20-request read-heavy mix (`70%` paginated/filtered list queries, `30%` detail lookups on seeded hot products).

Optional flags:

```bash
# Custom duration and concurrency
npx tsx scripts/load-test.ts --connections=50 --duration=20

# Mixed workload (includes periodic PUT updates alongside reads)
npx tsx scripts/load-test.ts --connections=50 --duration=15 --mix=mixed
```

The script automatically resets `/api/metrics` before the run and prints throughput, latency percentiles (`p50`, `p90`, `p97.5`, `p99`, `max`), cache hit rate, and MongoDB read/write counts after completion.

---

## 12. How to Stop and Restart Redis and MongoDB

Simulate outages and observe recovery directly from Docker Compose or Docker Desktop:

```bash
# Stop Redis and check API resilience
docker compose stop redis
curl http://localhost:3000/health
curl http://localhost:3000/api/products

# Restart Redis and verify automatic reconnection
docker compose start redis
curl http://localhost:3000/health

# Stop MongoDB and verify 503 unhealthy status
docker compose stop mongo
curl -i http://localhost:3000/health

# Restart MongoDB
docker compose start mongo
```

---

## 13. How to Inspect Logs and Container Statistics

```bash
# Follow API, Redis, and MongoDB logs
docker compose logs -f api
docker compose logs -f redis
docker compose logs -f mongo

# Live CPU, memory, and network usage across containers
docker stats catalog-api catalog-redis catalog-mongo

# Inspect Redis memory usage, hit/miss stats, and eviction settings
docker compose exec redis redis-cli INFO memory
docker compose exec redis redis-cli INFO stats
docker compose exec redis redis-cli CONFIG GET maxmemory maxmemory-policy
```

---

## 14. Technical Decisions & Remaining Limitations

1. **Category-scoped `SCAN` + `UNLINK` invalidation**: Mutations unlink `catalog:product:<id>` and scan+unlink only `category=all` plus the affected product category (`SCAN` + `UNLINK`, never blocking `KEYS`), keeping unrelated category caches warm while avoiding complex version-counter eviction edge cases under `allkeys-lru`.
2. **In-process single-flight coalescing**: `runSingleFlight` prevents concurrent cache stampedes on a single API instance. Across multiple horizontal API replicas, each replica would still coalesce locally rather than using a distributed Redis lock.
3. **In-memory metrics**: `/api/metrics` counters reset on API container restart and are per-process rather than shared across multiple API replicas.

