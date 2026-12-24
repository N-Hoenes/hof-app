// SPDX-License-Identifier: AGPL-3.0-or-later
// Welche Oberfläche startet das Handy (MOB-10)? Reine Regeln, benutzt vom Service Worker und
// von ui.js. Der Rückweg liegt hier und nicht in der Oberfläche: Eine kaputte kann ihn nicht gehen.
//
// Zustand: active   läuft jetzt
//          next     fertig geladen, startet beim nächsten Öffnen
//          previous lief davor, bleibt bis zum ersten sauberen Start von active
//          trial    Starts von active ohne Meldung, dass sie läuft
//          bad      ist nicht gestartet und wird nicht noch einmal versucht

const MAX_TRIALS = 2;

/** Beim Öffnen der App: umschalten, weiter versuchen oder zurück zur vorigen. */
export function onOpen(state) {
	if (state.next) {
		// Ist active selbst noch nicht bestätigt, bleibt die letzte bewährte der Rückweg.
		const previous = state.trial ? state.previous : state.active;
		return { active: state.next, ...(previous && { previous, trial: 1 }) };
	}
	if (!state.trial) return state;
	return state.trial < MAX_TRIALS ? { ...state, trial: state.trial + 1 } : onFailure(state);
}

/** active läuft: Der Rückweg wird nicht mehr gebraucht. */
export function onStarted({ previous, trial, ...state }) {
	return state;
}

/** active startet nicht: zurück zur vorigen, wenn es eine gibt. */
export function onFailure(state) {
	if (!state.previous) return state;
	return { active: state.previous, bad: state.active, ...(state.next && { next: state.next }) };
}

/** Diese Oberflächen bleiben auf dem Handy. */
export function keep(state) {
	return [state.active, state.previous, state.next].filter(Boolean);
}

/** Muss `version` noch geladen werden? */
export function wanted(state, version) {
	return !!version && version !== (state.next ?? state.active) && version !== state.bad;
}
