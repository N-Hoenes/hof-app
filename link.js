// SPDX-License-Identifier: AGPL-3.0-or-later
// Verbindung zum Hof (MOB-08, ADR-0016): WebTransport direkt zum Pi, der sich mit dem beim Koppeln
// gemerkten Fingerabdruck ausweist. Das Handy weist sich mit seinem Geräteschlüssel aus.
// Gegenstelle: deploy/gate/gate.go
import { readFarm, writeFarm } from './store.js';

const PROTOCOL = 1;
const SIGN_CONTEXT = 'ackerschlagkartei-hof-app-1';
const CONNECT_MS = 8_000;
/** So lange im Hintergrund, dass die Verbindung nicht mehr verlässlich ist. */
const HIDDEN_MS = 3_000;
/** So lange gilt ein Fehlschlag, damit nicht jede Anfrage einzeln auf den Hof wartet. */
const REST_MS = 3_000;

/** Antwort des Türstehers mit Kennung: locked, unknown, pairing, unavailable … */
export class GateError extends Error {
	constructor(code, text) {
		super(text);
		this.name = 'GateError';
		this.code = code;
	}
}

const toBase64 = (data) => btoa(String.fromCharCode(...new Uint8Array(data)));
const fromBase64 = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

function limit(promise, ms, text = 'Der Hof antwortet nicht.') {
	let timer;
	const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(text)), ms)));
	return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function close(session) {
	try {
		session.close();
	} catch {
		// war nie offen oder ist schon zu
	}
}

/** Öffnet alle bekannten Adressen gleichzeitig und behält die schnellste. */
async function open({ hosts, port, hashes }, wait) {
	if (!('WebTransport' in globalThis)) throw new Error('Dieses Handy ist zu alt für die Hof-App. Bitte das System aktualisieren.');
	const serverCertificateHashes = hashes.map((h) => ({ algorithm: 'sha-256', value: fromBase64(h) }));
	const sessions = hosts.map((host) => {
		const session = new WebTransport(`https://${host}:${port}/hof`, { serverCertificateHashes });
		session.closed.catch(() => {});
		return session;
	});
	let winner;
	try {
		winner = await limit(Promise.any(sessions.map((s) => s.ready.then(() => s))), wait);
		return winner;
	} catch (error) {
		throw error instanceof AggregateError ? new Error('Der Hof-Server oder Raspberry Pi ist nicht erreichbar.') : error;
	} finally {
		for (const session of sessions) if (session !== winner) close(session);
	}
}

/** Länge (4 Byte), Kopf als JSON, danach der Inhalt. In beide Richtungen gleich. */
function frame(head, body) {
	const text = new TextEncoder().encode(JSON.stringify(head));
	const data = new Uint8Array(4 + text.length + (body?.length ?? 0));
	new DataView(data.buffer).setUint32(0, text.length);
	data.set(text, 4);
	if (body) data.set(body, 4 + text.length);
	return data;
}

async function exchange(session, head, { body, signal, onProgress, onHeard, onSending } = {}) {
	const stream = await session.createBidirectionalStream();
	const reader = stream.readable.getReader();
	const writer = stream.writable.getWriter();
	const cancel = () => {
		reader.cancel().catch(() => {});
		writer.abort().catch(() => {});
	};
	signal?.addEventListener('abort', cancel);
	try {
		signal?.throwIfAborted();
		onSending?.();
		// Nicht auf das Schreiben warten: Lehnt der Hof ab, liest er nicht bis zum Ende.
		writer.write(frame(head, body)).then(() => writer.close()).catch(() => {});
		const chunks = [];
		let size = 0;
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			onHeard?.();
			chunks.push(value);
			size += value.length;
			onProgress?.(size);
		}
		signal?.throwIfAborted();
		const data = new Uint8Array(size);
		let at = 0;
		for (const chunk of chunks) {
			data.set(chunk, at);
			at += chunk.length;
		}
		const length = size >= 4 ? new DataView(data.buffer).getUint32(0) : Infinity;
		if (4 + length > size) throw new Error('Die Antwort vom Hof ist unvollständig.');
		const answer = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + length)));
		if (answer.error) throw new GateError(answer.code, answer.error);
		const content = data.subarray(4 + length);
		if (answer.size >= 0 && answer.size !== content.length) throw new Error('Die Antwort vom Hof ist unvollständig.');
		return { head: answer, body: content };
	} finally {
		signal?.removeEventListener('abort', cancel);
	}
}

// --- Koppeln ------------------------------------------------------------------

export function readCode(text) {
	let code;
	try {
		code = JSON.parse(text);
	} catch {
		// kein Code vom Hof
	}
	if (!Array.isArray(code?.a) || !Array.isArray(code?.h) || typeof code?.c !== 'string') throw new Error('Das ist nicht der QR-Code vom Hof.');
	if (code.v !== PROTOCOL) throw new Error('App und Hof passen nicht zusammen. Bitte beide aktualisieren.');
	return { hosts: code.a, port: code.p, hashes: code.h, code: code.c };
}

export async function pair(text, name) {
	const { code, ...target } = readCode(text);
	const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
	const key = toBase64(await crypto.subtle.exportKey('raw', keys.publicKey));
	// Lange warten: Beim ersten Mal fragt das Handy nach der Erlaubnis für das lokale Netzwerk.
	const session = await open(target, 60_000);
	try {
		const { head } = await limit(exchange(session, { type: 'pair', code, name, key }), 20_000);
		drop();
		await writeFarm({ ...target, keys, device: head.device, hashes: head.hashes, lastContact: null });
	} finally {
		close(session);
	}
}

// --- Dauerhafte Verbindung ----------------------------------------------------

let current = null; // { session, heard, ui }
let connecting = null;
let failedAt = 0;

/** Meldungen an die Oberfläche; bridge.js hängt sich hier ein. */
export const events = { onConnected: null, onGateError: null };

function drop(which = current) {
	if (!which) return;
	if (current === which) current = null;
	close(which.session);
}

async function connect() {
	const farm = await readFarm();
	if (!farm) throw new GateError('unpaired', 'Dieses Handy ist noch nicht gekoppelt.');
	const session = await open(farm, CONNECT_MS);
	try {
		const { head } = await limit(
			(async () => {
				const { nonce } = (await exchange(session, { type: 'hello' })).head;
				const data = new TextEncoder().encode(`${SIGN_CONTEXT}\n${nonce}\n${location.origin}`);
				const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, farm.keys.privateKey, data);
				return exchange(session, { type: 'auth', device: farm.device, signature: toBase64(signature) });
			})(),
			CONNECT_MS
		);
		await writeFarm({ ...farm, hosts: head.hosts, port: head.port, hashes: head.hashes, lastContact: new Date().toISOString() });
		const link = { session, heard: Date.now(), ui: head.ui };
		session.closed.catch(() => {}).then(() => current === link && (current = null));
		current = link;
		queueMicrotask(() => events.onConnected?.(link.ui));
		return link;
	} catch (error) {
		close(session);
		throw error;
	}
}

function connected() {
	if (current) return Promise.resolve(current);
	if (!connecting && (navigator.onLine === false || Date.now() - failedAt < REST_MS)) return Promise.reject(new Error('Der Hof-Server oder Raspberry Pi ist nicht erreichbar.'));
	connecting ??= connect()
		.catch((error) => {
			if (!(error instanceof GateError)) failedAt = Date.now();
			throw error;
		})
		.finally(() => (connecting = null));
	return connecting;
}

/** Bricht nur das Warten ab; andere warten vielleicht auf dieselbe Verbindung. */
function abortable(promise, signal) {
	if (!signal) return promise;
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const cancel = () => reject(signal.reason);
		signal.addEventListener('abort', cancel, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
	});
}

export async function ask(head, options = {}) {
	for (let attempt = 1; ; attempt++) {
		let link;
		let sent = false;
		const started = Date.now();
		try {
			link = await abortable(connected(), options.signal);
			return await exchange(link.session, head, {
				...options,
				onHeard: () => (link.heard = Date.now()),
				onSending: () => (sent = true)
			});
		} catch (error) {
			if (error instanceof GateError) {
				events.onGateError?.(error);
				throw error;
			}
			// Kam seit Beginn gar nichts an, ist die Verbindung vermutlich tot.
			if (link && link.heard < started) drop(link);
			// Nur wiederholen, was sicher noch nicht beim Hof war (sonst doppelte Vorgänge).
			if (!link || sent || attempt > 1 || options.signal?.aborted) throw error;
		}
	}
}

/** Wie `fetch`, aber durch den Tunnel zur REST-API auf dem Pi. */
export async function farmFetch(path, init = {}) {
	const headers = {};
	let body;
	if (init.body !== undefined && init.body !== null) {
		const packed = new Response(init.body); // setzt bei Formularen die passende Trennmarke
		headers['Content-Type'] = packed.headers.get('Content-Type');
		body = new Uint8Array(await packed.arrayBuffer());
	}
	new Headers(init.headers).forEach((value, name) => {
		if (name === 'content-type') headers['Content-Type'] = value;
		else headers[name] = value;
	});
	const { head, body: content } = await ask({ type: 'http', method: init.method ?? 'GET', path, headers }, { body, signal: init.signal });
	const empty = head.status === 204 || head.status === 304;
	return new Response(empty ? null : content, { status: head.status, headers: head.headers });
}

globalThis.addEventListener?.('online', () => (failedAt = 0));

let hiddenAt = null;
globalThis.document?.addEventListener('visibilitychange', () => {
	if (document.visibilityState === 'hidden') hiddenAt = Date.now();
	else if (hiddenAt !== null && Date.now() - hiddenAt > HIDDEN_MS) {
		failedAt = 0;
		drop();
	}
});
