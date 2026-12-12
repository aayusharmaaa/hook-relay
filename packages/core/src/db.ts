import mongoose from 'mongoose';

mongoose.set('strictQuery', true);

export async function connectDb(uri: string): Promise<typeof mongoose> {
  const conn = await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  // Build indexes up front so the unique constraints the design relies on exist before traffic.
  await Promise.all(Object.values(conn.models).map((m) => m.syncIndexes()));
  return conn;
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
}

export { mongoose };
