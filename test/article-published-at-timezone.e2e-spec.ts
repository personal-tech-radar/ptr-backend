import { Client } from 'pg';

describe('article publishedAt timezone persistence (database integration)', () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({
      host: process.env.DB_HOST ?? '127.0.0.1',
      port: Number(process.env.DB_PORT ?? 5432),
      user: process.env.DB_USER ?? 'postgres',
      password: process.env.DB_PASSWORD ?? 'postgres',
      database: process.env.DB_NAME ?? 'ptr',
    });
    await client.connect();
    await client.query('BEGIN');
    await client.query(`SET LOCAL TIME ZONE 'Asia/Tbilisi'`);
    await client.query(`
      CREATE TEMP TABLE timezone_article_fixture (
        id integer PRIMARY KEY,
        "publishedAt" timestamp without time zone
      ) ON COMMIT DROP
    `);
  });

  afterAll(async () => {
    await client.query('ROLLBACK');
    await client.end();
  });

  it('converts legacy UTC wall-clock values and keeps JS Date instants eligible in feed and digest windows', async () => {
    const legacyWallClock = '2026-12-09 12:00:00.000';
    const expectedLegacyInstant = Date.parse(`${legacyWallClock.replace(' ', 'T')}Z`);
    await client.query(`INSERT INTO timezone_article_fixture (id, "publishedAt") VALUES (1, $1)`, [legacyWallClock]);

    await client.query(`
      ALTER TABLE timezone_article_fixture
      ALTER COLUMN "publishedAt" TYPE timestamp with time zone
      USING "publishedAt" AT TIME ZONE 'UTC'
    `);

    const absoluteDate = new Date('2026-12-09T15:00:00.000Z');
    await client.query(`INSERT INTO timezone_article_fixture (id, "publishedAt") VALUES (2, $1)`, [absoluteDate]);

    const persisted = await client.query<{ id: number; epoch: string }>(
      `SELECT id, EXTRACT(EPOCH FROM "publishedAt") * 1000 AS epoch
       FROM timezone_article_fixture ORDER BY id`,
    );
    expect(Number(persisted.rows[0].epoch)).toBe(expectedLegacyInstant);
    expect(Number(persisted.rows[1].epoch)).toBe(absoluteDate.getTime());

    const fromDate = new Date('2026-12-09T14:00:00.000Z');
    const toDate = new Date('2026-12-09T16:00:00.000Z');
    for (const label of ['feed', 'digest']) {
      const eligible = await client.query(
        `SELECT id FROM timezone_article_fixture
         WHERE "publishedAt" >= $1 AND "publishedAt" < $2
         ORDER BY id`,
        [fromDate, toDate],
      );
      expect({ label, ids: eligible.rows.map((row) => row.id) }).toEqual({ label, ids: [2] });
    }
  });
});
