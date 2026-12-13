import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ReactNode, Ref } from 'react'
import Icon from '../../Icon'
import type { IconName } from '../../Icon'
import { useOptionalPreferences } from '../../theme/usePreferences'

export type CollapsibleVariant = 'panel' | 'subtle' | 'inline'
export type CollapsibleTone = 'default' | 'featured' | 'alert'

export interface CollapsibleSectionProps {
  /** Stable unique identifier used for ARIA association and per-device persistence. */
  id: string
  /** Visible section title inside the clickable header. */
  title: ReactNode
  /** Optional explicit ID for the title text span (also referenced by the content region). */
  headingId?: string
  /** Semantic heading level for the section header. Defaults to 2. */
  headingLevel?: 2 | 3 | 4
  /** Optional explicit aria-label for the content region (overrides aria-labelledby). */
  regionLabel?: string
  /** Optional icon displayed before the section title. */
  icon?: IconName
  /** Optional subtitle displayed below the title in both expanded and collapsed states. */
  subtitle?: ReactNode
  /** Optional concise summary displayed below the title when collapsed. */
  collapsedSummary?: ReactNode
  /** Optional item count displayed alongside the title. */
  count?: number | string
  /** Optional status indicator (text or Badge) displayed on the trailing edge of the header. */
  status?: ReactNode
  /** Initial expansion state when no persisted preference exists. Defaults to true. */
  defaultExpanded?: boolean
  /** Controlled expanded state. */
  expanded?: boolean
  /** Temporarily forces the section open (e.g. active search match) without overwriting saved preference. */
  forceExpanded?: boolean
  /** Callback invoked when the user toggles expansion or validation auto-expands the section. */
  onExpandedChange?: (expanded: boolean) => void
  /** Persist uncontrolled expansion state locally on this device. Defaults to true. */
  persist?: boolean
  /** Visual container style matching Pantrybox surfaces. Defaults to 'panel'. */
  variant?: CollapsibleVariant
  /** Header bar tone for panel variant. Defaults to 'default'. */
  tone?: CollapsibleTone
  /** Optional additional class names on the outer section wrapper. */
  className?: string
  /** Optional additional class names on the content region container. */
  bodyClassName?: string
  /** Optional ref attached to the outer container (e.g. for scrollIntoView). */
  sectionRef?: Ref<HTMLDivElement>
  /** Optional ref attached to the toggle button. */
  triggerRef?: Ref<HTMLButtonElement>
  /** Marks the section as busy for assistive technologies. */
  ariaBusy?: boolean
  /** Optional extra data-* attributes attached to the outer wrapper. */
  dataAttributes?: Record<string, string | undefined>
  children: ReactNode
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return
  if (typeof ref === 'function') ref(value)
  else (ref as { current: T | null }).current = value
}

export function CollapsibleSection({
  id,
  title,
  headingId,
  headingLevel = 2,
  regionLabel,
  icon,
  subtitle,
  collapsedSummary,
  count,
  status,
  defaultExpanded = true,
  expanded,
  forceExpanded = false,
  onExpandedChange,
  persist = true,
  variant = 'panel',
  tone = 'default',
  className = '',
  bodyClassName = '',
  sectionRef,
  triggerRef,
  ariaBusy,
  dataAttributes,
  children,
}: CollapsibleSectionProps) {
  const reactId = useId()
  const prefs = useOptionalPreferences()
  const [localExpanded, setLocalExpanded] = useState(defaultExpanded)
  const contentRef = useRef<HTMLDivElement>(null)
  const internalTriggerRef = useRef<HTMLButtonElement>(null)

  const isControlled = expanded !== undefined
  const baseExpanded = isControlled
    ? expanded
    : persist && prefs
      ? prefs.getSectionExpanded(id, defaultExpanded)
      : localExpanded

  const isExpanded = forceExpanded ? true : baseExpanded

  const setExpanded = useCallback(
    (next: boolean) => {
      if (!isControlled) {
        if (persist && prefs) {
          prefs.setSectionExpanded(id, next)
        } else {
          setLocalExpanded(next)
        }
      }
      onExpandedChange?.(next)
    },
    [id, isControlled, onExpandedChange, persist, prefs],
  )

  // Ensure collapsing never leaves keyboard focus stranded inside hidden content.
  useEffect(() => {
    if (isExpanded) return
    const contentEl = contentRef.current
    const active = typeof document !== 'undefined' ? document.activeElement : null
    if (contentEl && active && contentEl.contains(active)) {
      internalTriggerRef.current?.focus()
    }
  }, [isExpanded])

  const handleTriggerRef = useCallback(
    (node: HTMLButtonElement | null) => {
      internalTriggerRef.current = node
      assignRef(triggerRef, node)
    },
    [triggerRef],
  )

  const titleId = headingId ?? `collapsible-title-${reactId}`
  const triggerId = `collapsible-trigger-${reactId}`
  const contentId = `collapsible-region-${reactId}`
  const HeadingTag = headingLevel === 3 ? 'h3' : headingLevel === 4 ? 'h4' : 'h2'

  const hasCount = count !== undefined && count !== null && count !== ''

  const handleToggle = () => {
    setExpanded(!isExpanded)
  }

  return (
    <div
      ref={sectionRef}
      className={[
        'ui-collapsible',
        `ui-collapsible--${variant}`,
        tone !== 'default' ? `ui-collapsible--${tone}` : '',
        isExpanded ? 'is-expanded' : 'is-collapsed',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      data-section-id={id}
      data-expanded={isExpanded ? 'true' : 'false'}
      aria-busy={ariaBusy || undefined}
      {...dataAttributes}
    >
      <HeadingTag className="ui-collapsible-heading" aria-labelledby={titleId}>
        <button
          ref={handleTriggerRef}
          type="button"
          id={triggerId}
          className="ui-collapsible-trigger"
          aria-expanded={isExpanded}
          aria-controls={contentId}
          onClick={handleToggle}
        >
          <span className="ui-collapsible-leading">
            {icon && (
              <span className="ui-collapsible-icon" aria-hidden="true">
                <Icon name={icon} />
              </span>
            )}
            <span className="ui-collapsible-titles">
              <span className="ui-collapsible-title-row">
                <span id={titleId} className="ui-collapsible-title">
                  {title}
                </span>
                {hasCount && (
                  <span className="ui-collapsible-count">
                    {typeof count === 'number' ? `(${count})` : count}
                  </span>
                )}
              </span>
              {subtitle && <span className="ui-collapsible-subtitle">{subtitle}</span>}
              {!isExpanded && collapsedSummary && (
                <span className="ui-collapsible-summary">{collapsedSummary}</span>
              )}
            </span>
          </span>
          <span className="ui-collapsible-trailing">
            {status && <span className="ui-collapsible-status">{status}</span>}
            <span className="ui-collapsible-chevron-wrap" aria-hidden="true">
              <Icon name="chevron-down" className="ui-collapsible-chevron" />
            </span>
          </span>
        </button>
      </HeadingTag>
      <div
        ref={contentRef}
        id={contentId}
        role="region"
        aria-labelledby={regionLabel ? undefined : titleId}
        aria-label={regionLabel}
        className={`ui-collapsible-content${bodyClassName ? ` ${bodyClassName}` : ''}`}
        hidden={!isExpanded}
        onInvalidCapture={() => {
          if (!isExpanded) setExpanded(true)
        }}
      >
        {children}
      </div>
    </div>
  )
}
