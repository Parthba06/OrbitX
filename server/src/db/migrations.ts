/// <reference path="../types/node-sqlite.d.ts" />
import { DatabaseSync } from "node:sqlite"
import { Pool } from "pg"

interface SqliteMigration {
	id: string
	up: (db: DatabaseSync) => void
}

interface PgMigration {
	id: string
	upSql: string
}

const sqliteMigrations: SqliteMigration[] = [
	{
		id: "001_initial_schema",
		up: (db) => {
			db.exec(`
				CREATE TABLE IF NOT EXISTS users (
					id TEXT PRIMARY KEY,
					username TEXT NOT NULL UNIQUE COLLATE NOCASE,
					email TEXT NOT NULL UNIQUE COLLATE NOCASE,
					password_hash TEXT NOT NULL,
					email_verified INTEGER NOT NULL DEFAULT 0,
					email_verification_token_hash TEXT,
					email_verification_expires_at TEXT,
					failed_login_attempts INTEGER NOT NULL DEFAULT 0,
					locked_until TEXT,
					created_at TEXT NOT NULL,
					updated_at TEXT NOT NULL
				);

				CREATE TABLE IF NOT EXISTS refresh_tokens (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL,
					token_hash TEXT NOT NULL UNIQUE,
					family_id TEXT NOT NULL,
					expires_at TEXT NOT NULL,
					revoked_at TEXT,
					replaced_by_token_id TEXT,
					created_at TEXT NOT NULL,
					FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
				);
				CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id);
				CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family_id ON refresh_tokens(family_id);

				CREATE TABLE IF NOT EXISTS revoked_access_tokens (
					jti TEXT PRIMARY KEY,
					expires_at TEXT NOT NULL
				);
				CREATE INDEX IF NOT EXISTS idx_revoked_access_expires ON revoked_access_tokens(expires_at);

				CREATE TABLE IF NOT EXISTS password_reset_tokens (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL,
					token_hash TEXT NOT NULL UNIQUE,
					expires_at TEXT NOT NULL,
					used_at TEXT,
					created_at TEXT NOT NULL,
					FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
				);
				CREATE INDEX IF NOT EXISTS idx_password_reset_user_id ON password_reset_tokens(user_id);

				CREATE TABLE IF NOT EXISTS rooms (
					id TEXT PRIMARY KEY,
					room_code TEXT NOT NULL UNIQUE,
					name TEXT NOT NULL,
					owner_id TEXT NOT NULL,
					status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CLOSED', 'DELETED')),
					allow_join_requests INTEGER NOT NULL DEFAULT 1,
					file_structure_json TEXT NOT NULL,
					drawing_snapshot_json TEXT,
					created_at TEXT NOT NULL,
					updated_at TEXT NOT NULL,
					FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
				);
				CREATE INDEX IF NOT EXISTS idx_rooms_owner_id ON rooms(owner_id);
				CREATE INDEX IF NOT EXISTS idx_rooms_status ON rooms(status);

				CREATE TABLE IF NOT EXISTS room_members (
					id TEXT PRIMARY KEY,
					room_id TEXT NOT NULL,
					user_id TEXT NOT NULL,
					role TEXT NOT NULL CHECK (role IN ('ADMIN', 'MODERATOR', 'MEMBER')),
					status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'REMOVED', 'REVOKED')),
					joined_at TEXT NOT NULL,
					updated_at TEXT NOT NULL,
					FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
					FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
					UNIQUE (room_id, user_id)
				);
				CREATE INDEX IF NOT EXISTS idx_room_members_room_id ON room_members(room_id);
				CREATE INDEX IF NOT EXISTS idx_room_members_user_id ON room_members(user_id);

				CREATE TABLE IF NOT EXISTS join_requests (
					id TEXT PRIMARY KEY,
					room_id TEXT NOT NULL,
					user_id TEXT NOT NULL,
					status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED')),
					requested_at TEXT NOT NULL,
					reviewed_at TEXT,
					reviewed_by TEXT,
					FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
					FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
					FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
				);
				CREATE INDEX IF NOT EXISTS idx_join_requests_room_id ON join_requests(room_id);
				CREATE INDEX IF NOT EXISTS idx_join_requests_user_id ON join_requests(user_id);
				CREATE UNIQUE INDEX IF NOT EXISTS idx_join_requests_unique_pending
					ON join_requests(room_id, user_id)
					WHERE status = 'PENDING';

				CREATE TABLE IF NOT EXISTS room_invitations (
					id TEXT PRIMARY KEY,
					room_id TEXT NOT NULL,
					token_hash TEXT NOT NULL UNIQUE,
					expires_at TEXT NOT NULL,
					revoked_at TEXT,
					created_by TEXT NOT NULL,
					created_at TEXT NOT NULL,
					FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
					FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
				);
				CREATE INDEX IF NOT EXISTS idx_room_invitations_room_id ON room_invitations(room_id);

				CREATE TABLE IF NOT EXISTS chat_messages (
					id TEXT PRIMARY KEY,
					room_id TEXT NOT NULL,
					user_id TEXT NOT NULL,
					username TEXT NOT NULL,
					message TEXT NOT NULL,
					deleted_at TEXT,
					deleted_by TEXT,
					created_at TEXT NOT NULL,
					FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
					FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
					FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL
				);
				CREATE INDEX IF NOT EXISTS idx_chat_messages_room_created ON chat_messages(room_id, created_at);

				CREATE TABLE IF NOT EXISTS notifications (
					id TEXT PRIMARY KEY,
					user_id TEXT NOT NULL,
					room_id TEXT,
					type TEXT NOT NULL,
					message TEXT NOT NULL,
					metadata_json TEXT,
					is_read INTEGER NOT NULL DEFAULT 0,
					created_at TEXT NOT NULL,
					FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
					FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
				);
				CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read, created_at);

				CREATE TABLE IF NOT EXISTS audit_logs (
					id TEXT PRIMARY KEY,
					actor_id TEXT,
					room_id TEXT,
					action TEXT NOT NULL,
					target_user_id TEXT,
					metadata_json TEXT,
					created_at TEXT NOT NULL,
					FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
					FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
					FOREIGN KEY (target_user_id) REFERENCES users(id) ON DELETE SET NULL
				);
				CREATE INDEX IF NOT EXISTS idx_audit_logs_room_created ON audit_logs(room_id, created_at);
				CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_id, created_at);
			`)
		},
	},
	{
		id: "002_room_documents",
		up: (db) => {
			db.exec(`
				CREATE TABLE IF NOT EXISTS room_documents (
					document_id TEXT PRIMARY KEY,
					room_id TEXT NOT NULL,
					file_id TEXT NOT NULL,
					yjs_state BLOB NOT NULL,
					updated_at TEXT NOT NULL,
					FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
				);
				CREATE INDEX IF NOT EXISTS idx_room_documents_room_id ON room_documents(room_id);
			`)
		},
	},
]

const postgresMigrations: PgMigration[] = [
	{
		id: "001_initial_schema",
		upSql: `
			CREATE TABLE IF NOT EXISTS users (
				id TEXT PRIMARY KEY,
				username TEXT NOT NULL,
				email TEXT NOT NULL,
				password_hash TEXT NOT NULL,
				email_verified INTEGER NOT NULL DEFAULT 0,
				email_verification_token_hash TEXT,
				email_verification_expires_at TEXT,
				failed_login_attempts INTEGER NOT NULL DEFAULT 0,
				locked_until TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			);
			CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username));
			CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));

			CREATE TABLE IF NOT EXISTS refresh_tokens (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				token_hash TEXT NOT NULL UNIQUE,
				family_id TEXT NOT NULL,
				expires_at TEXT NOT NULL,
				revoked_at TEXT,
				replaced_by_token_id TEXT,
				created_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id ON refresh_tokens(user_id);
			CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family_id ON refresh_tokens(family_id);

			CREATE TABLE IF NOT EXISTS revoked_access_tokens (
				jti TEXT PRIMARY KEY,
				expires_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_revoked_access_expires ON revoked_access_tokens(expires_at);

			CREATE TABLE IF NOT EXISTS password_reset_tokens (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				token_hash TEXT NOT NULL UNIQUE,
				expires_at TEXT NOT NULL,
				used_at TEXT,
				created_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_password_reset_user_id ON password_reset_tokens(user_id);

			CREATE TABLE IF NOT EXISTS rooms (
				id TEXT PRIMARY KEY,
				room_code TEXT NOT NULL UNIQUE,
				name TEXT NOT NULL,
				owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'CLOSED', 'DELETED')),
				allow_join_requests INTEGER NOT NULL DEFAULT 1,
				file_structure_json TEXT NOT NULL,
				drawing_snapshot_json TEXT,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_rooms_owner_id ON rooms(owner_id);
			CREATE INDEX IF NOT EXISTS idx_rooms_status ON rooms(status);

			CREATE TABLE IF NOT EXISTS room_members (
				id TEXT PRIMARY KEY,
				room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				role TEXT NOT NULL CHECK (role IN ('ADMIN', 'MODERATOR', 'MEMBER')),
				status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'REMOVED', 'REVOKED')),
				joined_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				UNIQUE (room_id, user_id)
			);
			CREATE INDEX IF NOT EXISTS idx_room_members_room_id ON room_members(room_id);
			CREATE INDEX IF NOT EXISTS idx_room_members_user_id ON room_members(user_id);

			CREATE TABLE IF NOT EXISTS join_requests (
				id TEXT PRIMARY KEY,
				room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED')),
				requested_at TEXT NOT NULL,
				reviewed_at TEXT,
				reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL
			);
			CREATE INDEX IF NOT EXISTS idx_join_requests_room_id ON join_requests(room_id);
			CREATE INDEX IF NOT EXISTS idx_join_requests_user_id ON join_requests(user_id);
			CREATE UNIQUE INDEX IF NOT EXISTS idx_join_requests_unique_pending
				ON join_requests(room_id, user_id)
				WHERE status = 'PENDING';

			CREATE TABLE IF NOT EXISTS room_invitations (
				id TEXT PRIMARY KEY,
				room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
				token_hash TEXT NOT NULL UNIQUE,
				expires_at TEXT NOT NULL,
				revoked_at TEXT,
				created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				created_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_room_invitations_room_id ON room_invitations(room_id);

			CREATE TABLE IF NOT EXISTS chat_messages (
				id TEXT PRIMARY KEY,
				room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				username TEXT NOT NULL,
				message TEXT NOT NULL,
				deleted_at TEXT,
				deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
				created_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_chat_messages_room_created ON chat_messages(room_id, created_at);

			CREATE TABLE IF NOT EXISTS notifications (
				id TEXT PRIMARY KEY,
				user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
				room_id TEXT REFERENCES rooms(id) ON DELETE CASCADE,
				type TEXT NOT NULL,
				message TEXT NOT NULL,
				metadata_json TEXT,
				is_read INTEGER NOT NULL DEFAULT 0,
				created_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read, created_at);

			CREATE TABLE IF NOT EXISTS audit_logs (
				id TEXT PRIMARY KEY,
				actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
				room_id TEXT REFERENCES rooms(id) ON DELETE CASCADE,
				action TEXT NOT NULL,
				target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
				metadata_json TEXT,
				created_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_audit_logs_room_created ON audit_logs(room_id, created_at);
			CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_id, created_at);
		`,
	},
	{
		id: "002_room_documents",
		upSql: `
			CREATE TABLE IF NOT EXISTS room_documents (
				document_id TEXT PRIMARY KEY,
				room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
				file_id TEXT NOT NULL,
				yjs_state BYTEA NOT NULL,
				updated_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS idx_room_documents_room_id ON room_documents(room_id);
		`,
	},
]

export function runSqliteMigrations(db: DatabaseSync): void {
	db.exec(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			id TEXT PRIMARY KEY,
			applied_at TEXT NOT NULL
		);
	`)

	const appliedRows = db.prepare("SELECT id FROM schema_migrations").all()
	const appliedIds = new Set(appliedRows.map((row) => String(row.id)))

	for (const migration of sqliteMigrations) {
		if (appliedIds.has(migration.id)) continue
		db.exec("BEGIN IMMEDIATE")
		try {
			migration.up(db)
			db.prepare(
				"INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)",
			).run(migration.id, new Date().toISOString())
			db.exec("COMMIT")
		} catch (error) {
			try {
				db.exec("ROLLBACK")
			} catch {
				// Ignore rollback failure
			}
			throw error
		}
	}
}

export async function runPostgresMigrations(pool: Pool): Promise<void> {
	await pool.query(`
		CREATE TABLE IF NOT EXISTS schema_migrations (
			id TEXT PRIMARY KEY,
			applied_at TEXT NOT NULL
		);
	`)

	const appliedRes = await pool.query("SELECT id FROM schema_migrations")
	const appliedIds = new Set(appliedRes.rows.map((row) => String(row.id)))

	for (const migration of postgresMigrations) {
		if (appliedIds.has(migration.id)) continue
		const client = await pool.connect()
		try {
			await client.query("BEGIN")
			await client.query(migration.upSql)
			await client.query(
				"INSERT INTO schema_migrations (id, applied_at) VALUES ($1, $2)",
				[migration.id, new Date().toISOString()],
			)
			await client.query("COMMIT")
		} catch (error) {
			await client.query("ROLLBACK").catch(() => {})
			throw error
		} finally {
			client.release()
		}
	}
}
