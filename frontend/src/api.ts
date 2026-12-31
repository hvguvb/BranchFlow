export const roles = ['EMPLOYEE', 'SALES_STAFF', 'WAREHOUSE_MANAGER', 'ACCOUNTANT', 'BRANCH_MANAGER', 'OPERATIONS_MANAGER'] as const
export type Role = typeof roles[number]
export type Employee = { id: number; name: string; email: string; branchId: number; roles: Role[] }

export class ApiError extends Error {
  constructor(public status: number, public code?: string) { super('HTTP ' + status) }
}

let token = ''
let employeeId: number | undefined
let renewing: Promise<void> | undefined
let generation = 0
export const sessionEvents = new EventTarget()

async function checked(response: Response) {
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new ApiError(response.status, body?.error)
  }
  return response
}

async function auth(action: string, body?: { email: string; password: string } | { account: string }) {
  return checked(await fetch('/api/auth/' + action, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'X-BranchFlow': '1', ...(body && { 'Content-Type': 'application/json' }) },
    body: JSON.stringify(body),
  }))
}

export function expire() {
  token = ''
  employeeId = undefined
  generation++
  sessionEvents.dispatchEvent(new Event('expired'))
}

// Concurrent readers share one rotation of the HttpOnly refresh cookie.
function refresh() {
  const version = generation
  renewing ??= auth('refresh').then(r => r.json()).then(async data => {
    // A different tab may have signed in as another employee. Never retry
    // a pending operation with that employee's credentials.
    if (employeeId !== undefined && version === generation) {
      const current = await checked(await fetch('/api/auth/me', {
        cache: 'no-store', headers: { Authorization: 'Bearer ' + data.accessToken },
      }))
      if ((await current.json()).id !== employeeId) throw new ApiError(401)
    }
    if (version === generation) token = data.accessToken
  }).catch(error => {
    if (version === generation && error instanceof ApiError && error.status === 401) expire()
    throw error
  }).finally(() => { renewing = undefined })
  return renewing
}

type Change = { method: 'POST' | 'PATCH' | 'DELETE'; body?: object }

export async function request(path: string, signal?: AbortSignal, change?: Change) {
  const version = generation
  const original = token
  if (!original) throw new ApiError(401)
  const read = () => fetch('/api/' + path, {
    signal, cache: 'no-store', method: change?.method,
    headers: {
      Authorization: 'Bearer ' + token,
      ...(change && { 'X-BranchFlow': '1' }),
      ...(change?.body && { 'Content-Type': 'application/json' }),
    },
    body: JSON.stringify(change?.body),
  })
  let response = await read()
  if (response.status === 401 && version === generation) {
    if (original === token) await refresh()
    if (version !== generation) throw new ApiError(401)
    response = await read()
    if (response.status === 401 && version === generation) expire()
  }
  if (version !== generation) throw new ApiError(401)
  const result = await checked(response)
  if (change) sessionEvents.dispatchEvent(new Event('changed'))
  return result
}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await request(path, signal)).json()
}

export async function restore() {
  await refresh()
  return identify()
}

async function identify() {
  const user = await get<Employee>('auth/me')
  employeeId = user.id
  return user
}

export function signIn(email: string, password: string) {
  return startSession(auth('login', { email, password }))
}

export function demoSignIn(account: string) {
  return startSession(auth('demo', { account }))
}

async function startSession(response: Promise<Response>) {
  const data = await (await response).json()
  generation++
  token = data.accessToken
  return identify()
}

export async function signOut() {
  await renewing?.catch(() => undefined)
  await auth('logout')
  expire()
}
