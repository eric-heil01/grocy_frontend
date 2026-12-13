import type { ReactNode } from 'react'
import Icon from '../../Icon'
import type { IconName } from '../../Icon'

export function LoadingState({ message = 'Loading...' }: { message?: string }) {
  return (
    <div className="ui-state" role="status" aria-live="polite">
      <div className="ui-spinner" aria-hidden="true" />
      <p>{message}</p>
    </div>
  )
}

export function EmptyState({
  icon = 'info',
  title,
  description,
  action,
}: {
  icon?: IconName
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="ui-state">
      <span className="ui-state-icon" aria-hidden="true">
        <Icon name={icon} />
      </span>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {action && <div className="ui-state-actions">{action}</div>}
    </div>
  )
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  action,
}: {
  title?: string
  message: string
  action?: ReactNode
}) {
  return (
    <div className="ui-state ui-state-error" role="alert">
      <span className="ui-state-icon" aria-hidden="true">
        <Icon name="alert" />
      </span>
      <h2>{title}</h2>
      <p>{message}</p>
      {action && <div className="ui-state-actions">{action}</div>}
    </div>
  )
}
