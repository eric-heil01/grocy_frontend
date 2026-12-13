import { useId } from 'react'
import type { Ref } from 'react'
import Icon from '../../Icon'

export function SearchField({
  label,
  value,
  onChange,
  placeholder,
  disabled = false,
  maxLength = 200,
  inputRef,
  id,
  hideLabel = false,
}: {
  label: string
  value: string
  onChange: (next: string) => void
  placeholder?: string
  disabled?: boolean
  maxLength?: number
  inputRef?: Ref<HTMLInputElement>
  id?: string
  hideLabel?: boolean
}) {
  const autoId = useId()
  const inputId = id ?? autoId
  const labelId = `${inputId}-label`

  return (
    <div className="ui-search">
      <label id={labelId} className={hideLabel ? 'sr-only' : 'ui-search-label'} htmlFor={inputId}>
        {label}
      </label>
      <div className="ui-search-box">
        <Icon name="search" className="ui-search-icon" />
        <input
          ref={inputRef}
          id={inputId}
          className="ui-search-input"
          type="search"
          autoComplete="off"
          maxLength={maxLength}
          disabled={disabled}
          value={value}
          placeholder={placeholder}
          onChange={event => onChange(event.target.value)}
        />
        {value && !disabled && (
          <button
            type="button"
            className="ui-search-clear"
            aria-label="Clear"
            aria-describedby={labelId}
            onClick={() => onChange('')}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
    </div>
  )
}
