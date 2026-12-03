/*
 * Solarüberschuss (Reiter "Regelung"): Schema, ziehbare Bilder für Sonne, Akku und Raum, die drei Kacheln
 * der Wirkung, Tagesknöpfe und die Regler der Feineinstellung - nach dem abgenommenen Entwurf vom 03.12.2026.
 *
 * Eine Komponente, mehrere Teile: jsonConfig setzt sie mehrfach ein (Attribut `teil`, bei Reglern `feld`)
 * und legt die Datenpunkt-Felder (objectId) dazwischen. Gelesen wird aus props.data, geschrieben wird jede
 * Änderung per onChange direkt in die Schlüssel regelUeberschuss… - der Admin bietet dann "Speichern" an.
 *
 * Bedienung jeder Marke: ziehen (Maus/Finger, Pointer-Events mit setPointerCapture), Pfeiltasten (Bild auf/ab
 * = 5 Schritte), Doppelklick/Doppeltipp oder Enter = exakter Wert. Raster 10 W · 1 % · 0,5 K/°C · 1 min · 30 s;
 * Ladestand immer Sperre < frei ≤ Stop < Start, Aus ≤ Ein ≤ Wechselrichter max.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Box, FormControlLabel, Switch } from '@mui/material';
import { I18n } from '@iobroker/gui-components';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';

import { zahl, zahlLesen } from './Stufen';
import { t as text, type Schluessel } from './Ueberschuss.texte';

const PRAEFIX = 'regelUeberschuss';

/** Vorgaben wie lib/regel/ueberschuss.js VORGABEN (Schlüssel ohne Präfix). */
export const VORGABE: Record<string, unknown> = {
    Aktiv: false,
    Betrieb: 'zusatz',
    EinW: 300,
    EinMin: 10,
    AusW: 150,
    AusMin: 15,
    SocStart: 95,
    SocStop: 85,
    SocSperre: 20,
    SocFrei: 35,
    AusgangSteuern: false,
    RuheW: 0,
    BeiPlanAus: false,
    HeizenBisRaum: 21,
    HubHeizenK: 1.5,
    ZielMaxHeizen: 24,
    KuehlenAbRaum: 24,
    HubKuehlenK: 2,
    ZielMinKuehlen: 21,
    ZielHeizenAus: 21,
    ZielKuehlenAus: 23,
    MaxAusgangW: 800,
    AkkuZuschussW: 150,
    SocObergrenze: 0,
    HeizenBisAussen: 15,
    KuehlenAbAussen: 18,
    RichtungSperreH: 24,
    MinLaufMin: 20,
    MinPauseMin: 15,
    MaxStartsH: 2,
    BalancingTage: 10,
    VollHalteMin: 60,
    SpreizungMax: 8,
    MaxAlterS: 600,
    BalancingWochentage: [],
};

/** Regler der Feineinstellung: [min, max, Raster, Einheit, Farbe] */
type Art = 'heat' | 'cool' | 'pri';
const REGLER: Record<string, [number, number, number, string, Art]> = {
    MaxAusgangW: [100, 2000, 10, 'W', 'pri'],
    AkkuZuschussW: [0, 500, 10, 'W', 'pri'],
    SocObergrenze: [0, 100, 1, '%', 'pri'],
    HeizenBisAussen: [-5, 25, 0.5, '°C', 'heat'],
    KuehlenAbAussen: [10, 35, 0.5, '°C', 'cool'],
    RichtungSperreH: [0, 72, 1, 'h', 'pri'],
    MinLaufMin: [0, 60, 1, 'min', 'pri'],
    MinPauseMin: [0, 60, 1, 'min', 'pri'],
    MaxStartsH: [1, 6, 1, '/h', 'pri'],
    BalancingTage: [0, 30, 1, 'tage', 'pri'],
    VollHalteMin: [0, 120, 1, 'min', 'pri'],
    SpreizungMax: [0, 20, 1, 'punkte', 'pri'],
    MaxAlterS: [60, 1800, 30, 's', 'pri'],
    RuheW: [0, 2000, 10, 'W', 'pri'],
};
/** Beschriftung (und Hilfe) der Regler */
const REGLER_TEXT: Record<string, [Schluessel, Schluessel | null]> = {
    MaxAusgangW: ['fMaxAusgangW', null],
    AkkuZuschussW: ['fAkkuZuschussW', 'hAkkuZuschussW'],
    SocObergrenze: ['fSocObergrenze', 'hSocObergrenze'],
    HeizenBisAussen: ['fHeizenBisAussen', null],
    KuehlenAbAussen: ['fKuehlenAbAussen', null],
    RichtungSperreH: ['fRichtungSperreH', null],
    MinLaufMin: ['fMinLaufMin', null],
    MinPauseMin: ['fMinPauseMin', null],
    MaxStartsH: ['fMaxStartsH', null],
    BalancingTage: ['fBalancingTage', null],
    VollHalteMin: ['fVollHalteMin', null],
    SpreizungMax: ['fSpreizungMax', 'hSpreizungMax'],
    MaxAlterS: ['fMaxAlterS', null],
    RuheW: ['ruhe', 'ruheHilfe'],
};
const GRUPPE: Record<string, [string, Schluessel, Schluessel]> = {
    '1': ['①', 'sonne', 'g1u'],
    '2': ['②', 'akku', 'g2u'],
    '3': ['③', 'zeitplan', 'g3u'],
    '4': ['④', 'raum', 'g4u'],
};
const UNTER: Record<string, Schluessel> = { A: 'uLeistung', C: 'uAussen', D: 'uTakt', E: 'uAkkupflege', F: 'uDaten' };

export interface Farben {
    pri: string;
    text: string;
    dim: string;
    faint: string;
    line: string;
    div: string;
    paper: string;
    heat: string;
    cool: string;
    ok: string;
    warn: string;
    bad: string;
    zone: string;
}

/** Farben wie im Entwurf; Grundfarben aus dem Thema des Admins. */
export function farbenVon(dunkel: boolean, palette?: any): Farben {
    const p = palette || {};
    return dunkel
        ? {
              pri: p.primary?.main || '#4dabf5',
              text: p.text?.primary || '#fff',
              dim: 'rgba(255,255,255,.7)',
              faint: 'rgba(255,255,255,.5)',
              line: 'rgba(255,255,255,.7)',
              div: p.divider || 'rgba(255,255,255,.12)',
              paper: p.background?.paper || '#1e1e1e',
              heat: '#f39a3d',
              cool: '#5aaef0',
              ok: '#62c06e',
              warn: '#f0ad2c',
              bad: '#ef6a5e',
              zone: 'rgba(255,255,255,.14)',
          }
        : {
              pri: p.primary?.main || '#3399cc',
              text: p.text?.primary || 'rgba(0,0,0,.87)',
              dim: 'rgba(0,0,0,.6)',
              faint: 'rgba(0,0,0,.38)',
              line: 'rgba(0,0,0,.42)',
              div: p.divider || 'rgba(0,0,0,.12)',
              paper: p.background?.paper || '#fff',
              heat: '#e07b1a',
              cool: '#2f8fd8',
              ok: '#3a9b46',
              warn: '#d98a00',
              bad: '#d0453a',
              zone: 'rgba(0,0,0,.10)',
          };
}

const klemmen = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** Letzter Tipp auf eine Marke (Doppeltipp/Doppelklick = exakte Eingabe) */
let letzterTipp: [string, number] = ['', 0];

interface Kontext {
    V: Record<string, any>;
    sprache: string;
    F: Farben;
    t: (s: Schluessel, ...w: (string | number)[]) => string;
    num: (n: number) => string;
    /** Wert schreiben (Schlüssel ohne Präfix) */
    setze: (k: string, v: unknown) => void;
    /** Eingabefeld für einen exakten Wert öffnen */
    oeffne: (k: string, el: Element | null, name: string, uebernehmen: (n: number) => void) => void;
    /** Marken-Elemente (für den Fokus nach der Eingabe) */
    marken: React.MutableRefObject<Map<string, SVGGElement>>;
}

interface MarkeProps {
    c: Kontext;
    k: string;
    x: number;
    y: number;
    ax: 'x' | 'y';
    inv: (koord: number) => number;
    st: number;
    lo: number;
    hi: number;
    col: string;
    tc?: string;
    name: string;
    /** Beschriftung neben der Marke (ganz) */
    beschriftung: string;
    /** Wert für Bildschirmleser */
    valText: string;
    lx: number;
    ly: number;
    an?: 'start' | 'middle' | 'end';
}

/** Eine ziehbare Marke = ein Wert. */
function Marke(p: MarkeProps): React.JSX.Element {
    const { c, k } = p;
    const zieh = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
    const [aktiv, setAktiv] = useState(false);
    const schrift = useRef<SVGTextElement | null>(null);
    const wert = Number(c.V[k]);
    const setzen = (roh: number, exakt = false): void => {
        if (!Number.isFinite(roh)) {
            return;
        }
        let n = exakt ? roh : Math.round(roh / p.st) * p.st;
        n = parseFloat(klemmen(n, p.lo, p.hi).toFixed(2));
        if (n !== wert) {
            c.setze(k, n);
        }
    };
    const oeffnen = (): void => c.oeffne(k, schrift.current, p.name, n => setzen(n, true));
    return (
        <g
            ref={el => {
                if (el) {
                    c.marken.current.set(k, el);
                } else {
                    c.marken.current.delete(k);
                }
            }}
            className={`hd ${p.ax}${aktiv ? ' drag' : ''}`}
            tabIndex={0}
            role="slider"
            data-h={k}
            aria-label={p.name}
            aria-orientation={p.ax === 'x' ? 'horizontal' : 'vertical'}
            aria-valuemin={p.lo}
            aria-valuemax={p.hi}
            aria-valuenow={wert}
            aria-valuetext={p.valText}
            onPointerDown={e => {
                if (e.pointerType === 'mouse' && e.button !== 0) {
                    return;
                }
                e.preventDefault();
                try {
                    e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                    // ohne Capture geht es trotzdem
                }
                e.currentTarget.focus({ preventScroll: true });
                zieh.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
                setAktiv(true);
            }}
            onPointerMove={e => {
                const z = zieh.current;
                if (!z || z.id !== e.pointerId) {
                    return;
                }
                if (!z.moved && Math.hypot(e.clientX - z.x, e.clientY - z.y) < 3) {
                    return;
                }
                z.moved = true;
                const svg = e.currentTarget.ownerSVGElement;
                const m = svg && svg.getScreenCTM();
                if (!m) {
                    return;
                }
                const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
                setzen(p.inv(p.ax === 'x' ? pt.x : pt.y));
            }}
            onPointerUp={e => {
                const z = zieh.current;
                if (!z || z.id !== e.pointerId) {
                    return;
                }
                zieh.current = null;
                setAktiv(false);
                if (!z.moved) {
                    const jetzt = Date.now();
                    if (letzterTipp[0] === k && jetzt - letzterTipp[1] < 450) {
                        letzterTipp = ['', 0];
                        oeffnen();
                    } else {
                        letzterTipp = [k, jetzt];
                    }
                }
            }}
            onPointerCancel={e => {
                if (zieh.current && zieh.current.id === e.pointerId) {
                    zieh.current = null;
                    setAktiv(false);
                }
            }}
            onKeyDown={e => {
                const d = ({ ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 5, PageDown: -5 } as Record<string, number>)[e.key];
                if (d) {
                    e.preventDefault();
                    setzen(wert + d * p.st);
                } else if (e.key === 'Enter' || e.key === 'F2') {
                    e.preventDefault();
                    oeffnen();
                }
            }}
        >
            <title>{c.t('markeTitel')}</title>
            <circle
                className="hit"
                cx={p.x}
                cy={p.y}
                r="16"
            />
            <circle
                className="ring"
                cx={p.x}
                cy={p.y}
                r="11.5"
            />
            <circle
                className="knob"
                cx={p.x}
                cy={p.y}
                r="7.5"
                fill={p.col}
            />
            <text
                ref={schrift}
                x={p.lx}
                y={p.ly}
                textAnchor={p.an || 'middle'}
                className="b"
                style={{ fill: p.tc || p.col }}
            >
                {p.beschriftung}
            </text>
        </g>
    );
}

// ------------------------------------------------------------------ Zeichnungen

function Schema(props: { c: Kontext }): React.JSX.Element {
    const { V, t, num, F } = props.c;
    const B = V.Betrieb;
    const always = V.BeiPlanAus === true && B !== 'zusatz';
    const nur = B === 'nurPv';
    const st = V.AusgangSteuern === true;
    const bat = (pct: number): number => 150 - (105 * pct) / 100;
    const beschr: [number, string, string, string, string][] = [
        [100, '①', t('sonne'), `${t('ein')} ≥ ${num(V.EinW)} W · ${num(V.EinMin)} min`, `${t('aus')} < ${num(V.AusW)} W · ${num(V.AusMin)} min`],
        [350, '②', t('akku'), `Start ≥ ${num(V.SocStart)} %`, `Stop < ${num(V.SocStop)} %`],
        [550, '③', t('zeitplan'), always ? t('auchAusserhalb') : t('nurImFenster'), ''],
        [800, '④', t('raum'), '', ''],
    ];
    return (
        <svg
            viewBox="0 0 960 236"
            role="img"
            aria-label={t('schemaAria')}
        >
            <defs>
                <marker
                    id="fk-ue-ah"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto"
                >
                    <path
                        d="M0 0L10 5L0 10z"
                        fill={F.warn}
                    />
                </marker>
                <marker
                    id="fk-ue-ah2"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto"
                >
                    <path
                        d="M0 0L10 5L0 10z"
                        fill={F.pri}
                    />
                </marker>
            </defs>
            <g opacity={st ? 1 : 0.28}>
                <path
                    d="M740 136C650 164 490 164 396 138"
                    fill="none"
                    stroke={F.pri}
                    strokeWidth="2.2"
                    strokeDasharray={st ? undefined : '5 4'}
                    markerEnd="url(#fk-ue-ah2)"
                />
                <text
                    x="566"
                    y="143"
                    textAnchor="middle"
                    className="s"
                    style={{ fill: F.pri }}
                >
                    {t('ausgangGleich')}
                </text>
            </g>
            <g>
                <path
                    d="M946 122H880"
                    fill="none"
                    stroke={nur ? F.bad : F.dim}
                    strokeWidth="2"
                    strokeDasharray="3 3"
                />
                <path
                    d="M886 116l-8 6 8 6"
                    fill="none"
                    stroke={nur ? F.bad : F.dim}
                    strokeWidth="2"
                />
                {nur ? (
                    <path
                        d="M906 113l14 18M920 113l-14 18"
                        stroke={F.bad}
                        strokeWidth="2.5"
                    />
                ) : null}
                <text
                    x="914"
                    y="106"
                    textAnchor="middle"
                    className="s"
                    style={{ fill: nur ? F.bad : F.dim }}
                >
                    {nur ? t('keinNetz') : t('netz')}
                </text>
            </g>
            <g
                fill="none"
                stroke={F.warn}
                strokeWidth="3"
                strokeLinecap="round"
            >
                <path
                    d="M160 100H302"
                    markerEnd="url(#fk-ue-ah)"
                />
                <path d="M398 100H520" />
                <path
                    d="M580 100H722"
                    markerEnd="url(#fk-ue-ah)"
                />
            </g>
            {/* PV */}
            <g
                stroke={F.warn}
                strokeWidth="2.5"
                strokeLinecap="round"
                fill="none"
            >
                <circle
                    cx="62"
                    cy="50"
                    r="13"
                    fill={F.warn}
                    stroke="none"
                />
                <path d="M62 26v-8M62 82v-4M38 50h-8M94 50h-6M45 33l-6-6M79 33l6-6M45 67l-5 5" />
            </g>
            <g
                stroke={F.text}
                strokeWidth="2"
                fill={F.paper}
                strokeLinejoin="round"
            >
                <path d="M66 78h78l12 50H54z" />
                <path
                    d="M92 78l-6 50M118 78l6 50M61 102h89"
                    fill="none"
                    strokeWidth="1.3"
                />
            </g>
            {/* Akku */}
            <rect
                x="336"
                y="36"
                width="28"
                height="9"
                rx="2"
                fill={F.text}
            />
            <rect
                x="314"
                y="45"
                width="72"
                height="105"
                rx="8"
                fill={F.paper}
                stroke={F.text}
                strokeWidth="2"
            />
            <rect
                x="319"
                y={bat(97)}
                width="62"
                height={145 - bat(97)}
                rx="4"
                fill={F.ok}
                opacity=".55"
            />
            <g
                strokeWidth="2"
                strokeDasharray="5 3"
            >
                <path
                    d={`M306 ${bat(V.SocStart)}H394`}
                    stroke={F.ok}
                />
                <path
                    d={`M306 ${bat(V.SocStop)}H394`}
                    stroke={F.bad}
                />
            </g>
            <text
                x="398"
                y={bat(V.SocStart) + 1}
                className="s b"
                style={{ fill: F.ok }}
            >
                {num(V.SocStart)}
            </text>
            <text
                x="398"
                y={Math.max(bat(V.SocStop) + 9, bat(V.SocStart) + 13)}
                className="s b"
                style={{ fill: F.bad }}
            >
                {num(V.SocStop)}
            </text>
            <text
                x="460"
                y="92"
                textAnchor="middle"
                className="s d"
            >
                {`${t('max')} ${num(V.MaxAusgangW)} W`}
            </text>
            {/* Zeitplan-Tor */}
            <circle
                cx="550"
                cy="100"
                r="28"
                fill={F.paper}
                stroke={F.text}
                strokeWidth="2"
                strokeDasharray={always ? '4 4' : undefined}
                opacity={always ? 0.45 : undefined}
            />
            <path
                d="M550 82v18l12 8"
                fill="none"
                stroke={F.text}
                strokeWidth="2.5"
                strokeLinecap="round"
                opacity={always ? 0.45 : undefined}
            />
            {/* Haus + Innengerät */}
            <path
                d="M728 84L800 30l72 54"
                fill="none"
                stroke={F.text}
                strokeWidth="2.5"
                strokeLinejoin="round"
                strokeLinecap="round"
            />
            <rect
                x="742"
                y="84"
                width="116"
                height="68"
                fill={F.paper}
                stroke={F.text}
                strokeWidth="2"
            />
            <rect
                x="762"
                y="92"
                width="76"
                height="20"
                rx="5"
                fill={F.paper}
                stroke={F.text}
                strokeWidth="2"
            />
            <path
                d="M770 106h60"
                stroke={F.text}
                strokeWidth="1.5"
            />
            <g
                fill="none"
                strokeWidth="2.2"
                strokeLinecap="round"
            >
                <path
                    d="M776 120c-5 6 5 9 0 15M790 120c-5 6 5 9 0 15"
                    stroke={F.heat}
                />
                <path
                    d="M810 120c5 6-5 9 0 15M824 120c5 6-5 9 0 15"
                    stroke={F.cool}
                />
            </g>
            {beschr.map(([x, n, titel, a, b]) => (
                <g key={n}>
                    <text
                        x={x}
                        y="178"
                        textAnchor="middle"
                        className="b"
                        style={{ fontSize: 14 }}
                    >
                        <tspan style={{ fill: F.pri }}>{n}</tspan> {titel}
                    </text>
                    <text
                        x={x}
                        y="197"
                        textAnchor="middle"
                        className="d"
                    >
                        {a}
                    </text>
                    <text
                        x={x}
                        y="213"
                        textAnchor="middle"
                        className="d"
                    >
                        {b}
                    </text>
                </g>
            ))}
            <text
                x="800"
                y="197"
                textAnchor="middle"
                style={{ fill: F.heat }}
            >
                {`${t('heizen')} ≤ ${num(V.HeizenBisRaum)} °C: +${num(V.HubHeizenK)} K`}
            </text>
            <text
                x="800"
                y="213"
                textAnchor="middle"
                style={{ fill: F.cool }}
            >
                {`${t('kuehlen')} ≥ ${num(V.KuehlenAbRaum)} °C: −${num(V.HubKuehlenK)} K`}
            </text>
            <text
                x="480"
                y="232"
                textAnchor="middle"
                className="s d"
            >
                {`${t('startWenn')} → ④ ${B === 'zusatz' ? t('wirkZusatz') : B === 'selbst' ? t('wirkSelbst') : t('wirkNurPv')}`}
            </text>
        </svg>
    );
}

function PvBild(props: { c: Kontext }): React.JSX.Element {
    const { c } = props;
    const { V, t, num, F } = c;
    const max = Math.max(V.MaxAusgangW, 100);
    const T = 270;
    const X = (tt: number): number => 10 + (400 * tt) / T;
    const Y = (w: number): number => 130 - (118 * Math.min(w, max)) / max;
    const p = (tt: number): number => max * (0.04 + 0.84 * Math.pow(Math.sin(Math.PI * Math.min(1, tt / 160)), 1.2));
    let d = '';
    let tOn: number | null = null;
    let tOff: number | null = null;
    for (let tt = 0; tt <= T; tt++) {
        if (tt % 3 === 0) {
            d += `${tt ? 'L' : 'M'}${X(tt).toFixed(1)} ${Y(p(tt)).toFixed(1)}`;
        }
        if (tOn === null) {
            if (p(tt) >= V.EinW) {
                tOn = tt;
            }
        } else if (tOff === null && p(tt) < V.AusW) {
            tOff = tt;
        }
    }
    const a = tOn === null ? 40 : tOn;
    const b = tOff === null ? 165 : tOff;
    const xa = X(a + V.EinMin);
    const xb = X(b + V.AusMin);
    const ye = Y(V.EinW);
    const ya = Y(V.AusW);
    const x1 = tOff === null ? 410 : xb;
    const lan = (x: number): 'start' | 'end' | 'middle' => (x < 50 ? 'start' : x > 370 ? 'end' : 'middle');
    const invW = (py: number): number => ((130 - py) * max) / 118;
    const w = (n: number): string => `${num(n)} W`;
    const m = (n: number): string => `${num(n)} min`;
    return (
        <svg
            viewBox="0 0 420 186"
            role="group"
            aria-label={t('pvAria')}
        >
            <path
                d="M10 130H410"
                stroke={F.div}
            />
            <path
                d={d}
                fill="none"
                stroke={F.warn}
                strokeWidth="2.5"
                strokeLinejoin="round"
            />
            <path
                d={`M10 ${ye}H410`}
                stroke={F.ok}
                strokeDasharray="5 3"
            />
            <path
                d={`M10 ${ya}H410`}
                stroke={F.bad}
                strokeDasharray="5 3"
            />
            <path
                d={`M${X(a)} ${ye}V152H${xa}`}
                fill="none"
                stroke={F.ok}
                strokeWidth="1.5"
            />
            <path
                d={`M${X(b)} ${ya}V152H${xb}`}
                fill="none"
                stroke={F.bad}
                strokeWidth="1.5"
            />
            {tOn !== null && x1 > xa ? (
                <>
                    <rect
                        x={xa}
                        y="148"
                        width={x1 - xa}
                        height="8"
                        rx="4"
                        fill={F.ok}
                        opacity=".55"
                    />
                    <text
                        x={(xa + x1) / 2}
                        y="143"
                        textAnchor="middle"
                        className="s b"
                        style={{ fill: F.ok }}
                    >
                        {t('laeuft')}
                    </text>
                </>
            ) : null}
            <Marke
                c={c}
                k="EinW"
                x={398}
                y={ye}
                ax="y"
                inv={invW}
                st={10}
                lo={V.AusW}
                hi={V.MaxAusgangW}
                col={F.ok}
                name={t('einAb')}
                beschriftung={`${t('einAb')} ${w(V.EinW)}`}
                valText={w(V.EinW)}
                lx={380}
                ly={ye - 7}
                an="end"
            />
            <Marke
                c={c}
                k="AusW"
                x={350}
                y={ya}
                ax="y"
                inv={invW}
                st={10}
                lo={0}
                hi={V.EinW}
                col={F.bad}
                name={t('ausUnter')}
                beschriftung={`${t('ausUnter')} ${w(V.AusW)}`}
                valText={w(V.AusW)}
                lx={332}
                ly={ya - 7}
                an="end"
            />
            <Marke
                c={c}
                k="EinMin"
                x={xa}
                y={152}
                ax="x"
                inv={px => ((px - 10) * T) / 400 - a}
                st={1}
                lo={0}
                hi={60}
                col={F.ok}
                name={t('einNach')}
                beschriftung={`${t('fuer')} ${m(V.EinMin)}`}
                valText={m(V.EinMin)}
                lx={xa}
                ly={180}
                an={lan(xa)}
            />
            <Marke
                c={c}
                k="AusMin"
                x={xb}
                y={152}
                ax="x"
                inv={px => ((px - 10) * T) / 400 - b}
                st={1}
                lo={0}
                hi={60}
                col={F.bad}
                name={t('ausNach')}
                beschriftung={`${t('fuer')} ${m(V.AusMin)}`}
                valText={m(V.AusMin)}
                lx={xb}
                ly={180}
                an={lan(xb)}
            />
        </svg>
    );
}

function SocBild(props: { c: Kontext }): React.JSX.Element {
    const { c } = props;
    const { V, t, num, F, sprache } = c;
    const x = (pp: number): number => 10 + 4 * pp;
    const inv = (px: number): number => (px - 10) / 4;
    const z = (a: number, b: number, col: string, o = 1): React.JSX.Element => (
        <rect
            x={x(a)}
            y="56"
            width={Math.max(0, x(b) - x(a))}
            height="22"
            fill={col}
            opacity={o}
        />
    );
    const marke = (k: string, oben: boolean, row: number, col: string, pre: string, lo: number, hi: number): React.JSX.Element => {
        const pp = V[k];
        const cx = x(pp);
        const an = pp > 72 ? 'end' : pp < 28 ? 'start' : 'middle';
        return (
            <g key={k}>
                <path
                    d={`M${cx} ${oben ? 40 : 54}V${oben ? 80 : 94}`}
                    stroke={col}
                    strokeWidth="2"
                />
                <Marke
                    c={c}
                    k={k}
                    x={cx}
                    y={oben ? 40 : 94}
                    ax="x"
                    inv={inv}
                    st={1}
                    lo={lo}
                    hi={hi}
                    col={col}
                    name={pre}
                    beschriftung={`${pre} ${num(pp)} %`}
                    valText={`${num(pp)} %`}
                    lx={cx + (an === 'end' ? 12 : an === 'start' ? -12 : 0)}
                    ly={row}
                    an={an}
                />
            </g>
        );
    };
    const en = sprache === 'en';
    return (
        <svg
            viewBox="0 0 420 158"
            role="group"
            aria-label={t('socAria')}
        >
            {z(0, V.SocSperre, F.bad, 0.75)}
            {z(V.SocSperre, V.SocFrei, F.bad, 0.3)}
            {z(V.SocFrei, V.SocStop, F.zone)}
            {z(V.SocStop, V.SocStart, F.warn, 0.6)}
            {z(V.SocStart, 100, F.ok, 0.85)}
            <rect
                x="10"
                y="56"
                width="400"
                height="22"
                fill="none"
                stroke={F.text}
                strokeWidth="1.2"
            />
            {V.SocStop - V.SocFrei >= 12 ? (
                <text
                    x={x((V.SocFrei + V.SocStop) / 2)}
                    y="71"
                    textAnchor="middle"
                    className="s d"
                >
                    {t('aus')}
                </text>
            ) : null}
            {marke('SocStart', true, 11, F.ok, t('startAb'), V.SocStop + 1, 100)}
            {marke('SocFrei', true, 24, F.bad, t('wiederFrei'), V.SocSperre + 1, V.SocStop)}
            {marke('SocStop', false, 120, F.warn, t('stopUnter'), V.SocFrei, V.SocStart - 1)}
            {marke('SocSperre', false, 133, F.bad, t('sperreUnter'), 0, V.SocFrei - 1)}
            <g className="s">
                <rect
                    x="10"
                    y="144"
                    width="9"
                    height="9"
                    fill={F.ok}
                />
                <text
                    x="23"
                    y="153"
                >
                    {t('legStart')}
                </text>
                <rect
                    x={en ? 60 : 64}
                    y="144"
                    width="9"
                    height="9"
                    fill={F.warn}
                    opacity=".7"
                />
                <text
                    x={en ? 73 : 77}
                    y="153"
                >
                    {t('legLaeuft')}
                </text>
                <rect
                    x={en ? 228 : 246}
                    y="144"
                    width="9"
                    height="9"
                    fill={F.bad}
                    opacity=".75"
                />
                <text
                    x={en ? 241 : 259}
                    y="153"
                >
                    {t('legSperre')}
                </text>
            </g>
        </svg>
    );
}

function RaumBild(props: { c: Kontext }): React.JSX.Element {
    const { c } = props;
    const { V, t, num, F } = c;
    const lo = 16;
    const hi = 29;
    const ppk = 800 / (hi - lo);
    const x = (tt: number): number => 20 + ppk * (klemmen(tt, lo, hi) - lo);
    const inv = (px: number): number => lo + (px - 20) / ppk;
    const h = V.HeizenBisRaum;
    const k = V.KuehlenAbRaum;
    const xh = x(h);
    const xk = x(k);
    const th = 34 + V.HubHeizenK * ppk;
    const tk = 806 - V.HubKuehlenK * ppk;
    const xmax = x(V.ZielMaxHeizen);
    const xmin = x(V.ZielMinKuehlen);
    const HE = F.heat;
    const CO = F.cool;
    const TX = F.text;
    const seite = (cx: number, rechts: boolean): { lx: number; an: 'start' | 'end' } => ({ lx: cx + (rechts ? 16 : -16), an: rechts ? 'start' : 'end' });
    const aus = V.Betrieb !== 'zusatz' && V.BeiPlanAus === true;
    const xha = x(V.ZielHeizenAus);
    const xka = x(V.ZielKuehlenAus);
    const grad = (n: number): string => `${num(n)} °C`;
    return (
        <svg
            viewBox={`0 0 840 ${aus ? 190 : 124}`}
            role="group"
            aria-label={t('raumAria')}
        >
            <rect
                x="20"
                y="50"
                width={xh - 20}
                height="30"
                fill={HE}
                opacity=".8"
            />
            <rect
                x={xh}
                y="50"
                width={Math.max(0, xk - xh)}
                height="30"
                fill={F.zone}
            />
            <rect
                x={xk}
                y="50"
                width={820 - xk}
                height="30"
                fill={CO}
                opacity=".8"
            />
            <rect
                x="20"
                y="50"
                width="800"
                height="30"
                fill="none"
                stroke={TX}
                strokeWidth="1.2"
            />
            {xk - xh >= 70 ? (
                <text
                    x={(xh + xk) / 2}
                    y="70"
                    textAnchor="middle"
                    className="d"
                >
                    {t('ruheZone')}
                </text>
            ) : null}
            <path
                d={`M${xmax} 30V80`}
                stroke={HE}
                strokeWidth="2"
                strokeDasharray="4 3"
            />
            <path
                d={`M${xmin} 30V80`}
                stroke={CO}
                strokeWidth="2"
                strokeDasharray="4 3"
            />
            <path
                d={`M${xh} 50V100`}
                stroke={TX}
                strokeWidth="2"
            />
            <path
                d={`M${xk} 50V100`}
                stroke={TX}
                strokeWidth="2"
            />
            <path
                d={`M34 65H${th}M806 65H${tk}`}
                stroke={TX}
                strokeWidth="3"
                strokeLinecap="round"
            />
            <Marke
                c={c}
                k="ZielMaxHeizen"
                x={xmax}
                y={30}
                ax="x"
                inv={inv}
                st={0.5}
                lo={lo}
                hi={hi}
                col={HE}
                name={t('heizenMaxName')}
                beschriftung={`${t('heizenMax')} ${grad(V.ZielMaxHeizen)}`}
                valText={grad(V.ZielMaxHeizen)}
                ly={35}
                {...seite(xmax, xmax < 640)}
            />
            <Marke
                c={c}
                k="ZielMinKuehlen"
                x={xmin}
                y={30}
                ax="x"
                inv={inv}
                st={0.5}
                lo={lo}
                hi={hi}
                col={CO}
                name={t('kuehlenMinName')}
                beschriftung={`${t('kuehlenMin')} ${grad(V.ZielMinKuehlen)}`}
                valText={grad(V.ZielMinKuehlen)}
                ly={35}
                {...seite(xmin, xmin < 200)}
            />
            <Marke
                c={c}
                k="HubHeizenK"
                x={th}
                y={65}
                ax="x"
                inv={px => (px - 34) / ppk}
                st={0.5}
                lo={0}
                hi={5}
                col={TX}
                name={t('hubHeizenName')}
                beschriftung={`+${num(V.HubHeizenK)} K`}
                valText={`+${num(V.HubHeizenK)} K`}
                ly={70}
                {...seite(th, true)}
            />
            <Marke
                c={c}
                k="HubKuehlenK"
                x={tk}
                y={65}
                ax="x"
                inv={px => (806 - px) / ppk}
                st={0.5}
                lo={0}
                hi={5}
                col={TX}
                name={t('hubKuehlenName')}
                beschriftung={`−${num(V.HubKuehlenK)} K`}
                valText={`−${num(V.HubKuehlenK)} K`}
                ly={70}
                {...seite(tk, false)}
            />
            <Marke
                c={c}
                k="HeizenBisRaum"
                x={xh}
                y={100}
                ax="x"
                inv={inv}
                st={0.5}
                lo={lo}
                hi={V.KuehlenAbRaum - 0.5}
                col={HE}
                name={t('heizenWenn')}
                beschriftung={`${t('heizenWenn')} ${grad(V.HeizenBisRaum)}`}
                valText={grad(V.HeizenBisRaum)}
                ly={105}
                {...seite(xh, xh < 220)}
            />
            <Marke
                c={c}
                k="KuehlenAbRaum"
                x={xk}
                y={100}
                ax="x"
                inv={inv}
                st={0.5}
                lo={V.HeizenBisRaum + 0.5}
                hi={hi}
                col={CO}
                name={t('kuehlenWenn')}
                beschriftung={`${t('kuehlenWenn')} ${grad(V.KuehlenAbRaum)}`}
                valText={grad(V.KuehlenAbRaum)}
                ly={105}
                {...seite(xk, xk < 620)}
            />
            {aus ? (
                <>
                    <text
                        x="20"
                        y="136"
                        className="s d"
                    >
                        {t('aussenStart')}
                    </text>
                    <path
                        d="M20 156H820"
                        stroke={F.line}
                        strokeWidth="2"
                        strokeLinecap="round"
                        opacity=".5"
                    />
                    <Marke
                        c={c}
                        k="ZielHeizenAus"
                        x={xha}
                        y={156}
                        ax="x"
                        inv={inv}
                        st={0.5}
                        lo={lo}
                        hi={hi}
                        col={HE}
                        name={t('heizenAusName')}
                        beschriftung={`${t('heizenAuf')} ${grad(V.ZielHeizenAus)}`}
                        valText={grad(V.ZielHeizenAus)}
                        ly={182}
                        lx={xha}
                        an={xha < 120 ? 'start' : 'end'}
                    />
                    <Marke
                        c={c}
                        k="ZielKuehlenAus"
                        x={xka}
                        y={156}
                        ax="x"
                        inv={inv}
                        st={0.5}
                        lo={lo}
                        hi={hi}
                        col={CO}
                        name={t('kuehlenAusName')}
                        beschriftung={`${t('kuehlenAuf')} ${grad(V.ZielKuehlenAus)}`}
                        valText={grad(V.ZielKuehlenAus)}
                        ly={182}
                        lx={xka}
                        an={xka > 720 ? 'end' : 'start'}
                    />
                </>
            ) : null}
        </svg>
    );
}

/** Regler der Feineinstellung (und Ruhewert): ein waagrechter Strich mit einer Marke. */
function Regler(props: { c: Kontext; k: string }): React.JSX.Element {
    const { c, k } = props;
    const { V, t, num, F } = c;
    const [lo, hiRoh, st, einheitRoh, art] = REGLER[k];
    // Ruhewert: höchstens Wechselrichter max.
    const hi = k === 'RuheW' ? Math.max(0, Number(V.MaxAusgangW) || hiRoh) : hiRoh;
    const einheit = einheitRoh === 'tage' ? t('tage') : einheitRoh === 'punkte' ? t('punkte') : einheitRoh;
    const v = Number(V[k]);
    const cx = 16 + (228 * (klemmen(v, lo, hi) - lo)) / (hi - lo || 1);
    const col = art === 'heat' ? F.heat : art === 'cool' ? F.cool : F.pri;
    const an = cx > 190 ? 'end' : cx < 70 ? 'start' : 'middle';
    const val = k === 'SocObergrenze' && !v ? t('aus') : `${num(v)}\u00a0${einheit}`;
    const name = t(REGLER_TEXT[k][0]);
    return (
        <svg
            viewBox="0 0 260 50"
            role="group"
            aria-label={name}
        >
            <path
                d="M16 34H244"
                stroke={F.line}
                strokeWidth="2"
                strokeLinecap="round"
                opacity=".5"
            />
            <path
                d={`M16 34H${cx}`}
                stroke={col}
                strokeWidth="3"
                strokeLinecap="round"
            />
            <Marke
                c={c}
                k={k}
                x={cx}
                y={34}
                ax="x"
                inv={px => lo + ((px - 16) * (hi - lo)) / 228}
                st={st}
                lo={lo}
                hi={hi}
                col={col}
                tc={F.text}
                name={name}
                beschriftung={val}
                valText={val}
                ly={14}
                an={an}
                lx={cx + (an === 'end' ? 8 : an === 'start' ? -8 : 0)}
            />
        </svg>
    );
}

const TILE: [string, Schluessel, Schluessel][] = [
    ['zusatz', 'tZusatz', 'tZusatzText'],
    ['selbst', 'tSelbst', 'tSelbstText'],
    ['nurPv', 'tNurPv', 'tNurPvText'],
];

function TileBild(props: { c: Kontext; b: string }): React.JSX.Element {
    const { V, t, F } = props.c;
    const out = props.b !== 'zusatz';
    const solid = V.BeiPlanAus === true;
    return (
        <svg
            viewBox="0 0 150 64"
            aria-hidden="true"
        >
            <text
                x="0"
                y="15"
                className="d"
            >
                {t('zeitplan')}
            </text>
            <text
                x="0"
                y="31"
                className="d"
            >
                {t('sonne')}
            </text>
            <text
                x="0"
                y="55"
                className="d"
            >
                {t('tileGeraet')}
            </text>
            <rect
                x="46"
                y="8"
                width="56"
                height="8"
                rx="2"
                fill={F.zone}
                stroke={F.line}
                strokeWidth=".8"
            />
            <rect
                x="78"
                y="24"
                width="62"
                height="8"
                rx="2"
                fill={F.warn}
                opacity=".55"
            />
            {props.b === 'nurPv' ? (
                <>
                    <rect
                        x="46"
                        y="48"
                        width="32"
                        height="10"
                        fill="none"
                        stroke={F.bad}
                        strokeDasharray="3 2"
                    />
                    <path
                        d="M57 49l10 8M67 49l-10 8"
                        stroke={F.bad}
                        strokeWidth="1.6"
                    />
                </>
            ) : (
                <rect
                    x="46"
                    y="48"
                    width="32"
                    height="10"
                    fill={F.dim}
                    opacity=".55"
                />
            )}
            <rect
                x="78"
                y="41"
                width="24"
                height="17"
                fill={F.warn}
            />
            {out ? (
                <rect
                    x="102"
                    y="48"
                    width="38"
                    height="10"
                    fill={solid ? F.warn : 'none'}
                    stroke={F.warn}
                    strokeWidth="1.2"
                    strokeDasharray={solid ? undefined : '3 2'}
                />
            ) : null}
            <path
                d="M46 60H144"
                stroke={F.div}
            />
        </svg>
    );
}

/** Schalter wie im Entwurf: MUI-Switch mit Beschriftung. */
function Schalter(props: { c: Kontext; k: string; label: string; gross?: boolean; gesperrt?: boolean }): React.JSX.Element {
    const { c, k } = props;
    return (
        <FormControlLabel
            className="fk-ue-schalter"
            data-sw={k}
            aria-disabled={props.gesperrt || undefined}
            sx={{ ml: 0, mr: 0, gap: '4px', '& .MuiFormControlLabel-label': props.gross ? { fontSize: 16, fontWeight: 500 } : { fontSize: 14 } }}
            control={
                <Switch
                    checked={c.V[k] === true}
                    onChange={e => c.setze(k, e.target.checked)}
                    slotProps={{ input: { 'aria-label': props.label } }}
                />
            }
            label={props.label}
        />
    );
}

function Gruppenkopf(props: { c: Kontext; g: string }): React.JSX.Element {
    const [zeichen, titel, unter] = GRUPPE[props.g];
    return (
        <div className="gh">
            <i>{zeichen}</i>
            {props.c.t(titel)}
            <em>{props.c.t(unter)}</em>
        </div>
    );
}

export type Teil = 'kopf' | 'gruppe' | 'pv' | 'soc' | 'ausgang' | 'warnung' | 'zeitplan' | 'raum' | 'unter' | 'regler' | 'tage';

export interface AnsichtProps {
    teil: Teil;
    /** Gruppe (gruppe, unter) */
    gruppe?: string;
    /** Feld (regler) */
    feld?: string;
    /** Formulardaten */
    data: Record<string, unknown>;
    sprache: string;
    dunkel: boolean;
    palette?: any;
    onWert: (attr: string, wert: unknown) => void;
}

/** Werte des Formulars (ohne Präfix), leere/ungültige Einträge = Vorgabe. */
export function werteVon(data: Record<string, unknown>): Record<string, any> {
    const V: Record<string, any> = {};
    for (const [k, vorgabe] of Object.entries(VORGABE)) {
        const roh = data[PRAEFIX + k];
        if (typeof vorgabe === 'number') {
            V[k] = roh === '' || roh === null || roh === undefined || !Number.isFinite(Number(roh)) ? vorgabe : Number(roh);
        } else if (typeof vorgabe === 'boolean') {
            V[k] = roh === undefined || roh === null ? vorgabe : roh === true;
        } else if (Array.isArray(vorgabe)) {
            V[k] = Array.isArray(roh) ? roh.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6) : [];
        } else {
            V[k] = typeof roh === 'string' && roh ? roh : vorgabe;
        }
    }
    return V;
}

/** Ein Teil der Oberfläche - ohne jsonConfig, damit er sich einzeln rendern und prüfen lässt. */
export function UeberschussAnsicht(props: AnsichtProps): React.JSX.Element | null {
    const { sprache } = props;
    const F = farbenVon(props.dunkel, props.palette);
    const V = werteVon(props.data);
    // Entwurf: was gerade gezogen wurde, bis das Formular denselben Stand zeigt (flüssiges Ziehen)
    const [entwurf, setEntwurf] = useState<Record<string, any>>({});
    const datenText = JSON.stringify(V);
    useEffect(() => setEntwurf({}), [datenText]);
    Object.assign(V, entwurf);
    const marken = useRef(new Map<string, SVGGElement>());
    const [edit, setEdit] = useState<{ k: string; left: number; top: number; name: string; wert: string; ok: (n: number) => void } | null>(null);
    const eingabe = useRef<HTMLInputElement | null>(null);
    useEffect(() => {
        if (edit && eingabe.current) {
            eingabe.current.focus();
            eingabe.current.select();
        }
    }, [edit?.k]); // eslint-disable-line react-hooks/exhaustive-deps

    const num = (n: number): string => zahl(n, sprache, Number.isInteger(Math.round(n * 100) / 100) ? 0 : Math.round(n * 10) === n * 10 ? 1 : 2);
    const c: Kontext = {
        V,
        sprache,
        F,
        t: (s, ...w) => text(sprache, s, ...w),
        num,
        setze: (k, v) => {
            setEntwurf(alt => ({ ...alt, [k]: v }));
            props.onWert(PRAEFIX + k, v);
        },
        oeffne: (k, el, name, ok) => {
            const r = el ? el.getBoundingClientRect() : { left: 100, width: 0, top: 100 };
            setEdit({
                k,
                name,
                ok,
                wert: num(Number(V[k])).replace('−', '-'),
                left: Math.max(4, Math.min(window.innerWidth - 100, r.left + r.width / 2 - 44)),
                top: r.top - 7,
            });
        },
        marken,
    };
    const fertig = (uebernehmen: boolean): void => {
        if (!edit) {
            return;
        }
        const e = edit;
        setEdit(null);
        if (uebernehmen) {
            const n = zahlLesen(eingabe.current ? eingabe.current.value : e.wert);
            if (Number.isFinite(n)) {
                e.ok(n);
            }
        }
        setTimeout(() => marken.current.get(e.k)?.focus({ preventScroll: true }), 0);
    };
    const aus = V.Aktiv !== true;
    const gedimmt = aus && props.teil !== 'kopf';

    let inhalt: React.ReactNode = null;
    const box = (name: string, kind: React.ReactNode): React.JSX.Element => <div data-box={name}>{kind}</div>;
    switch (props.teil) {
        case 'kopf':
            inhalt = (
                <>
                    <div className="hdr">
                        <Schalter
                            c={c}
                            k="Aktiv"
                            label={c.t('titel')}
                            gross
                        />
                        <span className="lead">{c.t('lead')}</span>
                    </div>
                    <div className="hint hint-kopf">{c.t('alleGeraete')}</div>
                    <div className={aus ? 'off' : ''}>
                        <div className="schema">{box('schema', <Schema c={c} />)}</div>
                        <div className="hint">{c.t('ziehHinweis')}</div>
                    </div>
                </>
            );
            break;
        case 'gruppe':
            inhalt = (
                <div className="grp">
                    <Gruppenkopf
                        c={c}
                        g={props.gruppe || '1'}
                    />
                </div>
            );
            break;
        case 'pv':
            inhalt = box('pv', <PvBild c={c} />);
            break;
        case 'soc':
            inhalt = box('soc', <SocBild c={c} />);
            break;
        case 'ausgang':
            inhalt = (
                <div style={{ padding: '6px 0 0' }}>
                    <Schalter
                        c={c}
                        k="AusgangSteuern"
                        label={c.t('ausgangSteuern')}
                    />
                    <div
                        className="hint"
                        style={{ marginLeft: 44 }}
                    >
                        {c.t('ausgangHinweis', num(V.MaxAusgangW))}
                    </div>
                </div>
            );
            break;
        case 'warnung':
            inhalt = V.AusgangSteuern ? <div className="warnb">{c.t('warnung')}</div> : null;
            break;
        case 'zeitplan':
            inhalt = (
                <div className="grp">
                    <Gruppenkopf
                        c={c}
                        g="3"
                    />
                    <div
                        className={V.Betrieb === 'zusatz' ? 'off' : ''}
                        style={{ padding: '6px 0' }}
                    >
                        <Schalter
                            c={c}
                            k="BeiPlanAus"
                            label={c.t('beiPlanAus')}
                            gesperrt={V.Betrieb === 'zusatz'}
                        />
                        <div
                            className="hint"
                            style={{ marginLeft: 44 }}
                        >
                            {c.t('beiPlanAusHinweis')}
                        </div>
                    </div>
                </div>
            );
            break;
        case 'raum':
            inhalt = (
                <div className="grp">
                    <Gruppenkopf
                        c={c}
                        g="4"
                    />
                    <div
                        className="tiles"
                        role="radiogroup"
                        aria-label={c.t('wirkung')}
                    >
                        {TILE.map(([b, titel, satz]) => (
                            <button
                                key={b}
                                type="button"
                                className={`tile${V.Betrieb === b ? ' on' : ''}`}
                                role="radio"
                                aria-checked={V.Betrieb === b}
                                data-tile={b}
                                onClick={() => c.setze('Betrieb', b)}
                            >
                                <TileBild
                                    c={c}
                                    b={b}
                                />
                                <b>{c.t(titel)}</b>
                                <span>{c.t(satz)}</span>
                            </button>
                        ))}
                    </div>
                    <div className="hint">{c.t('tileHinweis')}</div>
                    <div className="raumrahmen">{box('raum', <RaumBild c={c} />)}</div>
                </div>
            );
            break;
        case 'unter':
            inhalt = <div className="sub">{c.t(UNTER[props.gruppe || 'A'] || 'uLeistung')}</div>;
            break;
        case 'regler': {
            const k = props.feld || '';
            if (!REGLER[k]) {
                return null;
            }
            const [label, hilfe] = REGLER_TEXT[k];
            const farbe = REGLER[k][4];
            inhalt = (
                <div className={`f${farbe === 'pri' ? '' : ` ${farbe}`}`}>
                    <label>{c.t(label)}</label>
                    {box(`sl:${k}`, <Regler
                        c={c}
                        k={k}
                    />)}
                    <div className="h">{hilfe ? c.t(hilfe) : ''}</div>
                </div>
            );
            break;
        }
        case 'tage': {
            const namen = c.t('tagKurz').split(/[,，]/);
            const tage: number[] = V.BalancingWochentage;
            inhalt = (
                <div className="f">
                    <label>{c.t('fBalancingWochentage')}</label>
                    <div
                        className="wd"
                        role="group"
                        aria-label={c.t('fBalancingWochentage')}
                    >
                        {[1, 2, 3, 4, 5, 6, 0].map(d => (
                            <button
                                key={d}
                                type="button"
                                data-wd={d}
                                aria-pressed={tage.includes(d)}
                                className={tage.includes(d) ? 'on' : ''}
                                onClick={() => c.setze('BalancingWochentage', tage.includes(d) ? tage.filter(x => x !== d) : [...tage, d].sort((a, b) => a - b))}
                            >
                                {namen[d]}
                            </button>
                        ))}
                    </div>
                    <div className="h">{c.t('hBalancingWochentage')}</div>
                </div>
            );
            break;
        }
        default:
            return null;
    }

    return (
        <Box
            className={`fk-ue fk-ue-${props.teil}`}
            data-teil={props.teil}
            sx={{
                width: '100%',
                color: F.text,
                font: '14px/1.45 Roboto, "Helvetica Neue", Arial, sans-serif',
                colorScheme: props.dunkel ? 'dark' : 'light',
                ...(gedimmt ? { opacity: 0.35, pointerEvents: 'none' } : {}),
                '& svg': { display: 'block', width: '100%', height: 'auto', overflow: 'visible' },
                '& svg text': { fill: F.text, font: '12px Roboto, Arial, sans-serif' },
                '& svg .d': { fill: F.dim },
                '& svg .s': { fontSize: '11px' },
                '& svg .b': { fontWeight: 600 },
                '& [data-box]': { userSelect: 'none', WebkitUserSelect: 'none' },
                '& .hd': { outline: 'none', touchAction: 'none', cursor: 'grab' },
                '& .hd.x': { cursor: 'ew-resize' },
                '& .hd.y': { cursor: 'ns-resize' },
                '& .hd .hit': { fill: 'transparent' },
                '& .hd .knob': { stroke: F.paper, strokeWidth: 2 },
                '& .hd .ring': { fill: 'none', stroke: F.pri, strokeWidth: 3, opacity: 0 },
                '& .hd:hover .ring': { opacity: 0.45 },
                '& .hd:focus-visible .ring, & .hd.drag .ring': { opacity: 1 },
                '& .hdr': {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px',
                    flexWrap: 'wrap',
                    mt: '4px',
                    p: '8px 12px',
                    borderRadius: '4px',
                    background: `color-mix(in srgb, ${F.pri} 14%, transparent)`,
                    fontSize: 16,
                    fontWeight: 500,
                },
                '& .hdr .lead': { fontWeight: 400, fontSize: 13, color: F.dim, flex: 1, minWidth: 220 },
                '& .hint': { fontSize: '11.5px', color: F.faint, m: '4px 2px 0' },
                '& .hint-kopf': { m: '2px 0 0 12px', fontSize: 11 },
                '& .off': { opacity: 0.35, pointerEvents: 'none' },
                '& .schema': { m: '10px 0 2px', border: `1px solid ${F.div}`, borderRadius: '4px', p: '4px' },
                '& .grp': { mt: '18px' },
                '& .gh': {
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: '8px',
                    fontSize: 15,
                    fontWeight: 500,
                    borderBottom: `1px solid ${F.div}`,
                    pb: '3px',
                },
                '& .gh i': { fontStyle: 'normal', color: F.pri, fontSize: 17 },
                '& .gh em': { fontStyle: 'normal', fontWeight: 400, fontSize: 12, color: F.dim },
                '& .tiles': { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px', mt: '10px' },
                '@media (max-width: 820px)': { '& .tiles': { gridTemplateColumns: '1fr' } },
                '& .tile': {
                    textAlign: 'left',
                    font: 'inherit',
                    color: F.text,
                    background: 'none',
                    border: `1px solid ${F.div}`,
                    borderRadius: '6px',
                    p: '8px 10px 10px',
                    cursor: 'pointer',
                },
                '& .tile:hover': { borderColor: F.line },
                '& .tile:focus-visible': { outline: `2px solid ${F.pri}`, outlineOffset: '2px' },
                '& .tile.on': {
                    border: `2px solid ${F.pri}`,
                    p: '7px 9px 9px',
                    background: `color-mix(in srgb, ${F.pri} 9%, transparent)`,
                },
                '& .tile b': { display: 'block', fontWeight: 500, fontSize: 14, mt: '4px' },
                '& .tile span': { display: 'block', fontSize: 12, color: F.dim },
                '& .tile svg': { maxWidth: 220 },
                '& .tile svg text': { fontSize: '9px' },
                '& .raumrahmen': { mt: '8px', overflowX: 'auto' },
                '& [data-box=raum]': { minWidth: 660 },
                '& .sub': { fontSize: 12, textTransform: 'uppercase', letterSpacing: '.06em', color: F.dim, mt: '6px' },
                '& .f label': { display: 'block', fontSize: '11.5px', color: F.dim, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
                '& .f.heat label': { color: F.heat },
                '& .f.cool label': { color: F.cool },
                '& .f .h': { fontSize: 11, color: F.faint, minHeight: 15, mt: '2px' },
                '& .wd': { display: 'flex', gap: '6px', flexWrap: 'wrap', p: '8px 0 2px' },
                '& .wd button': {
                    width: 36,
                    height: 32,
                    borderRadius: '16px',
                    border: `1px solid ${F.div}`,
                    background: 'none',
                    color: F.dim,
                    font: '13px Roboto, Arial, sans-serif',
                    cursor: 'pointer',
                },
                '& .wd button.on': { background: F.pri, borderColor: F.pri, color: '#fff' },
                '& .wd button:focus-visible': { outline: `2px solid ${F.pri}`, outlineOffset: '2px' },
                '& .warnb': {
                    mt: '8px',
                    border: '1px solid #d98a00',
                    borderRadius: '6px',
                    p: '8px 12px',
                    background: 'rgba(217,138,0,.12)',
                    fontSize: 13,
                },
                '& .fk-ue-edit': {
                    position: 'fixed',
                    zIndex: 1500,
                    width: 88,
                    font: '15px Roboto, Arial, sans-serif',
                    p: '3px 6px',
                    border: `2px solid ${F.pri}`,
                    borderRadius: '4px',
                    background: F.paper,
                    color: F.text,
                    outline: 0,
                },
            }}
        >
            {inhalt}
            {edit ? (
                <input
                    ref={eingabe}
                    className="fk-ue-edit"
                    style={{ left: edit.left, top: edit.top }}
                    defaultValue={edit.wert}
                    inputMode="decimal"
                    aria-label={edit.name}
                    onKeyDown={e => {
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            fertig(true);
                        } else if (e.key === 'Escape') {
                            e.preventDefault();
                            fertig(false);
                        }
                    }}
                    onBlur={() => fertig(true)}
                />
            ) : null}
        </Box>
    );
}

/**
 * jsonConfig-Komponente "Ueberschuss". Im Objekt `custom`: `teil` (kopf, gruppe, pv, soc, ausgang, warnung, zeitplan,
 * raum, unter, regler, tage), dazu `gruppe` bzw. `feld`. Das eigene Attribut ist nur ein Platzhalter
 * (z. B. `_ueKopf`); geschrieben werden die Schlüssel regelUeberschuss… des Formulars.
 */
class Ueberschuss extends ConfigGeneric<ConfigGenericProps, ConfigGenericState> {
    onWert = (attr: string, wert: unknown): void => {
        void this.onChange(attr, wert);
    };

    renderItem(): React.JSX.Element {
        const schema = ((this.props.schema || {}) as Record<string, any>).custom || {};
        const palette = this.props.oContext?.theme?.palette;
        return (
            <UeberschussAnsicht
                teil={schema.teil as Teil}
                gruppe={schema.gruppe}
                feld={schema.feld}
                data={(this.props.data || {}) as Record<string, unknown>}
                sprache={I18n.getLanguage()}
                dunkel={(this.props.oContext?.themeType || palette?.mode) === 'dark'}
                palette={palette}
                onWert={this.onWert}
            />
        );
    }
}

export default Ueberschuss;
