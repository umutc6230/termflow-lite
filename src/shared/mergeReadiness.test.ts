import { describe, expect, it } from 'vitest'
import { mergeReadiness, type ScmPr } from './ipc'

const pr = (patch: Partial<ScmPr> = {}): ScmPr => ({ number: 7, title: 't', url: 'u', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', reviewDecision: '', ...patch })
const check = (state: string): { name: string; state: string; link: string; workflow: string } => ({ name: state, state, link: '', workflow: '' })

describe('mergeReadiness', () => {
  it('is ready only when nothing blocks', () => {
    expect(mergeReadiness(pr(), [check('SUCCESS'), check('SKIPPED')])).toEqual({ tone: 'ok', label: 'Ready to merge', canMerge: true })
  })
  it('blocks on conflicts, failing checks, requested changes and drafts', () => {
    expect(mergeReadiness(pr({ mergeable: 'CONFLICTING' }), []).canMerge).toBe(false)
    expect(mergeReadiness(pr(), [check('SUCCESS'), check('FAILURE')]).label).toBe('1 check failing')
    expect(mergeReadiness(pr({ reviewDecision: 'CHANGES_REQUESTED' }), []).canMerge).toBe(false)
    expect(mergeReadiness(pr({ isDraft: true }), []).label).toBe('Draft')
  })
  it('waits for running checks and reports merged PRs', () => {
    expect(mergeReadiness(pr(), [check('PENDING'), check('IN_PROGRESS')])).toEqual({ tone: 'wait', label: '2 checks running', canMerge: false })
    expect(mergeReadiness(pr({ state: 'MERGED' }), []).tone).toBe('done')
  })
})
