/*
  POST /api/mcp: the hosted, read-only MCP over board screens.

  A thin shell over api/_lib/mcp.ts. The Edge Middleware gate (middleware.ts) lets this one path
  through WITHOUT the gate cookie: an agent has no browser cookie, it carries an OAuth bearer
  token instead, and the handler refuses anything without a valid one.
*/

import { handleMcp } from './_lib/mcp'

export const config = { runtime: 'edge' }

export default function handler(request: Request): Promise<Response> {
  return handleMcp(request, {
    supabaseUrl: (process.env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, ''),
    anonKey: process.env.VITE_SUPABASE_ANON_KEY ?? '',
  })
}
