// Pure thresholds, metrics and summary logic for the Linux smoke test.
// Kept free of I/O so selftest.mjs can exercise it without an app or display.

export const DEFAULT_THRESHOLDS = Object.freeze({
	roundtrips: 3,
	micStallMs: 1000,
	firstMessageStallMs: 2000,
	developerFpsRatio: 0.8,
	developerFpsFloor: 20,
	fpsSampleMs: 3000,
	startupTimeoutMs: 45000,
	overlayGhostMaxFraction: 0.05
});

function parseNumberEnv(env, key, fallback, warnings, { integer = false, min = -Infinity, max = Infinity, minExclusive = false } = {}) {
	const raw = env[key];
	if (raw === undefined || raw === '') return fallback;
	const value = Number(raw);
	const validType = Number.isFinite(value) && (!integer || Number.isInteger(value));
	const validRange =
		validType &&
		(minExclusive ? value > min : value >= min) &&
		value <= max;
	if (!validRange) {
		warnings.push(`${key}=${JSON.stringify(raw)} is invalid; using ${fallback}`);
		return fallback;
	}
	return value;
}

/** Reads threshold overrides from the environment; invalid values fall back with a warning. */
export function thresholdsFromEnv(env = process.env) {
	const warnings = [];
	const thresholds = {
		roundtrips: parseNumberEnv(env, 'SMOKE_ROUNDTRIPS', DEFAULT_THRESHOLDS.roundtrips, warnings, {
			integer: true,
			min: 1,
			max: 100
		}),
		micStallMs: parseNumberEnv(env, 'SMOKE_MIC_STALL_MS', DEFAULT_THRESHOLDS.micStallMs, warnings, {
			min: 0
		}),
		firstMessageStallMs: parseNumberEnv(env, 'SMOKE_FIRST_MESSAGE_STALL_MS', DEFAULT_THRESHOLDS.firstMessageStallMs, warnings, {
			min: 0
		}),
		developerFpsRatio: parseNumberEnv(env, 'SMOKE_DEVELOPER_FPS_RATIO', DEFAULT_THRESHOLDS.developerFpsRatio, warnings, {
			min: 0,
			minExclusive: true
		}),
		developerFpsFloor: parseNumberEnv(env, 'SMOKE_DEVELOPER_FPS_FLOOR', DEFAULT_THRESHOLDS.developerFpsFloor, warnings, {
			min: 0
		}),
		fpsSampleMs: parseNumberEnv(env, 'SMOKE_FPS_SAMPLE_MS', DEFAULT_THRESHOLDS.fpsSampleMs, warnings, {
			min: 500,
			max: 60000
		}),
		startupTimeoutMs: parseNumberEnv(env, 'SMOKE_STARTUP_TIMEOUT_MS', DEFAULT_THRESHOLDS.startupTimeoutMs, warnings, {
			min: 1000,
			max: 300000
		}),
		overlayGhostMaxFraction: parseNumberEnv(
			env,
			'SMOKE_OVERLAY_GHOST_MAX_FRACTION',
			DEFAULT_THRESHOLDS.overlayGhostMaxFraction,
			warnings,
			{ min: 0, max: 1 }
		)
	};
	return { thresholds, warnings };
}

export function median(values) {
	if (!Array.isArray(values) || values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Summarizes rAF frame intervals (milliseconds between frames). */
export function summarizeIntervals(deltas) {
	const valid = (Array.isArray(deltas) ? deltas : []).filter(
		(value) => typeof value === 'number' && Number.isFinite(value) && value > 0
	);
	if (valid.length === 0) {
		return {
			frames: 0,
			medianDeltaMs: 0,
			meanDeltaMs: 0,
			medianFps: 0,
			meanFps: 0,
			maxGapMs: 0
		};
	}
	const sorted = [...valid].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	const medianDeltaMs =
		sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
	const meanDeltaMs = valid.reduce((sum, value) => sum + value, 0) / valid.length;
	const maxGapMs = sorted[sorted.length - 1];
	return {
		frames: valid.length,
		medianDeltaMs,
		meanDeltaMs,
		medianFps: medianDeltaMs > 0 ? 1000 / medianDeltaMs : 0,
		meanFps: meanDeltaMs > 0 ? 1000 / meanDeltaMs : 0,
		maxGapMs
	};
}

export function evaluateStall({ maxGapMs, thresholdMs }) {
	if (
		typeof maxGapMs !== 'number' ||
		!Number.isFinite(maxGapMs) ||
		maxGapMs < 0 ||
		typeof thresholdMs !== 'number' ||
		!Number.isFinite(thresholdMs) ||
		thresholdMs < 0
	) {
		return {
			status: 'FAIL',
			passed: false,
			maxGapMs,
			thresholdMs,
			marginMs: null,
			failures: ['no valid rAF gap measurement']
		};
	}
	const passed = maxGapMs <= thresholdMs + 1e-9;
	const failures = passed
		? []
		: [`longest rAF gap ${maxGapMs.toFixed(1)} ms exceeds ${thresholdMs} ms`];
	return {
		status: passed ? 'PASS' : 'FAIL',
		passed,
		maxGapMs,
		thresholdMs,
		marginMs: thresholdMs - maxGapMs,
		failures
	};
}

export function combineStall({ maxGapMs = 0, openStart, readTime, windowStart, windowEnd, handlerMs = 0 }) {
	const open =
		Number.isFinite(openStart) && Number.isFinite(readTime)
			? Math.max(0, Math.min(readTime, windowEnd) - Math.max(openStart, windowStart))
			: 0;
	return Math.max(Number.isFinite(maxGapMs) ? maxGapMs : 0, open, Number.isFinite(handlerMs) ? handlerMs : 0);
}

export function verboseFailureOutputs({ verbose, failed, outputs = [], maxChars = 20000 }) {
	if (!verbose || !failed) return [];
	return outputs
		.map(({ label, output }) => {
			const text = String(output ?? '').trim();
			if (!text) return null;
			const body = text.length > maxChars ? `...(${text.length - maxChars} chars omitted)\n${text.slice(-maxChars)}` : text;
			return `[linux-smoke] verbose ${label}:\n${body}`;
		})
		.filter(Boolean);
}

export function evaluateDeveloperFps({ mainFps, developerFps, ratioThreshold, floorFps }) {
	const failures = [];
	const validMain = typeof mainFps === 'number' && Number.isFinite(mainFps) && mainFps > 0;
	const validDeveloper = typeof developerFps === 'number' && Number.isFinite(developerFps) && developerFps > 0;
	if (!validMain) failures.push('main stage median FPS unavailable');
	if (!validDeveloper) failures.push('Developer preview median FPS unavailable');
	const ratio = validMain && validDeveloper ? developerFps / mainFps : 0;
	const requiredFpsForRatio = validMain ? mainFps * ratioThreshold : 0;
	if (validMain && validDeveloper) {
		if (developerFps + 1e-9 < requiredFpsForRatio) {
			failures.push(
				`Developer median FPS ${developerFps.toFixed(1)} < ${ratioThreshold} x main (${requiredFpsForRatio.toFixed(1)})`
			);
		}
		if (developerFps + 1e-9 < floorFps) {
			failures.push(`Developer median FPS ${developerFps.toFixed(1)} < floor ${floorFps}`);
		}
	}
	return {
		status: failures.length === 0 ? 'PASS' : 'FAIL',
		passed: failures.length === 0,
		mainFps: validMain ? mainFps : 0,
		developerFps: validDeveloper ? developerFps : 0,
		ratio,
		requiredFpsForRatio,
		ratioThreshold,
		floorFps,
		failures
	};
}

export function evaluateOverlayGhosting({ oldAvatarPixels, residualPixels, maxGhostFraction, minAvatarPixels = 500 }) {
	const failures = [];
	const oldCount = Number.isFinite(oldAvatarPixels) ? oldAvatarPixels : 0;
	const residual = Number.isFinite(residualPixels) ? residualPixels : 0;
	const ghostFraction = oldCount > 0 ? residual / oldCount : 1;
	if (oldCount < minAvatarPixels) {
		failures.push(`could not detect the avatar in the baseline capture (${oldCount} diff pixels, need ${minAvatarPixels})`);
	} else if (ghostFraction > maxGhostFraction + 1e-9) {
		failures.push(
			`${residual} of ${oldCount} old avatar pixels (${(ghostFraction * 100).toFixed(1)}%) did not return to background (max ${(maxGhostFraction * 100).toFixed(1)}%)`
		);
	}
	return {
		status: failures.length === 0 ? 'PASS' : 'FAIL',
		passed: failures.length === 0,
		oldAvatarPixels: oldCount,
		residualPixels: residual,
		ghostFraction,
		maxGhostFraction,
		failures
	};
}

export function summarizeCases(cases) {
	const counts = { pass: 0, fail: 0, skip: 0 };
	for (const item of cases) {
		if (item.status === 'PASS') counts.pass += 1;
		else if (item.status === 'FAIL') counts.fail += 1;
		else counts.skip += 1;
	}
	return counts;
}

export function exitCodeFor(cases) {
	return cases.some((item) => item.status === 'FAIL') ? 1 : 0;
}

export function buildSummary({
	app,
	environment = {},
	thresholds = DEFAULT_THRESHOLDS,
	cases,
	startedAt = new Date(),
	finishedAt = new Date(),
	artifacts = {},
	notes = []
}) {
	const counts = summarizeCases(cases);
	const status = counts.fail > 0 ? 'failed' : 'passed';
	return {
		schemaVersion: 1,
		tool: 'modora-linux-smoke',
		app,
		status,
		exitCode: exitCodeFor(cases),
		startedAt: startedAt instanceof Date ? startedAt.toISOString() : String(startedAt),
		finishedAt: finishedAt instanceof Date ? finishedAt.toISOString() : String(finishedAt),
		durationMs:
			(startedAt instanceof Date ? startedAt.getTime() : Date.parse(startedAt)) !== null
				? (finishedAt instanceof Date ? finishedAt.getTime() : Date.parse(finishedAt)) -
					(startedAt instanceof Date ? startedAt.getTime() : Date.parse(startedAt))
				: null,
		environment,
		thresholds,
		counts,
		cases,
		artifacts,
		notes
	};
}

export function formatHumanSummary(summary) {
	const lines = [];
	lines.push('Modora Linux smoke test');
	lines.push(`App: ${summary.app}`);
	if (summary.environment?.os) lines.push(`Host: ${summary.environment.os}`);
	if (summary.environment?.platformLog) lines.push(`Platform: ${summary.environment.platformLog}`);
	if (summary.environment?.a2dpLog) lines.push(`A2DP: ${summary.environment.a2dpLog}`);
	if (summary.environment?.defaultSink !== undefined) {
		lines.push(`Default audio sink: ${summary.environment.defaultSink ?? 'unavailable (pactl failed or missing)'}`);
	}
	lines.push(
		`Thresholds: mic gap <= ${summary.thresholds.micStallMs} ms, first-message gap <= ${summary.thresholds.firstMessageStallMs} ms, Developer FPS >= ${summary.thresholds.developerFpsRatio} x main and >= ${summary.thresholds.developerFpsFloor} fps, Settings round trips ${summary.thresholds.roundtrips}`
	);
	lines.push('');
	for (const item of summary.cases) {
		let line = `${item.status.padEnd(4)} ${item.id}. ${item.title}`;
		if (item.summary) line += ` — ${item.summary}`;
		if (item.reason) line += ` (${item.reason})`;
		lines.push(line);
	}
	lines.push('');
	const { pass, fail, skip } = summary.counts;
	lines.push(`RESULT: ${fail > 0 ? 'FAIL' : 'PASS'} (${pass} PASS, ${skip} SKIP, ${fail} FAIL)`);
	if (summary.artifacts?.json) lines.push(`JSON summary: ${summary.artifacts.json}`);
	if (summary.artifacts?.appLog) lines.push(`App log: ${summary.artifacts.appLog}`);
	return lines.join('\n');
}
