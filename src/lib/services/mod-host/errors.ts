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
	E_NOT_SCREEN: 'mod_host_error_not_screen',
	E_ACTION_UNDECLARED: 'mod_host_error_action_undeclared',
	E_REVISION: 'mod_host_error_revision',
	E_DATA_INCOMPATIBLE: 'mod_host_error_data_incompatible',
	E_RECORD_FIELD: 'mod_host_error_record_field',
	E_RECORD_VALUE: 'mod_host_error_record_value',
	E_RECORD_REQUIRED: 'mod_host_error_record_required',
	E_RECORD_MISSING: 'mod_host_error_record_missing',
	E_RECORD_LIMIT: 'mod_host_error_record_limit',
	E_RECORD_ID: 'mod_host_error_record_id',
	E_RECORD_JSON: 'mod_host_error_record_json',
	E_RECORD_SCHEMA: 'mod_host_error_record_schema',
	E_RECORD_REVISION: 'mod_host_error_record_revision',
	E_RECORD_SELECTION: 'mod_host_error_record_selection',
	E_RECORD_PATH: 'mod_host_error_record_path',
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
