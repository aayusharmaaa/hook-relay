import { randomBytes } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { connectDb, disconnectDb, mongoose } from '../../src/db.js';

/**
 * Gives a test file its own empty database.
 * Uses MONGO_URL when set (CI runs a real MongoDB service container), otherwise starts an
 * in-memory MongoDB with mongodb-memory-server.
 */
export function useTestDb() {
  let memory: MongoMemoryServer | undefined;

  beforeAll(async () => {
    let base = process.env.MONGO_URL;
    if (!base) {
      memory = await MongoMemoryServer.create();
      base = memory.getUri();
    }
    const url = new URL(base);
    url.pathname = `/hookrelay_test_${randomBytes(4).toString('hex')}`;
    await connectDb(url.toString());
  });

  beforeEach(async () => {
    await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase().catch(() => undefined);
    await disconnectDb();
    await memory?.stop();
  });
}
