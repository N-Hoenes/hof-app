// SPDX-License-Identifier: AGPL-3.0-or-later
// Startet die Hof-App ohne Netz: den Starter und, sobald sie vom Pi geladen ist, die Oberfläche.
// Der Dateiname muss so bleiben, die Oberfläche meldet denselben an.
import { keep, onOpen } from './versions.js';

// VERSION bei jeder Änderung am Starter erhöhen, sonst behalten die Handys die alten Dateien.
const VERSION = 4;
const CACHE = `hof-starter-${VERSION}`;
const FILES = [
	'index.html', 'app.css', 'starter.js', 'link.js', 'ui.js', 'store.js', 'versions.js', 'bridge.js', 'jsQR.js', 'manifest.webmanifest',
	'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'
];
const BASE = new URL('./', self.location.href).pathname;
const STATE = 'hof-state';
const STATE_KEY = `${BASE}state.json`;

self.addEventListener('install', (event) => {
	const fresh = FILES.map((file) => new Request(BASE + file, { cache: 'reload' }));
	event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k.startsWith('hof-starter-') && k !== CACHE).map((k) => caches.delete(k))))
			.then(() => self.clients.claim())
	);
});

self.addEventListener('fetch', (event) => {
	const { request } = event;
	const url = new URL(request.url);
	if (request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;
	if (request.mode === 'navigate') event.respondWith(page(url));
	else event.respondWith(file(request, url.pathname));
});

const starterFile = (path) => caches.match(path, { cacheName: CACHE, ignoreVary: true });

async function page(url) {
	if (!url.searchParams.has('starter')) {
		const version = await activate();
		const index = version && (await caches.match(`${BASE}index.html`, { cacheName: `hof-ui-${version}` }));
		if (index) return index;
	}
	return (await starterFile(`${BASE}index.html`)) ?? fetch(url);
}

/** Schaltet beim Öffnen um, nie während die App läuft. Regeln und Rückweg stehen in versions.js. */
async function activate() {
	const stored = await caches.match(STATE_KEY, { cacheName: STATE });
	if (!stored) return null;
	const before = await stored.json();
	const state = onOpen(before);
	if (state === before) return state.active;
	await (await caches.open(STATE)).put(STATE_KEY, Response.json(state));
	const kept = keep(state).map((version) => `hof-ui-${version}`);
	for (const name of await caches.keys()) if (name.startsWith('hof-ui-') && !kept.includes(name)) await caches.delete(name);
	return state.active;
}

async function file(request, path) {
	if (FILES.includes(path.slice(BASE.length))) return (await starterFile(path)) ?? fetch(request);
	const stored = await caches.match(STATE_KEY, { cacheName: STATE });
	const { active } = stored ? await stored.json() : {};
	const hit = active && (await caches.match(path, { cacheName: `hof-ui-${active}`, ignoreVary: true }));
	return hit || fetch(request);
}
