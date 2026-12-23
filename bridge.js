// SPDX-License-Identifier: AGPL-3.0-or-later
// Läuft vor der Oberfläche und gibt ihr den Weg zum Hof: `window.hofApp`, siehe
// frontend/src/lib/hofapp.ts. Kein Modul, damit es vor dem Startskript fertig ist.
(() => {
	const home = new URL('./', document.currentScript.src).pathname;
	const loaded = Promise.all([import('./link.js'), import('./ui.js'), import('./store.js')]);
	const starter = `${home}?starter`;

	window.hofApp = {
		starter,
		fetch: async (path, init) => {
			const [link] = await loaded;
			return link.farmFetch(path, init);
		}
	};

	void loaded.then(async ([link, ui, store]) => {
		link.events.onConnected = (version) => {
			ui.installUi(version).catch((error) => console.warn('Neue Oberfläche nicht geladen:', error.message));
		};
		link.events.onGateError = async (error) => {
			if (error.code !== 'locked') return;
			await store.markLocked();
			location.replace(starter);
		};
		if ((await store.isLocked()) || !(await store.readFarm())) location.replace(starter);
	});
})();
