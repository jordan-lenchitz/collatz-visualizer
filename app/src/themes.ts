export type ColorScheme =
  | 'prism'
  | 'crimson'
  | 'ember'
  | 'solar'
  | 'forest'
  | 'ocean'
  | 'indigo'
  | 'orchid'
  | 'aurora'
  | 'sunset'
  | 'cyber'
  | 'monochrome';

export interface SchemeTheme {
  pulseFill: string;
  pulseShadow: string;
  activePath: string;
  activePathHex: string;
  mainNodeColor: string;
  mainEdgeHex: string;
  mainEdgeRgba: string;
  mainEdgeAlpha: number;
  svgBg: string;
  nodeFill: string;
  sideTextColor: string;
  sideTextCanvasColor: string;
  mainTextColor: string;
  getSideNodeColor: (depth: number, id: number) => string;
}

interface HueBandConfig {
  hueStart: number;
  hueSpan: number;
  hueStep: number;
  oddOffset: number;
  satDark: number;
  satLight: number;
  lumDarkBase?: number;
  lumDarkSpan?: number;
  lumLightBase?: number;
  lumLightSpan?: number;
  pulseShadowDark: string;
  pulseShadowLight: string;
  activePathDark: string;
  activePathLight: string;
  activePathHexDark: string;
  activePathHexLight: string;
  mainEdgeDark: string;
  mainEdgeLight: string;
  pulseFillDark?: string;
  pulseFillLight?: string;
}

const SCHEME_CONFIGS: Record<Exclude<ColorScheme, 'cyber'>, HueBandConfig> = {
  prism: {
    hueStart: 0, hueSpan: 360, hueStep: 15, oddOffset: 35,
    satDark: 100, satLight: 95,
    lumDarkBase: 60, lumDarkSpan: 25, lumLightBase: 50, lumLightSpan: 20,
    pulseFillDark: '#ffffff', pulseFillLight: '#0064c8',
    pulseShadowDark: '#00ffaa', pulseShadowLight: '#00b8ff',
    activePathDark: 'rgba(0, 255, 170, 0.7)', activePathLight: 'rgba(0, 100, 200, 0.7)',
    activePathHexDark: '#00ffaa', activePathHexLight: '#0064c8',
    mainEdgeDark: '#00f0ff', mainEdgeLight: '#0050dc',
  },
  crimson: {
    hueStart: 345, hueSpan: 27, hueStep: 5, oddOffset: 9,
    satDark: 92, satLight: 84,
    pulseShadowDark: '#fb7185', pulseShadowLight: '#e11d48',
    activePathDark: 'rgba(255, 77, 109, 0.75)', activePathLight: 'rgba(185, 28, 28, 0.75)',
    activePathHexDark: '#ff4d6d', activePathHexLight: '#b91c1c',
    mainEdgeDark: '#ff4d6d', mainEdgeLight: '#b91c1c',
  },
  ember: {
    hueStart: 14, hueSpan: 26, hueStep: 5, oddOffset: 8,
    satDark: 95, satLight: 88,
    pulseShadowDark: '#fdba74', pulseShadowLight: '#ea580c',
    activePathDark: 'rgba(251, 146, 60, 0.78)', activePathLight: 'rgba(194, 65, 12, 0.75)',
    activePathHexDark: '#fb923c', activePathHexLight: '#c2410c',
    mainEdgeDark: '#fb923c', mainEdgeLight: '#c2410c',
  },
  solar: {
    hueStart: 42, hueSpan: 20, hueStep: 4, oddOffset: 7,
    satDark: 94, satLight: 86,
    lumDarkBase: 56, lumDarkSpan: 22, lumLightBase: 44, lumLightSpan: 14,
    pulseShadowDark: '#fef08a', pulseShadowLight: '#ca8a04',
    activePathDark: 'rgba(253, 224, 71, 0.78)', activePathLight: 'rgba(161, 98, 7, 0.78)',
    activePathHexDark: '#fde047', activePathHexLight: '#a16207',
    mainEdgeDark: '#fde047', mainEdgeLight: '#a16207',
  },
  forest: {
    hueStart: 125, hueSpan: 35, hueStep: 7, oddOffset: 12,
    satDark: 84, satLight: 76,
    pulseShadowDark: '#86efac', pulseShadowLight: '#16a34a',
    activePathDark: 'rgba(74, 222, 128, 0.75)', activePathLight: 'rgba(21, 128, 61, 0.75)',
    activePathHexDark: '#4ade80', activePathHexLight: '#15803d',
    mainEdgeDark: '#4ade80', mainEdgeLight: '#15803d',
  },
  ocean: {
    hueStart: 188, hueSpan: 40, hueStep: 8, oddOffset: 14,
    satDark: 92, satLight: 85,
    pulseShadowDark: '#67e8f9', pulseShadowLight: '#0284c7',
    activePathDark: 'rgba(56, 189, 248, 0.75)', activePathLight: 'rgba(3, 105, 161, 0.75)',
    activePathHexDark: '#38bdf8', activePathHexLight: '#0369a1',
    mainEdgeDark: '#38bdf8', mainEdgeLight: '#0369a1',
  },
  indigo: {
    hueStart: 235, hueSpan: 33, hueStep: 6, oddOffset: 11,
    satDark: 88, satLight: 80,
    pulseShadowDark: '#a5b4fc', pulseShadowLight: '#4f46e5',
    activePathDark: 'rgba(129, 140, 248, 0.78)', activePathLight: 'rgba(55, 48, 163, 0.78)',
    activePathHexDark: '#818cf8', activePathHexLight: '#3730a3',
    mainEdgeDark: '#818cf8', mainEdgeLight: '#3730a3',
  },
  orchid: {
    hueStart: 278, hueSpan: 46, hueStep: 9, oddOffset: 16,
    satDark: 90, satLight: 82,
    pulseShadowDark: '#f0abfc', pulseShadowLight: '#a21caf',
    activePathDark: 'rgba(232, 121, 249, 0.75)', activePathLight: 'rgba(134, 25, 143, 0.75)',
    activePathHexDark: '#e879f9', activePathHexLight: '#86198f',
    mainEdgeDark: '#e879f9', mainEdgeLight: '#86198f',
  },
  aurora: {
    hueStart: 145, hueSpan: 140, hueStep: 14, oddOffset: 28,
    satDark: 90, satLight: 82,
    pulseShadowDark: '#a855f7', pulseShadowLight: '#7c3aed',
    activePathDark: 'rgba(94, 255, 200, 0.75)', activePathLight: 'rgba(0, 135, 90, 0.75)',
    activePathHexDark: '#5effc8', activePathHexLight: '#00875a',
    mainEdgeDark: '#5effc8', mainEdgeLight: '#00875a',
  },
  sunset: {
    hueStart: 320, hueSpan: 85, hueStep: 12, oddOffset: 22,
    satDark: 95, satLight: 88,
    pulseShadowDark: '#ff4d8d', pulseShadowLight: '#db2777',
    activePathDark: 'rgba(255, 184, 77, 0.78)', activePathLight: 'rgba(194, 65, 12, 0.75)',
    activePathHexDark: '#ffb84d', activePathHexLight: '#c2410c',
    mainEdgeDark: '#ffb84d', mainEdgeLight: '#c2410c',
  },
  monochrome: {
    hueStart: 215, hueSpan: 1, hueStep: 0, oddOffset: 0,
    satDark: 8, satLight: 8,
    lumDarkBase: 48, lumDarkSpan: 34, lumLightBase: 55, lumLightSpan: 30,
    pulseShadowDark: '#cbd5e1', pulseShadowLight: '#475569',
    activePathDark: 'rgba(248, 250, 252, 0.75)', activePathLight: 'rgba(15, 23, 42, 0.75)',
    activePathHexDark: '#f8fafc', activePathHexLight: '#0f172a',
    mainEdgeDark: '#f8fafc', mainEdgeLight: '#0f172a',
  },
};

export function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function getSchemeTheme(scheme: ColorScheme, palette: 'dark' | 'light'): SchemeTheme {
  const isDark = palette === 'dark';
  const mainEdgeAlpha = isDark ? 0.95 : 0.85;
  const base = {
    mainNodeColor: isDark ? '#ffffff' : '#000000',
    mainEdgeAlpha,
    svgBg: isDark ? '#020610' : '#ffffff',
    nodeFill: isDark ? '#040812' : '#ffffff',
    sideTextColor: isDark ? 'rgba(255,255,255,0.78)' : 'rgba(0,0,0,0.78)',
    sideTextCanvasColor: isDark ? 'rgba(255,255,255,0.75)' : 'rgba(0,0,0,0.75)',
    mainTextColor: isDark ? '#ffffff' : '#000000',
  };

  const formatHsl = (h: number, s: number, l: number) => `hsl(${Math.round(h)}, ${s}%, ${l.toFixed(1)}%)`;

  if (scheme === 'cyber') {
    const mainEdgeHex = isDark ? '#00f5d4' : '#0f766e';
    return {
      ...base,
      pulseFill: isDark ? '#ffffff' : '#0f172a',
      pulseShadow: isDark ? '#ff2a85' : '#be185d',
      activePath: isDark ? 'rgba(0, 245, 212, 0.78)' : 'rgba(15, 118, 110, 0.78)',
      activePathHex: mainEdgeHex,
      mainEdgeHex,
      mainEdgeRgba: hexToRgba(mainEdgeHex, mainEdgeAlpha),
      getSideNodeColor: (depth, id) => {
        const depthRatio = Math.min(1, Math.max(0, 1 - depth / 120));
        const hue = id % 2 === 0 ? 182 + (depth % 18) : 322 + (depth % 18);
        return formatHsl(hue, isDark ? 96 : 86, isDark ? 56 + 22 * depthRatio : 46 - 16 * depthRatio);
      },
    };
  }

  const cfg = SCHEME_CONFIGS[scheme] ?? SCHEME_CONFIGS.prism;
  const lumDarkBase = cfg.lumDarkBase ?? 55;
  const lumDarkSpan = cfg.lumDarkSpan ?? 24;
  const lumLightBase = cfg.lumLightBase ?? 46;
  const lumLightSpan = cfg.lumLightSpan ?? 18;
  const mainEdgeHex = isDark ? cfg.mainEdgeDark : cfg.mainEdgeLight;

  return {
    ...base,
    pulseFill: isDark ? (cfg.pulseFillDark ?? '#ffffff') : (cfg.pulseFillLight ?? '#0f172a'),
    pulseShadow: isDark ? cfg.pulseShadowDark : cfg.pulseShadowLight,
    activePath: isDark ? cfg.activePathDark : cfg.activePathLight,
    activePathHex: isDark ? cfg.activePathHexDark : cfg.activePathHexLight,
    mainEdgeHex,
    mainEdgeRgba: hexToRgba(mainEdgeHex, mainEdgeAlpha),
    getSideNodeColor: (depth, id) => {
      const depthRatio = Math.min(1, Math.max(0, 1 - depth / 120));
      const offset = (depth * cfg.hueStep + (id % 2 === 0 ? 0 : cfg.oddOffset)) % cfg.hueSpan;
      const hue = (cfg.hueStart + offset) % 360;
      const sat = isDark ? cfg.satDark : cfg.satLight;
      const lum = isDark ? lumDarkBase + lumDarkSpan * depthRatio : lumLightBase - lumLightSpan * depthRatio;
      return formatHsl(hue, sat, lum);
    },
  };
}
