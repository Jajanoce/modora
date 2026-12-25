import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('every companion message key exists in every locale', () => {
	const keys = [
		'mod_host_companion_label', 'mod_host_companion_desc', 'mod_host_companion_apply', 'mod_host_companion_clear', 'mod_host_companion_status_applied', 'mod_host_companion_status_not_applied',
		'mod_host_companion_status_pending_apply', 'mod_host_companion_status_pending_clear', 'mod_host_companion_owner', 'mod_host_companion_takeover_prompt', 'mod_host_companion_takeover_confirm',
		'mod_host_companion_warning_snapshot', 'mod_host_companion_warning_voice', 'mod_host_companion_warning_animation', 'mod_host_companion_warning_pose', 'mod_host_companion_warning_avatar', 'mod_host_companion_warning_asset',
	];
	for (const locale of ['en', 'ja']) {
		const messages = JSON.parse(readFileSync(new URL(`../../messages/${locale}.json`, import.meta.url), 'utf8'));
		for (const key of keys) expect(typeof messages[key] === 'string' && messages[key].trim().length > 0, `${locale}:${key}`).toBe(true);
	}
});
