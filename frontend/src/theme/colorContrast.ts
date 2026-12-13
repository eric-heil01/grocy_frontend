export interface CustomThemeColors {
  accent: string
  background: string
  surface: string
}

export const DEFAULT_CUSTOM_COLORS: CustomThemeColors = {
  accent: '#315C95',
  background: '#F5F7FA',
  surface: '#FFFFFF',
}

const HEX_RE = /^#([0-9a-f]{6})$/i

export function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const match = HEX_RE.exec(trimmed)
  return match ? `#${match[1].toUpperCase()}` : null
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.slice(1)
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  return `#${[clamp(r), clamp(g), clamp(b)]
    .map(n => n.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`
}

export function mixHex(hexA: string, hexB: string, weightA: number): string {
  const [r1, g1, b1] = hexToRgb(hexA)
  const [r2, g2, b2] = hexToRgb(hexB)
  const w = Math.max(0, Math.min(1, weightA))
  return rgbToHex(r1 * w + r2 * (1 - w), g1 * w + g2 * (1 - w), b1 * w + b2 * (1 - w))
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(channel => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA)
  const lumB = relativeLuminance(hexB)
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  return (lighter + 0.05) / (darker + 0.05)
}

export function pickReadableText(
  bgHex: string,
  darkOption = '#172030',
  lightOption = '#FFFFFF',
): { color: string; ratio: number } {
  const darkRatio = contrastRatio(bgHex, darkOption)
  const lightRatio = contrastRatio(bgHex, lightOption)
  return darkRatio >= lightRatio
    ? { color: darkOption, ratio: darkRatio }
    : { color: lightOption, ratio: lightRatio }
}

/**
 * Adjusts a foreground color toward dark or light until it meets `targetRatio`
 * against all provided background surfaces.
 */
export function ensureContrast(
  fgHex: string,
  backgrounds: string[],
  targetRatio: number,
  preferLight: boolean,
): { color: string; adjusted: boolean } {
  const minRatio = (candidate: string) =>
    Math.min(...backgrounds.map(bg => contrastRatio(candidate, bg)))

  if (minRatio(fgHex) >= targetRatio) {
    return { color: fgHex, adjusted: false }
  }

  const target = preferLight ? '#FFFFFF' : '#0F172A'
  for (let step = 1; step <= 20; step += 1) {
    const candidate = mixHex(target, fgHex, step / 20)
    if (minRatio(candidate) >= targetRatio) {
      return { color: candidate, adjusted: true }
    }
  }
  const fallback = preferLight ? '#FFFFFF' : '#0F172A'
  return { color: fallback, adjusted: true }
}

export interface CustomThemeResult {
  sanitized: CustomThemeColors
  isDark: boolean
  warnings: string[]
  tokens: Record<string, string>
}

export const CUSTOM_TOKEN_KEYS = [
  '--bg-canvas',
  '--bg-surface',
  '--bg-surface-elevated',
  '--bg-bar',
  '--bg-subtle',
  '--ink',
  '--ink-muted',
  '--ink-inverse',
  '--border-strong',
  '--border-soft',
  '--accent',
  '--accent-hover',
  '--accent-ink',
  '--accent-soft',
  '--accent-soft-ink',
  '--accent-soft-border',
  '--brand-bg',
  '--brand-ink',
  '--nav-bg',
  '--nav-active-bg',
  '--nav-active-ink',
  '--nav-active-accent',
  '--bar-featured-bg',
  '--bar-featured-ink',
  '--bar-alert-bg',
  '--bar-alert-ink',
  '--loc-cold',
  '--loc-cold-bg',
  '--loc-dry',
  '--loc-dry-bg',
  '--status-ok',
  '--status-ok-bg',
  '--status-ok-border',
  '--status-ok-ink',
  '--status-warn',
  '--status-warn-bg',
  '--status-warn-border',
  '--status-danger',
  '--status-danger-bg',
  '--status-danger-border',
  '--status-info',
  '--status-info-bg',
  '--status-info-border',
  '--disabled-bg',
  '--disabled-ink',
  '--focus-ring',
  '--backdrop',
  'color-scheme',
] as const

export function sanitizeCustomColors(input: unknown): CustomThemeColors {
  if (!input || typeof input !== 'object') return { ...DEFAULT_CUSTOM_COLORS }
  const record = input as Record<string, unknown>
  return {
    accent: normalizeHex(record.accent) ?? DEFAULT_CUSTOM_COLORS.accent,
    background: normalizeHex(record.background) ?? DEFAULT_CUSTOM_COLORS.background,
    surface: normalizeHex(record.surface) ?? DEFAULT_CUSTOM_COLORS.surface,
  }
}

export function buildCustomTheme(input: CustomThemeColors): CustomThemeResult {
  const sanitized = sanitizeCustomColors(input)
  const warnings: string[] = []
  let { background, surface, accent } = sanitized

  const surfaceLum = relativeLuminance(surface)
  const bgLum = relativeLuminance(background)
  const isDark = surfaceLum < 0.24

  // Ensure background and surface share a readable polarity so text works across both.
  if ((isDark && bgLum > 0.45) || (!isDark && bgLum < 0.2)) {
    background = isDark ? mixHex(surface, '#0B0F17', 0.65) : mixHex(surface, '#EEF2F7', 0.55)
    warnings.push('Adjusted background shade to keep text readable on both page and cards.')
  }

  // Derive accessible primary and muted text colors against both background and surface.
  const baseInk = isDark ? '#EDF2F9' : '#1E293B'
  const inkCheck = ensureContrast(baseInk, [background, surface], 4.5, isDark)
  const ink = inkCheck.color

  const rawMuted = isDark ? mixHex('#EDF2F9', surface, 0.74) : mixHex('#334155', surface, 0.78)
  const mutedCheck = ensureContrast(rawMuted, [background, surface], 4.5, isDark)
  const inkMuted = mutedCheck.color

  // Validate accent color: must support >= 4.5:1 button label AND >= 3:1 against surface.
  let accentInkPick = pickReadableText(accent, '#0F172A', '#FFFFFF')
  if (accentInkPick.ratio < 4.5) {
    const adjusted = ensureContrast(accent, [accentInkPick.color], 4.5, accentInkPick.color === '#0F172A')
    accent = adjusted.color
    accentInkPick = pickReadableText(accent, '#0F172A', '#FFFFFF')
    warnings.push('Adjusted accent color slightly to meet WCAG AA contrast on buttons.')
  }
  if (contrastRatio(accent, surface) < 3.0) {
    const adjusted = ensureContrast(accent, [surface], 3.1, isDark)
    accent = adjusted.color
    accentInkPick = pickReadableText(accent, '#0F172A', '#FFFFFF')
    if (accentInkPick.ratio < 4.5) {
      accent = isDark ? '#90B9F4' : '#315C95'
      accentInkPick = pickReadableText(accent, '#0F172A', '#FFFFFF')
    }
    warnings.push('Adjusted accent contrast against the card surface for visibility.')
  }

  const accentHover = isDark ? mixHex(accent, '#FFFFFF', 0.86) : mixHex(accent, '#000000', 0.84)
  const accentSoft = isDark ? mixHex(accent, surface, 0.24) : mixHex(accent, surface, 0.16)
  const accentSoftInk = ensureContrast(
    isDark ? mixHex(accent, '#FFFFFF', 0.5) : mixHex(accent, '#0F172A', 0.6),
    [accentSoft],
    4.5,
    isDark,
  ).color
  const accentSoftBorder = isDark ? mixHex(accent, surface, 0.45) : mixHex(accent, surface, 0.35)

  const focusCheck = ensureContrast(accent, [background, surface], 3.1, isDark)
  const focusRing = focusCheck.color

  const bgSubtle = isDark ? mixHex(surface, '#FFFFFF', 0.93) : mixHex(background, surface, 0.55)
  const bgBar = isDark ? mixHex(surface, '#FFFFFF', 0.9) : mixHex(background, surface, 0.72)
  const borderSoft = isDark ? mixHex('#FFFFFF', surface, 0.14) : mixHex('#0F172A', surface, 0.12)
  const borderStrong = isDark ? mixHex('#FFFFFF', surface, 0.28) : mixHex('#0F172A', surface, 0.24)

  const tokens: Record<string, string> = {
    'color-scheme': isDark ? 'dark' : 'light',
    '--bg-canvas': background,
    '--bg-surface': surface,
    '--bg-surface-elevated': isDark ? mixHex(surface, '#FFFFFF', 0.94) : surface,
    '--bg-bar': bgBar,
    '--bg-subtle': bgSubtle,
    '--ink': ink,
    '--ink-muted': inkMuted,
    '--ink-inverse': isDark ? '#0F172A' : '#FFFFFF',
    '--border-strong': borderStrong,
    '--border-soft': borderSoft,
    '--accent': accent,
    '--accent-hover': accentHover,
    '--accent-ink': accentInkPick.color,
    '--accent-soft': accentSoft,
    '--accent-soft-ink': accentSoftInk,
    '--accent-soft-border': accentSoftBorder,
    '--brand-bg': accent,
    '--brand-ink': accentInkPick.color,
    '--nav-bg': surface,
    '--nav-active-bg': accentSoft,
    '--nav-active-ink': accentSoftInk,
    '--nav-active-accent': accent,
    '--bar-featured-bg': accent,
    '--bar-featured-ink': accentInkPick.color,
    '--bar-alert-bg': isDark ? '#F59E0B' : '#B45309',
    '--bar-alert-ink': isDark ? '#0F172A' : '#FFFFFF',
    '--loc-cold': isDark ? '#7DD3FC' : '#0369A1',
    '--loc-cold-bg': isDark ? '#162C3D' : '#E0F2FE',
    '--loc-dry': isDark ? '#CBD5E1' : '#475569',
    '--loc-dry-bg': isDark ? '#273140' : '#EEF2F6',
    '--status-ok': isDark ? '#86EFAC' : '#166534',
    '--status-ok-bg': isDark ? '#142E22' : '#DCFCE7',
    '--status-ok-border': isDark ? '#2E6B4B' : '#86EFAC',
    '--status-ok-ink': isDark ? '#0F172A' : '#FFFFFF',
    '--status-warn': isDark ? '#FDBA74' : '#9A3412',
    '--status-warn-bg': isDark ? '#352216' : '#FFEDD5',
    '--status-warn-border': isDark ? '#9A5B2C' : '#FDBA74',
    '--status-danger': isDark ? '#FCA5A5' : '#B91C1C',
    '--status-danger-bg': isDark ? '#381B20' : '#FEE2E2',
    '--status-danger-border': isDark ? '#9B3D47' : '#FCA5A5',
    '--status-info': isDark ? '#93C5FD' : '#1E40AF',
    '--status-info-bg': isDark ? '#192942' : '#DBEAFE',
    '--status-info-border': isDark ? '#3B6399' : '#93C5FD',
    '--disabled-bg': isDark ? '#2B3340' : '#E9EEF5',
    '--disabled-ink': isDark ? '#94A3B8' : '#64748B',
    '--focus-ring': focusRing,
    '--backdrop': isDark ? 'rgba(5, 8, 14, 0.72)' : 'rgba(15, 23, 42, 0.52)',
  }

  return { sanitized, isDark, warnings, tokens }
}
