import { sessionRevision, setSession } from './session'

export type FieldError = {
  field: string
  reason: 'required' | 'unsupported' | 'empty_patch' | 'invalid'
  message?: string
}
type ErrorDetails = {
  reason: string
  fields?: FieldError[]
  context?: Record<string, unknown>
  retry_after_seconds?: number
}

export type ErrorObject = {
  code: number
  message: string
  reason: string
  context?: Record<string, unknown>
}
type Envelope<T> = {
  code: number
  message: string
  request_id: string
  result: T
  details?: ErrorDetails
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
    readonly details?: ErrorDetails
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export class NetworkError extends Error {
  constructor(cause: unknown) {
    super('Network request failed', { cause })
    this.name = 'NetworkError'
  }
}

export class ResponseFormatError extends Error {
  constructor() {
    super('Invalid API response format')
    this.name = 'ResponseFormatError'
  }
}

function isAborted(cause: unknown, signal?: AbortSignal) {
  return signal?.aborted || (cause instanceof Error && cause.name === 'AbortError')
}

export async function postResponse(
  path: string,
  body: object = {},
  signal?: AbortSignal,
  accept = 'application/json'
) {
  const revision = sessionRevision()
  const payload = JSON.stringify(body)
  const response = await fetch(`/v1${path}`, {
    method: 'POST',
    headers: { Accept: accept, 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: payload,
    signal
  }).catch((cause: unknown) => {
    if (isAborted(cause, signal)) throw cause
    throw new NetworkError(cause)
  })
  // Only HTTP 401 indicates that the session credential is missing or invalid.
  if (
    response.status === 401 &&
    !signal?.aborted &&
    path !== '/auth/login' &&
    revision === sessionRevision()
  ) {
    setSession(null)
  }
  return response
}

export async function post<T>(path: string, body: object = {}, signal?: AbortSignal) {
  const response = await postResponse(path, body, signal)
  const payload = await response.text().catch((cause: unknown) => {
    if (isAborted(cause, signal)) throw cause
    if (response.ok) throw new NetworkError(cause)
    return ''
  })
  let envelope: Envelope<T> | null
  try {
    envelope = JSON.parse(payload)
  } catch {
    envelope = null
  }
  if (!response.ok || (typeof envelope?.code === 'number' && envelope.code !== 0)) {
    throw new ApiError(envelope?.message ?? '', response.status, envelope?.code, envelope?.details)
  }
  if (envelope?.code !== 0 || !Object.hasOwn(envelope, 'result')) throw new ResponseFormatError()
  return { result: envelope.result, message: envelope.message }
}
