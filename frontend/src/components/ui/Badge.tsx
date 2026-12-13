import type { ReactNode } from 'react'
import Icon from '../../Icon'
import type { IconName } from '../../Icon'

export type BadgeTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger' | 'cold' | 'dry'

export function Badge({
  tone = 'neutral',
  icon,
  children,
  className = '',
}: {
  tone?: BadgeTone
  icon?: IconName
  children: ReactNode
  className?: string
}) {
  const toneClass = tone === 'neutral' ? '' : ` ui-badge-${tone}`
  return (
    <span className={`ui-badge${toneClass}${className ? ` ${className}` : ''}`}>
      {icon && <Icon name={icon} />}
      <span>{children}</span>
    </span>
  )
}
