const messageKeys = {
	E_SCHEMA: 'mod_host_error_schema',
	E_UNSUPPORTED_API: 'mod_host_error_unsupported_api',
	E_CAPABILITY: 'mod_host_error_capability',
	E_DIGEST: 'mod_host_error_digest',
	E_TRUST: 'mod_host_error_trust',
	E_CONFLICT: 'mod_host_error_conflict',
	E_UNAUTHORIZED: 'mod_host_error_unauthorized',
	E_NOT_FOUND: 'mod_host_error_not_found',
	E_BUSY: 'mod_host_error_busy',
	E_STORAGE: 'mod_host_error_storage',
	E_ROLLBACK_UNAVAILABLE: 'mod_host_error_rollback_unavailable',
	E_SAFE_MODE: 'mod_host_error_safe_mode',
	E_NOT_PROCESS: 'mod_host_error_not_process',
	E_NOT_ACTIVE: 'mod_host_error_not_active',
	E_NOT_RUNNING: 'mod_host_error_not_running',
	E_UNSUPPORTED: 'mod_host_error_unsupported',
	E_DISABLED: 'mod_host_error_disabled',
	UNKNOWN: 'mod_host_error_unknown',
} as const;

export type ModHostError = keyof typeof messageKeys;

export function mapModHostError(error: unknown): ModHostError {
	return typeof error === 'string' && Object.hasOwn(messageKeys, error)
		? error as ModHostError
		: 'UNKNOWN';
}

export function modHostErrorMessageKey(code: ModHostError) {
	return messageKeys[code];
}
