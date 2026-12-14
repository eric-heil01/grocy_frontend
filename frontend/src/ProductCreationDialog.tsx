import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { ProductDetails } from './api'
import Icon from './Icon'
import Products from './Products'

export function ProductCreationDialog({
  initialName = '',
  contextKey,
  onCancel,
  onChoose,
  onBusy,
  onLocationsChanged,
}: {
  initialName?: string
  contextKey?: string
  onCancel: () => void
  onChoose: (product: ProductDetails, created: boolean) => void
  onBusy?: (busy: boolean) => void
  onLocationsChanged?: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const saving = useRef(false)

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const element = dialog.current!
    if (!element.open) element.showModal()
    return () => {
      element.close()
      previous?.focus()
    }
  }, [])

  return createPortal(
    <dialog
      onSubmit={event => event.stopPropagation()}
      ref={dialog}
      className="creation-dialog"
      aria-labelledby="creation-title"
      aria-describedby="creation-description"
      onCancel={event => {
        event.preventDefault()
        if (!saving.current) onCancel()
      }}
      onKeyDown={event => {
        if (event.key !== 'Tab') return
        const controls = [
          ...event.currentTarget.querySelectorAll<HTMLElement>('button, input, select, textarea, summary, [tabindex="0"]'),
        ].filter(element => !element.matches(':disabled') && element.getClientRects().length > 0)
        const first = controls[0]
        const last = controls.at(-1)
        if (!first) {
          event.preventDefault()
          return
        }
        if (event.shiftKey && (document.activeElement === first || !controls.includes(document.activeElement as HTMLElement))) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && (document.activeElement === last || !controls.includes(document.activeElement as HTMLElement))) {
          event.preventDefault()
          first.focus()
        }
      }}
    >
      <div className="dialog-bar">
        <h2 id="creation-title">Add food</h2>
        <button
          type="button"
          className="dialog-close"
          aria-label="Close"
          onClick={() => {
            if (!saving.current) onCancel()
          }}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="dialog-body">
        <p className="dialog-description" id="creation-description">
          Save something your household uses. Shopping lists and inventory remain unchanged.
        </p>
        <Products
          embedded
          initialName={initialName}
          contextKey={contextKey}
          onCancel={onCancel}
          onChoose={product => onChoose(product, false)}
          onSaved={product => onChoose(product, true)}
          onLocationsChanged={onLocationsChanged}
          onBusy={busy => {
            saving.current = busy
            onBusy?.(busy)
          }}
        />
      </div>
    </dialog>,
    document.body
  )
}
