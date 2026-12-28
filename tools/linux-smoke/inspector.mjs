// Minimal client for WebKitGTK's remote inspector HTTP/WebSocket server
// (WEBKIT_INSPECTOR_HTTP_SERVER=host:port). It gives the smoke test real
// JavaScript evaluation in the running Tauri main and overlay WebViews without
// requiring tauri-driver or WebKitWebDriver.

import http from 'node:http';

/** Parses the "Inspectable targets" HTML page served by WebKitGTK. */
export function parseInspectorTargets(html) {
	const targets = [];
	const rowPattern =
		/<div class="targeturl">([^<]+)<\/div><\/td><td class="input"><input[^>]*window\.open\('Main\.html\?ws=' \+ window\.location\.host \+ '(\/socket\/[^']+)'/g;
	for (const match of html.matchAll(rowPattern)) {
		targets.push({
			url: match[1].replaceAll('&amp;', '&'),
			path: match[2]
		});
	}
	return targets;
}

function httpGetText(url, timeoutMs = 1500) {
	return new Promise((resolve, reject) => {
		const request = http.get(url, (response) => {
			let body = '';
			response.setEncoding('utf8');
			response.on('data', (chunk) => {
				body += chunk;
			});
			response.on('end', () => {
				if (response.statusCode !== 200) {
					reject(new Error(`HTTP ${response.statusCode} from ${url}`));
					return;
				}
				resolve(body);
			});
		});
		request.setTimeout(timeoutMs, () => {
			request.destroy(new Error(`timeout fetching ${url}`));
		});
		request.on('error', reject);
	});
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Fetches the target list, retrying until at least one target is listed. */
export async function waitForInspectorTargets(port, { timeoutMs = 45000, pollMs = 250 } = {}) {
	const deadline = Date.now() + timeoutMs;
	let lastError;
	while (Date.now() < deadline) {
		try {
			const html = await httpGetText(`http://127.0.0.1:${port}/`, 1500);
			const targets = parseInspectorTargets(html);
			if (targets.length > 0) return targets;
			lastError = new Error('inspector listed no targets');
		} catch (error) {
			lastError = error;
		}
		await delay(pollMs);
	}
	throw new Error(
		`WebKit inspector on 127.0.0.1:${port} did not list targets within ${timeoutMs} ms: ${lastError?.message ?? 'unknown error'}`
	);
}

/** Waits until a target whose URL contains urlPart appears, then returns it. */
export async function waitForInspectorTarget(port, urlPart, options = {}) {
	const { timeoutMs = 45000, pollMs = 250 } = options;
	const deadline = Date.now() + timeoutMs;
	let lastSeen = [];
	while (Date.now() < deadline) {
		try {
			const html = await httpGetText(`http://127.0.0.1:${port}/`, 1500);
			lastSeen = parseInspectorTargets(html);
			const found = lastSeen.find((target) => target.url.includes(urlPart));
			if (found) return found;
		} catch {
			// server not up yet or target navigating; keep polling
		}
		await delay(pollMs);
	}
	throw new Error(
		`WebKit inspector target containing ${JSON.stringify(urlPart)} did not appear within ${timeoutMs} ms (seen: ${lastSeen.map((target) => target.url).join(', ') || 'none'})`
	);
}

/**
 * Connects to one page target. The outer WebSocket speaks WebKit's Target
 * protocol (Target.targetCreated / Target.sendMessageToTarget /
 * Target.dispatchMessageFromTarget); inner Runtime.evaluate messages are sent
 * as JSON strings in Target.sendMessageToTarget.
 */
export function connectInspectorTarget({ port, path, timeoutMs = 45000 }) {
	if (typeof WebSocket !== 'function') {
		throw new Error('Node 22+ with global WebSocket is required for the WebKit inspector client');
	}
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
		let outerId = 0;
		let innerId = 0;
		let targetId = null;
		let settled = false;
		const innerPending = new Map();
		const outerPending = new Map();

		const failAll = (error) => {
			for (const entry of innerPending.values()) {
				clearTimeout(entry.timer);
				entry.reject(error);
			}
			innerPending.clear();
			for (const entry of outerPending.values()) entry.reject(error);
			outerPending.clear();
		};

		const timeout = setTimeout(() => {
			if (settled) return;
			settled = true;
			failAll(new Error('inspector target did not become ready'));
			try {
				ws.close();
			} catch {
				// ignore
			}
			reject(new Error(`WebKit inspector target ${path} did not become ready within ${timeoutMs} ms`));
		}, timeoutMs);

		const sendOuter = (method, params) => {
			const id = ++outerId;
			ws.send(JSON.stringify({ id, method, params }));
			return id;
		};

		const evaluate = (expression, { timeoutMs: evaluateTimeoutMs = 20000 } = {}) => {
			if (!targetId) return Promise.reject(new Error('inspector target is not ready'));
			if (ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('inspector WebSocket is closed'));
			const id = ++innerId;
			return new Promise((resolveEval, rejectEval) => {
				const timer = setTimeout(() => {
					innerPending.delete(id);
					rejectEval(new Error(`Runtime.evaluate timed out after ${evaluateTimeoutMs} ms: ${expression.slice(0, 120)}`));
				}, evaluateTimeoutMs);
				innerPending.set(id, { resolve: resolveEval, reject: rejectEval, timer });
				const outer = sendOuter('Target.sendMessageToTarget', {
					targetId,
					message: JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })
				});
				outerPending.set(outer, { innerId: id });
			});
		};

		const close = () => {
			if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
				try {
					ws.close();
				} catch {
					// ignore
				}
			}
		};

		ws.addEventListener('open', () => {
			try {
				sendOuter('Target.setPauseOnStart', { pauseOnStart: false });
			} catch {
				// ignore; the targetCreated message still arrives
			}
		});

		ws.addEventListener('message', (event) => {
			const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString();
			let message;
			try {
				message = JSON.parse(text);
			} catch {
				return;
			}
			if (message.method === 'Target.targetCreated') {
				targetId = message.params?.targetInfo?.targetId ?? null;
				if (targetId && !settled) {
					settled = true;
					clearTimeout(timeout);
					resolve({ targetId, evaluate, close });
				}
				return;
			}
			if (message.method === 'Target.dispatchMessageFromTarget') {
				let inner;
				try {
					inner = JSON.parse(message.params?.message ?? '');
				} catch {
					return;
				}
				const entry = innerPending.get(inner.id);
				if (!entry) return;
				innerPending.delete(inner.id);
				clearTimeout(entry.timer);
				if (inner.error) {
					entry.reject(new Error(`Runtime.evaluate error: ${inner.error.message ?? JSON.stringify(inner.error)}`));
				} else if (inner.result?.wasThrown) {
					const detail = inner.result?.result?.description ?? JSON.stringify(inner.result);
					entry.reject(new Error(`Runtime.evaluate threw: ${detail}`));
				} else {
					entry.resolve(inner.result?.result?.value);
				}
				return;
			}
			if (message.id && outerPending.has(message.id)) {
				const linked = outerPending.get(message.id);
				outerPending.delete(message.id);
				if (message.error && linked.innerId && innerPending.has(linked.innerId)) {
					const entry = innerPending.get(linked.innerId);
					innerPending.delete(linked.innerId);
					clearTimeout(entry.timer);
					entry.reject(new Error(`Target.sendMessageToTarget error: ${message.error.message ?? JSON.stringify(message.error)}`));
				}
			}
		});

		ws.addEventListener('close', () => {
			if (!settled) {
				settled = true;
				clearTimeout(timeout);
				reject(new Error(`WebKit inspector WebSocket ${path} closed before the target became ready`));
			}
			failAll(new Error('inspector WebSocket closed'));
		});

		ws.addEventListener('error', () => {
			if (!settled) {
				settled = true;
				clearTimeout(timeout);
				reject(new Error(`could not connect to WebKit inspector target ${path}`));
			}
		});
	});
}
