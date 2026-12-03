// Conductor-style "agents that see the workspace": the termflow-agents MCP can list the open
// terminal/agent sessions and leave a line comment on the Review page. Read-only for sessions;
// a comment is only a suggestion the user sees and sends (or deletes) themselves.

import { isAbsolute } from 'path'
import type { RemoteTabsState } from '../../shared/remote'

export interface SessionView {
  id: string
  title: string
  agent: string
  activity: string
  cwd?: string
  branch?: string
  model?: string
}

/** Open sessions without terminal output, input or secrets. */
export function sessionViews(state: RemoteTabsState | null): SessionView[] {
  return (state?.tabs ?? []).map((tab) => ({
    id: tab.id,
    title: tab.title,
    agent: tab.profileId,
    activity: tab.activity,
    ...(tab.worktree?.path || tab.cwd ? { cwd: tab.worktree?.path || tab.cwd } : {}),
    ...(tab.worktree?.branch ? { branch: tab.worktree.branch } : {}),
    ...(tab.model ? { model: tab.model } : {})
  }))
}

export interface ReviewCommentInput { cwd: string; path: string; line: number; side: 'old' | 'new'; body: string; author?: string }

/** Validates an MCP review comment; the path must be relative and stay inside the worktree. */
export function parseReviewComment(body: Record<string, unknown>): ReviewCommentInput | { error: string } {
  const cwd = typeof body.cwd === 'string' ? body.cwd : ''
  const path = typeof body.path === 'string' ? body.path.replace(/\\/g, '/') : ''
  const text = typeof body.body === 'string' ? body.body.trim() : ''
  const line = typeof body.line === 'number' && Number.isInteger(body.line) && body.line > 0 ? body.line : 0
  if (!cwd || !isAbsolute(cwd)) return { error: 'cwd must be the absolute path of the worktree.' }
  if (!path || isAbsolute(path) || path.split('/').includes('..') || /^[a-zA-Z]:/.test(path)) return { error: 'path must be relative to the worktree root.' }
  if (!line) return { error: 'line must be a positive line number.' }
  if (!text) return { error: 'body is required.' }
  return {
    cwd,
    path,
    line,
    side: body.side === 'old' ? 'old' : 'new',
    body: text.slice(0, 4000),
    ...(typeof body.author === 'string' && body.author ? { author: body.author.slice(0, 60) } : {})
  }
}
