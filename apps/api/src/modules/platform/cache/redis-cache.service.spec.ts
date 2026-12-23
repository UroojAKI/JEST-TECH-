import { RedisCacheService } from './redis-cache.service';
import { ConfigurationService } from '../configuration/configuration.service';

describe('RedisCacheService', () => {
  const originalRedisEnabled = process.env.REDIS_ENABLED;

  afterEach(() => {
    if (originalRedisEnabled === undefined) {
      delete process.env.REDIS_ENABLED;
    } else {
      process.env.REDIS_ENABLED = originalRedisEnabled;
    }
    jest.restoreAllMocks();
  });

  it('stays offline without creating a Redis connection when REDIS_ENABLED is not true', async () => {
    process.env.REDIS_ENABLED = 'false';
    const config = { redisUrl: 'redis://localhost:6379' } as ConfigurationService;
    const service = new RedisCacheService(config);

    service.onModuleInit();

    expect(await service.get('some-key')).toBeNull();
    expect(await service.ping()).toBe(-1);
  });

  it('uses cursor-based SCAN instead of KEYS in clear()', async () => {
    const config = { redisUrl: 'redis://localhost:6379' } as ConfigurationService;
    const service = new RedisCacheService(config);
    const mockClient = {
      scan: jest
        .fn()
        .mockResolvedValueOnce(['42', ['jest:cache:tenant:1:a', 'jest:cache:tenant:1:b']])
        .mockResolvedValueOnce(['0', ['jest:cache:tenant:1:c']]),
      del: jest.fn().mockResolvedValue(1),
      keys: jest.fn(),
    };

    (service as any).client = mockClient;
    (service as any).isOffline = false;

    await service.clear('tenant:1:');

    expect(mockClient.keys).not.toHaveBeenCalled();
    expect(mockClient.scan).toHaveBeenNthCalledWith(
      1,
      '0',
      'MATCH',
      'jest:cache:tenant:1:*',
      'COUNT',
      100,
    );
    expect(mockClient.scan).toHaveBeenNthCalledWith(
      2,
      '42',
      'MATCH',
      'jest:cache:tenant:1:*',
      'COUNT',
      100,
    );
    expect(mockClient.del).toHaveBeenNthCalledWith(1, 'tenant:1:a', 'tenant:1:b');
    expect(mockClient.del).toHaveBeenNthCalledWith(2, 'tenant:1:c');
  });
});
