import Icon from '../../Icon'

export function Toast({
  message,
  undoLabel = 'Undo',
  onUndo,
  onDismiss,
  busy = false,
}: {
  message: string
  undoLabel?: string
  onUndo?: () => void
  onDismiss?: () => void
  busy?: boolean
}) {
  if (!message) return null
  return (
    <div className="ui-toast" role="status" aria-live="polite">
      <span className="ui-toast-message">{message}</span>
      <div className="ui-toast-actions">
        {onUndo && (
          <button type="button" className="btn-sm btn-soft" disabled={busy} onClick={onUndo}>
            <Icon name="undo" />
            <span>{undoLabel}</span>
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            className="btn-sm"
            aria-label="Dismiss notification"
            onClick={onDismiss}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
    </div>
  )
}
