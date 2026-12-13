import { useId } from 'react'
import type { Ref } from 'react'
import Icon from '../../Icon'

function formatStepValue(n: number): string {
  const rounded = Math.round(n * 1_000_000) / 1_000_000
  return String(rounded)
}

export function QuantityStepper({
  label,
  unitHint,
  value,
  onChange,
  min = 0.000000001,
  max = 1_000_000_000,
  step = 1,
  disabled = false,
  required = true,
  inputRef,
  id,
}: {
  label: string
  unitHint?: string
  value: string
  onChange: (next: string) => void
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  required?: boolean
  inputRef?: Ref<HTMLInputElement>
  id?: string
}) {
  const autoId = useId()
  const inputId = id ?? autoId
  const labelId = `${inputId}-label`
  const numeric = Number(value)
  const validNum = Number.isFinite(numeric)

  function adjust(delta: number) {
    const base = validNum ? numeric : 0
    const next = Math.min(max, Math.max(step, base + delta))
    if (next >= min && next <= max) {
      onChange(formatStepValue(next))
    }
  }

  return (
    <div className="ui-stepper">
      <label id={labelId} className="ui-stepper-label" htmlFor={inputId}>
        {label}
        {unitHint ? <small className="muted"> {unitHint}</small> : null}
      </label>
      <div className="ui-stepper-row">
        <button
          type="button"
          className="ui-stepper-btn"
          aria-label="Decrease"
          aria-describedby={labelId}
          disabled={disabled || (validNum && numeric <= step)}
          onClick={() => adjust(-step)}
        >
          <Icon name="minus" />
        </button>
        <input
          ref={inputRef}
          id={inputId}
          className="ui-stepper-input"
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step="any"
          required={required}
          disabled={disabled}
          value={value}
          onChange={event => onChange(event.target.value)}
        />
        <button
          type="button"
          className="ui-stepper-btn"
          aria-label="Increase"
          aria-describedby={labelId}
          disabled={disabled || (validNum && numeric + step > max)}
          onClick={() => adjust(step)}
        >
          <Icon name="plus" />
        </button>
      </div>
    </div>
  )
}
