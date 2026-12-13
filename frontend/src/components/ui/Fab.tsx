import Icon from '../../Icon'
import type { IconName } from '../../Icon'

export function Fab({
  label,
  icon = 'plus',
  href,
  onClick,
  disabled = false,
}: {
  label: string
  icon?: IconName
  href?: string
  onClick?: () => void
  disabled?: boolean
}) {
  if (href) {
    return (
      <a className="ui-fab" href={href} aria-label={label}>
        <Icon name={icon} />
        <span>{label}</span>
      </a>
    )
  }
  return (
    <button type="button" className="ui-fab" disabled={disabled} onClick={onClick}>
      <Icon name={icon} />
      <span>{label}</span>
    </button>
  )
}
