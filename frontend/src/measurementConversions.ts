import type { ProductDetails } from './api'

export interface MeasurementOption {
  unit_id: number
  name: string
  fingerprint: string
  factor_numerator: string
  factor_denominator: string
  decimal_places: number
}

export interface ProductMeasurements {
  product_id: number
  stock_unit_id: number
  purchase_unit_id: number | null
  options: MeasurementOption[]
}

export interface MeasurementPreview {
  stock_amount: string
  stock_unit_id: number
  unit_id: number
  fingerprint: string
}

export interface StandardFactor {
  factor: string | null
}

export interface PurchaseMeasurement {
  expected_version: string
  stock_unit_id: number
  purchase_unit_id: number
  factor: string
}

export interface PurchaseReview {
  state: 'needs_conversion' | 'conversion_exists' | 'complete'
  product: ProductDetails
}

export class ConversionError extends Error {
  code: string
  uncertain: boolean

  constructor(message: string, code = 'uncertain', uncertain = false) {
    super(message)
    this.code = code
    this.uncertain = uncertain
  }
}

const HEX_64 = /^[0-9a-f]{64}$/
const UNSIGNED_INT = /^[1-9][0-9]*$/
const UNSIGNED_DECIMAL = /^[0-9]+(\.[0-9]+)?$/

function isMeasurementOption(value: unknown): value is MeasurementOption {
  if (!value || typeof value !== 'object') return false
  const option = value as Record<string, unknown>
  return (
    Number.isSafeInteger(option.unit_id) &&
    Number(option.unit_id) > 0 &&
    typeof option.name === 'string' &&
    option.name.length > 0 &&
    typeof option.fingerprint === 'string' &&
    HEX_64.test(option.fingerprint) &&
    typeof option.factor_numerator === 'string' &&
    UNSIGNED_INT.test(option.factor_numerator) &&
    typeof option.factor_denominator === 'string' &&
    UNSIGNED_INT.test(option.factor_denominator) &&
    Number.isSafeInteger(option.decimal_places) &&
    Number(option.decimal_places) >= 0 &&
    Number(option.decimal_places) <= 15
  )
}

function isProductDetails(value: unknown, productId: number): value is ProductDetails {
  if (!value || typeof value !== 'object') return false
  const product = value as Record<string, unknown>
  return (
    Number.isSafeInteger(product.id) &&
    product.id === productId &&
    typeof product.name === 'string' &&
    typeof product.version === 'string' &&
    HEX_64.test(product.version) &&
    typeof product.active === 'boolean'
  )
}

export async function getProductMeasurements(
  productId: number,
  signal?: AbortSignal,
  recipe = false,
): Promise<ProductMeasurements> {
  const response = await fetch(`/api/measurements/products/${productId}${recipe ? '?recipe=true' : ''}`, {
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!response.ok) {
    throw new ConversionError('Product measurements could not be loaded.', 'unavailable')
  }
  const data = (await response.json()) as Record<string, unknown>
  if (
    !data ||
    typeof data !== 'object' ||
    data.product_id !== productId ||
    !Number.isSafeInteger(data.stock_unit_id) ||
    Number(data.stock_unit_id) <= 0 ||
    (data.purchase_unit_id !== null &&
      (!Number.isSafeInteger(data.purchase_unit_id) || Number(data.purchase_unit_id) <= 0)) ||
    !Array.isArray(data.options) ||
    !data.options.every(isMeasurementOption)
  ) {
    throw new ConversionError('Product measurements could not be verified.', 'unavailable')
  }
  return {
    product_id: data.product_id as number,
    stock_unit_id: data.stock_unit_id as number,
    purchase_unit_id: data.purchase_unit_id as number | null,
    options: data.options,
  }
}

export async function previewMeasurement(
  productId: number,
  unitId: number,
  amount: string,
  fingerprint: string,
  signal?: AbortSignal,
  recipe = false,
): Promise<MeasurementPreview> {
  const response = await fetch(`/api/measurements/products/${productId}/preview${recipe ? '?recipe=true' : ''}`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ unit_id: unitId, amount, fingerprint }),
    signal,
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { detail?: { code?: string; message?: string } } | null
    const code = body?.detail?.code
    if (response.status === 409 && code === 'stale') {
      throw new ConversionError(
        'The measurement relationship changed or is unavailable. Review the quantity again.',
        'stale',
      )
    }
    if (response.status === 422) {
      if (body?.detail?.message === 'This quantity cannot be recorded exactly at the supported precision.') {
        throw new ConversionError(
          'This quantity cannot be recorded exactly at the supported precision.',
          'validation',
        )
      }
      throw new ConversionError('Enter a positive quantity that converts cleanly to the inventory unit.', 'validation')
    }
    if (response.status === 404) {
      throw new ConversionError('This product is no longer available. Refresh and try again.', 'stale')
    }
    throw new ConversionError(
      'Could not calculate the inventory quantity. Review the measurement or try again.',
      'unavailable',
    )
  }
  const data = (await response.json()) as Record<string, unknown>
  if (
    !data ||
    typeof data !== 'object' ||
    typeof data.stock_amount !== 'string' ||
    !UNSIGNED_DECIMAL.test(data.stock_amount) ||
    !Number.isSafeInteger(data.stock_unit_id) ||
    Number(data.stock_unit_id) <= 0 ||
    data.unit_id !== unitId ||
    data.fingerprint !== fingerprint
  ) {
    throw new ConversionError('Calculated inventory quantity could not be verified.', 'unavailable')
  }
  return {
    stock_amount: data.stock_amount,
    stock_unit_id: data.stock_unit_id as number,
    unit_id: data.unit_id,
    fingerprint: data.fingerprint,
  }
}

export async function getStandardFactor(
  fromUnitId: number,
  toUnitId: number,
  signal?: AbortSignal,
): Promise<StandardFactor> {
  const params = new URLSearchParams({
    from_unit_id: String(fromUnitId),
    to_unit_id: String(toUnitId),
  })
  const response = await fetch(`/api/measurements/standard?${params.toString()}`, {
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { detail?: { code?: string } } | null
    if (response.status === 409 && body?.detail?.code === 'unsupported') {
      throw new ConversionError('Standard conversions require Grocy 4.5.0.', 'unsupported')
    }
    throw new ConversionError('Standard conversion could not be checked.', 'unavailable')
  }
  const data = (await response.json()) as Record<string, unknown>
  if (
    !data ||
    typeof data !== 'object' ||
    (data.factor !== null && (typeof data.factor !== 'string' || !UNSIGNED_DECIMAL.test(data.factor)))
  ) {
    throw new ConversionError('Standard conversion could not be verified.', 'unavailable')
  }
  return { factor: data.factor as string | null }
}

function parsePurchaseReview(data: unknown, productId: number, write: boolean): PurchaseReview {
  const uncertainMessage =
    'The purchase measurement change could not be confirmed. Refresh or check the saved status before trying again.'
  if (!data || typeof data !== 'object') {
    throw new ConversionError(
      write ? uncertainMessage : 'Could not verify the purchase measurement right now. Refresh products and try again.',
      write ? 'uncertain' : 'unavailable',
      write,
    )
  }
  const review = data as Record<string, unknown>
  const state = review.state
  const validState = state === 'complete' || (!write && (state === 'needs_conversion' || state === 'conversion_exists'))
  if (!validState || !isProductDetails(review.product, productId)) {
    throw new ConversionError(
      write ? uncertainMessage : 'Could not verify the purchase measurement right now. Refresh products and try again.',
      write ? 'uncertain' : 'unavailable',
      write,
    )
  }
  return { state, product: review.product }
}

async function handlePurchaseFailure(response: Response, write: boolean): Promise<never> {
  const uncertainMessage =
    'The purchase measurement change could not be confirmed. Refresh or check the saved status before trying again.'
  if (response.status === 409) {
    const body = (await response.json().catch(() => null)) as { detail?: { code?: string } } | null
    const code = body?.detail?.code
    if (code === 'stale') {
      throw new ConversionError(
        'This product or its conversion changed. Refresh products and review the entered quantity again.',
        'stale',
        false,
      )
    }
    if (code === 'unsupported') {
      throw new ConversionError(
        'This purchase relationship cannot be verified on this Grocy installation.',
        'unsupported',
        false,
      )
    }
    if (code === 'unsupported_purchase') {
      throw new ConversionError(
        'This product has linked records or special settings. Change its purchase measurement in Grocy.',
        'unsupported_purchase',
        false,
      )
    }
    if (code === 'automatic_shopping') {
      throw new ConversionError(
        'Saving is paused because automatic shopping additions are enabled in Grocy. Ask your household administrator to turn that setting off first.',
        'configuration',
        false,
      )
    }
  }
  if (response.status === 422) {
    throw new ConversionError(
      'Choose a different purchase measurement and enter a positive, exact quantity.',
      'validation',
      false,
    )
  }
  if (response.status === 404) {
    throw new ConversionError('This product is no longer available. Refresh products.', 'stale', false)
  }
  throw new ConversionError(
    write ? uncertainMessage : 'Could not verify the purchase measurement right now. Refresh products and try again.',
    write ? 'uncertain' : 'unavailable',
    write,
  )
}

export async function reviewPurchaseMeasurement(
  productId: number,
  change: PurchaseMeasurement,
  signal?: AbortSignal,
): Promise<PurchaseReview> {
  const params = new URLSearchParams({
    expected_version: change.expected_version,
    stock_unit_id: String(change.stock_unit_id),
    purchase_unit_id: String(change.purchase_unit_id),
    factor: change.factor,
  })
  try {
    const response = await fetch(`/api/product-catalog/${productId}/purchase-measurement?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      signal,
    })
    if (!response.ok) return await handlePurchaseFailure(response, false)
    return parsePurchaseReview(await response.json(), productId, false)
  } catch (error) {
    if (error instanceof ConversionError) throw error
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ConversionError(
      'Could not verify the purchase measurement right now. Refresh products and try again.',
      'unavailable',
      false,
    )
  }
}

export async function savePurchaseMeasurement(
  productId: number,
  change: PurchaseMeasurement,
): Promise<PurchaseReview> {
  const uncertainMessage =
    'The purchase measurement change could not be confirmed. Refresh or check the saved status before trying again.'
  try {
    const response = await fetch(`/api/product-catalog/${productId}/purchase-measurement`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    })
    if (!response.ok) return await handlePurchaseFailure(response, true)
    return parsePurchaseReview(await response.json(), productId, true)
  } catch (error) {
    if (error instanceof ConversionError) throw error
    throw new ConversionError(uncertainMessage, 'uncertain', true)
  }
}
