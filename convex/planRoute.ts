/**
 * Single API: start or continue a route-from-Google-URL job.
 * Returns IN_PROGRESS, DONE, or NEEDS_SELECTION.
 */
import { action, internalMutation, internalQuery } from './_generated/server'
import { v } from 'convex/values'
import { api, internal } from './_generated/api'
import type { Id } from './_generated/dataModel'

const PREFS_VALIDATOR = v.object({
  mode: v.optional(v.string()),
  avoidTolls: v.optional(v.boolean()),
  avoidHighways: v.optional(v.boolean()),
  start: v.optional(v.string()),
  end: v.optional(v.string()),
})

export const planFromGoogleUrl = action({
  args: {
    shareUrl: v.optional(v.string()),
    jobId: v.optional(v.id('route_jobs')),
    selectedId: v.optional(v.string()),
    prefs: v.optional(PREFS_VALIDATOR),
  },
  handler: async (ctx, args): Promise<
    | { status: 'IN_PROGRESS'; jobId: string; nextPollSeconds: number }
    | { status: 'DONE'; stops: Array<{ id: string; title: string; longitude: number; latitude: number; note?: string }>; order: number[]; route: [number, number][] }
    | { status: 'NEEDS_SELECTION'; jobId: string; candidates: Array<{ id: string; title: string }> }
  > => {
    const userId = (await ctx.runQuery(api.dpapi.getCurrentUserIdQuery, {})).userId

    if (args.jobId) {
      const job = await ctx.runQuery(internal.planRoute.getJob, { jobId: args.jobId, userId })
      if (!job) throw new Error('Job not found')
      return await continueJob(ctx, job, args.selectedId)
    }

    if (!args.shareUrl || !args.prefs) throw new Error('shareUrl and prefs required when not continuing a job')
    return await startNewJob(ctx, userId, args.shareUrl, args.prefs)
  },
})

async function startNewJob(
  ctx: { runMutation: (fn: any, args: any) => Promise<any>; runQuery: (fn: any, args: any) => Promise<any> },
  userId: string,
  shareUrl: string,
  prefs: { mode?: string; avoidTolls?: boolean; avoidHighways?: boolean; start?: string; end?: string }
) {
  const canonicalUrl = await normalizeUrl(shareUrl)
  const classification = classifyUrl(canonicalUrl)

  if (classification.type === 'saved_collection') {
    const tokenRow = await ctx.runQuery(internal.planRoute.getDpapiTokenForUser, { userId })
    if (!tokenRow?.refreshToken) throw new Error('Connect Google (saved lists) first')
    const accessToken = await getGoogleAccessToken(tokenRow.refreshToken)
    const dpapiJobId = await dpapiInitiate(accessToken)
    const jobId = await ctx.runMutation(internal.planRoute.createJob, {
      userId,
      shareUrl: canonicalUrl,
      prefs,
      dpapiArchiveJobId: dpapiJobId,
      state: 'initiated',
    })
    return { status: 'IN_PROGRESS' as const, jobId, nextPollSeconds: 300 }
  }

  if (classification.type === 'my_maps') {
    throw new Error('My Maps URLs are not yet supported; use a saved list share link')
  }

  throw new Error('Unsupported URL type')
}

async function continueJob(
  ctx: { runMutation: (fn: any, args: any) => Promise<any>; runQuery: (fn: any, args: any) => Promise<any> },
  job: { _id: Id<'route_jobs'>; state: string; userId: string; shareUrl: string; prefs: any; dpapiArchiveJobId?: string; candidates?: Array<{ id: string; title: string }>; selectedId?: string },
  selectedId?: string
): Promise<
  | { status: 'IN_PROGRESS'; jobId: string; nextPollSeconds: number }
  | { status: 'DONE'; stops: any[]; order: number[]; route: [number, number][] }
  | { status: 'NEEDS_SELECTION'; jobId: string; candidates: Array<{ id: string; title: string }> }
> {
  const jobId = job._id

  if (job.state === 'needs_selection' && selectedId) {
    await ctx.runMutation(internal.planRoute.setJobSelectedId, { jobId, selectedId })
    const tokenRow = await ctx.runQuery(internal.planRoute.getDpapiTokenForUser, { userId: job.userId })
    if (!tokenRow?.refreshToken) throw new Error('DPAPI token missing')
    const accessToken = await getGoogleAccessToken(tokenRow.refreshToken)
    const state = await dpapiPoll(accessToken, job.dpapiArchiveJobId!)
    if (state.status !== 'COMPLETE') {
      return { status: 'IN_PROGRESS', jobId, nextPollSeconds: 300 }
    }
    const parsed = await dpapiDownloadAndParse(accessToken, state.downloadUrl!, selectedId)
    if (parsed.type === 'needs_selection') throw new Error('Invalid selection')
    const stops = await resolveCoordinates(parsed.items)
    const origin: [number, number] | null = job.prefs.start ? await geocodeOne(job.prefs.start) : stops[0] ? [stops[0].longitude, stops[0].latitude] : null
    const destination: [number, number] | null = job.prefs.end ? await geocodeOne(job.prefs.end) : stops[stops.length - 1] ? [stops[stops.length - 1].longitude, stops[stops.length - 1].latitude] : null
    if (!origin || !destination) throw new Error('Could not resolve start/end')
    const waypoints = stops.length > 2 ? stops.slice(1, -1).map((s) => ({ lng: s.longitude, lat: s.latitude })) : []
    const { order, route } = await computeRoute(origin, destination, waypoints, job.prefs)
    const orderedStops = order.map((i) => stops[i]!)
    await ctx.runMutation(internal.planRoute.setJobDone, {
      jobId,
      stops: orderedStops,
      order,
      route: route.map((c) => [c[0], c[1]] as [number, number]),
    })
    return { status: 'DONE', stops: orderedStops, order, route }
  }

  if (job.state === 'done') {
    const updated = await ctx.runQuery(internal.planRoute.getJob, { jobId, userId: job.userId })
    if (!updated?.stops?.length || !updated.route) throw new Error('Job result missing')
    return { status: 'DONE', stops: updated.stops, order: updated.order ?? [], route: updated.route }
  }

  const tokenRow = await ctx.runQuery(internal.planRoute.getDpapiTokenForUser, { userId: job.userId })
  if (!tokenRow?.refreshToken) throw new Error('DPAPI token missing')
  const accessToken = await getGoogleAccessToken(tokenRow.refreshToken)
  const state = await dpapiPoll(accessToken, job.dpapiArchiveJobId!)
  if (state.status !== 'COMPLETE') {
    return { status: 'IN_PROGRESS', jobId, nextPollSeconds: 300 }
  }
  const parsed = await dpapiDownloadAndParse(accessToken, state.downloadUrl!, undefined)
  if (parsed.type === 'needs_selection') {
    await ctx.runMutation(internal.planRoute.setJobNeedsSelection, { jobId, candidates: parsed.candidates })
    return { status: 'NEEDS_SELECTION', jobId, candidates: parsed.candidates }
  }
  const stops = await resolveCoordinates(parsed.items)
  const origin: [number, number] | null = job.prefs.start ? await geocodeOne(job.prefs.start) : stops[0] ? [stops[0].longitude, stops[0].latitude] : null
  const destination: [number, number] | null = job.prefs.end ? await geocodeOne(job.prefs.end) : stops[stops.length - 1] ? [stops[stops.length - 1].longitude, stops[stops.length - 1].latitude] : null
  if (!origin || !destination) throw new Error('Could not resolve start/end')
  const waypoints = stops.length > 2 ? stops.slice(1, -1).map((s) => ({ lng: s.longitude, lat: s.latitude })) : []
  const { order, route } = await computeRoute(origin, destination, waypoints, job.prefs)
  const orderedStops = order.map((i) => stops[i]!).filter(Boolean)
  await ctx.runMutation(internal.planRoute.setJobDone, {
    jobId,
    stops: orderedStops,
    order,
    route: route.map((c) => [c[0], c[1]] as [number, number]),
  })
  return { status: 'DONE', stops: orderedStops, order, route }
}

// ---- URL ----
async function normalizeUrl(url: string): Promise<string> {
  const res = await fetch(url, { redirect: 'follow' })
  return res.url
}

function classifyUrl(url: string): { type: 'my_maps' } | { type: 'saved_collection' } {
  try {
    const u = new URL(url)
    if (u.hostname.includes('google.com') && u.pathname.includes('/maps/d/') && u.searchParams.has('mid')) {
      return { type: 'my_maps' }
    }
  } catch {
    // ignore
  }
  return { type: 'saved_collection' }
}

// ---- DPAPI ----
async function getGoogleAccessToken(refreshToken: string): Promise<string> {
  const clientId = process.env.GOOGLE_DPAPI_CLIENT_ID
  const clientSecret = process.env.GOOGLE_DPAPI_CLIENT_SECRET
  if (!clientId || !clientSecret) throw new Error('DPAPI not configured')
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  })
  if (!res.ok) throw new Error(`Token refresh failed: ${await res.text()}`)
  const data = (await res.json()) as { access_token: string }
  return data.access_token
}

async function dpapiInitiate(accessToken: string): Promise<string> {
  const res = await fetch('https://dataportability.googleapis.com/v1/portabilityArchive:initiate', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ resources: ['saved.collections'] }),
  })
  if (!res.ok) throw new Error(`DPAPI initiate failed: ${await res.text()}`)
  const data = (await res.json()) as { name?: string }
  const name = data.name
  if (!name) throw new Error('No job name from DPAPI')
  const jobId = name.replace(/^archiveJobs\//, '')
  return jobId
}

async function dpapiPoll(
  accessToken: string,
  archiveJobId: string
): Promise<{ status: string; downloadUrl?: string }> {
  const res = await fetch(
    `https://dataportability.googleapis.com/v1/archiveJobs/${archiveJobId}/portabilityArchiveState`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  )
  if (!res.ok) throw new Error(`DPAPI poll failed: ${await res.text()}`)
  const data = (await res.json()) as { state?: string; signedUrls?: Record<string, string> }
  const state = data.state ?? 'PENDING'
  const signedUrls = data.signedUrls ?? {}
  const downloadUrl = signedUrls['saved.collections']
  return { status: state, downloadUrl }
}

async function dpapiDownloadAndParse(
  _accessToken: string,
  downloadUrl: string,
  selectedId: string | undefined
): Promise<
  | { type: 'items'; items: Array<{ id: string; title: string; item_content_url?: string; note?: string }> }
  | { type: 'needs_selection'; candidates: Array<{ id: string; title: string }> }
> {
  const res = await fetch(downloadUrl)
  if (!res.ok) throw new Error(`Download failed: ${res.status}`)
  const buf = await res.arrayBuffer()
  const entries = await unzipAndListCsv(buf)
  if (entries.length === 0) return { type: 'items', items: [] }
  if (entries.length === 1) {
    const items = parseSavedCollectionsCsv(entries[0]!.content)
    return { type: 'items', items }
  }
  if (selectedId) {
    const chosen = entries.find((e) => e.name === selectedId || e.name?.startsWith(selectedId))
    const content = chosen?.content ?? entries[0]!.content
    const items = parseSavedCollectionsCsv(content)
    return { type: 'items', items }
  }
  const candidates = entries.map((e) => ({ id: e.name ?? 'unknown', title: e.name ?? 'Unknown' }))
  return { type: 'needs_selection', candidates }
}

function parseSavedCollectionsCsv(csv: string): Array<{ id: string; title: string; item_content_url?: string; note?: string }> {
  const lines = csv.split(/\r?\n/).filter(Boolean)
  if (lines.length < 2) return []
  const header = lines[0]!.toLowerCase()
  const cols = header.split(',').map((c) => c.trim().replace(/^"|"$/g, ''))
  const titleIdx = cols.findIndex((c) => c === 'title' || c.includes('title'))
  const urlIdx = cols.findIndex((c) => c.includes('url') || c === 'item_content_url')
  const noteIdx = cols.findIndex((c) => c === 'note')
  const idIdx = cols.findIndex((c) => c === 'id' || c === 'item_id')
  const items: Array<{ id: string; title: string; item_content_url?: string; note?: string }> = []
  for (let i = 1; i < lines.length; i++) {
    const row = parseCsvLine(lines[i]!)
    const title = titleIdx >= 0 ? row[titleIdx] ?? '' : row[0] ?? ''
    const url = urlIdx >= 0 ? row[urlIdx] : undefined
    const note = noteIdx >= 0 ? row[noteIdx] : undefined
    const id = idIdx >= 0 ? row[idIdx] ?? `item-${i}` : `item-${i}`
    items.push({ id, title, item_content_url: url, note })
  }
  return items
}

function parseCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"') {
      inQuotes = !inQuotes
    } else if ((c === ',' && !inQuotes) || c === '\n') {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += c
    }
  }
  out.push(cur.trim())
  return out
}

async function unzipAndListCsv(buffer: ArrayBuffer): Promise<Array<{ name: string; content: string }>> {
  const bytes = new Uint8Array(buffer)
  try {
    const zip = await import('fflate').then((m) => m.unzipSync(bytes))
    const results: Array<{ name: string; content: string }> = []
    for (const [name, data] of Object.entries(zip)) {
      if (!name.endsWith('.csv')) continue
      const content = new TextDecoder().decode(data as Uint8Array)
      results.push({ name: name.replace(/\.csv$/i, ''), content })
    }
    if (results.length > 0) return results
  } catch {
    // not a zip, try as single CSV
  }
  const text = new TextDecoder().decode(bytes)
  if (text.trim()) return [{ name: 'export', content: text }]
  return []
}

// ---- Coordinates ----
async function resolveCoordinates(
  items: Array<{ id: string; title: string; item_content_url?: string; note?: string }>
): Promise<Array<{ id: string; title: string; longitude: number; latitude: number; note?: string }>> {
  const out: Array<{ id: string; title: string; longitude: number; latitude: number; note?: string }> = []
  for (const item of items) {
    let lngLat: [number, number] | null = null
    if (item.item_content_url) {
      lngLat = extractCoordsFromUrl(item.item_content_url)
      if (!lngLat) {
        const expanded = await followRedirects(item.item_content_url)
        lngLat = extractCoordsFromUrl(expanded)
      }
    }
    if (!lngLat && item.title) {
      lngLat = await placesSearch(item.title)
    }
    if (lngLat) {
      out.push({ id: item.id, title: item.title, longitude: lngLat[0], latitude: lngLat[1], note: item.note })
    }
  }
  return out
}

function extractCoordsFromUrl(url: string): [number, number] | null {
  try {
    const u = new URL(url)
    const q = u.searchParams.get('q')
    if (q) {
      const m = q.match(/^(-?\d+\.?\d*),(-?\d+\.?\d*)$/)
      if (m) return [parseFloat(m[1]!), parseFloat(m[2]!)]
    }
    const hash = u.hash
    const at = hash.match(/!3d(-?\d+\.?\d*)!4d(-?\d+\.?\d*)/)
    if (at) return [parseFloat(at[2]!), parseFloat(at[1]!)]
    const at2 = url.match(/@(-?\d+\.?\d*),(-?\d+\.?\d*)/)
    if (at2) return [parseFloat(at2[2]!), parseFloat(at2[1]!)]
  } catch {
    // ignore
  }
  return null
}

async function followRedirects(url: string): Promise<string> {
  const res = await fetch(url, { redirect: 'follow' })
  return res.url
}

async function placesSearch(title: string): Promise<[number, number] | null> {
  const key = process.env.GOOGLE_MAPS_API_KEY
  if (!key) return null
  const res = await fetch(
    `https://places.googleapis.com/v1/places:searchText`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
      },
      body: JSON.stringify({
        textQuery: title,
        maxResultCount: 1,
      }),
    }
  )
  if (!res.ok) return null
  const data = (await res.json()) as { places?: Array<{ location?: { latitude?: number; longitude?: number } }> }
  const place = data.places?.[0]
  const loc = place?.location
  if (loc?.latitude != null && loc?.longitude != null) return [loc.longitude, loc.latitude]
  return null
}

async function geocodeOne(address: string): Promise<[number, number] | null> {
  return placesSearch(address)
}

// ---- Routes API ----
async function computeRoute(
  origin: [number, number],
  destination: [number, number],
  waypoints: Array<{ lng: number; lat: number }>,
  prefs: { mode?: string; avoidTolls?: boolean; avoidHighways?: boolean }
): Promise<{ order: number[]; route: [number, number][] }> {
  const key = process.env.GOOGLE_MAPS_API_KEY
  if (!key) throw new Error('Google Maps API key not set')
  const body: Record<string, unknown> = {
    origin: { location: { latitude: origin[1], longitude: origin[0] } },
    destination: { location: { latitude: destination[1], longitude: destination[0] } },
    travelMode: prefs.mode === 'WALK' ? 'WALK' : 'DRIVE',
    optimizeWaypointOrder: waypoints.length > 0,
  }
  if (waypoints.length > 0) {
    body.intermediates = waypoints.map((w) => ({ location: { latitude: w.lat, longitude: w.lng } }))
  }
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': 'routes.optimizedIntermediateWaypointIndex,routes.polyline.encodedPolyline',
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`Routes API failed: ${await res.text()}`)
  const data = (await res.json()) as {
    routes?: Array<{
      optimizedIntermediateWaypointIndex?: number[]
      polyline?: { encodedPolyline?: string }
    }>
  }
  const route = data.routes?.[0]
  if (!route?.polyline?.encodedPolyline) {
    const defaultOrder = [0, ...waypoints.map((_, i) => i + 1), waypoints.length + 1]
    return { order: defaultOrder, route: [origin, destination] }
  }
  const waypointOrder = route.optimizedIntermediateWaypointIndex ?? waypoints.map((_, i) => i)
  const order = [0, ...waypointOrder.map((i) => i + 1), waypoints.length + 1]
  const routeCoords = decodePolyline(route.polyline.encodedPolyline)
  return { order, route: routeCoords }
}

function decodePolyline(encoded: string): [number, number][] {
  const coords: [number, number][] = []
  let i = 0
  let lat = 0
  let lng = 0
  while (i < encoded.length) {
    let shift = 0
    let result = 0
    let byte: number
    do {
      byte = encoded.charCodeAt(i++) - 63
      result |= (byte & 31) << shift
      shift += 5
    } while (byte >= 32)
    const dlat = result & 1 ? ~(result >> 1) : result >> 1
    lat += dlat
    shift = 0
    result = 0
    do {
      byte = encoded.charCodeAt(i++) - 63
      result |= (byte & 31) << shift
      shift += 5
    } while (byte >= 32)
    const dlng = result & 1 ? ~(result >> 1) : result >> 1
    lng += dlng
    coords.push([lng / 1e5, lat / 1e5])
  }
  return coords
}

// ---- Internal Convex functions ----
export const getJob = internalQuery({
  args: { jobId: v.id('route_jobs'), userId: v.string() },
  handler: async (ctx, { jobId, userId }) => {
    const job = await ctx.db.get(jobId)
    if (!job || job.userId !== userId) return null
    return job
  },
})

export const getDpapiTokenForUser = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query('dpapi_tokens')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .unique()
    return row ? { refreshToken: row.refreshToken } : null
  },
})

export const createJob = internalMutation({
  args: {
    userId: v.string(),
    shareUrl: v.string(),
    prefs: v.any(),
    dpapiArchiveJobId: v.string(),
    state: v.string(),
  },
  handler: async (ctx, args) => {
    const now = Date.now()
    return await ctx.db.insert('route_jobs', {
      userId: args.userId,
      shareUrl: args.shareUrl,
      prefs: args.prefs,
      dpapiArchiveJobId: args.dpapiArchiveJobId,
      state: args.state as 'initiated',
      createdAt: now,
      updatedAt: now,
    })
  },
})

export const setJobSelectedId = internalMutation({
  args: { jobId: v.id('route_jobs'), selectedId: v.string() },
  handler: async (ctx, { jobId, selectedId }) => {
    await ctx.db.patch(jobId, { selectedId, updatedAt: Date.now() })
  },
})

export const setJobNeedsSelection = internalMutation({
  args: {
    jobId: v.id('route_jobs'),
    candidates: v.array(v.object({ id: v.string(), title: v.string() })),
  },
  handler: async (ctx, { jobId, candidates }) => {
    await ctx.db.patch(jobId, {
      state: 'needs_selection',
      candidates,
      updatedAt: Date.now(),
    })
  },
})

export const setJobDone = internalMutation({
  args: {
    jobId: v.id('route_jobs'),
    stops: v.array(
      v.object({
        id: v.string(),
        title: v.string(),
        longitude: v.number(),
        latitude: v.number(),
        note: v.optional(v.string()),
      })
    ),
    order: v.array(v.number()),
    route: v.array(v.array(v.number())),
  },
  handler: async (ctx, { jobId, stops, order, route }) => {
    await ctx.db.patch(jobId, {
      state: 'done',
      stops,
      order,
      route,
      updatedAt: Date.now(),
    })
  },
})
