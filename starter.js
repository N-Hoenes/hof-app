// SPDX-License-Identifier: AGPL-3.0-or-later
// Starter der Hof-App (MOB-08): installieren, koppeln, Oberfläche vom Pi holen, Störungen klären.
import { ask, events, GateError, pair } from './link.js';
import { countWaiting, isLocked, readFarm, wipe } from './store.js';
import { BASE, installUi, readState } from './ui.js';

const $ = (id) => document.getElementById(id);
const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let inBrowser = false;
let repairing = false;
let busy = false;
let lastError = 'keiner';
let uiVersion = null;
events.onConnected = (version) => (uiVersion = version);

function say(text, error = false) {
	$('message').textContent = text;
	$('message').hidden = !text;
	$('message').classList.toggle('error', error);
}

async function render() {
	const farm = await readFarm();
	const pairing = repairing || (!farm && (installed || inBrowser));
	$('install').hidden = !!farm || pairing;
	$('pairing').hidden = !pairing;
	$('pairingTitle').textContent = repairing ? 'Neu koppeln' : '2. Mit dem Hof koppeln';
	$('back').hidden = !repairing;
	$('ready').hidden = !farm || pairing;
	for (const button of document.querySelectorAll('button')) button.disabled = busy;
	if (farm) {
		const last = farm.lastContact ? new Date(farm.lastContact).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : 'noch nie';
		$('contact').textContent = `Letzter Kontakt zum Hof: ${last}`;
	}
	const { active, next } = await readState();
	$('info').textContent = [
		`Letzter Fehler: ${lastError}`,
		`Vom Startbildschirm: ${installed ? 'ja' : 'nein'}`,
		`WebTransport: ${'WebTransport' in window ? 'ja' : 'nein'}`,
		`Startet ohne Netz: ${navigator.serviceWorker?.controller ? 'ja' : 'noch nicht'}`,
		`Oberfläche: ${active ?? 'keine'}${next ? `, neu ${next}` : ''}`,
		`Hof: ${farm ? `${farm.hosts.join(', ')}, Anschluss ${farm.port}, ${farm.hashes.length} Fingerabdrücke` : 'nicht gekoppelt'}`,
		navigator.userAgent
	].join('\n');
}

/** Führt eine Aktion aus und zeigt Fehler in Worten. */
async function run(work) {
	busy = true;
	await render();
	try {
		await work();
	} catch (error) {
		lastError = `${new Date().toLocaleTimeString('de-DE')} ${error?.message ?? error}`;
		if (error instanceof GateError && error.code === 'locked') await locked();
		else say(`Das hat nicht geklappt. ${error?.message ?? error}`, true);
	} finally {
		busy = false;
		await render();
	}
}

async function locked() {
	await wipe();
	say('Dieses Handy wurde am Hof gesperrt. Die Daten der App sind hier gelöscht. Zum Weiterarbeiten bitte neu koppeln.', true);
}

async function readCamera() {
	const video = $('video');
	const camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
	try {
		video.srcObject = camera;
		video.hidden = false;
		await video.play();
		const canvas = document.createElement('canvas');
		const context = canvas.getContext('2d', { willReadFrequently: true });
		const end = Date.now() + 60_000;
		while (Date.now() < end) {
			await new Promise((resolve) => setTimeout(resolve, 150));
			if (!video.videoWidth) continue;
			const scale = Math.min(1, 900 / Math.max(video.videoWidth, video.videoHeight));
			canvas.width = video.videoWidth * scale;
			canvas.height = video.videoHeight * scale;
			context.drawImage(video, 0, 0, canvas.width, canvas.height);
			const image = context.getImageData(0, 0, canvas.width, canvas.height);
			const text = window.jsQR(image.data, image.width, image.height)?.data;
			if (text) return text;
		}
		throw new Error('Kein QR-Code erkannt. Bitte näher herangehen und noch einmal versuchen.');
	} finally {
		camera.getTracks().forEach((track) => track.stop());
		video.hidden = true;
	}
}

async function loadUi() {
	say('Die App wird vom Hof geladen …');
	await ask({ type: 'hello' }); // stellt die Verbindung her, uiVersion ist danach bekannt
	await Promise.resolve();
	if (!uiVersion) throw new Error('Der Hof kann die App gerade nicht liefern. Bitte in einer Minute noch einmal versuchen.');
	await installUi(uiVersion, { retry: true, onProgress: (bytes) => say(`Die App wird vom Hof geladen … ${Math.round(bytes / 1024)} KB`) });
	await navigator.serviceWorker.ready;
}

function openApp() {
	location.replace(BASE);
}

$('anyway').onclick = () => {
	inBrowser = true;
	void render();
};
$('scan').onclick = () =>
	run(async () => {
		say('');
		const text = await readCamera();
		say('QR-Code erkannt, verbinde … Fragt das Handy nach dem lokalen Netzwerk, bitte „Zulassen“.');
		await pair(text, $('name').value.trim() || 'Handy').catch((error) => {
			if (error instanceof GateError) throw error;
			throw new Error(`${error.message} Ist das Handy im Hof-WLAN, und darf die App auf Geräte im lokalen Netzwerk zugreifen? Das steht in den Einstellungen des Handys.`);
		});
		repairing = false;
		void navigator.storage?.persist?.();
		await loadUi();
		openApp();
	});
$('start').onclick = () =>
	run(async () => {
		const { active, next } = await readState();
		if (!active && !next) await loadUi();
		openApp();
	});
$('check').onclick = () =>
	run(async () => {
		say('Verbinde …');
		await loadUi();
		say('Die Verbindung zum Hof steht.');
	});
$('again').onclick = () => {
	repairing = true;
	say('');
	void render();
};
$('back').onclick = () => {
	repairing = false;
	void render();
};
$('reset').onclick = () =>
	run(async () => {
		const waiting = await countWaiting();
		const lost = waiting ? `${waiting} Buchung(en) sind noch nicht am Hof und gehen verloren. ` : '';
		if (!confirm(`${lost}Die App vergisst den Hof und alle Daten auf diesem Handy. Fortfahren?`)) return;
		await wipe();
		say('Zurückgesetzt.');
	});

await run(async () => {
	if (await isLocked()) await locked();
});
if ('serviceWorker' in navigator) {
	navigator.serviceWorker.addEventListener('controllerchange', () => void render());
	// Wie die Oberfläche als Modul anmelden, sonst wechseln sich zwei Anmeldungen ab.
	await navigator.serviceWorker.register('service-worker.js', { type: 'module' });
}
