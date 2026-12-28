import { ANIMATION_ID_PATTERN } from '../../stores/animation-library-parser.ts';
import type { ModUiProfileResult } from './profile-settings.ts';

export interface PreviewableAnimation {
	id: string;
	url?: string | null;
}

export interface AnimationPreviewDeps {
	lookup(id: string): PreviewableAnimation | null | undefined;
	setCurrentAnimation(url: string): void;
	goto(path: string): void | Promise<void>;
	appPath: string;
}

export interface ModUiAnimationPreview {
	id: string;
}

const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;
const MAX_ID_LENGTH = 255;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalid(message: string): ModUiProfileResult<ModUiAnimationPreview> {
	return { status: 'invalid', message };
}

export function sanitizeAnimationPreview(value: unknown): ModUiAnimationPreview | null {
	if (!isRecord(value) || typeof value.id !== 'string' || !ANIMATION_ID_PATTERN.test(value.id)) return null;
	return { id: value.id };
}

export function previewAnimation(
	input: unknown,
	deps: AnimationPreviewDeps,
): ModUiProfileResult<ModUiAnimationPreview> {
	if (!isRecord(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'id')) {
		return invalid('Animation id must be a string');
	}
	const id = input.id;
	if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH || CONTROL_CHARACTER.test(id)) {
		return invalid('Animation id must be a string');
	}
	if (!ANIMATION_ID_PATTERN.test(id)) return invalid('Animation id is invalid');
	const entry = deps.lookup(id);
	if (!entry || entry.id !== id) return invalid(`Unknown animation id: ${id}`);
	const url = entry.url;
	if (typeof url !== 'string' || url.trim().length === 0) {
		return invalid(`Animation has no playable url: ${id}`);
	}
	deps.setCurrentAnimation(url);
	void deps.goto(deps.appPath);
	return { status: 'ok', value: { id: entry.id } };
}
