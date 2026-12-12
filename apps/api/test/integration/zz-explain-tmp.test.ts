// TEMPORARY: prints the query plans for GET /v1/event-types. Deleted after one run.
import { expect, it } from 'vitest';
import { Event, ingestEvent } from '@hookrelay/core';
import { useTestDb } from '../../../../packages/core/test/helpers/db.js';

useTestDb();

it('explains the event-types aggregations', async () => {
  await Event.syncIndexes();
  for (let i = 0; i < 300; i++) {
    await ingestEvent({ projectId: 'p1', idempotencyKey: `k${i}`, type: `t${i % 4}.x`, payload: {} });
  }
  const stages = (plan: unknown) => JSON.stringify(plan).match(/"stage":"[A-Z_]+"/g)?.join(' ');
  const indexes = (plan: unknown) => [...new Set(JSON.stringify(plan).match(/"indexName":"[^"]+"/g))].join(' ');
  const keysExamined = (plan: unknown) => JSON.stringify(plan).match(/"totalKeysExamined":\d+/g)?.join(' ');

  for (const q of [undefined, 't1']) {
    const typeFilter = q ? { type: { $regex: `^${q}` } } : {};
    const types = await Event.aggregate([
      { $match: { projectId: 'p1', ...typeFilter } },
      { $sort: { type: 1, _id: -1 } },
      { $group: { _id: '$type', lastSeenAt: { $first: '$createdAt' } } },
    ]).explain('executionStats');
    const recent = await Event.aggregate([
      { $match: { projectId: 'p1', createdAt: { $gte: new Date(Date.now() - 86_400_000) }, ...typeFilter } },
      { $group: { _id: '$type', n: { $sum: 1 } } },
    ]).explain('executionStats');
    console.log(`EXPLAIN q=${q ?? '-'} types:  ${stages(types)} | ${indexes(types)} | ${keysExamined(types)}`);
    console.log(`EXPLAIN q=${q ?? '-'} recent: ${stages(recent)} | ${indexes(recent)} | ${keysExamined(recent)}`);
  }
  expect(true).toBe(true);
});
