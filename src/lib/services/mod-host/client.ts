import { mapModHostError } from './errors.ts';
import type { ModHostError } from './errors.ts';
import type { BubbleProjection, CompanionView, ImportCandidate, ModHostSnapshot, ModSettings, ProcessStatusEntry, ProcessView, RecordWrite, ScreenView } from './types.ts';

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export type ModHostResult<T> =
	| { status: 'ok'; value: T }
	| { status: 'unavailable' }
	| { status: 'error'; code: ModHostError };

export function createModHostClient(injectedInvoke?: Invoke) {
	async function call<T>(command: string, args?: Record<string, unknown>): Promise<ModHostResult<T>> {
		try {
			let invoke = injectedInvoke;
			if (!invoke) {
				if (typeof window === 'undefined') return { status: 'unavailable' };
				const native = await import('@tauri-apps/api/core');
				if (!native.isTauri()) return { status: 'unavailable' };
				invoke = native.invoke;
			}
			return { status: 'ok', value: await invoke(command, args) as T };
		} catch (error) {
			return { status: 'error', code: mapModHostError(error) };
		}
	}
	return {
		getSnapshot: () => call<ModHostSnapshot>('mod_host_get_snapshot'),
		list: () => call<ModHostSnapshot>('mod_host_list'),
		projection: () => call<BubbleProjection>('mod_host_projection'),
		companionView: () => call<CompanionView>('mod_host_companion_view'),
		inspectImport: (path: string) => call<ImportCandidate>('mod_host_inspect_import', { path }),
		approveImport: (path: string, expectedRevision: number, expectedDigest: string) =>
			call<ModHostSnapshot>('mod_host_approve_import', { path, expectedRevision, expectedDigest }),
		install: (path: string, expectedRevision: number, expectedDigest: string) =>
			call<ModHostSnapshot>('mod_host_install', { path, expectedRevision, expectedDigest }),
		update: (path: string, expectedRevision: number, expectedDigest: string, capabilityConsent: boolean) =>
			call<ModHostSnapshot>('mod_host_update', { path, expectedRevision, expectedDigest, capabilityConsent }),
		activate: (id: string, expectedRevision: number) => call<ModHostSnapshot>('mod_host_activate', { id, expectedRevision }),
		deactivate: (id: string, expectedRevision: number) => call<ModHostSnapshot>('mod_host_deactivate', { id, expectedRevision }),
		rollback: (id: string, expectedRevision: number) => call<ModHostSnapshot>('mod_host_rollback', { id, expectedRevision }),
		uninstall: (id: string, expectedRevision: number) => call<ModHostSnapshot>('mod_host_uninstall', { id, expectedRevision }),
		setSettings: (id: string, settings: ModSettings, expectedRevision: number) =>
			call<ModHostSnapshot>('mod_host_set_settings', { id, settings, expectedRevision }),
		purge: (id: string, expectedRevision: number, confirmed: boolean) =>
			call<ModHostSnapshot>('mod_host_purge', { id, expectedRevision, confirmed }),
		revoke: (id: string, expectedRevision: number) => call<ModHostSnapshot>('mod_host_revoke', { id, expectedRevision }),
		processStart: (id: string) => call<ProcessView>('mod_host_process_start', { id }),
		processStop: (id: string) => call<ProcessView>('mod_host_process_stop', { id }),
		processPause: (id: string) => call<ProcessView>('mod_host_process_pause', { id }),
		processResume: (id: string) => call<ProcessView>('mod_host_process_resume', { id }),
		processStatus: () => call<{ processes: ProcessStatusEntry[] }>('mod_host_process_status'),
		screenLoad: (id: string, screenId?: string) =>
			call<ScreenView>('mod_host_screen_load', screenId === undefined ? { id } : { id, screenId }),
		screenCreate: (id: string, screenId: string, expectedRevision: number, values: Record<string, unknown>) =>
			call<RecordWrite>('mod_host_screen_create', { id, screenId, expectedRevision, values }),
		screenEdit: (id: string, screenId: string, expectedRevision: number, recordId: string, values: Record<string, unknown>) =>
			call<RecordWrite>('mod_host_screen_edit', { id, screenId, expectedRevision, recordId, values }),
		screenDelete: (id: string, screenId: string, expectedRevision: number, recordId: string) =>
			call<RecordWrite>('mod_host_screen_delete', { id, screenId, expectedRevision, recordId }),
		screenSelect: (id: string, screenId: string, expectedRevision: number, recordId: string) =>
			call<RecordWrite>('mod_host_screen_select', { id, screenId, expectedRevision, recordId }),
	};
}
