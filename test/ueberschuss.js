'use strict';

/*
 * Rechenkern der Überschussregelung „solarklimatisieren" (lib/regel/ueberschuss.js).
 * Rein getestet: Uhr und Eingänge herein, Entscheidung und Zustand heraus (kein Date.now).
 */

const { expect } = require('chai');
const u = require('../lib/regel/ueberschuss');

const T0 = Date.parse('2026-12-03T11:00:00Z');
const frisch = (wert, t) => ({ wert, zeit: t });

/** Standard-Eingang: Akku voll, PV hoch, Winter (heizen), im Zeitplanfenster. */
function eingang(t, over = {}) {
    return {
        pv: frisch(500, t),
        ueberschuss: null,
        soc: frisch(97, t),
        packSocs: [97, 97],
        akkuLeistung: frisch(10, t),
        ausgang: frisch(250, t),
        verbrauchW: 200,
        raum: frisch(19, t), // <= heizenBisRaum 21 -> Heizen
        aussen: frisch(5, t), // Mittel 5 < heizenBisAussen 15 -> Heizen
        ziel: 21,
        power: true,
        mode: 'heat',
        heat: true,
        planFenster: true,
        wochentag: 4,
        tag: '2026-12-03',
        taktMs: 30000,
        ...over,
    };
}

/** Startzustand mit frischer Vollladung (sonst ist Balancing fällig und blockiert den Start). */
function zustandVoll(t) {
    return { ...u.neuerZustand(), lastFull: t };
}

describe('Überschussregelung (solarklimatisieren) - Rechenkern', () => {
    it('konfigPruefen: Vorgaben, SoC-Reihenfolge und Leistungs-Reihenfolge werden geprüft', () => {
        expect(u.konfigPruefen().konfig.socStart).to.equal(95);
        expect(u.konfigPruefen().fehler).to.equal(null);
        expect(u.konfigPruefen({ socStart: 95, socStop: 96 }).fehler).to.match(/Sperre|lock/);
        expect(u.konfigPruefen({ einW: 100, ausW: 200 }).fehler).to.match(/Ausschalt|off power/);
        expect(u.konfigPruefen({ betrieb: 'x' }).fehler).to.match(/Betriebsart|operating mode/);
        // alle Zahlfelder sind einstellbar (werden als Zahl übernommen)
        expect(u.konfigPruefen({ einW: '350' }).konfig.einW).to.equal(350);
        expect(u.konfigPruefen({ minLaufMin: '25' }).konfig.minLaufMin).to.equal(25);
    });

    it('akkuBand: Bänder und harte-Sperre-Latch (Sperre bis SocFrei)', () => {
        const k = u.konfigPruefen().konfig;
        expect(u.akkuBand(97, k, false).band).to.equal('start');
        expect(u.akkuBand(90, k, false).band).to.equal('halten');
        expect(u.akkuBand(80, k, false).band).to.equal('unterStop');
        expect(u.akkuBand(15, k, false).band).to.equal('sperre');
        // Latch: einmal gesperrt bleibt gesperrt bis SocFrei (35)
        expect(u.akkuBand(25, k, true)).to.deep.include({ band: 'sperre', gesperrt: true });
        expect(u.akkuBand(36, k, true)).to.deep.include({ gesperrt: false });
    });

    it('richtungWaehlen: Heizen/Kühlen/Ruhe, Außensperre, 24-h-Wechselsperre', () => {
        const k = u.konfigPruefen().konfig;
        const z = u.neuerZustand();
        // Heizen: Raum <= 21 und Außenmittel < 15
        expect(u.richtungWaehlen(19, 5, 8, k, z, T0)).to.equal('heat');
        // Kühlen: Raum >= 24 und Tagesmaximum außen >= 18
        expect(u.richtungWaehlen(25, 20, 29, k, z, T0)).to.equal('cool');
        // Ruhe: Raum dazwischen
        expect(u.richtungWaehlen(22.5, 10, 12, k, z, T0)).to.equal('none');
        // Außensperre: Raum warm, aber außen zu kühl -> kein Kühlen
        expect(u.richtungWaehlen(25, 10, 12, k, z, T0)).to.equal('none');
        // Wechselsperre: läuft heat seit <24 h, Kühlbedingung erfüllt -> bleibt heat
        const zHeat = { ...z, richtung: 'heat', richtungSeit: T0 };
        expect(u.richtungWaehlen(25, 20, 29, k, zHeat, T0 + 3600000)).to.equal('heat');
        // nach 24 h erlaubt der Wechsel
        expect(u.richtungWaehlen(25, 20, 29, k, zHeat, T0 + 25 * 3600000)).to.equal('cool');
    });

    it('veraltete Daten -> state "stale", kein Betrieb', () => {
        const k = u.konfigPruefen().konfig;
        const e = eingang(T0, { soc: frisch(97, T0 - 20 * 60000) }); // SoC 20 min alt (> MaxAlterS 600 s)
        const { ergebnis } = u.bewerten(e, k, zustandVoll(T0), T0);
        expect(ergebnis.state).to.equal('stale');
        expect(ergebnis.laeuft).to.equal(false);
    });

    it('SoC unter Sperre -> batteryLow, Latch bis SocFrei', () => {
        const k = u.konfigPruefen().konfig;
        let z = zustandVoll(T0);
        let r = u.bewerten(eingang(T0, { soc: frisch(15, T0), packSocs: [15, 15] }), k, z, T0);
        expect(r.ergebnis.state).to.equal('batteryLow');
        expect(r.zustand.gesperrt).to.equal(true);
        // bei 30 % (unter SocFrei 35) bleibt gesperrt
        r = u.bewerten(eingang(T0, { soc: frisch(30, T0), packSocs: [30, 30] }), k, r.zustand, T0 + 60000);
        expect(r.zustand.gesperrt).to.equal(true);
        expect(r.ergebnis.state).to.equal('batteryLow');
    });

    it('SoC im Halteband -> waiting (laufen ja, starten nein)', () => {
        const k = u.konfigPruefen().konfig;
        const r = u.bewerten(eingang(T0, { soc: frisch(90, T0), packSocs: [90, 90] }), k, zustandVoll(T0), T0);
        expect(r.ergebnis.state).to.equal('waiting');
        expect(r.ergebnis.laeuft).to.equal(false);
    });

    it('außerhalb des Zeitplanfensters -> kein Einschalten (harte Sperre), auch bei PV-Überschuss', () => {
        const k = u.konfigPruefen().konfig;
        // PV schon lange über EinW, aber planFenster=false
        let z = { ...zustandVoll(T0), einSeit: T0 - 20 * 60000 };
        const r = u.bewerten(eingang(T0, { planFenster: false }), k, z, T0);
        expect(r.ergebnis.state).to.equal('waiting');
        expect(r.ergebnis.laeuft).to.equal(false);
        expect(r.ergebnis.reason).to.match(/Zeitplan|schedule/);
        // beiPlanAus=true hebt die Sperre auf - nur für die Wirkungen, die selbst einschalten
        const k2 = u.konfigPruefen({ beiPlanAus: true, betrieb: 'selbst' }).konfig;
        const r2 = u.bewerten(eingang(T0, { planFenster: false }), k2, z, T0);
        expect(r2.ergebnis.laeuft).to.equal(true);
    });

    it('Ein-Haltezeit: erst nach EinMin bei PV >= EinW startet der Betrieb', () => {
        const k = u.konfigPruefen().konfig;
        let z = zustandVoll(T0);
        // erster Durchgang: PV über EinW, aber einSeit gerade erst gesetzt -> waiting
        let r = u.bewerten(eingang(T0), k, z, T0);
        expect(r.ergebnis.state).to.equal('waiting');
        expect(r.ergebnis.laeuft).to.equal(false);
        // nach EinMin (10) + etwas -> running
        r = u.bewerten(eingang(T0 + 11 * 60000), k, r.zustand, T0 + 11 * 60000);
        expect(r.ergebnis.state).to.equal('running');
        expect(r.ergebnis.laeuft).to.equal(true);
        expect(r.ergebnis.direction).to.equal('heat');
        expect(r.ergebnis.budgetW).to.be.a('number');
        expect(r.zustand.startsHeute).to.equal(1);
    });

    it('läuft: Sollwert-Verschiebung Heizen (+Hub, gedeckelt) und demand-Budget', () => {
        const k = u.konfigPruefen().konfig;
        let z = { ...zustandVoll(T0), einSeit: T0 - 20 * 60000 };
        const r = u.bewerten(eingang(T0, { ziel: 21 }), k, z, T0);
        expect(r.ergebnis.laeuft).to.equal(true);
        expect(r.ergebnis.direction).to.equal('heat');
        // Heizen: +1,5 K -> 22,5, aber nicht über zielMaxHeizen 24
        expect(r.ergebnis.ziel).to.equal(22.5);
        expect(r.ergebnis.targetShift).to.equal(1.5);
        // Budget = min(800, PV 500 + Zuschuss 150) = 650
        expect(r.ergebnis.budgetW).to.equal(650);
        expect(r.ergebnis.demand).to.be.within(k.demandMin, k.demandMax);
    });

    it('Sollwert-Deckel Heizen: ziel 23,5 + 1,5 wird auf zielMaxHeizen 24 begrenzt', () => {
        const k = u.konfigPruefen().konfig;
        let z = { ...zustandVoll(T0), einSeit: T0 - 20 * 60000 };
        const r = u.bewerten(eingang(T0, { ziel: 23.5 }), k, z, T0);
        expect(r.ergebnis.ziel).to.equal(24);
        expect(r.ergebnis.targetShift).to.equal(0.5);
    });

    it('demand-Rampe fällt sofort, wenn der Verbrauch das Budget übersteigt', () => {
        const k = u.konfigPruefen().konfig;
        let z = { ...zustandVoll(T0), einSeit: T0 - 20 * 60000, laeuft: true, seit: T0 - 30 * 60000, demand: 60 };
        // Verbrauch 900 > Budget (650) -> demand -10
        const r = u.bewerten(eingang(T0, { verbrauchW: 900 }), k, z, T0);
        expect(r.ergebnis.demand).to.equal(50);
    });

    it('Balancing fällig -> state balancing, kein Start (Vorrang Akku)', () => {
        const k = u.konfigPruefen().konfig;
        // lastFull vor 20 Tagen -> fällig
        const z = { ...u.neuerZustand(), lastFull: T0 - 20 * 24 * 3600000, einSeit: T0 - 20 * 60000 };
        const r = u.bewerten(eingang(T0), k, z, T0);
        expect(r.ergebnis.balancingDue).to.equal(true);
        expect(r.ergebnis.state).to.equal('balancing');
        expect(r.ergebnis.laeuft).to.equal(false);
    });

    it('Balancing über Pack-Spreizung: Spreizung > SpreizungMax ist fällig', () => {
        const k = u.konfigPruefen().konfig;
        expect(u.balancingFaellig({ lastFull: T0 }, [99, 90], k, T0, 4)).to.equal(true); // Spreizung 9 > 8
        expect(u.balancingFaellig({ lastFull: T0 }, [99, 95], k, T0, 4)).to.equal(false); // 4 <= 8
    });

    it('Taktschutz: zu viele Starts je Stunde verhindern den Start', () => {
        const k = u.konfigPruefen().konfig;
        const z = {
            ...zustandVoll(T0),
            einSeit: T0 - 20 * 60000,
            starts: [T0 - 10 * 60000, T0 - 5 * 60000], // 2 Starts in der letzten Stunde (maxStartsH 2)
        };
        const r = u.bewerten(eingang(T0), k, z, T0);
        expect(r.ergebnis.state).to.equal('waiting');
        expect(r.ergebnis.laeuft).to.equal(false);
        expect(r.ergebnis.reason).to.match(/Takt|cycle/);
    });

    it('läuft weiter, PV fällt unter AusW: erst nach MinLauf beenden', () => {
        const k = u.konfigPruefen().konfig;
        // läuft seit 30 min (> MinLauf 20), PV lange < AusW
        let z = { ...zustandVoll(T0), laeuft: true, seit: T0 - 30 * 60000, ausSeit: T0 - 20 * 60000, demand: 40 };
        const r = u.bewerten(eingang(T0, { pv: frisch(50, T0) }), k, z, T0);
        expect(r.ergebnis.laeuft).to.equal(false);
        expect(r.zustand.laeuft).to.equal(false);
        // Mindestlaufzeit nicht erreicht -> läuft trotz wenig PV weiter
        let z2 = { ...zustandVoll(T0), laeuft: true, seit: T0 - 5 * 60000, ausSeit: T0 - 20 * 60000, demand: 40 };
        const r2 = u.bewerten(eingang(T0, { pv: frisch(50, T0) }), k, z2, T0);
        expect(r2.ergebnis.laeuft).to.equal(true);
    });

    it('Wirkung: selbst und nurPv melden an=true, zusatz an=false; unbekannte Wirkung ist ein Fehler', () => {
        const z = { ...zustandVoll(T0), einSeit: T0 - 20 * 60000 };
        for (const [betrieb, an] of [
            ['selbst', true],
            ['nurPv', true],
            ['zusatz', false],
        ]) {
            const k = u.konfigPruefen({ betrieb }).konfig;
            expect(u.konfigPruefen({ betrieb }).fehler).to.equal(null);
            expect(u.bewerten(eingang(T0), k, z, T0).ergebnis.an, betrieb).to.equal(an);
        }
        expect(u.konfigPruefen({ betrieb: 'quatsch' }).fehler).to.be.a('string');
    });

    describe('1 - Akku-Leistung optional (Vollladung)', () => {
        const k = u.konfigPruefen({ vollHalteMin: 60 }).konfig;
        it('ohne Datenpunkt: Ladestand >= 99 % über die Haltezeit gilt als voll -> Start', () => {
            let z = u.neuerZustand(); // nie voll gewesen -> balancing fällig
            const ohne = t => eingang(t, { soc: frisch(100, t), packSocs: [], akkuLeistung: null });
            let r = u.bewerten(ohne(T0), k, z, T0);
            expect(r.ergebnis.state).to.equal('balancing');
            z = r.zustand;
            r = u.bewerten(ohne(T0 + 30 * 60000), k, z, T0 + 30 * 60000);
            expect(r.zustand.lastFull).to.equal(null); // Haltezeit noch nicht um
            z = { ...r.zustand, einSeit: T0 };
            const t2 = T0 + 61 * 60000;
            r = u.bewerten(ohne(t2), k, z, t2);
            expect(r.zustand.lastFull).to.equal(t2);
            expect(r.ergebnis.balancingDue).to.equal(false);
            expect(r.ergebnis.laeuft).to.equal(true);
        });
        it('mit Datenpunkt: Ladeleistung >= 30 W verhindert „voll"', () => {
            let z = { ...u.neuerZustand(), vollSeit: T0 - 120 * 60000 };
            const mit = t => eingang(t, { soc: frisch(100, t), packSocs: [], akkuLeistung: frisch(45, t) });
            const r = u.bewerten(mit(T0), k, z, T0);
            expect(r.zustand.lastFull).to.equal(null);
            expect(r.zustand.vollSeit).to.equal(null);
            expect(r.ergebnis.state).to.equal('balancing');
            // unter 30 W zählt die Haltezeit
            const r2 = u.bewerten(eingang(T0, { soc: frisch(100, T0), packSocs: [], akkuLeistung: frisch(10, T0) }), k, u.neuerZustand(), T0);
            expect(r2.zustand.vollSeit).to.equal(T0);
        });
    });

    describe('3 - eigener Sollwert außerhalb des Zeitplans', () => {
        const z = () => ({ ...zustandVoll(T0), einSeit: T0 - 20 * 60000 });
        it('selbst + „Auch außerhalb": außerhalb des Fensters gilt „Heizen auf"', () => {
            const k = u.konfigPruefen({ betrieb: 'selbst', beiPlanAus: true, zielHeizenAus: 21.5 }).konfig;
            const r = u.bewerten(eingang(T0, { planFenster: false, ziel: 18 }), k, z(), T0);
            expect(r.ergebnis.laeuft).to.equal(true);
            expect(r.ergebnis.ziel).to.equal(21.5);
            expect(r.ergebnis.eigenerSoll).to.equal(true);
            expect(r.ergebnis.targetShift).to.equal(3.5);
        });
        it('nurPv + „Auch außerhalb": Kühlen auf den eigenen Sollwert', () => {
            const k = u.konfigPruefen({ betrieb: 'nurPv', beiPlanAus: true, zielKuehlenAus: 23 }).konfig;
            const sommer = eingang(T0, { planFenster: false, raum: frisch(26, T0), aussen: frisch(30, T0), ziel: null });
            const r = u.bewerten(sommer, k, z(), T0);
            expect(r.ergebnis.direction).to.equal('cool');
            expect(r.ergebnis.ziel).to.equal(23);
            expect(r.ergebnis.targetShift).to.equal(0);
        });
        it('im Fenster bleibt es bei Plan-Sollwert + K', () => {
            const k = u.konfigPruefen({ betrieb: 'selbst', beiPlanAus: true }).konfig;
            const r = u.bewerten(eingang(T0, { planFenster: true, ziel: 21 }), k, z(), T0);
            expect(r.ergebnis.ziel).to.equal(22.5);
            expect(r.ergebnis.eigenerSoll).to.equal(false);
        });
        it('zusatz: „Auch außerhalb" wirkt nicht - außerhalb des Fensters kein Start', () => {
            const k = u.konfigPruefen({ betrieb: 'zusatz', beiPlanAus: true }).konfig;
            const r = u.bewerten(eingang(T0, { planFenster: false }), k, z(), T0);
            expect(r.ergebnis.laeuft).to.equal(false);
            expect(r.ergebnis.state).to.equal('waiting');
            expect(r.ergebnis.warten).to.equal('schedule');
        });
    });

    describe('3 - Wechselrichter-Ausgang (ausgangPlanen)', () => {
        const gruppe = (geraete, mehr = {}) => ({ steuern: true, probe: false, maxAusgangW: 800, ruheW: 0, geraete, ...mehr });
        it('Begrenzung: Klima-Verbrauch, höchstens Budget und Wechselrichter max., auf 10 W gerundet', () => {
            let p = u.ausgangPlanen(gruppe([{ laeuft: true, verbrauchW: 433, budgetW: 650 }]), null);
            expect(p.schreiben).to.equal(430);
            p = u.ausgangPlanen(gruppe([{ laeuft: true, verbrauchW: 900, budgetW: 650 }]), null);
            expect(p.schreiben).to.equal(650);
            p = u.ausgangPlanen(gruppe([{ laeuft: true, verbrauchW: 1500, budgetW: 1500 }]), null);
            expect(p.schreiben).to.equal(800);
        });
        it('Summe: mehrere Geräte an einem Datenpunkt, nur die laufenden zählen', () => {
            const p = u.ausgangPlanen(
                gruppe([
                    { laeuft: true, verbrauchW: 250, budgetW: 700 },
                    { laeuft: true, verbrauchW: 300, budgetW: 700 },
                    { laeuft: false, verbrauchW: 400, budgetW: 700 },
                ]),
                null,
            );
            expect(p.schreiben).to.equal(550);
            const q = u.ausgangPlanen(
                gruppe([
                    { laeuft: true, verbrauchW: 500, budgetW: 700 },
                    { laeuft: true, verbrauchW: 500, budgetW: 700 },
                ]),
                null,
            );
            expect(q.schreiben).to.equal(700); // Summe 1000 > Budget 700
        });
        it('nur bei Änderung: gleicher Wert wird nicht erneut geschrieben', () => {
            const g = gruppe([{ laeuft: true, verbrauchW: 300, budgetW: 650 }]);
            const p1 = u.ausgangPlanen(g, null);
            const p2 = u.ausgangPlanen(g, p1.zustand);
            expect(p1.schreiben).to.equal(300);
            expect(p2.schreiben).to.equal(null);
        });
        it('Ruhewert: einmal, wenn der Modus ruht, danach nichts mehr bis er wieder läuft', () => {
            const laeuft = gruppe([{ laeuft: true, verbrauchW: 300, budgetW: 650 }], { ruheW: 50 });
            const ruht = gruppe([{ laeuft: false, verbrauchW: 0, budgetW: null }], { ruheW: 50 });
            const p1 = u.ausgangPlanen(laeuft, null);
            const p2 = u.ausgangPlanen(ruht, p1.zustand);
            expect(p2.schreiben).to.equal(50);
            const p3 = u.ausgangPlanen(ruht, p2.zustand);
            expect(p3.schreiben).to.equal(null);
            const p4 = u.ausgangPlanen(laeuft, p3.zustand);
            expect(p4.schreiben).to.equal(300); // läuft wieder: auch derselbe Wert wie zuletzt
            // nach dem Start (kein Zustand) ruht der Modus: einmal den Ruhewert
            expect(u.ausgangPlanen(ruht, null).schreiben).to.equal(50);
        });
        it('kein Schreiben ohne Haken und im Probelauf (dort nur „würde")', () => {
            const g = [{ laeuft: true, verbrauchW: 300, budgetW: 650 }];
            expect(u.ausgangPlanen(gruppe(g, { steuern: false }), null).schreiben).to.equal(null);
            const p = u.ausgangPlanen(gruppe(g, { probe: true }), null);
            expect(p.schreiben).to.equal(null);
            expect(p.wuerde).to.equal(300);
            expect(u.ausgangPlanen(gruppe(g, { probe: true }), p.zustand).wuerde).to.equal(null); // nur bei Änderung
        });
    });

    it('Ruhewert wird auf 0 .. Wechselrichter max. begrenzt', () => {
        expect(u.konfigPruefen({ ruheW: 5000, maxAusgangW: 800 }).konfig.ruheW).to.equal(800);
        expect(u.konfigPruefen({ ruheW: -3 }).konfig.ruheW).to.equal(0);
        expect(u.konfigPruefen({}).konfig.ruheW).to.equal(0);
    });

    it('wartend: der Grund steht in warten (sun / battery / schedule / pause)', () => {
        const k = u.konfigPruefen().konfig;
        const r = u.bewerten(eingang(T0, { pv: frisch(100, T0) }), k, zustandVoll(T0), T0);
        expect(r.ergebnis.warten).to.equal('sun');
        const r2 = u.bewerten(eingang(T0, { soc: frisch(90, T0), packSocs: [90, 90] }), k, zustandVoll(T0), T0);
        expect(r2.ergebnis.warten).to.equal('battery');
    });

    it('5 - feste Volllade-Tage: Tag gewählt und heute noch nicht voll -> balancing', () => {
        const k = u.konfigPruefen({ balancingWochentage: [4] }).konfig;
        const z = { ...zustandVoll(T0 - 2 * 24 * 3600000), einSeit: T0 - 20 * 60000 };
        const r = u.bewerten(eingang(T0, { wochentag: 4 }), k, z, T0);
        expect(r.ergebnis.balancingDue).to.equal(true);
        expect(r.ergebnis.state).to.equal('balancing');
        const r2 = u.bewerten(eingang(T0, { wochentag: 3 }), k, z, T0);
        expect(r2.ergebnis.balancingDue).to.equal(false);
    });

    it('Tagesreset der Zähler beim Ortstagswechsel', () => {
        const k = u.konfigPruefen().konfig;
        const z = { ...zustandVoll(T0), tag: '2026-12-02', startsHeute: 5, energieHeuteWh: 100, laufzeitHeuteMs: 99 };
        const r = u.bewerten(eingang(T0, { tag: '2026-12-03' }), k, z, T0);
        expect(r.zustand.startsHeute).to.be.below(5); // zurückgesetzt (+ evtl. 1 neuer Start)
        expect(r.zustand.tag).to.equal('2026-12-03');
    });
});
