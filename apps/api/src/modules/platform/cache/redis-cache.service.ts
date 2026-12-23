import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ICacheProvider } from './cache.provider';
import { ConfigurationService } from '../configuration/configuration.service';
import Redis from 'ioredis';

@Injectable()
export class RedisCacheService
  implements ICacheProvider, OnModuleInit, OnModuleDestroy
{
  private client: Redis;
  private isOffline: boolean = false;

  constructor(private readonly config: ConfigurationService) {}

  onModuleInit() {
    if (process.env.REDIS_ENABLED !== 'true') {
      this.isOffline = true;
      return;
    }

    this.client = new Redis(this.config.redisUrl, {
      keyPrefix: 'jest:cache:',
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: 1000,
      retryStrategy(times) {
        return Math.min(times * 100, 3000);
      },
    });
    this.client.on('error', () => {
      this.isOffline = true;
    });
    this.client.on('connect', () => {
      this.isOffline = false;
    });
  }

  onModuleDestroy() {
    if (this.client) {
      this.client.disconnect();
    }
  }

  async get<T>(key: string): Promise<T | null> {
    if (this.isOffline || !this.client) return null;
    try {
      const data = await this.client.get(key);
      if (!data) return null;
      return JSON.parse(data) as T;
    } catch {
      return null;
    }
  }

  async set<T>(
    key: string,
    value: T,
    ttlSeconds: number = 3600,
  ): Promise<void> {
    if (this.isOffline || !this.client) return;
    try {
      const data = JSON.stringify(value);
      await this.client.set(key, data, 'EX', ttlSeconds);
    } catch {
      // Ignore cache write errors
    }
  }

  async delete(key: string): Promise<void> {
    if (this.isOffline || !this.client) return;
    try {
      await this.client.del(key);
    } catch {
      // Ignore cache deletion errors
    }
  }

  async clear(prefix: string): Promise<void> {
    if (this.isOffline || !this.client) return;
    try {
      let cursor = '0';
      const pattern = `jest:cache:${prefix}*`;
      do {
        const [nextCursor, keys] = await this.client.scan(
          cursor,
          'MATCH',
          pattern,
          'COUNT',
          100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          // Strip the global prefix since ioredis adds it automatically to operations,
          // while SCAN returns the FULL key including prefix.
          const strippedKeys = keys.map((k) => k.replace(/^jest:cache:/, ''));
          if (strippedKeys.length > 0) {
            await this.client.del(...strippedKeys);
          }
        }
      } while (cursor !== '0');
    } catch {
      // Ignore cache flush errors
    }
  }

  async ping(): Promise<number> {
    if (!this.client) return -1;
    try {
      const start = Date.now();
      await this.client.ping();
      return Date.now() - start;
    } catch {
      return -1;
    }
  }
}
