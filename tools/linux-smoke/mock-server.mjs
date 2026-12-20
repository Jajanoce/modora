// Local mock LLM and TTS server for the Linux smoke test. No network or API
// keys are needed: the chat endpoint streams a canned multi-line reply over
// OpenAI-compatible SSE, and the TTS endpoint returns a valid silent WAV so
// real WebKitGTK audio decode/playback runs without making a sound.

import http from 'node:http';

export const REPLY_TEXT =
	"Hello there! It's lovely to meet you.\nThis is the second line of my reply, and I am happy to chat with you.\n```json\n{\"mood_change\":{\"emotion\":\"happy\",\"intensity_delta\":0}}\n```";

export const REPLY_DIALOGUE_MARKER = 'happy to chat with you';

/** Silent 16-bit mono PCM WAV; enough for the real decode/playback path. */
export function silentWav(seconds = 0.6, rate = 24000) {
	const dataBytes = Math.round(seconds * rate) * 2;
	const buffer = Buffer.alloc(44 + dataBytes);
	buffer.write('RIFF', 0);
	buffer.writeUInt32LE(36 + dataBytes, 4);
	buffer.write('WAVEfmt ', 8);
	buffer.writeUInt32LE(16, 16);
	buffer.writeUInt16LE(1, 20);
	buffer.writeUInt16LE(1, 22);
	buffer.writeUInt32LE(rate, 24);
	buffer.writeUInt32LE(rate * 2, 28);
	buffer.writeUInt16LE(2, 32);
	buffer.writeUInt16LE(16, 34);
	buffer.write('data', 36);
	buffer.writeUInt32LE(dataBytes, 40);
	return buffer;
}

function sceneMomentJson() {
	return {
		intro: null,
		dialogue: 'Oh, hello there. First meetings feel special, do they not?',
		choices: null,
		outro: null
	};
}

/**
 * Starts the mock server. Returns { port, url, requests, close }. Requests are
 * recorded synchronously before responding so tests can assert LLM/TTS usage.
 */
export function startMockServer({
	host = '127.0.0.1',
	port = 0,
	chunkDelayMs = 45,
	initialDelayMs = 150,
	ttsDelayMs = 20,
	wavSeconds = 0.6,
	replyText = REPLY_TEXT
} = {}) {
	const silentAudio = silentWav(wavSeconds);
	const requests = [];
	let sequence = 0;
	const timers = new Set();
	let closed = false;

	const server = http.createServer((req, res) => {
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => {
			if (closed) return;
			const rawBody = Buffer.concat(chunks).toString('utf8');
			let body = {};
			try {
				body = JSON.parse(rawBody);
			} catch {
				// keep empty object for malformed JSON
			}
			const systemText = Array.isArray(body.messages)
				? body.messages
						.filter((message) => typeof message.content === 'string')
						.map((message) => message.content)
						.join('\n')
				: '';
			let kind = 'unknown';
			if (req.url === '/v1/chat/completions' && req.method === 'POST') {
				if (systemText.includes('short story moment')) kind = 'moment';
				else if (body.stream === false) kind = 'extract';
				else kind = 'chat';
			} else if (req.url === '/v1/audio/speech' && req.method === 'POST') {
				kind = 'tts';
			} else if (req.url === '/v1/models' && req.method === 'GET') {
				kind = 'models';
			}
			const record = {
				seq: ++sequence,
				at: Date.now(),
				method: req.method,
				url: req.url,
				kind,
				stream: body.stream === true,
				bodyBytes: Buffer.byteLength(rawBody)
			};
			requests.push(record);

			if (kind === 'models') {
				res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
				res.end(JSON.stringify({ data: [{ id: 'mock-chat', object: 'model' }] }));
				return;
			}

			if (kind === 'tts') {
				const respond = () => {
					if (closed || res.destroyed) return;
					res.writeHead(200, {
						'Content-Type': 'audio/wav',
						'Content-Length': silentAudio.length,
						Connection: 'close'
					});
					res.end(silentAudio);
				};
				if (ttsDelayMs > 0) {
					const timer = setTimeout(() => {
						timers.delete(timer);
						respond();
					}, ttsDelayMs);
					timers.add(timer);
				} else {
					respond();
				}
				return;
			}

			if (kind === 'moment' || kind === 'extract') {
				const content = kind === 'moment'
					? JSON.stringify(sceneMomentJson())
					: JSON.stringify({ mood_change: { emotion: 'happy', intensity_delta: 0 } });
				res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
				res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
				return;
			}

			if (kind === 'chat') {
				res.writeHead(200, {
					'Content-Type': 'text/event-stream',
					'Cache-Control': 'no-cache',
					Connection: 'close'
				});
				const parts = replyText.match(/\S+\s*/g) ?? [replyText];
				let index = 0;
				let aborted = false;
				req.on('aborted', () => {
					aborted = true;
				});
				res.on('close', () => {
					if (!res.writableEnded) aborted = true;
				});
				const sendNext = () => {
					if (aborted || closed || res.destroyed) return;
					if (index >= parts.length) {
						res.write('data: [DONE]\n\n');
						res.end();
						return;
					}
					const content = parts[index++];
					res.write(
						`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`
					);
					const timer = setTimeout(() => {
						timers.delete(timer);
						sendNext();
					}, chunkDelayMs);
					timers.add(timer);
				};
				if (initialDelayMs > 0) {
					const timer = setTimeout(() => {
						timers.delete(timer);
						sendNext();
					}, initialDelayMs);
					timers.add(timer);
				} else {
					sendNext();
				}
				return;
			}

			res.writeHead(404, { 'Content-Type': 'application/json', Connection: 'close' });
			res.end(JSON.stringify({ error: { message: 'not found' } }));
		});
	});

	return new Promise((resolve, reject) => {
		server.on('error', reject);
		server.listen(port, host, () => {
			const address = server.address();
			const actualPort = typeof address === 'object' && address ? address.port : port;
			resolve({
				port: actualPort,
				host,
				url: `http://${host}:${actualPort}`,
				requests,
				close() {
					if (closed) return Promise.resolve();
					closed = true;
					for (const timer of timers) clearTimeout(timer);
					timers.clear();
					return new Promise((resolveClose) => {
						server.close(() => resolveClose());
						server.closeAllConnections?.();
					});
				}
			});
		});
	});
}
