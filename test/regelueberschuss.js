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

    describe('2c - Wirkung „Nur mit Sonnenstrom" (nurPv)', () => {
        const ohneSonne = { pv: { wert: 40, zeit: T } };
        it('Zeitplanfenster ohne Sonne -> Gerät aus (der Zeitplan schaltet nicht ein)', () => {
            const r = koordinator.koordinieren(eingang(ohneSonne), konfig({ betrieb: 'nurPv' }), zustandLauf(), T);
            expect(r.ueberschuss.laeuft).to.equal(false);
            expect(r.wunsch).to.eql({ power: false });
            expect(r.gruende.join(' ')).to.match(/Sonnenstrom|solar power only/);
        });
        it('Zeitplanfenster mit Sonne -> an, Richtung und verschobener Sollwert', () => {
            const r = koordinator.koordinieren(eingang(), konfig({ betrieb: 'nurPv' }), zustandLauf(), T);
            expect(r.wunsch.power).to.equal(true);
            expect(r.wunsch.mode).to.equal('heat');
            expect(r.ueberschussWirkt).to.equal(true);
        });
        it('Frostschutz geht trotzdem durch', () => {
            const k = { ...konfig({ betrieb: 'nurPv' }), frostAb: 12 };
            const e = eingang(ohneSonne, { fuehler: { aussen: m(5), raum: m(8), feuchte: m(50) } });
            const r = koordinator.koordinieren(e, k, zustandLauf(), T);
            expect(r.wunsch.power).to.equal(true);
            expect(r.wunsch.mode).to.equal('heat');
        });
        it('Handeingriff geht trotzdem durch (nichts wird ausgeschaltet)', () => {
            const r = koordinator.koordinieren(eingang(ohneSonne, { gesperrt: true }), konfig({ betrieb: 'nurPv' }), zustandLauf(), T);
            expect(r.wunsch.power).to.equal(undefined);
            expect(r.zustandText).to.equal('manual');
        });
        it('selbst: ohne Sonne läuft der Zeitplan weiter (auch mit Netzstrom)', () => {
            const r = koordinator.koordinieren(eingang(ohneSonne), konfig({ betrieb: 'selbst' }), zustandLauf(), T);
            expect(r.wunsch.power).to.equal(true);
            expect(r.wunsch.target).to.equal(21);
        });
        it('pausiertes Gerät (Kartenschalter aus): keine Sperre, der Zeitplan läuft', () => {
            const r = koordinator.koordinieren(
                eingang(ohneSonne, { schalter: { plan: true, feuchte: true, bedarf: true, ueberschuss: false } }),
                konfig({ betrieb: 'nurPv' }),
                zustandLauf(),
                T,
            );
            expect(r.wunsch.power).to.equal(true);
            expect(r.ueberschuss).to.equal(null);
        });
    });
});

describe('Solarüberschuss im Adapter (main.js + Anlage)', function () {
    // der erste Aufbau laedt main.js mit allen Modulen - auf einem ausgelasteten Rechner dauert das
    this.timeout(60000);
    const { Anlage, aufbau, laufen } = require('./sim/simulator');
    const START = Date.parse('2026-12-03T11:00:00');
    const config = (mehr = {}) => ({
        regelProbelauf: false,
        regelUeberschussAktiv: true,
        regelUeberschussBetrieb: 'selbst',
        regelUeberschussBeiPlanAus: true,
        regelUeberschussPvId: 'pv.0.leistung',
        regelUeberschussSocId: 'pv.0.soc',
        regelUeberschussVollHalteMin: 0,
        regelUeberschussEinMin: 0,
        regelUeberschussMinPauseMin: 0,
        regelUeberschussAusgangSteuern: true,
        regelUeberschussAusgangSollId: 'pv.0.ausgang',
        regelUeberschussRuheW: 20,
        ...mehr,
    });
    const sonne = (a, uhr, pv = 700) => () => {
        a.fremd.set('pv.0.leistung', { val: pv, ts: uhr.t });
        a.fremd.set('pv.0.soc', { val: 100, ts: uhr.t });
        if (!a.fremd.has('pv.0.ausgang')) {
            a.fremd.set('pv.0.ausgang', { val: 0, ts: uhr.t });
        }
    };

    it('4 - neues Gerät startet freigegeben, der Kartenschalter pausiert es', async () => {
        const { a, uhr } = aufbau(config(), START);
        const anlage = new Anlage({ name: 'Sonne A', temp: 19, outside: 5 });
        await laufen(a, uhr, anlage, 2, sonne(a, uhr));
        expect(a.wert('Sonne_A.regulation.surplus.active')).to.equal(true);
        expect(a.regelung.geraete.get('Sonne_A').schalter.ueberschuss).to.equal(true);
        await a.regelung.schalter('Sonne_A', 'surplus.active', false);
        expect(a.regelung.geraete.get('Sonne_A').schalter.ueberschuss).to.equal(false);
    });

    it('vorhandener Datenpunkt mit false bleibt false', async () => {
        const { a, uhr } = aufbau(config(), START);
        a.werte.set('Sonne_B.regulation.surplus.active', { val: false, ack: true });
        const anlage = new Anlage({ name: 'Sonne B', temp: 19, outside: 5 });
        await laufen(a, uhr, anlage, 2, sonne(a, uhr));
        expect(a.wert('Sonne_B.regulation.surplus.active')).to.equal(false);
    });

    it('3 - schreibt den Ausgang (Klima-Verbrauch, höchstens Budget) und einmal den Ruhewert', async () => {
        const { a, uhr } = aufbau(config(), START);
        const anlage = new Anlage({ name: 'Sonne C', temp: 19, outside: 5 });
        await laufen(a, uhr, anlage, 4, sonne(a, uhr));
        expect(a.wert('Sonne_C.regulation.surplus.state')).to.equal('running');
        await a.regelung.ausgangSchreiben();
        const erst = (a.fremdGeschrieben || []).filter(w => w.id === 'pv.0.ausgang');
        expect(erst).to.have.length(1);
        const verbrauch = a.wert('Sonne_C.status.consumption');
        const budget = a.wert('Sonne_C.regulation.surplus.budgetW');
        expect(erst[0].wert.val).to.equal(Math.round(Math.min(verbrauch, budget, 800) / 10) * 10);
        expect(erst[0].wert.ack).to.equal(false);
        // gleicher Stand: nichts Neues
        await a.regelung.ausgangSchreiben();
        expect((a.fremdGeschrieben || []).filter(w => w.id === 'pv.0.ausgang')).to.have.length(1);
        // pausiert -> einmal der Ruhewert, danach nichts mehr
        await a.regelung.schalter('Sonne_C', 'surplus.active', false);
        await a.regelung.ausgangSchreiben();
        await a.regelung.ausgangSchreiben();
        const alle = a.fremdGeschrieben.filter(w => w.id === 'pv.0.ausgang').map(w => w.wert.val);
        expect(alle.slice(1)).to.eql([20]);
    });

    it('surplus.enabled (alle Geräte): startet true, false pausiert alle und schreibt den Ruhewert, true gibt wieder frei', async () => {
        const { a, uhr } = aufbau(config(), START);
        await a.regelung.ueberschussFreigabeAnlegen(); // wie onReady
        const anlage = new Anlage({ name: 'Sonne E', temp: 19, outside: 5 });
        await laufen(a, uhr, anlage, 4, sonne(a, uhr));
        expect(a.wert('surplus.enabled')).to.equal(true);
        expect(a.wert('Sonne_E.regulation.surplus.state')).to.equal('running');
        await a.regelung.ausgangSchreiben();
        // Wallbox hat Vorrang: per Skript abschalten (ack=false ueber onStateChange)
        await a.onStateChange(`${a.namespace}.surplus.enabled`, { val: false, ack: false });
        expect(a.wert('surplus.enabled')).to.equal(false);
        expect(a.wert('Sonne_E.regulation.surplus.state')).to.equal('off');
        expect(a.wert('Sonne_E.regulation.surplus.reason')).to.contain('surplus.enabled');
        // der Kartenschalter des Geraets bleibt, wie er war
        expect(a.wert('Sonne_E.regulation.surplus.active')).to.equal(true);
        const ausgang = a.fremdGeschrieben.filter(w => w.id === 'pv.0.ausgang').map(w => w.wert.val);
        expect(ausgang[ausgang.length - 1]).to.equal(20);
        await laufen(a, uhr, anlage, 2, sonne(a, uhr));
        expect(a.wert('Sonne_E.regulation.surplus.state')).to.equal('off');
        await a.onStateChange(`${a.namespace}.surplus.enabled`, { val: true, ack: false });
        await laufen(a, uhr, anlage, 4, sonne(a, uhr));
        expect(a.wert('surplus.enabled')).to.equal(true);
        expect(a.wert('Sonne_E.regulation.surplus.state')).to.equal('running');
    });

    it('surplus.enabled = false bleibt über einen Neustart erhalten', async () => {
        const { a, uhr } = aufbau(config(), START);
        a.werte.set('surplus.enabled', { val: false, ack: true });
        await a.regelung.ueberschussFreigabeAnlegen(); // wie onReady
        const anlage = new Anlage({ name: 'Sonne F', temp: 19, outside: 5 });
        await laufen(a, uhr, anlage, 4, sonne(a, uhr));
        expect(a.wert('surplus.enabled')).to.equal(false);
        expect(a.wert('Sonne_F.regulation.surplus.state')).to.equal('off');
    });

    it('3 - im Probelauf und ohne Haken wird nichts geschrieben', async () => {
        for (const mehr of [{ regelProbelauf: true }, { regelUeberschussAusgangSteuern: false }]) {
            const { a, uhr } = aufbau(config(mehr), START);
            const anlage = new Anlage({ name: 'Sonne D', temp: 19, outside: 5 });
            await laufen(a, uhr, anlage, 4, sonne(a, uhr));
            await a.regelung.ausgangSchreiben();
            expect(a.fremdGeschrieben || [], JSON.stringify(mehr)).to.eql([]);
        }
    });
});
