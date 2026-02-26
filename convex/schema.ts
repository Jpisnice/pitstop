import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

// [lng, lat] for map; Convex has no v.tuple, use array of two numbers
const coordinate = v.array(v.number())

export default defineSchema({
  products: defineTable({
    title: v.string(),
    imageId: v.string(),
    price: v.number(),
  }),
  todos: defineTable({
    text: v.string(),
    completed: v.boolean(),
  }),
  // DPAPI OAuth: one row per user, only Data Portability scopes
  dpapi_tokens: defineTable({
    userId: v.string(),
    refreshToken: v.string(),
    createdAt: v.number(),
    updatedAt: v.optional(v.number()),
  }).index('by_userId', ['userId']),
  // Route planning jobs: start or continue via same POST
  route_jobs: defineTable({
    userId: v.string(),
    shareUrl: v.string(),
    prefs: v.object({
      mode: v.optional(v.string()),
      avoidTolls: v.optional(v.boolean()),
      avoidHighways: v.optional(v.boolean()),
      start: v.optional(v.string()),
      end: v.optional(v.string()),
    }),
    dpapiArchiveJobId: v.optional(v.string()),
    state: v.union(
      v.literal('initiated'),
      v.literal('polling'),
      v.literal('downloading'),
      v.literal('parsing'),
      v.literal('geocoding'),
      v.literal('routing'),
      v.literal('done'),
      v.literal('needs_selection')
    ),
    candidates: v.optional(v.array(v.object({
      id: v.string(),
      title: v.string(),
    }))),
    selectedId: v.optional(v.string()),
    stops: v.optional(v.array(v.object({
      id: v.string(),
      title: v.string(),
      longitude: v.number(),
      latitude: v.number(),
      note: v.optional(v.string()),
    }))),
    order: v.optional(v.array(v.number())),
    route: v.optional(v.array(coordinate)),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_userId', ['userId'])
    .index('by_createdAt', ['createdAt']),
})
