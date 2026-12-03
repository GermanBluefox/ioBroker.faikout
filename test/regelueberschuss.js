'use strict';

/*
 * Überschussregelung im Koordinator (solarklimatisieren) - Integration:
 * Sollwert-Verschiebung, demand-Deckel = min(Bedarf, Budget), Vorrang/Gates, aus per Default.
 */

const { expect } = require('chai');
const koordinator = require('../lib/regel/koordinator');
const bedarf = require('../lib/regel/bedarf');
const feuchte = require('../lib/regel/feuchte');
const ueberschuss = require('../lib/regel/ueberschuss');

const T = Date.parse('2026-12-03T11:00:00Z');

function konfig(ue = {}) {
    return {
        betrieb: 'adapter',
        bedarf: bedarf.konfigPruefen({}).konfig,
        feuchte: feuchte.konfigPruefen({}).konfig,
        frostAb: 0,
        frostZiel: 10,
        band: 0.5,
        fuehlerWeg: 'modul',
        korrAbstandMs: 20 * 60000,
        korrMittelMs: 45 * 60000,
        korrTotK: 0.3,
        korrMaxK: 3,
        ueberschuss: ueberschuss.konfigPruefen({ aktiv: true, betrieb: 'zusatz', ...ue }).konfig,
    };
}
const m = (wert, quelle = 'intern') => ({
    messung: wert === null ? null : { wert, zeit: T - 30000 },
    quelle: wert === null ? null : quelle,
    stand: 'ok',
    text: 'x',
});
const szene = {
    name: 'Komfort',
    power: true,
    mode: 'heat',
    soll: 21,
    fan: 'auto',
    deckel: 100,
    bedarf: true,
    feuchte: true,
};

// Zustand, in dem der Überschuss-Betrieb sofort laufen kann (Vollladung bekannt, Ein-Haltezeit erfüllt).
const zustandLauf = () => ({
    ueberschuss: { ...ueberschuss.neuerZustand(), lastFull: T, einSeit: T - 20 * 60000 },
});

function eingang(ue = {}, over = {}) {
    return {
        status: { power: true, mode: 'heat', target: 21, fan: 'auto', demand: 100, heat: true },
        internRaum: null,
        fuehler: { aussen: m(5), raum: m(19), feuchte: m(50) }, // Raum 19 <=21, Außen 5 <15 -> Heizen
        schalter: { plan: true, feuchte: true, bedarf: true, ueberschuss: true },
        szene,
        gesperrt: false,
        faehig: 'yes',
        vortag: null,
        ueberschuss: {
            pv: { wert: 500, zeit: T },
            soc: { wert: 97, zeit: T },
            packSocs: [97, 97],
            akkuLeistung: { wert: 10, zeit: T },
            verbrauchW: 200,
            wochentag: 4,
            tag: '2026-12-03',
            taktMs: 30000,
            ...ue,
        },
        ...over,
    };
}

describe('Regelung: Überschuss im Koordinator (solarklimatisieren)', () => {
    it('zusatz: verschiebt den Sollwert (Heizen +Hub) und deckelt demand auf das Budget', () => {
        const r = koordinator.koordinieren(eingang(), konfig(), zustandLauf(), T);
        // Plan führt (mode heat), Überschuss hebt den Sollwert um 1,5 K an
        expect(r.wunsch.target).to.equal(22.5);
        expect(r.ueberschuss).to.not.equal(null);
        expect(r.ueberschuss.laeuft).to.equal(true);
        expect(r.ueberschuss.direction).to.equal('heat');
        // demand = min(Bedarf, Überschuss-Budget). Budget = PV 500 + Zuschuss 150 = 650 W -> als % < 100
        expect(r.demand).to.be.at.most(r.ueberschuss.demand);
        expect(r.gruende.join(' ')).to.match(/Überschuss|Surplus/);
    });

    it('aus per Default: Modus inaktiv -> keine Verschiebung, kein Überschuss-Ergebnis', () => {
        const r = koordinator.koordinieren(eingang(), konfig({ aktiv: false }), zustandLauf(), T);
        expect(r.wunsch.target).to.equal(21); // unverschoben
        expect(r.ueberschuss).to.equal(null);
    });

    it('Schalter aus: e.schalter.ueberschuss=false -> kein Eingriff', () => {
        const r = koordinator.koordinieren(
            eingang({}, { schalter: { plan: true, feuchte: true, bedarf: true, ueberschuss: false } }),
            konfig(),
            zustandLauf(),
            T,
        );
        expect(r.wunsch.target).to.equal(21);
        expect(r.ueberschuss).to.equal(null);
    });

    it('Zeitplan-Gate: Plan aus (keine Szene) -> kein Einschalten, kein Sollwert-Schub (Default)', () => {
        const r = koordinator.koordinieren(
            eingang({}, { szene: null, status: { power: false, mode: 'off', target: 21, fan: 'auto', demand: 100 } }),
            konfig(),
            zustandLauf(),
            T,
        );
        // kein Plan-Fenster -> der Modus wartet (planZu), verschiebt nichts
        expect(r.wunsch.target).to.equal(undefined);
        expect(r.ueberschuss.laeuft).to.equal(false);
        expect(r.ueberschuss.state).to.equal('waiting');
    });

    it('nurPv: schaltet die Anlage in die Richtung ein (power/mode), auch wenn der Plan sie anhätte', () => {
        const r = koordinator.koordinieren(eingang(), konfig({ betrieb: 'nurPv' }), zustandLauf(), T);
        expect(r.wunsch.power).to.equal(true);
        expect(r.wunsch.mode).to.equal('heat');
        expect(r.wunsch.target).to.equal(22.5);
        expect(r.ueberschuss.an).to.equal(true);
    });

    it('Handeingriff hat Vorrang: gesperrt -> kein Überschuss-Eingriff', () => {
        const r = koordinator.koordinieren(eingang({}, { gesperrt: true }), konfig(), zustandLauf(), T);
        // Handeingriff setzt wunsch zurück; Überschuss greift nicht in wunsch ein
        expect(r.wunsch.target).to.equal(undefined);
        expect(r.zustandText).to.equal('manual');
    });

    it('Akku unter Stop -> batteryLow, kein Eingriff', () => {
        const r = koordinator.koordinieren(
            eingang({ soc: { wert: 80, zeit: T }, packSocs: [80, 80] }),
            konfig(),
            zustandLauf(),
            T,
        );
        expect(r.ueberschuss.laeuft).to.equal(false);
        expect(r.ueberschuss.state).to.equal('batteryLow');
        expect(r.wunsch.target).to.equal(21);
    });
});
