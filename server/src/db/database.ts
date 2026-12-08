/// <reference path="../types/node-sqlite.d.ts" />
import fs from "fs"
import { DatabaseSync } from "node:sqlite"
import path from "path"
import { Pool, PoolClient } from "pg"
import { env } from "../config/env"
import { runPostgresMigrations, runSqliteMigrations } from "./migrations"

export interface DbClient {
	get: (
		sql: string,
		...params: unknown[]
	) => Promise<Record<string, unknown> | undefined>
	all: (
		sql: string,
		...params: unknown[]
	) => Promise<Record<string, unknown>[]>
	run: (sql: string, ...params: unknown[]) => Promise<{ changes: number }>
}

let sqliteInstance: DatabaseSync | null = null
let pgPool: Pool | null = null
let activeDialect: "postgres" | "sqlite" = "sqlite"

function toPgPlaceholders(sql: string): string {
	let index = 0
	return sql.replace(/\?/g, () => `$${++index}`)
}

function createSqliteClient(db: DatabaseSync): DbClient {
	return {
		async get(sql, ...params) {
			return db.prepare(sql).get(...params)
		},
		async all(sql, ...params) {
			return db.prepare(sql).all(...params)
		},
		async run(sql, ...params) {
			const res = db.prepare(sql).run(...params)
			return { changes: Number(res.changes || 0) }
		},
	}
}

function createPgClient(runner: Pool | PoolClient): DbClient {
	return {
		async get(sql, ...params) {
			const res = await runner.query(toPgPlaceholders(sql), params)
			return res.rows[0] as Record<string, unknown> | undefined
		},
		async all(sql, ...params) {
			const res = await runner.query(toPgPlaceholders(sql), params)
			return res.rows as Record<string, unknown>[]
		},
		async run(sql, ...params) {
			const res = await runner.query(toPgPlaceholders(sql), params)
			return { changes: res.rowCount || 0 }
		},
	}
}

export async function initDatabase(dbPathOverride?: string): Promise<void> {
	if (sqliteInstance || pgPool) return

	const usePostgres =
		Boolean(env.DATABASE_URL && env.DATABASE_URL.trim().length > 0) &&
		dbPathOverride !== ":memory:"

	if (usePostgres) {
		pgPool = new Pool({
			connectionString: env.DATABASE_URL,
			ssl: env.PG_SSL ? { rejectUnauthorized: false } : undefined,
			max: 15,
			idleTimeoutMillis: 30_000,
			connectionTimeoutMillis: 10_000,
		})
		await pgPool.query("SELECT 1")
		await runPostgresMigrations(pgPool)
		activeDialect = "postgres"
		return
	}

	const targetPath = dbPathOverride || env.DB_PATH
	if (targetPath !== ":memory:") {
		const resolved = path.resolve(targetPath)
		fs.mkdirSync(path.dirname(resolved), { recursive: true })
		sqliteInstance = new DatabaseSync(resolved)
	} else {
		sqliteInstance = new DatabaseSync(":memory:")
	}

	sqliteInstance.exec(`
		PRAGMA foreign_keys = ON;
		PRAGMA journal_mode = WAL;
		PRAGMA busy_timeout = 5000;
	`)

	runSqliteMigrations(sqliteInstance)
	activeDialect = "sqlite"
}

export function getDbDialect(): "postgres" | "sqlite" {
	return activeDialect
}

export function getDb(): DbClient {
	if (pgPool) {
		return createPgClient(pgPool)
	}
	if (sqliteInstance) {
		return createSqliteClient(sqliteInstance)
	}
	throw new Error("Database has not been initialized. Call initDatabase() first.")
}

export async function checkDatabaseHealth(): Promise<boolean> {
	try {
		await getDb().get("SELECT 1 AS ok")
		return true
	} catch {
		return false
	}
}

export async function withTransaction<T>(
	fn: (tx: DbClient) => Promise<T>,
): Promise<T> {
	if (pgPool) {
		const client = await pgPool.connect()
		try {
			await client.query("BEGIN")
			const result = await fn(createPgClient(client))
			await client.query("COMMIT")
			return result
		} catch (error) {
			await client.query("ROLLBACK").catch(() => {})
			throw error
		} finally {
			client.release()
		}
	}

	if (!sqliteInstance) {
		throw new Error("Database has not been initialized")
	}
	const sqlite = sqliteInstance
	sqlite.exec("BEGIN IMMEDIATE")
	try {
		const result = await fn(createSqliteClient(sqlite))
		sqlite.exec("COMMIT")
		return result
	} catch (error) {
		try {
			sqlite.exec("ROLLBACK")
		} catch {
			// Ignore rollback failure
		}
		throw error
	}
}

export async function closeDatabase(): Promise<void> {
	if (pgPool) {
		await pgPool.end()
		pgPool = null
	}
	if (sqliteInstance) {
		sqliteInstance.close()
		sqliteInstance = null
	}
}
