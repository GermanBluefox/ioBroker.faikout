'use strict';

/**
 * Überschussregelung „solarklimatisieren" - Rechenkern. Rein: keine Timer, kein Date.now; Uhr,
 * Eingaenge und der bisherige Zustand kommen herein, Ergebnis und neuer Zustand gehen hinaus
 * (wie bedarf.js / feuchte.js). Der globale Probelauf gilt ausserhalb (Koordinator/Engine).
 *
 * Zweck: überschüssigen PV-Strom (Balkonkraftwerk/Akku) EFFIZIENT zum Zuheizen (Winter) bzw. Kühlen
 * (Sommer) nutzen - ein Effizienz-ZUSATZ, kein erzwungenes oder primäres Heizen und kein Netzbezug.
 * Eingeschaltet wird NUR, wenn (a) Überschuss da ist, (b) der Akku voll genug ist und (c) der
 * Zeitplan es erlaubt (das aktive Wochenplanfenster ist eine harte Einschalt-Sperre).
 *
 * Stellgröße ist vor allem die Sollwert-Verschiebung (der Raum als Wärme-/Kältespeicher); die
 * Leistungsgrenze (demand) dient nur als Deckel gegen Netzbezug. Alle Schwellen, Zeiten und
 * Grenzen sind Einstellungen (nichts ist hartkodiert).
 */

const texte = require('./texte');

/** Vorgaben (Startwerte aus dem Plan 02.12.2026, §5). Alles einstellbar. */
const VORGABEN = {
    aktiv: false,
    // Wirkung: 'zusatz' (Zeitplan führt, der Überschuss verschiebt nur den Sollwert) | 'selbst' (schaltet
    // zusätzlich selbst ein und wählt Heizen/Kühlen) | 'nurPv' (wie 'selbst', und ohne laufenden Überschuss
    // bleibt auch der Zeitplan aus; Frostschutz und Handeingriff behalten Vorrang - siehe koordinator.js)
    betrieb: 'zusatz',
    maxAusgangW: 800, // Deckel des Wechselrichter-Ausgangs
    ausgangSteuern: false, // faikout schreibt den Wechselrichter-Ausgang selbst (AusgangSollId)
    ruheW: 0, // einmal geschriebener Ausgang, wenn der Modus ruht (Überschuss endet, pausiert, aus)
    einW: 300, // PV (geglättet) ab hier einschalten
    ausW: 150, // PV darunter ausschalten
    einMin: 10, // Haltezeit Einschalten (min)
    ausMin: 15, // Haltezeit Ausschalten (min)
    socStart: 95, // ab hier Start erlaubt
    socStop: 85, // darunter Überschuss-Betrieb aus
    socSperre: 20, // harte Sperre für jede Klima-Last
    socFrei: 35, // Ende der harten Sperre
    socObergrenze: 0, // >0: oberhalb läuft der Modus auch ohne Leistungsschwelle mit Mindestleistung (Akku entlasten); 0 = aus
    akkuZuschussW: 150, // Zuschlag im Kopfband (SoC >= Start)
    hubKuehlenK: 2, // Sollwert senken beim Kühlen
    hubHeizenK: 1.5, // Sollwert anheben beim Heizen
    zielMinKuehlen: 21, // nicht unter diesen Wert senken
    zielMaxHeizen: 24, // nicht über diesen Wert anheben
    beiPlanAus: false, // AUS (Opt-in): nur mit true läuft der Modus auch außerhalb des Zeitplanfensters
    zielHeizenAus: 21, // eigener Sollwert außerhalb des Plans (Heizen)
    zielKuehlenAus: 23, // eigener Sollwert außerhalb des Plans (Kühlen)
    kuehlenAbRaum: 24, // Kühlen erst ab dieser Raumtemperatur
    heizenBisRaum: 21, // Heizen nur bis zu dieser Raumtemperatur
    heizenBisAussen: 15, // Heizen nur, wenn Außenmittel (24 h) darunter
    kuehlenAbAussen: 18, // Kühlen nur, wenn Tagesmaximum außen darüber
    richtungSperreH: 24, // Wechsel Heizen <-> Kühlen frühestens nach so vielen Stunden
    raumHystereseK: 0.5, // Hysterese an der Raumgrenze (Richtung)
    minLaufMin: 20, // Mindestlaufzeit
    minPauseMin: 15, // Mindestpause
    maxStartsH: 2, // höchstens so viele Starts je Stunde
    balancingTage: 10, // Vollladung spätestens alle n Tage
    spreizungMax: 8, // Pack-Spreizung in Punkten, ab der Balancing fällig ist
    vollHalteMin: 60, // Vollladung gilt erst nach so vielen Minuten ≥99 % (+ <30 W, wenn die Akku-Leistung bekannt ist)
    vollLadeW: 30, // Ladeleistung darunter zählt als „kaum Ladung" (Vollladungs-Erkennung)
    balancingWochentage: [], // feste Balancing-Tage (0=So..6=Sa); leer = keine
    maxAlterS: 600, // Datenfrische: älter → Überschuss-Anteil zurücknehmen
    glaettenMs: 5 * 60000, // PV-Glättung (gleitendes Mittel)
    demandStart: 30, // Start-demand %
    demandSchritt: 10, // Änderung je Minute (hoch) bzw. sofort (runter)
    demandMax: 100,
    demandMin: 30,
};

/** Alle Zahlfelder der Einstellungen (einige davon gibt es zusätzlich als schreibbaren Datenpunkt). */
const ZAHLFELDER = [
    'maxAusgangW',
    'ruheW',
    'einW',
    'ausW',
    'einMin',
    'ausMin',
    'socStart',
    'socStop',
    'socSperre',
    'socFrei',
    'socObergrenze',
    'akkuZuschussW',
    'hubKuehlenK',
    'hubHeizenK',
    'zielMinKuehlen',
    'zielMaxHeizen',
    'zielHeizenAus',
    'zielKuehlenAus',
    'kuehlenAbRaum',
    'heizenBisRaum',
    'heizenBisAussen',
    'kuehlenAbAussen',
    'richtungSperreH',
    'minLaufMin',
    'minPauseMin',
    'maxStartsH',
    'balancingTage',
    'spreizungMax',
    'vollHalteMin',
    'maxAlterS',
];

/** Die drei Wirkungen (Kacheln der Einstellungsseite). */
const BETRIEBE = ['zusatz', 'selbst', 'nurPv'];

/**
 * Konfiguration mit den Vorgaben zusammenführen und prüfen.
 *
 * @param {object} [roh]  Konfiguration
 * @returns {{konfig: object, fehler: string|null}} geprüfte Konfiguration
 */
function konfigPruefen(roh = {}) {
    const k = { ...VORGABEN, ...roh };
    for (const f of ZAHLFELDER) {
        k[f] = Number(k[f]);
    }
    if (!Array.isArray(k.balancingWochentage)) {
        k.balancingWochentage = [];
    }
    k.ausgangSteuern = k.ausgangSteuern === true;
    // Ruhewert: 0 .. Wechselrichter max. (ungültig = Vorgabe)
    k.ruheW = Number.isFinite(k.ruheW) ? Math.max(0, Math.min(k.maxAusgangW, k.ruheW)) : VORGABEN.ruheW;
    const fehler =
        (!BETRIEBE.includes(k.betrieb) && texte.t('ueberschuss.betriebUnbekannt', { wert: k.betrieb })) ||
        // Reihenfolge der Akkugrenzen: Sperre < Frei < Stop < Start (sonst flattert/sperrt es widersprüchlich)
        (!(k.socSperre < k.socFrei && k.socFrei <= k.socStop && k.socStop <= k.socStart && k.socStart <= 100) &&
            texte.t('ueberschuss.socReihenfolge', {
                sperre: k.socSperre,
                frei: k.socFrei,
                stop: k.socStop,
                start: k.socStart,
            })) ||
        (!(k.ausW >= 0 && k.ausW <= k.einW) &&
            texte.t('ueberschuss.leistungReihenfolge', { ein: k.einW, aus: k.ausW })) ||
        (!(k.maxAusgangW > 0) && texte.t('ueberschuss.ausgangUngueltig', { wert: k.maxAusgangW })) ||
        null;
    return { konfig: k, fehler };
}

/** Leerer Zustand je Gerät (restart-fest, nur Latches und Zeiten). */
function neuerZustand() {
    return {
        v: 1,
        pvVerlauf: [], // [[zeit, wert], ...] für die Glättung
        aussenVerlauf: [], // [[zeit, wert], ...] 24 h (Mittel + Tagesmaximum)
        laeuft: false, // Überschuss-Betrieb aktiv
        seit: null, // Start des laufenden Betriebs (Mindestlaufzeit)
        pauseSeit: null, // Ende des letzten Betriebs (Mindestpause)
        starts: [], // Startzeiten der letzten Stunde (MaxStartsH)
        einSeit: null, // seit wann PV >= EinW ununterbrochen
        ausSeit: null, // seit wann PV < AusW (bzw. Stop-Bedingung) ununterbrochen
        richtung: 'none', // 'heat' | 'cool' | 'none'
        richtungSeit: null, // Zeitpunkt des letzten Richtungswechsels
        gesperrt: false, // harte SoC-Sperre aktiv (Latch bis SocFrei)
        lastFull: null, // Zeitpunkt der letzten Vollladung
        vollSeit: null, // seit wann die Vollladungs-Bedingung erfüllt ist
        demand: null, // aktueller demand-Rampenwert
        tag: null, // Ortstag (YYYY-MM-DD) für die Tagesreset-Zähler
        laufzeitHeuteMs: 0,
        energieHeuteWh: 0,
        startsHeute: 0,
    };
}

/**
 * Gleitendes Mittel über ein Zeitfenster (für PV-Glättung). Höchstens ein Wert je Minute.
 *
 * @param {Array<[number, number]>} verlauf  bisheriger Verlauf
 * @param {number|null} wert  neuer Wert oder null
 * @param {number} jetzt  Uhr (ms)
 * @param {number} fensterMs  Fensterlänge
 * @returns {{verlauf: Array<[number, number]>, mittel: number|null}} neuer Verlauf und Mittel
 */
function glaetten(verlauf, wert, jetzt, fensterMs) {
    let v = (verlauf || []).filter(([t]) => jetzt - t <= fensterMs && t <= jetzt);
    if (Number.isFinite(wert)) {
        const letzter = v[v.length - 1];
        if (letzter && jetzt - letzter[0] < 60000) {
            v = [...v.slice(0, -1), [letzter[0], wert]];
        } else {
            v = [...v, [jetzt, wert]];
        }
    }
    if (!v.length) {
        return { verlauf: v, mittel: null };
    }
    const mittel = v.reduce((s, [, w]) => s + w, 0) / v.length;
    return { verlauf: v, mittel: Math.round(mittel) };
}

/**
 * 24-h-Verlauf der Außentemperatur fortführen und Mittel + Tagesmaximum berechnen.
 *
 * @param {Array<[number, number]>} verlauf  bisheriger Verlauf
 * @param {number|null} wert  aktueller Außenwert oder null
 * @param {number} jetzt  Uhr (ms)
 * @returns {{verlauf: Array<[number, number]>, mittel: number|null, max: number|null}} neuer Verlauf, Mittel, Maximum
 */
function aussenFenster(verlauf, wert, jetzt) {
    const tag = 24 * 3600000;
    let v = (verlauf || []).filter(([t]) => jetzt - t <= tag && t <= jetzt);
    if (Number.isFinite(wert)) {
        const letzter = v[v.length - 1];
        if (letzter && jetzt - letzter[0] < 5 * 60000) {
            v = [...v.slice(0, -1), [letzter[0], wert]];
        } else {
            v = [...v, [jetzt, wert]];
        }
    }
    if (!v.length) {
        return { verlauf: v, mittel: null, max: null };
    }
    const mittel = v.reduce((s, [, w]) => s + w, 0) / v.length;
    return { verlauf: v, mittel: Math.round(mittel * 10) / 10, max: Math.max(...v.map(([, w]) => w)) };
}

/**
 * Richtung (Saisonumschaltung), raumgeführt mit Außen-Sperre, 0,5-K-Hysterese und
 * Wechselsperre (frühestens nach `richtungSperreH` Stunden).
 *
 * @param {number|null} raum  Raumtemperatur
 * @param {number|null} aussenMittel  Außenmittel 24 h
 * @param {number|null} aussenMax  Tagesmaximum außen
 * @param {object} k  Konfiguration
 * @param {object} z  Zustand (wird NICHT verändert; nur gelesen)
 * @param {number} jetzt  Uhr (ms)
 * @returns {'heat'|'cool'|'none'} Richtung
 */
function richtungWaehlen(raum, aussenMittel, aussenMax, k, z, jetzt) {
    if (!Number.isFinite(raum)) {
        return 'none';
    }
    const hy = k.raumHystereseK;
    const alt = z.richtung || 'none';
    // Hysterese: eine laufende Richtung hält 0,5 K über ihre Einschaltgrenze hinaus.
    const kuehlenRaum = alt === 'cool' ? raum >= k.kuehlenAbRaum - hy : raum >= k.kuehlenAbRaum;
    const heizenRaum = alt === 'heat' ? raum <= k.heizenBisRaum + hy : raum <= k.heizenBisRaum;
    const kuehlenAussen = Number.isFinite(aussenMax) && aussenMax >= k.kuehlenAbAussen;
    const heizenAussen = Number.isFinite(aussenMittel) && aussenMittel < k.heizenBisAussen;
    let gewuenscht = 'none';
    if (kuehlenRaum && kuehlenAussen) {
        gewuenscht = 'cool';
    } else if (heizenRaum && heizenAussen) {
        gewuenscht = 'heat';
    }
    // Wechsel Heizen <-> Kühlen frühestens nach richtungSperreH Stunden; zu/aus 'none' ist jederzeit erlaubt.
    if (gewuenscht !== 'none' && alt !== 'none' && gewuenscht !== alt) {
        if (z.richtungSeit != null && jetzt - z.richtungSeit < k.richtungSperreH * 3600000) {
            return alt;
        }
    }
    return gewuenscht;
}

/**
 * Akkulage aus dem SoC mit harter-Sperre-Latch (Sperre bis SocFrei).
 *
 * @param {number|null} soc  SoC in %
 * @param {object} k  Konfiguration
 * @param {boolean} gesperrtAlt  war die harte Sperre aktiv?
 * @returns {{band: 'sperre'|'unterStop'|'halten'|'start'|'unbekannt', gesperrt: boolean}} Lage und neuer Sperr-Latch
 */
function akkuBand(soc, k, gesperrtAlt) {
    if (!Number.isFinite(soc)) {
        return { band: 'unbekannt', gesperrt: !!gesperrtAlt };
    }
    // Harte Sperre: ab SocSperre aktiv, erst ab SocFrei wieder frei (Latch).
    let gesperrt = !!gesperrtAlt;
    if (soc < k.socSperre) {
        gesperrt = true;
    } else if (soc >= k.socFrei) {
        gesperrt = false;
    }
    if (gesperrt) {
        return { band: 'sperre', gesperrt };
    }
    if (soc < k.socStop) {
        return { band: 'unterStop', gesperrt };
    }
    if (soc < k.socStart) {
        return { band: 'halten', gesperrt };
    }
    return { band: 'start', gesperrt };
}

/**
 * Vollladung erkennen: alle Packs ≥ 99 % für `vollHalteMin` Minuten - und, wenn die Akku-Leistung als
 * Datenpunkt bekannt ist, zusätzlich Ladeleistung unter `vollLadeW`. Ohne diesen (optionalen) Datenpunkt
 * genügt der Ladestand: sonst würde „voll" nie erkannt und der Modus bliebe dauerhaft in „balancing".
 * Setzt lastFull, sonst zählt die Haltezeit weiter.
 *
 * @param {object} z  Zustand (wird verändert: vollSeit, lastFull)
 * @param {number[]} packSocs  Pack-SoCs
 * @param {number|null} soc  Gesamt-SoC
 * @param {number|null} akkuLeistungW  Ladeleistung (W, Betrag) oder null (kein Datenpunkt)
 * @param {object} k  Konfiguration
 * @param {number} jetzt  Uhr (ms)
 */
function vollladungPruefen(z, packSocs, soc, akkuLeistungW, k, jetzt) {
    const packs = (packSocs || []).filter(Number.isFinite);
    const alleVoll = packs.length ? packs.every(p => p >= 99) : Number.isFinite(soc) && soc >= 99;
    const kaumLadung = Number.isFinite(akkuLeistungW) ? Math.abs(akkuLeistungW) < k.vollLadeW : true;
    if (alleVoll && kaumLadung) {
        if (z.vollSeit == null) {
            z.vollSeit = jetzt;
        } else if (jetzt - z.vollSeit >= k.vollHalteMin * 60000) {
            z.lastFull = jetzt;
        }
    } else {
        z.vollSeit = null;
    }
}

/**
 * Balancing fällig? Keine Vollladung seit `balancingTage` Tagen, ODER Pack-Spreizung über
 * `spreizungMax`, ODER heute ein fester Balancing-Wochentag und noch nicht voll.
 *
 * @param {object} z  Zustand (gelesen)
 * @param {number[]} packSocs  Pack-SoCs
 * @param {object} k  Konfiguration
 * @param {number} jetzt  Uhr (ms)
 * @param {number} wochentag  0=So..6=Sa (Ortszeit, vom Aufrufer)
 * @returns {boolean} true, wenn Balancing Vorrang hat
 */
function balancingFaellig(z, packSocs, k, jetzt, wochentag) {
    const packs = (packSocs || []).filter(Number.isFinite);
    const spreizung = packs.length >= 2 ? Math.max(...packs) - Math.min(...packs) : 0;
    if (spreizung > k.spreizungMax) {
        return true;
    }
    const seitVoll = z.lastFull == null ? Infinity : jetzt - z.lastFull;
    if (seitVoll > k.balancingTage * 24 * 3600000) {
        return true;
    }
    if (k.balancingWochentage.includes(wochentag)) {
        const heuteVoll = z.lastFull != null && jetzt - z.lastFull < 24 * 3600000;
        if (!heuteVoll) {
            return true;
        }
    }
    return false;
}

/**
 * Starts der letzten Stunde zählen (ohne zu verändern).
 *
 * @param {number[]} starts  Startzeiten (ms)
 * @param {number} jetzt  Uhr (ms)
 * @returns {number} Anzahl der Starts in der letzten Stunde
 */
function startsLetzteStunde(starts, jetzt) {
    return (starts || []).filter(t => jetzt - t < 3600000).length;
}

/**
 * Ein Rechenschritt.
 *
 * @param {object} e  Eingang:
 *   {pv:{wert,zeit}, ueberschuss:{wert,zeit}|null, soc:{wert,zeit}, packSocs:number[],
 *    akkuLeistung:{wert,zeit}|null, ausgang:{wert,zeit}|null, verbrauchW:number|null,
 *    raum:{wert,zeit}|null, aussen:{wert,zeit}|null, ziel:number|null, power, mode, heat,
 *    planFenster:boolean, wochentag:number, tag:string}
 * @param {object} k  geprüfte Konfiguration (konfigPruefen().konfig)
 * @param {object|null} z  bisheriger Zustand (neuerZustand())
 * @param {number} jetzt  Uhr (ms)
 * @returns {{ergebnis: object, zustand: object}} Ergebnis und neuer Zustand
 */
function bewerten(e, k, z, jetzt) {
    const zustand = { ...neuerZustand(), ...(z || {}) };
    const ergebnis = {
        aktiv: true,
        laeuft: false,
        an: false, // soll der Modus die Anlage einschalten (Wirkung 'selbst' und 'nurPv')
        state: 'off',
        reason: '',
        direction: 'none',
        availableW: null,
        budgetW: null,
        soc: null,
        targetShift: 0,
        ziel: null, // verschobener Sollwert (falls gesetzt)
        demand: null, // Leistungsgrenze (Budget als %), null = kein Deckel vom Überschuss
        warten: null, // worauf ein wartender Modus wartet: 'sun' | 'battery' | 'schedule' | 'pause'
        eigenerSoll: false, // Sollwert „Heizen auf"/„Kühlen auf" statt Plan-Sollwert ± K (außerhalb des Zeitplans)
        balancingDue: false,
        lastFull: zustand.lastFull,
    };

    // Tagesreset der Zähler beim Ortstagswechsel (vom Aufrufer gelieferter Tag).
    if (e.tag && zustand.tag !== e.tag) {
        zustand.tag = e.tag;
        zustand.laufzeitHeuteMs = 0;
        zustand.energieHeuteWh = 0;
        zustand.startsHeute = 0;
    }

    const beenden = (grund, warFrei = true) => {
        if (zustand.laeuft) {
            zustand.laeuft = false;
            zustand.pauseSeit = jetzt;
            zustand.seit = null;
        }
        zustand.einSeit = warFrei ? zustand.einSeit : null;
        zustand.demand = null;
        ergebnis.reason = grund;
        return { ergebnis, zustand };
    };

    // Eingänge und Frische
    const jung = (q, alterS) => q && Number.isFinite(q.wert) && (q.zeit == null || jetzt - q.zeit <= alterS * 1000);
    const alterS = k.maxAlterS;
    const pvRoh =
        e.ueberschuss && jung(e.ueberschuss, alterS) ? e.ueberschuss.wert : jung(e.pv, alterS) ? e.pv.wert : null;
    const g = glaetten(zustand.pvVerlauf, pvRoh, jetzt, k.glaettenMs);
    zustand.pvVerlauf = g.verlauf;
    ergebnis.availableW = g.mittel;
    const soc = jung(e.soc, alterS) ? e.soc.wert : null;
    ergebnis.soc = soc;

    const af = aussenFenster(
        zustand.aussenVerlauf,
        e.aussen && Number.isFinite(e.aussen.wert) ? e.aussen.wert : null,
        jetzt,
    );
    zustand.aussenVerlauf = af.verlauf;

    // Vollladung / Balancing laufend mitführen (auch wenn der Modus ruht).
    vollladungPruefen(zustand, e.packSocs, soc, e.akkuLeistung ? e.akkuLeistung.wert : null, k, jetzt);
    ergebnis.lastFull = zustand.lastFull;
    const balancing = balancingFaellig(zustand, e.packSocs, k, jetzt, e.wochentag);
    ergebnis.balancingDue = balancing;

    // Datenfrische: sind SoC oder PV veraltet, nichts tun (Überschuss zurücknehmen).
    const socAlt = e.soc && !jung(e.soc, alterS);
    const pvAlt = (!e.ueberschuss || !jung(e.ueberschuss, alterS)) && e.pv && !jung(e.pv, alterS);
    if (soc === null || (pvRoh === null && socAlt) || socAlt || pvAlt) {
        ergebnis.state = 'stale';
        zustand.einSeit = null;
        zustand.ausSeit = null;
        return beenden(texte.t('ueberschuss.stale'), false);
    }

    // Akkulage (mit harter-Sperre-Latch)
    const lage = akkuBand(soc, k, zustand.gesperrt);
    zustand.gesperrt = lage.gesperrt;
    if (lage.band === 'sperre') {
        ergebnis.state = 'batteryLow';
        zustand.einSeit = null;
        zustand.ausSeit = null;
        return beenden(texte.t('ueberschuss.sperre', { soc: Math.round(soc), frei: k.socFrei }), false);
    }

    // Richtung (Saison) laufend bestimmen
    const raum = e.raum && Number.isFinite(e.raum.wert) ? e.raum.wert : null;
    const dir = richtungWaehlen(raum, af.mittel, af.max, k, zustand, jetzt);
    if (dir !== zustand.richtung) {
        zustand.richtung = dir;
        zustand.richtungSeit = jetzt;
    }
    ergebnis.direction = dir;

    // Hysterese-Zeiten für Ein-/Ausschalten (geglättete PV)
    const pv = Number.isFinite(g.mittel) ? g.mittel : 0;
    if (pv >= k.einW) {
        zustand.einSeit = zustand.einSeit == null ? jetzt : zustand.einSeit;
        zustand.ausSeit = null;
    } else if (pv < k.ausW) {
        zustand.ausSeit = zustand.ausSeit == null ? jetzt : zustand.ausSeit;
        zustand.einSeit = null;
    } else {
        // Zwischenband: weder sicher ein noch aus - laufende Zähler bleiben stehen.
    }

    const einReif = zustand.einSeit != null && jetzt - zustand.einSeit >= k.einMin * 60000;
    const ausReif = zustand.ausSeit != null && jetzt - zustand.ausSeit >= k.ausMin * 60000;
    const obergrenze = k.socObergrenze > 0 && soc >= k.socObergrenze; // „Akku entlasten": auch ohne EinW
    // „Auch außerhalb des Zeitplans" gilt nur für die Wirkungen, die selbst einschalten: in 'zusatz'
    // führt der Zeitplan, außerhalb seines Fensters gibt es nichts zu verschieben.
    const ausserhalbErlaubt = k.beiPlanAus === true && k.betrieb !== 'zusatz';
    const planErlaubt = e.planFenster === true || ausserhalbErlaubt;

    // ---- Gründe, NICHT zu laufen (Reihenfolge = Vorrang) ----
    if (zustand.laeuft) {
        // Stop-Bedingungen (erst nach Mindestlaufzeit, außer harte Gründe)
        const mindestLauf = zustand.seit != null && jetzt - zustand.seit < k.minLaufMin * 60000;
        const stopSoc = soc < k.socStop;
        const stopBalancing = balancing;
        const stopLeistung = ausReif && !obergrenze;
        const stopRichtung = dir === 'none';
        if (stopSoc) {
            ergebnis.state = 'batteryLow';
            return beenden(texte.t('ueberschuss.akkuNiedrig', { soc: Math.round(soc), stop: k.socStop }), false);
        }
        if (stopRichtung) {
            return beenden(texte.t('ueberschuss.keineRichtung'));
        }
        if (!mindestLauf && (stopLeistung || stopBalancing)) {
            if (stopBalancing) {
                ergebnis.state = 'balancing';
                return beenden(texte.t('ueberschuss.balancing'));
            }
            ergebnis.state = 'off';
            return beenden(texte.t('ueberschuss.wenigPv', { pv: Math.round(pv), aus: k.ausW }));
        }
        // weiterlaufen (unten)
    } else {
        // Start-Bedingungen
        if (balancing) {
            ergebnis.state = 'balancing';
            return beenden(texte.t('ueberschuss.balancing'));
        }
        if (dir === 'none') {
            ergebnis.state = 'noDemand';
            return beenden(texte.t('ueberschuss.keineRichtung'));
        }
        if (lage.band === 'unterStop') {
            ergebnis.state = 'batteryLow';
            return beenden(texte.t('ueberschuss.akkuNiedrig', { soc: Math.round(soc), stop: k.socStop }), false);
        }
        if (lage.band === 'halten') {
            // laufen ja, starten nein
            ergebnis.state = 'waiting';
            ergebnis.warten = 'battery';
            return beenden(texte.t('ueberschuss.haltenKeinStart', { soc: Math.round(soc), start: k.socStart }), false);
        }
        if (!planErlaubt) {
            ergebnis.state = 'waiting';
            ergebnis.warten = 'schedule';
            return beenden(texte.t('ueberschuss.planZu'));
        }
        if (!(einReif || obergrenze)) {
            ergebnis.state = 'waiting';
            ergebnis.warten = 'sun';
            return beenden(texte.t('ueberschuss.wartenPv', { pv: Math.round(pv), ein: k.einW, min: k.einMin }));
        }
        // Taktschutz
        const pauseOk = zustand.pauseSeit == null || jetzt - zustand.pauseSeit >= k.minPauseMin * 60000;
        const startsOk = startsLetzteStunde(zustand.starts, jetzt) < k.maxStartsH;
        if (!pauseOk || !startsOk) {
            ergebnis.state = 'waiting';
            ergebnis.warten = 'pause';
            return beenden(texte.t('ueberschuss.takt', { pause: k.minPauseMin, starts: k.maxStartsH }));
        }
        // STARTEN
        zustand.laeuft = true;
        zustand.seit = jetzt;
        zustand.starts = [...(zustand.starts || []).filter(t => jetzt - t < 3600000), jetzt];
        zustand.startsHeute = (zustand.startsHeute || 0) + 1;
        zustand.demand = k.demandStart;
    }

    // ---- Läuft: Budget, demand-Rampe, Sollwert-Verschiebung ----
    zustand.laufzeitHeuteMs = (zustand.laufzeitHeuteMs || 0) + (e.taktMs || 0);
    if (Number.isFinite(e.verbrauchW) && e.verbrauchW > 0 && e.taktMs) {
        zustand.energieHeuteWh = (zustand.energieHeuteWh || 0) + (e.verbrauchW * e.taktMs) / 3600000;
    }
    const zuschuss = lage.band === 'start' ? k.akkuZuschussW : 0;
    const budget = Math.min(k.maxAusgangW, Math.max(0, pv) + zuschuss);
    ergebnis.budgetW = Math.round(budget);

    // demand-Rampe: hoch demandSchritt/Minute, sofort runter bei Überschreitung des Budgets/Ausgangs.
    let d = Number.isFinite(zustand.demand) ? zustand.demand : k.demandStart;
    const verbrauch = Number.isFinite(e.verbrauchW) ? e.verbrauchW : null;
    if (verbrauch !== null && (verbrauch > budget || verbrauch > k.maxAusgangW)) {
        d -= k.demandSchritt;
    } else {
        d += k.demandSchritt;
    }
    d = Math.max(k.demandMin, Math.min(k.demandMax, d));
    zustand.demand = d;
    ergebnis.demand = d;

    // Sollwert: außerhalb des Zeitplans (nur 'selbst'/'nurPv' mit „Auch außerhalb des Zeitplans") gilt der
    // eigene Sollwert „Heizen auf"/„Kühlen auf" - es gibt dort keinen Plan-Sollwert zum Verschieben.
    // Sonst: Plan-Sollwert ± K, begrenzt auf „höchstens"/„mindestens".
    if (ausserhalbErlaubt && e.planFenster !== true && (dir === 'heat' || dir === 'cool')) {
        const ziel = dir === 'heat' ? k.zielHeizenAus : k.zielKuehlenAus;
        ergebnis.ziel = ziel;
        ergebnis.eigenerSoll = true;
        ergebnis.targetShift = Number.isFinite(e.ziel) ? Math.round((ziel - e.ziel) * 10) / 10 : 0;
    } else if (Number.isFinite(e.ziel)) {
        if (dir === 'cool') {
            const ziel = Math.max(k.zielMinKuehlen, e.ziel - k.hubKuehlenK);
            ergebnis.ziel = ziel;
            ergebnis.targetShift = Math.round((ziel - e.ziel) * 10) / 10;
        } else if (dir === 'heat') {
            const ziel = Math.min(k.zielMaxHeizen, e.ziel + k.hubHeizenK);
            ergebnis.ziel = ziel;
            ergebnis.targetShift = Math.round((ziel - e.ziel) * 10) / 10;
        }
    }

    ergebnis.laeuft = true;
    ergebnis.an = k.betrieb !== 'zusatz';
    ergebnis.state = 'running';
    ergebnis.reason =
        dir === 'cool'
            ? texte.t('ueberschuss.laeuftKuehlen', { budget: Math.round(budget), hub: ergebnis.targetShift })
            : texte.t('ueberschuss.laeuftHeizen', { budget: Math.round(budget), hub: ergebnis.targetShift });
    return { ergebnis, zustand };
}

/**
 * Wechselrichter-Ausgang (Haken „Wechselrichter-Ausgang steuern"): Sollwert für EINEN Datenpunkt
 * (AusgangSollId) aus allen Geräten, die ihn teilen. Rein; geschrieben wird in index.js.
 *
 *  - Läuft bei mindestens einem Gerät der Überschuss: Summe der Klima-Verbräuche dieser Geräte, begrenzt
 *    auf min(Budget, Wechselrichter max.), auf 10 W gerundet. Geschrieben wird nur bei Änderung.
 *  - Ruht der Modus (Überschuss endet, Gerät pausiert, Modus aus): EINMAL der Ruhewert, danach nichts mehr,
 *    bis der Modus wieder läuft (ein hoch stehen gelassener Ausgang würde den Akku leeren).
 *  - Ohne Haken oder im Probelauf wird nie geschrieben; im Probelauf meldet `wuerde`, was es wäre.
 *
 * @param {object} g  Gruppe {steuern, probe, maxAusgangW, ruheW, geraete: [{laeuft, verbrauchW, budgetW}]}
 * @param {object|null} z  bisheriger Zustand {wert, ruht, wuerde} (null nach dem Start)
 * @returns {{schreiben: number|null, wuerde: number|null, laeuft: boolean, zustand: object}} Entscheidung
 */
function ausgangPlanen(g, z) {
    const zustand = { wert: null, ruht: false, wuerde: null, ...(z || {}) };
    const laufend = (g.geraete || []).filter(x => x && x.laeuft === true);
    const laeuft = laufend.length > 0;
    let soll;
    if (laeuft) {
        const summe = laufend.reduce((s, x) => s + (Number.isFinite(x.verbrauchW) ? Math.max(0, x.verbrauchW) : 0), 0);
        const budgets = laufend.map(x => x.budgetW).filter(Number.isFinite);
        const budget = budgets.length ? Math.min(...budgets) : 0;
        soll = Math.round(Math.max(0, Math.min(summe, budget, g.maxAusgangW)) / 10) * 10;
    } else {
        soll = Math.max(0, Math.min(Number(g.ruheW) || 0, g.maxAusgangW));
    }
    const ergebnis = { schreiben: null, wuerde: null, laeuft, zustand };
    if (g.steuern !== true) {
        return ergebnis;
    }
    // Ruht der Modus und der Ruhewert wurde schon geschrieben: nichts mehr (auch nicht bei geändertem Ruhewert)
    const faellig = laeuft ? soll !== zustand.wert || zustand.ruht : !zustand.ruht;
    if (!faellig) {
        return ergebnis;
    }
    if (g.probe === true) {
        if (soll !== zustand.wuerde) {
            ergebnis.wuerde = soll;
        }
        ergebnis.zustand = { ...zustand, wuerde: soll };
        return ergebnis;
    }
    ergebnis.schreiben = soll;
    ergebnis.zustand = { wert: soll, ruht: !laeuft, wuerde: null };
    return ergebnis;
}

module.exports = {
    VORGABEN,
    BETRIEBE,
    ZAHLFELDER,
    konfigPruefen,
    neuerZustand,
    glaetten,
    aussenFenster,
    richtungWaehlen,
    akkuBand,
    vollladungPruefen,
    balancingFaellig,
    bewerten,
    ausgangPlanen,
};
