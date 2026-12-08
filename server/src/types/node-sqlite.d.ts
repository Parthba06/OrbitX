declare module "node:sqlite" {
	export interface StatementResultingChanges {
		changes: number | bigint
		lastInsertRowid: number | bigint
	}

	export interface StatementSync {
		run(...namedParameters: unknown[]): StatementResultingChanges
		get(...namedParameters: unknown[]): Record<string, unknown> | undefined
		all(...namedParameters: unknown[]): Record<string, unknown>[]
	}

	export class DatabaseSync {
		constructor(location: string, options?: { open?: boolean; readOnly?: boolean })
		exec(sql: string): void
		prepare(sql: string): StatementSync
		close(): void
	}
}
