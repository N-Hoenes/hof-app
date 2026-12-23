// SPDX-License-Identifier: AGPL-3.0-or-later
// Kopplung auf dem Handy. Der private Schlüssel ist nicht auslesbar (extractable: false).
let opened;

function database() {
	opened ??= new Promise((resolve, reject) => {
		const request = indexedDB.open('hof-app', 1);
		request.onupgradeneeded = () => request.result.createObjectStore('farm');
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	return opened;
}

async function run(mode, action) {
	const tx = (await database()).transaction('farm', mode);
	const request = action(tx.objectStore('farm'));
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve(request?.result);
		tx.onerror = tx.onabort = () => reject(tx.error);
	});
}

/** { device, hosts, port, hashes, keys, lastContact } oder undefined */
export const readFarm = () => run('readonly', (s) => s.get('farm'));
export const writeFarm = (farm) => run('readwrite', (s) => s.put(farm, 'farm'));

/** Merkt vor, dass der Hof dieses Handy gesperrt hat. Gelöscht wird beim nächsten Start. */
export const markLocked = () => run('readwrite', (s) => s.put(true, 'locked'));
export const isLocked = () => run('readonly', (s) => s.get('locked'));

const APP_DATABASE = 'ackerschlag'; // IndexedDB der Oberfläche, siehe frontend/src/lib/db.ts

async function appDatabaseExists() {
	return (await indexedDB.databases()).some((d) => d.name === APP_DATABASE);
}

/** Buchungen, die noch nicht am Hof sind. */
export async function countWaiting() {
	if (!(await appDatabaseExists())) return 0;
	const db = await new Promise((resolve, reject) => {
		const request = indexedDB.open(APP_DATABASE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	try {
		if (!db.objectStoreNames.contains('outbox')) return 0;
		return await new Promise((resolve, reject) => {
			const request = db.transaction('outbox').objectStore('outbox').count();
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	} finally {
		db.close();
	}
}

/** Löscht alles, was die App auf diesem Handy gespeichert hat. */
export async function wipe() {
	await run('readwrite', (s) => s.delete('farm')); // zuerst: ohne Schlüssel kein Weg zum Hof
	for (const name of await caches.keys()) if (name.startsWith('hof-ui-') || name === 'hof-state') await caches.delete(name);
	localStorage.clear();
	if (await appDatabaseExists()) {
		await new Promise((resolve, reject) => {
			const request = indexedDB.deleteDatabase(APP_DATABASE);
			request.onsuccess = resolve;
			request.onerror = () => reject(request.error);
			request.onblocked = () => reject(new Error('Bitte die App in allen Fenstern schließen und noch einmal öffnen.'));
		});
	}
	await run('readwrite', (s) => s.clear());
}
