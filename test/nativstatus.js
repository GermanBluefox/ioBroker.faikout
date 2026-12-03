'use strict';

/*
 * Betrieb OHNE ha.enable: dann traegt state/<Name> keine Klimawerte, sondern nur Diagnose.
 * state/<Name>/status liefert dieselben Werte im Nativformat; nativUebersetzen() macht daraus
 * den Klartext mit den Adapter-Feldnamen. Geprueft am Firmware-Simulator (test/simwelt/modul.js)
 * und an einer handgeschriebenen Nutzlast (Namensfalle env/temp, Energie, Kuerzel).
 */

const { expect } = require('chai');
const { Physik } = require('./simwelt/physik');
const { Modul } = require('./simwelt/modul');
const felder = require('../lib/fields');

describe('state/<Name>/status nativ lesen (ohne ha.enable)', () => {
    it('nativUebersetzen: Namensfalle env/temp, Energie, Modus- und Luefterkuerzel', () => {
        // Nativ: env = Raumtemperatur, temp = Sollwert; Energie als Whoutside/Whheating/Whcooling.
        const nativ = {
            protocol: 'S21',
            online: true,
            power: true,
            control: false,
            heat: true,
            mode: 'C', // Kuerzel -> cool
            fan: '3', // Kuerzel -> medium
            temp: 22, // Sollwert -> actarget/target
            env: 24.5, // Raumtemperatur -> temp
            home: 24.0, // Sensor der Anlage -> achome
            outside: 7.5,
            liquid: 12.3,
            hum: 48,
            comp: 42,
            fanrpm: 600, // -> fanfreq 10 Hz
            Whoutside: 1234,
            Whheating: 500,
            Whcooling: 700,
            consumption: 850,
            demand: 80,
            swingh: true,
            swingv: false,
            econo: true,
            powerful: false,
            comfort: false,
            model: 'FTXM35R',
        };
        const k = felder.nativUebersetzen(nativ);
        // Namensfalle aufgeloest
        expect(k.temp).to.equal(24.5); // Raumtemperatur aus env
        expect(k.achome).to.equal(24.0);
        expect(k.actarget).to.equal(22); // Sollwert aus nativ.temp
        expect(k.target).to.equal(22);
        // Energie umbenannt
        expect(k.energy).to.equal(1234);
        expect(k.energyheat).to.equal(500);
        expect(k.energycool).to.equal(700);
        expect(k.consumption).to.equal(850);
        // Kuerzel aufgeloest
        expect(k.mode).to.equal('cool');
        expect(k.selectedMode).to.equal('cool');
        expect(k.fan).to.equal('medium');
        expect(k.fanfreq).to.equal(10); // 600 / 60 Hz
        expect(k.comp).to.equal(42);
        // Luftverteilung aus swingh/swingv, Voreinstellung aus econo
        expect(k.swing).to.equal('H');
        expect(k.preset).to.equal('eco');
        // uebrige Felder durchgereicht
        expect(k.power).to.equal(true);
        expect(k.heat).to.equal(true);
        expect(k.demand).to.equal(80);
        expect(k.outside).to.equal(7.5);
        expect(k.model).to.equal('FTXM35R');
        // Zahl-Zwillinge greifen auf dem Ergebnis
        const mitNum = felder.zahlZwillingeErgaenzen(k);
        expect(mitNum.modeNum).to.equal(felder.MODES.indexOf('cool'));
        expect(mitNum.fanNum).to.equal(felder.FAN_MODES.indexOf('medium'));
    });

    it('ausgeschaltete Anlage: mode "off", selectedMode behaelt die gewaehlte Betriebsart', () => {
        const k = felder.nativUebersetzen({ power: false, mode: 'H', temp: 21, env: 19 });
        expect(k.mode).to.equal('off');
        expect(k.selectedMode).to.equal('heat');
    });

    it('Firmware-Simulator ohne ha.enable: state/<Name> nur Diagnose, /status traegt die Werte', () => {
        const raus = [];
        const uhr = { t: Date.parse('2027-01-15T06:00:00Z') };
        const physik = new Physik({ seed: 3, raum: 20, aussenMittel: 2, aussenHub: 0 });
        Object.assign(physik.stell, { power: true, mode: 'H', temp: 22 });
        const modul = new Modul({
            name: 'sim-test',
            id: '0A5100000001',
            typ: 's21',
            physik,
            uhr: () => uhr.t,
            einstellungen: { haenable: false, livestatus: true },
            transport: { publish: (topic, payload, o) => raus.push({ topic, payload, retain: !!(o && o.retain) }) },
            anlage: { power: true, mode: 'H', temp: 22 },
        });
        modul.verbinden();
        for (let i = 0; i < 120; i++) {
            uhr.t += 1000;
            physik.schritt(1);
            modul.tick();
        }
        const letzte = topic => {
            const m = raus.filter(x => x.topic === topic).pop();
            return m ? JSON.parse(m.payload) : undefined;
        };
        const klartext = letzte('state/sim-test');
        const status = letzte('state/sim-test/status');
        expect(klartext, 'state/sim-test gesendet').to.not.equal(undefined);
        expect(status, 'state/sim-test/status gesendet').to.not.equal(undefined);

        // state/<Name> ohne ha.enable: Diagnose, KEINE Klimawerte
        expect(felder.ohneHaEnable(klartext)).to.equal(true);
        for (const f of ['temp', 'mode', 'energy', 'Whoutside', 'target', 'fan', 'comp']) {
            expect(klartext, `state/<Name> ohne ha.enable darf kein ${f} haben`).to.not.have.property(f);
        }
        // /status traegt die nativen Werte
        expect(status).to.have.property('mode');
        expect(status).to.have.property('Whoutside');

        // Uebersetzt kommen Temperatur, Energie und Modus zurueck
        const k = felder.nativUebersetzen(status);
        expect(k.temp, 'Raumtemperatur').to.be.a('number');
        expect(k.achome).to.be.a('number');
        expect(k.actarget, 'Sollwert').to.be.a('number');
        expect(k.energy, 'Energie Aussengeraet').to.be.a('number');
        expect(k.energyheat).to.be.a('number');
        expect(k.energycool).to.be.a('number');
        expect(k.consumption).to.be.a('number');
        expect(k.comp).to.be.a('number');
        expect(felder.MODES).to.include(k.mode);
        expect(k.mode).to.not.equal('off'); // Anlage laeuft
        expect(felder.FAN_MODES).to.include(k.fan);
        // Namensfalle: temp (Raum) stammt NICHT aus dem nativen Sollwert temp
        expect(k.actarget).to.equal(status.temp);
        if (Object.prototype.hasOwnProperty.call(status, 'env')) {
            expect(k.temp).to.equal(status.env);
        }
    });
});
