import { isLinuxDesktop } from '../../utils/overlay-ready.ts';

/**
 * MediaRecorder container preference for speech-to-text.
 *
 * Default: mp4/m4a first for Safari/WKWebView, then webm for Chromium.
 * Linux desktop (WebKitGTK): `MediaRecorder.isTypeSupported('audio/mp4')` reports true but
 * the recorder produces 0 bytes (the GStreamer mp4 profile cannot be built), so webm/opus is
 * preferred there and mp4 is kept only as a last resort.
 */
export const RECORDER_MIME_TYPES_DEFAULT = [
	'audio/mp4',
	'audio/webm;codecs=opus',
	'audio/webm',
	'audio/ogg;codecs=opus'
];

export const RECORDER_MIME_TYPES_LINUX = [
	'audio/webm;codecs=opus',
	'audio/webm',
	'audio/ogg;codecs=opus',
	'audio/mp4'
];

export function pickRecorderMimeType(
	isTypeSupported: (type: string) => boolean,
	linuxDesktop: boolean = isLinuxDesktop()
): string | undefined {
	const types = linuxDesktop ? RECORDER_MIME_TYPES_LINUX : RECORDER_MIME_TYPES_DEFAULT;
	return types.find((type) => isTypeSupported(type));
}
