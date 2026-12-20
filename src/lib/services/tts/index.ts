import type { TTSProvider } from '$lib/types';

// Common TTS options interface
export interface TTSOptions {
	provider: TTSProvider;
	apiKey?: string;
	voiceId?: string;
	model?: string;
	baseUrl?: string;
	speed?: number;
	volume?: number;
	/** Primary language for multilingual TTS. */
	language?: string;
	/** Natural-language description of the synthetic voice (OmniVoice). */
	instructions?: string;
	/** OmniVoice synthesis quality steps. */
	numStep?: number;
	/** OmniVoice position temperature. */
	positionTemperature?: number;
	/** OmniVoice class temperature. */
	classTemperature?: number;
	/** Alternative language that triggers the alternative voice. */
	altLanguage?: string;
	/** Voice ID used when the alternative language is active. */
	altVoiceId?: string;
	/** Whether the alternative voice/language switch is enabled by the user. */
	enableAltLanguage?: boolean;
	/** Alternative voice speed (0.5-2.0). Falls back to `speed` when unset. */
	altSpeed?: number;
	/** Voice design instructions for the alternative language (OmniVoice). */
	altInstructions?: string;
	/** Alternative voice quality / diffusion steps (OmniVoice). Falls back to `numStep` when unset. */
	altNumStep?: number;
	/** Alternative voice diversity temperature (OmniVoice). Falls back to `positionTemperature` when unset. */
	altPositionTemperature?: number;
	/** Alternative voice token sampling temperature (OmniVoice). Falls back to `classTemperature` when unset. */
	altClassTemperature?: number;
	/** Force a language per speech segment via LLM function calling (OmniVoice). */
	enableToolCalling?: boolean;
}

// Result from TTS speak method
export interface TTSSpeakResult {
	source: AudioBufferSourceNode;
	analyser: AnalyserNode;
}

// Per-request options that can override session-level TTS options for a single
// segment (e.g. alternative language/voice or emotion-specific tuning).
export interface StreamOptions {
	voiceId?: string;
	language?: string;
	emotion?: string;
	exaggeration?: number;
	cfgWeight?: number;
	temperature?: number;
	speed?: number;
	pitch?: number;
	volume?: number;
	instructions?: string;
	numStep?: number;
	positionTemperature?: number;
	classTemperature?: number;
	guidanceScale?: number;
	postprocessOutput?: boolean;
	signal?: AbortSignal;
}

// Chunk yielded by streaming TTS providers. `done` marks the end of the stream.
export interface AudioChunk {
	data: ArrayBuffer;
	done: boolean;
}

// Capability flags advertised by a TTS provider.
export interface TTSCapabilities {
	streaming?: boolean;
	emotion?: boolean;
	multilingual?: boolean;
	// Maximum number of concurrent synthesis requests; Infinity if unspecified.
	maxConcurrentSynthesis?: number;
	// True if this provider ignores the speed parameter server-side and the
	// orchestrator must apply it via AudioBufferSourceNode.playbackRate.
	clientSideSpeed?: boolean;
}

// Base TTS provider interface
export interface ITTSProvider {
	speak(text: string): Promise<TTSSpeakResult>;
	/** Fetch a full AudioBuffer for non-streaming pipelining. */
	fetchAudioBuffer?(text: string, options?: StreamOptions): Promise<AudioBuffer>;
	/** Optional true streaming: yields audio chunks as they arrive. */
	speakStreaming?(text: string, options?: StreamOptions): AsyncGenerator<AudioChunk>;
	getAudioContext(): AudioContext;
	/** Capability flags used by the orchestrator to choose the right path. */
	capabilities?: TTSCapabilities;
}

// Shared audio context for all providers
let sharedAudioContext: AudioContext | null = null;

export function getSharedAudioContext(): AudioContext {
	if (!sharedAudioContext) {
		sharedAudioContext = new AudioContext();
	}
	return sharedAudioContext;
}

function resumeSharedAudioContext(ctx: AudioContext): void {
	if (ctx.state === 'running') return;
	try {
		void ctx.resume().catch(() => {});
	} catch {
		// Best effort: a later gesture resume can still start the context.
	}
}

// The first resume() of a WebKitGTK/PipeWire AudioContext initializes the
// GStreamer audio pipeline synchronously (it blocks before returning its
// promise). Pay that cost during startup when speech is enabled instead of
// inside the first send click. Browsers with an autoplay policy may keep the
// context suspended or reject outside a gesture; unlockAudioContext still
// retries inside the click in that case.
export function prewarmAudioContext(): void {
	if (typeof AudioContext === 'undefined') return;
	resumeSharedAudioContext(getSharedAudioContext());
}

// Only the companion screen sends messages, so only it prewarms the shared
// AudioContext. Settings (where speech is toggled) and the hidden overlay
// WebView must not initialize GStreamer/PipeWire: on WebKitGTK that resume()
// blocks the main thread for seconds and froze the TTS switch.
export function shouldPrewarmAudioContext(pathname: string): boolean {
	return (pathname.replace(/\/+$/, '') || '/') === '/app';
}

// Defer the prewarm to a following task so the current render can commit
// first (for example the loading screen before the pipeline initializes).
// Returns a cancel function for effect cleanup when speech is switched off.
export function scheduleAudioContextPrewarm(): () => void {
	const timer = setTimeout(() => prewarmAudioContext(), 0);
	return () => clearTimeout(timer);
}

// iOS Safari keeps an AudioContext suspended unless resume() runs inside a
// user gesture; the providers' own resume calls happen after the TTS fetch,
// which no longer counts. Call this synchronously from a gesture only when
// speech will actually play: the first resume(), not construction, blocks
// WebKitGTK/PipeWire while GStreamer initializes, even for text-only sends.
// Checks !== 'running' rather than === 'suspended' because Safari also reports
// a nonstandard 'interrupted' state after calls or backgrounding.
export function unlockAudioContext(): void {
	if (typeof AudioContext === 'undefined') return;
	resumeSharedAudioContext(getSharedAudioContext());
}

// Import individual providers
import { ElevenLabsTTS } from './elevenlabs.ts';
import { FishAudioTTS } from './fish-audio.ts';
import { OpenAITTS } from './openai-tts.ts';

// Provider factory
let currentProvider: ITTSProvider | null = null;
let currentOptions: TTSOptions | null = null;

export function getTTSProvider(options: TTSOptions): ITTSProvider {
	// Check if we can reuse the current provider
	if (
		currentProvider &&
		currentOptions &&
		currentOptions.provider === options.provider &&
		currentOptions.apiKey === options.apiKey &&
		currentOptions.voiceId === options.voiceId &&
		currentOptions.model === options.model &&
		currentOptions.baseUrl === options.baseUrl &&
		currentOptions.speed === options.speed &&
		currentOptions.language === options.language &&
		currentOptions.instructions === options.instructions &&
		currentOptions.numStep === options.numStep &&
		currentOptions.positionTemperature === options.positionTemperature &&
		currentOptions.classTemperature === options.classTemperature
	) {
		return currentProvider;
	}

	// Create new provider based on type
	switch (options.provider) {
		case 'elevenlabs':
			currentProvider = new ElevenLabsTTS(options);
			break;

		case 'openai-tts':
			currentProvider = new OpenAITTS(options);
			break;

		case 'fish-audio':
			currentProvider = new FishAudioTTS(options);
			break;

		// Local TTS and the OmniVoice proxy are OpenAI-compatible, so they reuse
		// the OpenAI client with a localhost base URL. The provider id drives URL,
		// key, request format, and error handling.
		case 'local-tts':
		case 'omnivoice':
			currentProvider = new OpenAITTS(options);
			break;

		default:
			// Fallback to OpenAI TTS for unsupported providers
			console.warn(`TTS provider ${options.provider} not implemented, falling back to OpenAI TTS`);
			currentProvider = new OpenAITTS(options);
	}

	currentOptions = { ...options };
	return currentProvider;
}
