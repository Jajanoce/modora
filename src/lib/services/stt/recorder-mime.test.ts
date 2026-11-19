import test from 'node:test';
import assert from 'node:assert/strict';
import {
	pickRecorderMimeType,
	RECORDER_MIME_TYPES_DEFAULT,
	RECORDER_MIME_TYPES_LINUX
} from './recorder-mime.ts';

const all = () => true;
const only = (...types: string[]) => (t: string) => types.includes(t);

test('default order is unchanged: mp4 first for Safari/WKWebView, then webm, ogg', () => {
	assert.deepEqual(RECORDER_MIME_TYPES_DEFAULT, [
		'audio/mp4',
		'audio/webm;codecs=opus',
		'audio/webm',
		'audio/ogg;codecs=opus'
	]);
	assert.equal(pickRecorderMimeType(all, false), 'audio/mp4');
});

test('Windows/macOS/other (not Linux desktop) keep their previous choice for every support combination', () => {
	assert.equal(pickRecorderMimeType(only('audio/webm;codecs=opus', 'audio/webm'), false), 'audio/webm;codecs=opus');
	assert.equal(pickRecorderMimeType(only('audio/webm'), false), 'audio/webm');
	assert.equal(pickRecorderMimeType(only('audio/ogg;codecs=opus'), false), 'audio/ogg;codecs=opus');
	assert.equal(pickRecorderMimeType(only('audio/mp4', 'audio/webm'), false), 'audio/mp4');
});

test('Linux desktop prefers webm/opus over mp4 (WebKitGTK reports mp4 as supported but records 0 bytes)', () => {
	assert.deepEqual(RECORDER_MIME_TYPES_LINUX, [
		'audio/webm;codecs=opus',
		'audio/webm',
		'audio/ogg;codecs=opus',
		'audio/mp4'
	]);
	assert.equal(pickRecorderMimeType(all, true), 'audio/webm;codecs=opus');
	assert.equal(pickRecorderMimeType(only('audio/mp4', 'audio/webm'), true), 'audio/webm');
});

test('Linux still falls back to mp4 when it is the only supported type, and to undefined when none is', () => {
	assert.equal(pickRecorderMimeType(only('audio/mp4'), true), 'audio/mp4');
	assert.equal(pickRecorderMimeType(() => false, true), undefined);
	assert.equal(pickRecorderMimeType(() => false, false), undefined);
});
