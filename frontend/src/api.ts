export type Role = 'OPERATIONS_MANAGER' | 'BRANCH_MANAGER' | 'WAREHOUSE_MANAGER' | 'SALES_STAFF' | 'ACCOUNTANT' | 'EMPLOYEE'
export type Employee = { id: number; name: string; email: string; branchId: number; roles: Role[] }

export class ApiError extends Error {
  constructor(public status: number) { super('HTTP ' + status) }
}

let token = ''
let renewing: Promise<void> | undefined
let generation = 0
export const sessionEvents = new EventTarget()

async function checked(response: Response) {
  if (!response.ok) throw new ApiError(response.status)
  return response
}

async function auth(action: string, body?: { email: string; password: string }) {
  return checked(await fetch('/api/auth/' + action, {
    method: 'POST', credentials: 'same-origin',
    headers: { 'X-BranchFlow': '1', ...(body && { 'Content-Type': 'application/json' }) },
    body: JSON.stringify(body),
  }))
}

function expire() {
  token = ''
  generation++
  sessionEvents.dispatchEvent(new Event('expired'))
}

// Concurrent readers share one rotation of the HttpOnly refresh cookie.
function refresh() {
  const version = generation
  renewing ??= auth('refresh').then(r => r.json()).then(data => {
    if (version === generation) token = data.accessToken
  }).catch(error => {
    if (version === generation && error instanceof ApiError && error.status === 401) expire()
    throw error
  }).finally(() => { renewing = undefined })
  return renewing
}

export async function request(path: string, signal?: AbortSignal) {
  const version = generation
  const original = token
  if (!original) throw new ApiError(401)
  const read = () => fetch('/api/' + path, {
    signal, cache: 'no-store', headers: { Authorization: 'Bearer ' + token },
  })
  let response = await read()
  if (response.status === 401 && version === generation) {
    if (original === token) await refresh()
    if (version !== generation) throw new ApiError(401)
    response = await read()
    if (response.status === 401 && version === generation) expire()
  }
  if (version !== generation) throw new ApiError(401)
  return checked(response)
}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await request(path, signal)).json()
}

export async function restore() {
  await refresh()
  return get<Employee>('auth/me')
}

export async function signIn(email: string, password: string) {
  const data = await (await auth('login', { email, password })).json()
  generation++
  token = data.accessToken
  return get<Employee>('auth/me')
}

export async function signOut() {
  await renewing?.catch(() => undefined)
  await auth('logout')
  expire()
}
