/**
 * Without this, any web page could POST to the local API and write to the
 * user's database. The token is shared with the extension via its options page.
 */
export function createAuthHook(token) {
  return async function requireToken(request, reply) {
    const header = request.headers.authorization ?? ''
    const provided = header.startsWith('Bearer ') ? header.slice(7) : null
    if (!token || provided !== token) {
      return reply.code(401).send({ error: 'unauthorized' })
    }
  }
}
