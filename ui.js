// SPDX-License-Identifier: AGPL-3.0-or-later
// Holt die Oberfläche vom eigenen Pi und legt sie im Cache ab. Der Service Worker startet sie
// beim nächsten Öffnen, auch ohne Netz. So passt die App immer zur Version auf dem Pi.
import { ask } from './link.js';

export const BASE = new URL('./', import.meta.url).pathname;
const STATE = 'hof-state';
const STATE_KEY = `${BASE}state.json`;

export async function readState() {
	const hit = await caches.match(STATE_KEY, { cacheName: STATE });
	return hit ? hit.json() : {};
}

async function writeState(state) {
	await (await caches.open(STATE)).put(STATE_KEY, Response.json(state));
}

/** Die Oberfläche ist für „/“ gebaut, die Projektseite kann in einem Unterordner liegen. */
export function adaptIndex(html, base) {
	return html
		.replace(/(["'])\/(?=_app\/|icons\/|manifest\.webmanifest|service-worker\.js)/g, `$1${base}`)
		.replace(/(\bbase: )""/, `$1${JSON.stringify(base.replace(/\/$/, ''))}`)
		.replace('</head>', `<script src="${base}bridge.js"></script></head>`);
}

async function policy(html) {
	const hashes = [];
	for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
		const sum = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
		hashes.push(`'sha256-${btoa(String.fromCharCode(...new Uint8Array(sum)))}'`);
	}
	return [
		"default-src 'self'",
		`script-src 'self' ${hashes.join(' ')}`,
		"style-src 'self' 'unsafe-inline'",
		"img-src 'self' data: blob: https:", // Luftbilder kommen direkt von den Landesämtern
		"connect-src 'self' https:",
		"worker-src 'self' blob:",
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'"
	].join('; ');
}

async function unpack(bundle) {
	const stream = new Blob([bundle]).stream().pipeThrough(new DecompressionStream('gzip'));
	const data = new Uint8Array(await new Response(stream).arrayBuffer());
	const length = new DataView(data.buffer).getUint32(0);
	const files = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + length)));
	let at = 4 + length;
	for (const file of files) {
		file.data = data.subarray(at, at + file.size);
		at += file.size;
	}
	if (at !== data.length) throw new Error('Die App vom Hof ist unvollständig angekommen.');
	return files;
}

let running = null;

/** Lädt die Oberfläche `version`, wenn sie noch nicht auf dem Handy liegt. */
export function installUi(version, onProgress) {
	running ??= install(version, onProgress).finally(() => (running = null));
	return running;
}

async function install(version, onProgress) {
	const state = await readState();
	if (!version || version === (state.next ?? state.active)) return;
	const { head, body } = await ask({ type: 'ui' }, { onProgress });
	const name = `hof-ui-${head.version}`;
	const cache = await caches.open(name);
	for (const file of await unpack(body)) {
		const headers = { 'Content-Type': file.type };
		let content = file.data;
		if (file.path === 'index.html') {
			content = adaptIndex(new TextDecoder().decode(file.data), BASE);
			headers['Content-Security-Policy'] = await policy(content);
		}
		await cache.put(`${BASE}${file.path}`, new Response(content, { headers }));
	}
	// Erst jetzt gilt sie: Ein Abbruch vorher lässt die alte Oberfläche unberührt.
	await writeState({ ...(await readState()), next: head.version });
}
