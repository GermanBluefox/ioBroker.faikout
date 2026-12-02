'use strict';

const { expect } = require('chai');
const sinon = require('sinon');
const { Verbindungsbremse, RUHE_MS, ERINNERN_MS } = require('../lib/verbindungsbremse');

const ID = 'Faikout:faik-bedroom_472D00';

describe('Flatternde Modulverbindungen gebremst (Issue #15)', () => {
    let uhr;
    beforeEach(() => {
        uhr = sinon.useFakeTimers({ now: new Date(2026, 10, 25, 7, 38, 55).getTime(), toFake: ['Date'] });
    });
    afterEach(() => uhr.restore());

    it('einzelne, saubere Wechsel bleiben info - kein Debug, kein Flattern', () => {
        const b = new Verbindungsbremse();
        const zeilen = [];
        zeilen.push(...b.verbindung(ID, true)); // Start: angemeldet
        uhr.tick(60 * 60000); // eine Stunde spaeter
        zeilen.push(...b.verbindung(ID, false)); // Modul aus
        uhr.tick(60 * 60000);
        zeilen.push(...b.verbindung(ID, true)); // Modul wieder an
        expect(zeilen.filter(z => z.stufe === 'debug')).to.deep.equal([]);
        expect(zeilen.filter(z => z.stufe === 'info')).to.have.length(3);
        expect(zeilen[0].text).to.equal(`MQTT client connected: ${ID}`);
        expect(zeilen[1].text).to.equal(`MQTT client disconnected: ${ID}`);
        expect(b.pruefen()).to.deep.equal([]); // nichts offen
    });

    it('normaler Neustart (zwei schnelle Wechsel) bleibt info, ohne Schlusszeile', () => {
        const b = new Verbindungsbremse();
        const zeilen = [];
        zeilen.push(...b.verbindung(ID, false)); // weg
        uhr.tick(10000); // 10 s offline
        zeilen.push(...b.verbindung(ID, true)); // wieder da
        expect(zeilen.map(z => z.stufe)).to.deep.equal(['info', 'info']);
        uhr.tick(RUHE_MS + 1000);
        expect(b.pruefen()).to.deep.equal([]); // kein Flattern -> keine Schlusszeile
    });

    it('Flattern: erste Wechsel info, dann Ankuendigung, Rest debug; Ruhe -> "stable again"', () => {
        const b = new Verbindungsbremse();
        const zeilen = [];
        let verbunden = false;
        for (let i = 0; i < 60; i++) {
            zeilen.push(...b.verbindung(ID, verbunden));
            verbunden = !verbunden;
            uhr.tick(500);
        }
        const info = zeilen.filter(z => z.stufe === 'info');
        const debug = zeilen.filter(z => z.stufe === 'debug');
        // genau zwei gewoehnliche info-Wechsel vor der Schwelle (3), dann die Ankuendigung
        expect(info).to.have.length(3);
        expect(info[2].text).to.match(/^Faikout:faik-bedroom_472D00: connection unstable \(3 changes in 1 s\)/);
        // ab dem 4. Wechsel nur noch debug mit Zaehler
        expect(debug).to.have.length(57);
        expect(debug[0].text).to.match(/\(#4\)$/);
        // Ruhe -> Schlusszeile mit Gesamtzahl
        uhr.tick(RUHE_MS);
        const ende = b.pruefen();
        expect(ende).to.have.length(1);
        expect(ende[0].stufe).to.equal('info');
        expect(ende[0].text).to.match(/connection stable again \(now .*\) - 60 changes within/);
        // danach ist Ruhe
        expect(b.pruefen()).to.deep.equal([]);
    });

    it('anhaltendes Flattern: alle 15 min eine Zusammenfassung', () => {
        const b = new Verbindungsbremse();
        const zeilen = [];
        let verbunden = false;
        // 16 Minuten lang alle 0,5 s
        for (let i = 0; i < 16 * 60 * 2; i++) {
            zeilen.push(...b.verbindung(ID, verbunden));
            verbunden = !verbunden;
            uhr.tick(500);
        }
        const summary = zeilen.filter(z => z.stufe === 'info' && /still unstable/.test(z.text));
        expect(summary).to.have.length(1);
        expect(summary[0].text).to.match(/still unstable for 15 min \(\d+ changes in total\)/);
    });

    it('nach beruhigtem Flattern beginnt ein neuer, einzelner Wechsel wieder als info', () => {
        const b = new Verbindungsbremse();
        let verbunden = false;
        for (let i = 0; i < 10; i++) {
            b.verbindung(ID, verbunden);
            verbunden = !verbunden;
            uhr.tick(500);
        }
        uhr.tick(60 * 60000); // lange Ruhe (laenger als FLAP_MS)
        const aus = b.verbindung(ID, true);
        // ein offenes Flattern wird mit abgeschlossen, der neue Wechsel ist wieder info
        expect(aus.some(z => /stable again/.test(z.text))).to.equal(true);
        expect(aus[aus.length - 1].text).to.equal(`MQTT client connected: ${ID}`);
    });

    it('vergessen entfernt den Zustand', () => {
        const b = new Verbindungsbremse();
        b.verbindung(ID, true);
        b.vergessen(ID);
        expect(b.stoerungen.has(ID)).to.equal(false);
    });

    it('ERINNERN_MS und RUHE_MS sind sinnvoll gestaffelt', () => {
        expect(RUHE_MS).to.be.below(ERINNERN_MS);
    });
});
