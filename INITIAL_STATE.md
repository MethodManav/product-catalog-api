# INITIAL_STATE.md — Baseline Brownfield Analysis

This document captures the exact initial state of `product-catalog-api` prior to investigating and fixing cache invalidation.

---

## 1. What Already Exists in the Application

- **REST API (`Express` + `TypeScript`)**:
  - `GET /api/products`: Paginated product listing (`page`, `limit`) with `category` and `isActive` filters.
  - `GET /api/products/:id`: Single product retrieval by ObjectId.
  - `POST /api/products`: Product creation with payload validation.
  - `PUT /api/products/:id`: Partial/full product update with validation.
  - `DELETE /api/products/:id`: Product removal.
  - Consistent response envelopes (`{ success, data, meta }` / `{ success, error }`), `X-Cache: HIT | MISS` response headers on read endpoints, and centralized error handling.
- **Database (`MongoDB` + `Mongoose`)**:
  - `Product` model in `src/models/Product.ts` with indexes on `category`, `isActive`, and `createdAt`.
  - Seed script (`scripts/seed.ts`) populating 25 realistic catalog items.
- **Cache (`Redis` via `ioredis`)**:
  - Cache-aside read wrapper (`src/services/cacheService.ts`) with `connectTimeout=1000ms`, `commandTimeout=500ms`, `enableOfflineQueue=false`, and automatic background reconnection.
  - Graceful fallback to MongoDB whenever Redis is stopped or errors out.
- **Observability & Tooling**:
  - `GET /health` reporting MongoDB and Redis connectivity (`healthy`, `degraded`, `unhealthy`).
  - `GET /api/metrics` and `POST /api/metrics/reset` exposing `cacheHits`, `cacheMisses`, `cacheErrors`, `cacheHitRate`, `mongoReads`, and `mongoWrites`.
  - Docker Compose setup (`api`, `mongo`, `redis` with `redis/redis.conf`), Vitest/Supertest tests, and an `autocannon` load-testing script (`scripts/load-test.ts`).

---

## 2. How the Initial Caching Implementation Works

- **Read path (`src/services/productService.ts`)**:
  - `getProductById(id)` checks `catalog:product:<id>` in Redis. On hit, it returns the cached `ProductDTO` and increments `cacheHits`. On miss, it queries MongoDB (`mongoReads++`), caches the DTO with `EX = REDIS_TTL_SECONDS` (default `300` seconds), and returns it.
  - `listProducts(query)` checks `catalog:products:list:page=<page>:limit=<limit>:category=<category|all>:active=<active|all>`. On hit, it returns cached `{ items, pagination }`. On miss, it queries MongoDB (`find` + `countDocuments`) and caches the result for `REDIS_TTL_SECONDS`.
- **Write path (`src/services/productService.ts`)**:
  - `createProduct`, `updateProduct`, and `deleteProduct` mutate MongoDB (`mongoWrites++`) and return the DTO directly. They do **not** interact with Redis.

---

## 3. Cache Invalidation Weaknesses Present

1. **Stale Product Detail After `PUT /api/products/:id`**
   - Updating a product in MongoDB leaves `catalog:product:<id>` untouched in Redis.
   - Subsequent `GET /api/products/:id` requests return the pre-update product until the 300-second TTL expires.

2. **Ghost Product Returned After `DELETE /api/products/:id`**
   - Deleting a product from MongoDB leaves `catalog:product:<id>` in Redis.
   - Subsequent `GET /api/products/:id` requests return `200 OK` with the deleted product instead of `404 NOT_FOUND`.

3. **Stale Paginated & Filtered Lists After `POST`, `PUT`, or `DELETE`**
   - Any cached `catalog:products:list:*` keys remain populated with outdated items, prices, stock counts, and `totalItems` metadata after catalog mutations.

---

## 4. How to Reproduce Each Weakness

All three weaknesses are automated as assertions in [`tests/products.cache.test.ts`](tests/products.cache.test.ts) and can also be reproduced manually against Docker Compose:

1. **Stale Update**:
   - `GET /api/products/<id>` (cache miss → stores item in Redis)
   - `PUT /api/products/<id>` with `{"price": 999.99}` (updates MongoDB only)
   - `GET /api/products/<id>` → returns `X-Cache: HIT` with the **old** price.
2. **Stale Delete**:
   - `GET /api/products/<id>` (cache miss → stores item in Redis)
   - `DELETE /api/products/<id>` (removes document from MongoDB)
   - `GET /api/products/<id>` → returns `200 OK` (`X-Cache: HIT`) instead of `404`.
3. **Stale List**:
   - `GET /api/products?page=1&limit=10` (cache miss → stores list in Redis)
   - `POST /api/products` with a new product (writes to MongoDB)
   - `GET /api/products?page=1&limit=10` → returns `X-Cache: HIT` with the old `totalItems` and without the new product.

---

## 5. Intentionally Unfinished Parts

- No `DEL` or `SCAN`-based invalidation helper is wired into write paths (`createProduct`, `updateProduct`, `deleteProduct`).
- No cache-key index or version/generation key is implemented for listing caches.
- `REDIS_TTL_SECONDS` is left at `300` seconds so staleness is long enough to observe and measure cleanly before choosing an improvement strategy.

---

## 6. What Can Be Investigated and Improved Next

During your recorded investigation, you can use this baseline to compare two concrete strategies under the same `scripts/load-test.ts` workload:

1. **Option A — Short TTL Caching (e.g., `REDIS_TTL_SECONDS=5`)**
   - Pros: Minimal code change, naturally bounds staleness to <= 5 seconds, avoids complex list-key invalidation.
   - Cons: Frequent cache expirations reduce hit rate and increase MongoDB read load; updates still remain stale for up to 5 seconds.

2. **Option B — Targeted Cache Invalidation on Write**
   - Delete `catalog:product:<id>` on `PUT`/`DELETE`, and invalidate listing keys (for example via `SCAN` + `DEL` on `catalog:products:list:*` or a list version key) on `POST`/`PUT`/`DELETE`.
   - Pros: Immediate freshness after mutations while keeping a longer TTL (e.g., `300`s) and high hit rate on read-heavy traffic.
   - Cons: Slightly higher write complexity and latency; list invalidation strategy must avoid blocking Redis (never use `KEYS` in production paths) and handle Redis failures safely.

**Acceptance Targets to Evaluate Against (Actual Measurements Needed)**:
- Maximum data staleness: `<= 5 seconds`
- API p95 latency at 50 concurrent requests: `< 250 ms`
- Cache hit rate: `>= 90%`

