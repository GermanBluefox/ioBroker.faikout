'use strict';

/*
 * Bremse fuer flatternde Modulverbindungen am eigenen Broker (Issue #15).
 *
 * Fiel bei einem Stromausfall die Leitung zu den Innengeraeten weg, meldeten sich die Module im
 * Sekundentakt ab und sofort wieder an. Jede An- und Abmeldung stand als `info`-Zeile im Log
 * ("MQTT client connected/disconnected: <Client>") - bei mehreren Modulen eine Flut, parallel zur
 * schon gebremsten `comms`-Flut (lib/meldungsbremse).
 *
 * Diese Bremse laesst einzelne, saubere Wechsel weiter als `info` durch (Start, Neustart eines
 * Moduls), erkennt aber ein Flattern und bremst es:
 *   - die ersten SCHWELLE schnell aufeinanderfolgenden Wechsel noch als `info`,
 *   - danach eine `info`-Zeile "connection unstable ... logged at debug level",
 *   - jeder weitere Wechsel nur noch im Debug-Log mit Zaehler,
 *   - waehrend das Flattern anhaelt, alle ERINNERN_MS eine Zusammenfassung (`info`),
 *   - kommt RUHE_MS lang kein Wechsel mehr, eine `info`-Zeile "connection stable again" mit dem
 *     erreichten Zustand, der Anzahl Wechsel und der Dauer.
 *
 * "Schnell" heisst: weniger als FLAP_MS seit dem letzten Wechsel. Ein echter Neustart (Modul
 * einige Sekunden weg, dann wieder da) bleibt damit unter der Schwelle und wird nicht gebremst.
 *
 * Rein Zustand rein, Text raus - frei von ioBroker, die Zeit kommt vom Aufrufer (testbar mit
 * Fake-Uhr). Das Ausgeben uebernimmt der Adapter ueber fehlerLoggen().
 */

const { dauerText } = require('./meldungsbremse');

/** Weniger als so viel ms seit dem letzten Wechsel gilt als "schnell" (Flattern). */
const FLAP_MS = 30 * 1000;
/** So viele schnelle Wechsel in Folge, bis von Flattern ausgegangen und auf Debug umgestellt wird. */
const SCHWELLE = 3;
/** So lange ohne Wechsel gilt ein Flattern als vorbei (ms). */
const RUHE_MS = 2 * 60000;
/** Abstand der Zusammenfassungen waehrend eines anhaltenden Flatterns (ms). */
const ERINNERN_MS = 15 * 60000;

/**
 * @param {boolean} verbunden  neuer Zustand
 * @returns {string} "connected" oder "disconnected"
 */
function zustandText(verbunden) {
    return verbunden ? 'connected' : 'disconnected';
}

/** Fasst flatternde An-/Abmeldungen je Client zu einer Stoerung zusammen. */
class Verbindungsbremse {
    /**
     * @param {{flapMs?: number, schwelle?: number, ruheMs?: number, erinnernMs?: number}} [opt]  (fuer Tests)
     */
    constructor(opt = {}) {
        this.flapMs = opt.flapMs || FLAP_MS;
        this.schwelle = opt.schwelle || SCHWELLE;
        this.ruheMs = opt.ruheMs || RUHE_MS;
        this.erinnernMs = opt.erinnernMs || ERINNERN_MS;
        /**
         * Zustand je Client-ID.
         * Map<string, {verbunden: boolean, letzter: number, schnell: number, flattern: boolean,
         *   seit: number, anzahl: number, erinnert: number}>
         * - letzter:  Zeit des letzten Wechsels
         * - schnell:  Laenge der aktuellen Folge schneller Wechsel (1 = isolierter Wechsel)
         * - seit:     Beginn der aktuellen schnellen Folge (fuer die Dauer im Text)
         * - anzahl:   Wechsel seit Beginn des Flatterns
         */
        this.stoerungen = new Map();
    }

    /**
     * Eine An- oder Abmeldung eines Moduls.
     *
     * @param {string} id         Client-ID des Moduls
     * @param {boolean} verbunden true = angemeldet, false = abgemeldet
     * @param {number} [jetzt]    Zeit in ms
     * @returns {{stufe: 'info'|'debug', text: string}[]} Logzeilen
     */
    verbindung(id, verbunden, jetzt = Date.now()) {
        const s = this.stoerungen.get(id);
        if (!s) {
            this.stoerungen.set(id, {
                verbunden,
                letzter: jetzt,
                schnell: 1,
                flattern: false,
                seit: jetzt,
                anzahl: 1,
                erinnert: jetzt,
            });
            return [{ stufe: 'info', text: `MQTT client ${zustandText(verbunden)}: ${id}` }];
        }

        const vorher = s.letzter;
        const dt = jetzt - s.letzter;
        s.letzter = jetzt;
        s.verbunden = verbunden;

        if (dt >= this.flapMs) {
            // Sauberer, einzelner Wechsel: ein etwaiges Flattern ist vorbei. Es endete beim letzten
            // Wechsel (vorher), nicht jetzt - die ruhige Luecke zaehlt nicht zur Dauer.
            const aus = [];
            if (s.flattern) {
                aus.push(this.schluss(id, s, vorher));
                s.flattern = false;
            }
            s.schnell = 1;
            s.seit = jetzt;
            aus.push({ stufe: 'info', text: `MQTT client ${zustandText(verbunden)}: ${id}` });
            return aus;
        }

        // Schneller Wechsel.
        s.schnell++;
        s.anzahl++;
        if (s.flattern) {
            const aus = [{ stufe: 'debug', text: `MQTT client ${zustandText(verbunden)}: ${id} (#${s.anzahl})` }];
            if (jetzt - s.erinnert >= this.erinnernMs) {
                aus.push({
                    stufe: 'info',
                    text: `${id}: connection still unstable for ${dauerText(jetzt - s.seit)} (${s.anzahl} changes in total)`,
                });
                s.erinnert = jetzt;
            }
            return aus;
        }
        if (s.schnell >= this.schwelle) {
            // Ab hier gilt es als Flattern: ankuendigen, der Rest geht ins Debug-Log.
            s.flattern = true;
            s.anzahl = s.schnell;
            s.erinnert = jetzt;
            return [
                {
                    stufe: 'info',
                    text: `${id}: connection unstable (${s.schnell} changes in ${dauerText(jetzt - s.seit)}) - further changes are logged at debug level until it settles`,
                },
            ];
        }
        // Noch unter der Schwelle: weiter informativ.
        return [{ stufe: 'info', text: `MQTT client ${zustandText(verbunden)}: ${id}` }];
    }

    /**
     * Zyklisch aufrufen: ein Flattern, das RUHE_MS lang keinen Wechsel mehr hatte, abschliessen.
     *
     * @param {number} [jetzt] Zeit in ms
     * @returns {{stufe: 'info', text: string}[]} je beruhigter Verbindung eine Zeile
     */
    pruefen(jetzt = Date.now()) {
        const aus = [];
        for (const [id, s] of [...this.stoerungen]) {
            if (s.flattern && jetzt - s.letzter >= this.ruheMs) {
                // Das Flattern endete beim letzten Wechsel (s.letzter), die Ruhezeit zaehlt nicht mit.
                aus.push(this.schluss(id, s, s.letzter));
                s.flattern = false;
                s.schnell = 1;
            }
        }
        return aus;
    }

    /**
     * Client ist weg (Adapter beendet, Modul entfernt): seinen Zustand vergessen.
     *
     * @param {string} id  Client-ID
     */
    vergessen(id) {
        this.stoerungen.delete(id);
    }

    /**
     * Logzeile zum Ende eines Flatterns.
     *
     * @param {string} id  Client-ID
     * @param {{verbunden: boolean, seit: number, anzahl: number}} s  Zustand
     * @param {number} ende  Zeit des letzten Wechsels des Flatterns in ms
     * @returns {{stufe: 'info', text: string}} Logzeile
     */
    schluss(id, s, ende) {
        return {
            stufe: 'info',
            text: `${id}: connection stable again (now ${zustandText(s.verbunden)}) - ${s.anzahl} changes within ${dauerText(ende - s.seit)}`,
        };
    }
}

module.exports = { Verbindungsbremse, FLAP_MS, SCHWELLE, RUHE_MS, ERINNERN_MS };
