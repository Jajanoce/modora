/**
 * Minimal AudioContext surface needed here (keeps the helper testable without a browser).
 */
export interface ResumableAudioContext {
	state: string;
	resume?: () => Promise<void>;
}

/**
 * WebKitGTK creates an AudioContext suspended when it is created after an `await` (the user
 * gesture is gone), and a suspended context feeds the microphone level analyser nothing, so
 * the level bars stay flat. Resume it explicitly. Best effort: a rejected resume never throws.
 */
export async function ensureAudioContextRunning(ctx: ResumableAudioContext): Promise<void> {
	if (ctx.state !== 'suspended' || typeof ctx.resume !== 'function') return;
	try {
		await ctx.resume();
	} catch {
		// autoplay policy refused: the level meter stays flat, recording itself is unaffected
	}
}
