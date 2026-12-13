import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Icon from '../../Icon'

export function BottomSheet({
  open,
  title,
  description,
  onClose,
  dismissible = true,
  children,
}: {
  open: boolean
  title: string
  description?: string
  onClose: () => void
  dismissible?: boolean
  children: ReactNode
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const descId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dialog) return
    const previous = document.activeElement as HTMLElement | null
    if (!dialog.open) dialog.showModal()
    return () => {
      if (dialog.open) dialog.close()
      previous?.focus()
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <dialog
      ref={dialogRef}
      className="ui-sheet"
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={event => {
        event.preventDefault()
        if (dismissible) onClose()
      }}
      onClick={event => {
        if (dismissible && event.target === dialogRef.current) onClose()
      }}
      onSubmit={event => event.stopPropagation()}
    >
      <div className="ui-sheet-inner">
        <div className="ui-sheet-handle" aria-hidden="true" />
        <div className="ui-sheet-header">
          <h2 id={titleId} className="ui-sheet-title">
            {title}
          </h2>
          <button
            type="button"
            className="ui-sheet-close"
            aria-label="Close"
            disabled={!dismissible}
            onClick={() => {
              if (dismissible) onClose()
            }}
          >
            <Icon name="close" />
          </button>
        </div>
        <div className="ui-sheet-body">
          {description && (
            <p id={descId} className="muted" style={{ marginBottom: '14px' }}>
              {description}
            </p>
          )}
          {children}
        </div>
      </div>
    </dialog>,
    document.body,
  )
}
