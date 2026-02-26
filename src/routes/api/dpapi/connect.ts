import { createFileRoute } from '@tanstack/react-router'

const DPAPI_SCOPE = 'https://www.googleapis.com/auth/dataportability.saved.collections'

export const Route = createFileRoute('/api/dpapi/connect')({
  server: {
    handlers: {
      GET: async () => {
        const clientId = process.env.GOOGLE_DPAPI_CLIENT_ID
        const siteUrl = process.env.VITE_SITE_URL ?? process.env.SITE_URL ?? 'http://localhost:3000'
        if (!clientId) {
          return new Response('DPAPI OAuth not configured', { status: 500 })
        }
        const redirectUri = `${siteUrl.replace(/\/$/, '')}/dpapi-callback`
        const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
        url.searchParams.set('client_id', clientId)
        url.searchParams.set('redirect_uri', redirectUri)
        url.searchParams.set('response_type', 'code')
        url.searchParams.set('scope', DPAPI_SCOPE)
        url.searchParams.set('access_type', 'offline')
        url.searchParams.set('prompt', 'consent')
        return new Response(null, {
          status: 302,
          headers: { Location: url.toString() },
        })
      },
    },
  },
})
