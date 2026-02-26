import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useConvex } from 'convex/react'
import { api } from '../../convex/_generated/api'

export const Route = createFileRoute('/dpapi-callback')({
  component: DpapiCallbackPage,
  validateSearch: (search: Record<string, unknown>) => ({
    code: typeof search.code === 'string' ? search.code : undefined,
    error: typeof search.error === 'string' ? search.error : undefined,
  }),
})

function DpapiCallbackPage() {
  const { code, error: oauthError } = Route.useSearch()
  const navigate = useNavigate()
  const convex = useConvex()
  const [status, setStatus] = useState<'exchanging' | 'done' | 'error'>('exchanging')
  const [message, setMessage] = useState('')
  const exchanged = useRef(false)

  const siteUrl = typeof window !== 'undefined' ? `${window.location.origin}` : ''
  const redirectUri = `${siteUrl}/dpapi-callback`

  const exchangeMutation = useMutation({
    mutationFn: async () => {
      if (!code) throw new Error('No code')
      return await convex.action(api.dpapi.exchangeDpapiCode, { code, redirectUri })
    },
    onSuccess: () => {
      setStatus('done')
      setTimeout(() => navigate({ to: '/' }), 1500)
    },
    onError: (err) => {
      setStatus('error')
      setMessage(err instanceof Error ? err.message : String(err))
    },
  })

  useEffect(() => {
    if (oauthError) {
      setStatus('error')
      setMessage(`Google OAuth error: ${oauthError}`)
      return
    }
    if (code && !exchanged.current) {
      exchanged.current = true
      exchangeMutation.mutate()
    } else if (!code) {
      setStatus('error')
      setMessage('Missing authorization code')
    }
  }, [code, oauthError])

  if (status === 'exchanging') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-950 text-neutral-50">
        <p className="text-lg">Connecting your Google saved lists…</p>
      </div>
    )
  }
  if (status === 'done') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-neutral-950 text-neutral-50">
        <p className="text-lg text-green-400">Connected. Redirecting…</p>
      </div>
    )
  }
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-neutral-950 text-neutral-50">
      <p className="text-lg text-red-400">Something went wrong</p>
      <p className="text-sm text-neutral-400">{message}</p>
      <button
        type="button"
        onClick={() => navigate({ to: '/' })}
        className="rounded bg-neutral-700 px-4 py-2 hover:bg-neutral-600"
      >
        Back to home
      </button>
    </div>
  )
}
