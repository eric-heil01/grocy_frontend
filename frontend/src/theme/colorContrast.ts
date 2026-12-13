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
const LIGHT_INK_TARGET = '#EDF2F9'
const DARK_INK_TARGET = '#1E293B'
const DARK_POLE = '#0F172A'
const BLACK_POLE = '#000000'
const WHITE_POLE = '#FFFFFF'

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

export function minContrastRatio(color: string, against: string[]): number {
  if (against.length === 0) return 21
  return Math.min(...against.map(bg => contrastRatio(color, bg)))
}

export function pickReadableText(
  bgHex: string,
  darkOption = DARK_POLE,
  lightOption = WHITE_POLE,
): { color: string; ratio: number } {
  const darkRatio = contrastRatio(bgHex, darkOption)
  const lightRatio = contrastRatio(bgHex, lightOption)
  return darkRatio >= lightRatio
    ? { color: darkOption, ratio: darkRatio }
    : { color: lightOption, ratio: lightRatio }
}

export interface EnsureContrastResult {
  color: string
  ratio: number
  adjusted: boolean
  met: boolean
}

/**
 * Adjusts a foreground color toward dark or light until it meets `targetRatio`
 * against all provided background surfaces. Evaluates both light and dark poles
 * and reports honestly whether the target ratio was satisfied.
 */
export function ensureContrast(
  fgHex: string,
  backgrounds: string[],
  targetRatio: number,
  preferLight: boolean,
): EnsureContrastResult {
  const initialRatio = minContrastRatio(fgHex, backgrounds)
  if (initialRatio >= targetRatio) {
    return { color: fgHex, ratio: initialRatio, adjusted: false, met: true }
  }

  const poles = preferLight
    ? [WHITE_POLE, DARK_POLE, BLACK_POLE]
    : [DARK_POLE, BLACK_POLE, WHITE_POLE]

  let bestColor = fgHex
  let bestRatio = initialRatio

  for (const pole of poles) {
    for (let step = 1; step <= 40; step += 1) {
      const candidate = mixHex(pole, fgHex, step / 40)
      const ratio = minContrastRatio(candidate, backgrounds)
      if (ratio > bestRatio) {
        bestRatio = ratio
        bestColor = candidate
      }
      if (ratio >= targetRatio) {
        return { color: candidate, ratio, adjusted: true, met: true }
      }
    }
  }

  return { color: bestColor, ratio: bestRatio, adjusted: bestColor !== fgHex, met: false }
}

function adjustSurfaceForPolarity(
  surfaceHex: string,
  isDark: boolean,
  targetMinTextContrast: number,
): { color: string; adjusted: boolean } {
  const referenceInk = isDark ? LIGHT_INK_TARGET : DARK_INK_TARGET
  if (contrastRatio(referenceInk, surfaceHex) >= targetMinTextContrast) {
    return { color: surfaceHex, adjusted: false }
  }
  const pole = isDark ? '#141922' : WHITE_POLE
  for (let step = 1; step <= 40; step += 1) {
    const candidate = mixHex(pole, surfaceHex, step / 40)
    if (contrastRatio(referenceInk, candidate) >= targetMinTextContrast) {
      return { color: candidate, adjusted: true }
    }
  }
  return { color: pole, adjusted: true }
}

function resolveAccessibleAccent(
  rawAccent: string,
  surfaces: string[],
  isDark: boolean,
): { accent: string; accentInk: string; adjusted: boolean } {
  const isValid = (candidate: string): { ok: boolean; ink: string } => {
    const inkPick = pickReadableText(candidate, DARK_POLE, WHITE_POLE)
    const ok = inkPick.ratio >= 4.5 && minContrastRatio(candidate, surfaces) >= 3.0
    return { ok, ink: inkPick.color }
  }

  const initial = isValid(rawAccent)
  if (initial.ok) {
    return { accent: rawAccent, accentInk: initial.ink, adjusted: false }
  }

  const poles = isDark ? [WHITE_POLE, DARK_POLE, BLACK_POLE] : [DARK_POLE, BLACK_POLE, WHITE_POLE]
  for (const pole of poles) {
    for (let step = 1; step <= 40; step += 1) {
      const candidate = mixHex(pole, rawAccent, step / 40)
      const check = isValid(candidate)
      if (check.ok) {
        return { accent: candidate, accentInk: check.ink, adjusted: true }
      }
    }
  }

  const fallback = isDark ? '#90B9F4' : '#315C95'
  const fallbackCheck = isValid(fallback)
  if (fallbackCheck.ok) {
    return { accent: fallback, accentInk: fallbackCheck.ink, adjusted: true }
  }
  const safeExtreme = isDark ? '#B8D4FA' : '#1E3A8A'
  return {
    accent: safeExtreme,
    accentInk: pickReadableText(safeExtreme, DARK_POLE, WHITE_POLE).color,
    adjusted: true,
  }
}

function resolveAccessibleAccentHover(
  accent: string,
  accentInk: string,
  surfaces: string[],
): string {
  // Move accent away from its button label so hover deepens readability.
  const towardPole = accentInk === WHITE_POLE ? BLACK_POLE : WHITE_POLE
  const primaryCandidate = mixHex(accent, towardPole, 0.84)
  if (
    contrastRatio(accentInk, primaryCandidate) >= 4.5 &&
    minContrastRatio(primaryCandidate, surfaces) >= 3.0
  ) {
    return primaryCandidate
  }

  const fallbackPoles = [towardPole, towardPole === BLACK_POLE ? WHITE_POLE : BLACK_POLE]
  for (const pole of fallbackPoles) {
    for (const weight of [0.88, 0.82, 0.75, 0.92]) {
      const candidate = mixHex(accent, pole, weight)
      if (
        candidate !== accent &&
        contrastRatio(accentInk, candidate) >= 4.5 &&
        minContrastRatio(candidate, surfaces) >= 3.0
      ) {
        return candidate
      }
    }
  }
  return accent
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

  // Classify theme polarity from the user's card surface.
  // Mid-tone surfaces (such as #808080) cannot satisfy 4.5:1 with light text and
  // have insufficient headroom for muted text and interactive borders; adjust them gently.
  const surfaceLum = relativeLuminance(surface)
  const isDark = surfaceLum < 0.22

  const surfaceCheck = adjustSurfaceForPolarity(surface, isDark, 6.0)
  if (surfaceCheck.adjusted) {
    surface = surfaceCheck.color
    warnings.push('Adjusted card surface shade so text, buttons, and borders stay easy to read.')
  }

  const bgLum = relativeLuminance(background)
  const polarityConflict = (isDark && bgLum > 0.3) || (!isDark && bgLum < 0.25)
  const referenceInk = isDark ? LIGHT_INK_TARGET : DARK_INK_TARGET
  if (polarityConflict || contrastRatio(referenceInk, background) < 5.5) {
    const bgAdjusted = adjustSurfaceForPolarity(
      polarityConflict
        ? isDark
          ? mixHex(surface, '#0E131B', 0.65)
          : mixHex(surface, '#F5F7FA', 0.55)
        : background,
      isDark,
      5.5,
    )
    background = bgAdjusted.color
    warnings.push('Adjusted background shade so text stays readable on both the page and cards.')
  }

  const bgSubtle = isDark ? mixHex(surface, WHITE_POLE, 0.94) : mixHex(background, surface, 0.55)
  const bgBar = isDark ? mixHex(surface, WHITE_POLE, 0.91) : mixHex(background, surface, 0.72)
  const neutralSurfaces = [background, surface, bgSubtle, bgBar]

  // Derive accessible primary and muted text colors against all neutral surfaces.
  const baseInk = isDark ? LIGHT_INK_TARGET : DARK_INK_TARGET
  const inkCheck = ensureContrast(baseInk, neutralSurfaces, 4.5, isDark)
  const ink = inkCheck.color

  const rawMuted = isDark ? mixHex(LIGHT_INK_TARGET, surface, 0.76) : mixHex('#334155', surface, 0.8)
  const mutedCheck = ensureContrast(rawMuted, neutralSurfaces, 4.5, isDark)
  const inkMuted = mutedCheck.color

  // Validate accent color: >= 4.5:1 button label on normal & hover, and >= 3:1 against page/card surfaces.
  const accentResult = resolveAccessibleAccent(accent, [surface, background], isDark)
  accent = accentResult.accent
  const accentInk = accentResult.accentInk
  if (accentResult.adjusted) {
    warnings.push('Adjusted accent color to meet WCAG AA contrast on buttons and controls.')
  }

  const accentHover = resolveAccessibleAccentHover(accent, accentInk, [surface, background])

  // Derive soft accent background & readable ink (>= 4.5:1).
  let accentSoft = isDark ? mixHex(accent, surface, 0.24) : mixHex(accent, surface, 0.16)
  let accentSoftInkCheck = ensureContrast(
    isDark ? mixHex(accent, WHITE_POLE, 0.5) : mixHex(accent, DARK_POLE, 0.6),
    [accentSoft],
    4.5,
    isDark,
  )
  if (!accentSoftInkCheck.met) {
    accentSoft = isDark ? mixHex(accent, '#141922', 0.2) : mixHex(accent, WHITE_POLE, 0.15)
    accentSoftInkCheck = ensureContrast(baseInk, [accentSoft], 4.5, isDark)
  }
  const accentSoftInk = accentSoftInkCheck.color
  const accentSoftBorder = ensureContrast(
    isDark ? mixHex(accent, surface, 0.55) : mixHex(accent, surface, 0.45),
    [surface],
    2.2,
    isDark,
  ).color

  // Interactive borders and focus indicators must meet WCAG 1.4.11 Non-text Contrast (>= 3:1).
  const borderSoft = isDark ? mixHex(WHITE_POLE, surface, 0.16) : mixHex(DARK_POLE, surface, 0.14)
  const rawBorderStrong = isDark ? mixHex(WHITE_POLE, surface, 0.4) : mixHex(DARK_POLE, surface, 0.42)
  const borderStrong = ensureContrast(rawBorderStrong, [surface, background], 3.05, isDark).color

  const focusRing = ensureContrast(accent, [background, surface, accentSoft], 3.1, isDark).color

  const tokens: Record<string, string> = {
    'color-scheme': isDark ? 'dark' : 'light',
    '--bg-canvas': background,
    '--bg-surface': surface,
    '--bg-surface-elevated': isDark ? mixHex(surface, WHITE_POLE, 0.94) : surface,
    '--bg-bar': bgBar,
    '--bg-subtle': bgSubtle,
    '--ink': ink,
    '--ink-muted': inkMuted,
    '--ink-inverse': isDark ? DARK_POLE : WHITE_POLE,
    '--border-strong': borderStrong,
    '--border-soft': borderSoft,
    '--accent': accent,
    '--accent-hover': accentHover,
    '--accent-ink': accentInk,
    '--accent-soft': accentSoft,
    '--accent-soft-ink': accentSoftInk,
    '--accent-soft-border': accentSoftBorder,
    '--brand-bg': accent,
    '--brand-ink': accentInk,
    '--nav-bg': surface,
    '--nav-active-bg': accentSoft,
    '--nav-active-ink': accentSoftInk,
    '--nav-active-accent': accent,
    '--bar-featured-bg': accent,
    '--bar-featured-ink': accentInk,
    '--bar-alert-bg': isDark ? '#F59E0B' : '#B45309',
    '--bar-alert-ink': isDark ? DARK_POLE : WHITE_POLE,
    '--loc-cold': isDark ? '#7DD3FC' : '#0369A1',
    '--loc-cold-bg': isDark ? '#162C3D' : '#E0F2FE',
    '--loc-dry': isDark ? '#CBD5E1' : '#475569',
    '--loc-dry-bg': isDark ? '#273140' : '#EEF2F6',
    '--status-ok': isDark ? '#86EFAC' : '#166534',
    '--status-ok-bg': isDark ? '#142E22' : '#DCFCE7',
    '--status-ok-border': isDark ? '#2E6B4B' : '#86EFAC',
    '--status-ok-ink': isDark ? DARK_POLE : WHITE_POLE,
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
