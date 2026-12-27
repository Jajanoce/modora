import {
	profileCatalogIndex,
	profileSettingsFingerprint,
	validateProfileSettings,
	type ModUiCurrentSettings,
	type ModUiProfileCatalogs,
	type ModUiProfileResult,
	type ModUiProfileSettings,
	type ModUiSettingsSnapshot,
} from './profile-settings.ts';
import type { ModUiStandbyState, ProfileStandbyController } from './profile-standby.ts';

export interface ProfileSettingsSource {
	readCatalogs(): ModUiProfileCatalogs;
	readCurrentSettings(): ModUiCurrentSettings;
	writeProfile(settings: ModUiProfileSettings): Promise<void> | void;
	standby: ProfileStandbyController;
}

export function readProfileSettingsSnapshot(source: ProfileSettingsSource): ModUiSettingsSnapshot {
	const currentSettings = source.readCurrentSettings();
	source.standby.syncFingerprint(profileSettingsFingerprint(currentSettings));
	return {
		currentSettings,
		standby: source.standby.snapshot(),
	};
}

export function readProfileStandbyState(source: ProfileSettingsSource): ModUiStandbyState {
	const currentSettings = source.readCurrentSettings();
	source.standby.syncFingerprint(profileSettingsFingerprint(currentSettings));
	return source.standby.snapshot();
}

export async function applyProfileSettings(
	input: unknown,
	source: ProfileSettingsSource
): Promise<ModUiProfileResult<ModUiSettingsSnapshot>> {
	try {
		const catalog = profileCatalogIndex(source.readCatalogs());
		const validation = validateProfileSettings(input, catalog);
		if (!validation.ok) return { status: 'invalid', message: validation.message };
		const settings = validation.value;
		await source.standby.apply(
			() => source.writeProfile(settings),
			() => profileSettingsFingerprint(source.readCurrentSettings())
		);
		const currentSettings = source.readCurrentSettings();
		return {
			status: 'ok',
			value: { currentSettings, standby: source.standby.snapshot() },
		};
	} catch {
		return { status: 'unavailable' };
	}
}
