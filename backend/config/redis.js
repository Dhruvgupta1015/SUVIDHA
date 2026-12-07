import Redis from 'ioredis';
import * as Sentry from '@sentry/node';
import logger from '../utils/logger.js';

const REDIS_CONNECT_TIMEOUT_MS = 5000;
const REDIS_COMMAND_TIMEOUT_MS = 5000;
const MAX_REDIS_RETRIES = 5;

const getRedisUrl = () => process.env.REDIS_URL || process.env.REDIS_URI || '';

const maskRedisUrl = (url) => {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = '***';
    return parsed.toString();
  } catch {
    return '[invalid-redis-url]';
  }
};

const createRedisOptions = () => ({
  connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
  commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
  maxRetriesPerRequest: 2,
  retryStrategy: (times) => {
    if (times > MAX_REDIS_RETRIES) {
      logger.error(`[Redis] Max retry limit (${MAX_REDIS_RETRIES}) reached. Stopping reconnect attempts.`);
      return null;
    }
    const delay = Math.min(times * 500, 2000);
    logger.warn(`[Redis] Reconnecting attempt ${times}/${MAX_REDIS_RETRIES} in ${delay}ms...`);
    return delay;
  }
});

const attachRedisListeners = (client, label = 'Primary') => {
  client.on('connect', () => {
    logger.info(`[Redis:${label}] Connected to Redis cache`);
  });

  client.on('ready', () => {
    logger.info(`[Redis:${label}] Client ready to accept commands`);
  });

  client.on('error', (err) => {
    // Always handle 'error' so ioredis never crashes the Node process
    logger.error(`[Redis:${label}] Client error: ${err?.message || err}`);
    if (process.env.SENTRY_DSN) Sentry.captureException(err);
  });

  client.on('close', () => {
    logger.warn(`[Redis:${label}] Connection closed`);
  });

  client.on('end', () => {
    logger.warn(`[Redis:${label}] Connection ended (no further reconnects)`);
  });
};

// Simple in-memory fallback mimicking basic Redis operations for robust local dev
class MockRedis {
  constructor() {
    this.isMock = true;
    this.store = new Map();
  }
  
  async get(key) {
    const item = this.store.get(key);
    if (!item) return null;
    if (item.expiry && Date.now() > item.expiry) {
      this.store.delete(key);
      return null;
    }
    return item.value;
  }
  
  async setex(key, seconds, value) {
    this.store.set(key, { value: value.toString(), expiry: Date.now() + (seconds * 1000) });
    return 'OK';
  }

  // ioredis uses setEx or setex (lowercase) depending on versions, fallback to support both
  async setEx(key, seconds, value) {
    return this.setex(key, seconds, value);
  }
  
  async incr(key) {
    const val = await this.get(key);
    const newVal = val ? parseInt(val) + 1 : 1;
    const current = this.store.get(key);
    this.store.set(key, { 
      value: newVal.toString(), 
      expiry: current?.expiry || (Date.now() + 3600000) 
    });
    return newVal;
  }
  
  async del(key) {
    const existed = this.store.has(key);
    this.store.delete(key);
    return existed ? 1 : 0;
  }

  async lpush(key, ...values) {
    const current = this.store.get(key) ? JSON.parse(this.store.get(key).value) : [];
    current.unshift(...values);
    this.store.set(key, { value: JSON.stringify(current) });
    return current.length;
  }

  async ltrim(key, start, stop) {
    let current = this.store.get(key) ? JSON.parse(this.store.get(key).value) : [];
    current = current.slice(start, stop === -1 ? undefined : stop + 1);
    this.store.set(key, { value: JSON.stringify(current) });
    return 'OK';
  }

  // Stub pubsub events so adapter doesn't crash on mock
  on() {}
  subscribe() {}
  publish() {}
}

let redisClient = null;

/**
 * Main initializer for standard cache operations.
 * Reads REDIS_URL (Render Key Value standard) or falls back to REDIS_URI.
 */
export const initRedis = () => {
  const redisUrl = getRedisUrl();
  const sourceVar = process.env.REDIS_URL ? 'REDIS_URL' : (process.env.REDIS_URI ? 'REDIS_URI' : null);

  if (redisUrl) {
    try {
      logger.info(`[Redis] Initializing client from ${sourceVar} (${maskRedisUrl(redisUrl)})`);
      const client = new Redis(redisUrl, createRedisOptions());
      attachRedisListeners(client, 'Primary');
      redisClient = client;
      return;
    } catch (err) {
      logger.error(`[Redis] Initialization failed (${err.message}). Falling back to in-memory store.`);
      if (process.env.SENTRY_DSN) Sentry.captureException(err);
    }
  } else {
    logger.warn('[Redis] Neither REDIS_URL nor REDIS_URI is set. Using in-memory fallback.');
  }

  redisClient = new MockRedis();
};

/**
 * Returns the primary Redis client.
 */
export const getRedis = () => {
  if (!redisClient) {
    redisClient = new MockRedis();
  }
  return redisClient;
};

/**
 * Returns whether the active Redis client is the in-memory mock fallback.
 */
export const isMockRedis = () => {
  return !redisClient || Boolean(redisClient.isMock);
};

/**
 * Returns current Redis connection metadata without throwing or blocking.
 */
export const getRedisStatus = () => {
  if (isMockRedis()) {
    return { mode: 'mock', status: 'mock', ready: false };
  }
  const status = redisClient.status || 'unknown';
  return {
    mode: 'redis',
    status,
    ready: status === 'ready'
  };
};

/**
 * Returns a new Redis client specifically for Pub/Sub or scaling adapters.
 */
export const createRedisClient = () => {
  const redisUrl = getRedisUrl();
  if (redisUrl) {
    try {
      const client = new Redis(redisUrl, createRedisOptions());
      attachRedisListeners(client, 'PubSub');
      return client;
    } catch (err) {
      logger.error(`[Redis:PubSub] Initialization failed: ${err.message}`);
      if (process.env.SENTRY_DSN) Sentry.captureException(err);
    }
  }
  return new MockRedis();
};
