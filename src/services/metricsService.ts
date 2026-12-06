export interface MetricsSnapshot {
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

class MetricsService {
  private cacheHits = 0;
  private cacheMisses = 0;
  private cacheErrors = 0;
  private mongoReads = 0;
  private mongoWrites = 0;

  recordCacheHit(): void {
    this.cacheHits += 1;
  }

  recordCacheMiss(): void {
    this.cacheMisses += 1;
  }

  recordCacheError(): void {
    this.cacheErrors += 1;
  }

  recordMongoRead(): void {
    this.mongoReads += 1;
  }

  recordMongoWrite(): void {
    this.mongoWrites += 1;
  }

  reset(): void {
    this.cacheHits = 0;
    this.cacheMisses = 0;
    this.cacheErrors = 0;
    this.mongoReads = 0;
    this.mongoWrites = 0;
  }

  getSnapshot(redisConnected: boolean, mongoConnected: boolean): MetricsSnapshot {
    const totalCacheLookups = this.cacheHits + this.cacheMisses;
    const cacheHitRate =
      totalCacheLookups > 0
        ? Number(((this.cacheHits / totalCacheLookups) * 100).toFixed(2))
        : 0;

    return {
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      cacheErrors: this.cacheErrors,
      cacheHitRate,
      mongoReads: this.mongoReads,
      mongoWrites: this.mongoWrites,
      redisConnected,
      mongoConnected,
      uptimeSeconds: Number(process.uptime().toFixed(2)),
    };
  }
}

export const metricsService = new MetricsService();

