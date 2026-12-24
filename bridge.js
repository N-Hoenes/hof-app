// SPDX-License-Identifier: AGPL-3.0-or-later
// Läuft vor der Oberfläche und gibt ihr den Weg zum Hof: `window.hofApp`, siehe
// frontend/src/lib/hofapp.ts. Kein Modul, damit es vor dem Startskript fertig ist.
(() => {
	const home = new URL('./', document.currentScript.src).pathname;
	const loaded = Promise.all([import('./link.js'), import('./ui.js'), import('./store.js')]);
	const starter = `${home}?starter`;

	// Stand der Oberfläche für den Hinweis in der App (MOB-10)
	const listeners = new Set();
	let update = { ready: null, bad: null, failed: false };
	async function tell(failed = update.failed) {
		const [, ui] = await loaded;
		const { next = null, bad = null } = await ui.readState();
		update = { ready: next, bad, failed };
		for (const listener of listeners) listener(update);
	}

	window.hofApp = {
		starter,
		fetch: async (path, init) => {
			const [link] = await loaded;
			return link.farmFetch(path, init);
		},
		onUpdate: (listener) => {
			listeners.add(listener);
			listener(update);
			return () => listeners.delete(listener);
		}
	};

	let offered = null; // Fassung, die der Pi zuletzt angeboten hat
	async function load() {
		const [, ui] = await loaded;
		try {
			await ui.installUi(offered);
			await tell(false);
		} catch (error) {
			console.warn('Neue Oberfläche nicht geladen:', error.message);
			await tell(true);
		}
	}
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible' && update.failed) void load();
	});

	// Die Oberfläche läuft, sobald ihr Rahmen steht. Eine kaputte kommt nie so weit; dann öffnet
	// Neuladen wieder die vorige. Zeit im Hintergrund zählt nicht mit.
	const CHECK_MS = 250;
	const PATIENCE_MS = 15_000;
	let waited = 0;
	const watch = setInterval(async () => {
		if (document.querySelector('main')) {
			clearInterval(watch);
			const [, ui] = await loaded;
			await ui.confirmStart();
		} else if (document.visibilityState === 'visible' && (waited += CHECK_MS) >= PATIENCE_MS) {
			clearInterval(watch);
			const [, ui] = await loaded;
			if (await ui.rejectStart()) location.reload();
		}
	}, CHECK_MS);

	void loaded.then(async ([link, , store]) => {
		link.events.onConnected = (version) => {
			offered = version;
			void load();
		};
		link.events.onGateError = async (error) => {
			if (error.code !== 'locked') return;
			await store.markLocked();
			location.replace(starter);
		};
		void tell();
		if ((await store.isLocked()) || !(await store.readFarm())) location.replace(starter);
	});
})();
