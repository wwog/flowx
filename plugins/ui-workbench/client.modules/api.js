export async function apiRequest(path, init = {}) {
  const response = await fetch(`/api${path}`, {
    method: init.method || 'GET',
    headers: init.body === undefined ? init.headers : { 'content-type': 'application/json', ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const text = await response.text()
  let data
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!response.ok) {
    const error = new Error(
      data && data.error && data.error.message
        ? data.error.message
        : `请求失败（HTTP ${response.status}）`,
    )
    throw Object.assign(error, { code: data?.error?.code, status: response.status })
  }
  return data
}
