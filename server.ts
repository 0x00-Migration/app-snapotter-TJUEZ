// SnapOtter backend: receives uploads, queues the conversion jobs and returns the results.
// This first version only answers the health check; the job queue and the converters follow.
export default {
  fetch(request: Request): Response {
    const url = new URL(request.url)
    if (url.pathname === '/api/health') return Response.json({ ok: true, app: 'snapotter' })
    return new Response('not found', { status: 404 })
  },
}
