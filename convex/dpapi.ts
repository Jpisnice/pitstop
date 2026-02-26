import { internalMutation, mutation, query, action } from './_generated/server'
import { v } from 'convex/values'
import { authComponent } from './auth'
import { api, internal } from './_generated/api'

export const saveDpapiToken = mutation({
  args: {
    refreshToken: v.string(),
  },
  handler: async (ctx, { refreshToken }) => {
    const user = await authComponent.getAuthUser(ctx)
    const userId = user._id
    const now = Date.now()
    const existing = await ctx.db
      .query('dpapi_tokens')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .unique()
    if (existing) {
      await ctx.db.patch(existing._id, {
        refreshToken,
        updatedAt: now,
      })
      return existing._id
    }
    return await ctx.db.insert('dpapi_tokens', {
      userId,
      refreshToken,
      createdAt: now,
      updatedAt: now,
    })
  },
})

/** Returns current user id for the action; throws if unauthenticated. */
export const getCurrentUserIdQuery = query({
  args: {},
  handler: async (ctx) => {
    const user = await authComponent.getAuthUser(ctx)
    return { userId: user._id }
  },
})

/** Called by exchangeDpapiCode action after exchanging code; do not expose to client. */
export const saveDpapiTokenForUser = internalMutation({
  args: {
    userId: v.string(),
    refreshToken: v.string(),
  },
  handler: async (ctx, { userId, refreshToken }) => {
    const now = Date.now()
    const existing = await ctx.db
      .query('dpapi_tokens')
      .withIndex('by_userId', (q) => q.eq('userId', userId))
      .unique()
    if (existing) {
      await ctx.db.patch(existing._id, { refreshToken, updatedAt: now })
      return existing._id
    }
    return await ctx.db.insert('dpapi_tokens', {
      userId,
      refreshToken,
      createdAt: now,
      updatedAt: now,
    })
  },
})

export const getDpapiToken = query({
  args: {},
  handler: async (ctx) => {
    const user = await authComponent.safeGetAuthUser(ctx)
    if (!user) return { hasToken: false }
    const row = await ctx.db
      .query('dpapi_tokens')
      .withIndex('by_userId', (q) => q.eq('userId', user._id))
      .unique()
    return row ? { hasToken: true } : { hasToken: false }
  },
})

/** Exchange Google OAuth code (DPAPI scopes only) for tokens and store refresh token. */
export const exchangeDpapiCode = action({
  args: {
    code: v.string(),
    redirectUri: v.string(),
  },
  handler: async (ctx, { code, redirectUri }) => {
    const user = await ctx.runQuery(api.dpapi.getCurrentUserIdQuery, {})
    if (!user) throw new Error('Unauthenticated')
    const clientId = process.env.GOOGLE_DPAPI_CLIENT_ID
    const clientSecret = process.env.GOOGLE_DPAPI_CLIENT_SECRET
    if (!clientId || !clientSecret) throw new Error('DPAPI OAuth not configured')
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    })
    if (!res.ok) {
      const err = await res.text()
      throw new Error(`Google token exchange failed: ${res.status} ${err}`)
    }
    const data = (await res.json()) as { refresh_token?: string }
    const refreshToken = data.refresh_token
    if (!refreshToken) throw new Error('Google did not return a refresh token')
    await ctx.runMutation(internal.dpapi.saveDpapiTokenForUser, {
      userId: user.userId,
      refreshToken,
    })
    return { success: true }
  },
})
