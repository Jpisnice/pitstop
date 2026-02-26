import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAction, useQuery } from 'convex/react'
import { api } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import {
  Map,
  MapControls,
  MapMarker,
  MapRoute,
  MarkerContent,
} from '@/components/ui/map'

export const Route = createFileRoute('/')({ component: App })

type PlanResult =
  | { status: 'IN_PROGRESS'; jobId: string; nextPollSeconds: number }
  | {
      status: 'DONE'
      stops: Array<{ id: string; title: string; longitude: number; latitude: number; note?: string }>
      order: number[]
      route: [number, number][]
    }
  | { status: 'NEEDS_SELECTION'; jobId: string; candidates: Array<{ id: string; title: string }> }

function App() {
  const planFromGoogleUrl = useAction(api.planRoute.planFromGoogleUrl)
  const { hasToken } = useQuery(api.dpapi.getDpapiToken, {}) ?? { hasToken: false }
  const [shareUrl, setShareUrl] = useState('')
  const [prefs, setPrefs] = useState({ mode: 'DRIVE', avoidTolls: false, avoidHighways: false, start: '', end: '' })
  const [result, setResult] = useState<PlanResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const pollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const runPlan = useCallback(
    async (opts: { shareUrl?: string; jobId?: Id<'route_jobs'>; selectedId?: string }) => {
      setError(null)
      setLoading(true)
      try {
        const res = (await planFromGoogleUrl({
          shareUrl: opts.shareUrl,
          jobId: opts.jobId,
          selectedId: opts.selectedId,
          prefs: opts.shareUrl != null ? prefs : undefined,
        })) as PlanResult
        setResult(res)
        setLoading(false)
        if (res.status === 'IN_PROGRESS') {
          pollTimeoutRef.current = setTimeout(() => {
            runPlan({ jobId: res.jobId as Id<'route_jobs'> })
          }, Math.min(res.nextPollSeconds, 60) * 1000)
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
        setLoading(false)
      }
    },
    [planFromGoogleUrl, prefs]
  )

  useEffect(() => {
    return () => {
      if (pollTimeoutRef.current) clearTimeout(pollTimeoutRef.current)
    }
  }, [])

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!shareUrl.trim()) return
    setResult(null)
    runPlan({ shareUrl: shareUrl.trim() })
  }

  const handleSelectCollection = (selectedId: string) => {
    if (result?.status !== 'NEEDS_SELECTION') return
    setResult(null)
    runPlan({ jobId: result.jobId as Id<'route_jobs'>, selectedId })
  }

  const doneResult = result?.status === 'DONE' ? result : null
  const needsSelection = result?.status === 'NEEDS_SELECTION' ? result : null
  const inProgress = result?.status === 'IN_PROGRESS'

  const center: [number, number] = doneResult?.stops?.length
    ? [doneResult.stops[0].longitude, doneResult.stops[0].latitude]
    : [-74.006, 40.7128]

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-900 via-slate-800 to-slate-900">
      <section className="relative py-12 px-6 flex flex-col items-center gap-6">
        <div className="w-full max-w-3xl space-y-4">
          <h1 className="text-3xl font-semibold text-white text-center">
            Plan route from Google saved list
          </h1>

          {!hasToken && (
            <div className="rounded-lg border border-amber-600/50 bg-amber-950/30 p-4 text-amber-200 text-sm">
              Connect Google (saved lists only) first.{' '}
              <a
                href="/api/dpapi/connect"
                className="underline font-medium"
              >
                Connect Google
              </a>
            </div>
          )}

          <form onSubmit={handleSubmit} className="flex flex-col gap-3 rounded-lg border border-slate-700 bg-slate-900/60 p-4">
            <input
              type="url"
              placeholder="Google Maps share URL (saved list)"
              value={shareUrl}
              onChange={(e) => setShareUrl(e.target.value)}
              className="w-full rounded border border-slate-600 bg-slate-800 px-3 py-2 text-white placeholder-slate-400"
              disabled={!hasToken}
            />
            <div className="grid grid-cols-2 gap-2 text-sm">
              <label className="flex items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={prefs.avoidTolls}
                  onChange={(e) => setPrefs((p) => ({ ...p, avoidTolls: e.target.checked }))}
                />
                Avoid tolls
              </label>
              <label className="flex items-center gap-2 text-slate-300">
                <input
                  type="checkbox"
                  checked={prefs.avoidHighways}
                  onChange={(e) => setPrefs((p) => ({ ...p, avoidHighways: e.target.checked }))}
                />
                Avoid highways
              </label>
            </div>
            <input
              type="text"
              placeholder="Start address (optional)"
              value={prefs.start}
              onChange={(e) => setPrefs((p) => ({ ...p, start: e.target.value }))}
              className="w-full rounded border border-slate-600 bg-slate-800 px-3 py-2 text-white placeholder-slate-400"
            />
            <input
              type="text"
              placeholder="End address (optional)"
              value={prefs.end}
              onChange={(e) => setPrefs((p) => ({ ...p, end: e.target.value }))}
              className="w-full rounded border border-slate-600 bg-slate-800 px-3 py-2 text-white placeholder-slate-400"
            />
            <button
              type="submit"
              disabled={!hasToken || loading}
              className="rounded bg-blue-600 px-4 py-2 text-white font-medium hover:bg-blue-500 disabled:opacity-50"
            >
              {loading ? 'Planning…' : 'Plan route'}
            </button>
          </form>

          {error && (
            <div className="rounded-lg border border-red-600/50 bg-red-950/30 p-4 text-red-200 text-sm">
              {error}
            </div>
          )}

          {inProgress && (
            <p className="text-slate-300 text-center">
              Export in progress. Polling again in a few minutes…
            </p>
          )}

          {needsSelection && (
            <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-4">
              <p className="text-slate-300 mb-3">Choose a list:</p>
              <ul className="space-y-2">
                {needsSelection.candidates.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => handleSelectCollection(c.id)}
                      className="w-full rounded border border-slate-600 bg-slate-800 px-3 py-2 text-left text-white hover:bg-slate-700"
                    >
                      {c.title || c.id}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="w-full max-w-3xl h-[360px] rounded-xl border border-slate-700 bg-slate-900/60 overflow-hidden">
          <Map center={center} zoom={doneResult?.stops?.length ? 10 : 11}>
            <MapControls showZoom showLocate />
            {doneResult?.stops?.map((stop) => (
              <MapMarker key={stop.id} longitude={stop.longitude} latitude={stop.latitude}>
                <MarkerContent />
              </MapMarker>
            ))}
            {doneResult?.route?.length ? (
              <MapRoute coordinates={doneResult.route} />
            ) : null}
          </Map>
        </div>
      </section>
    </div>
  )
}
