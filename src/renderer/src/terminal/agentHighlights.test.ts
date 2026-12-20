import { expect, it } from 'vitest'
import { accents } from './agentHighlights'

it('limits stronger diff emphasis to the changed words', () => {
  const old = '304 - İlgili testler henüz tamamlanmadı. Commit edilmedi.'
  const current = '304 + İlgili testler geçti. Commit edilmedi.'
  const span = accents(current, old)[1]
  expect(current.slice(span.start, span.end)).toBe('geçti.')
  expect(accents(old, '', current)[1].backgroundColor).not.toBe(span.backgroundColor)
  expect(accents('304 + yeni')).toHaveLength(2)
})

it('keeps prompts, arithmetic and ordinary text unchanged', () => {
  for (const s of ['❯ cat DURUM.md', '1+2', 'Normal çıktı']) expect(accents(s)).toEqual([])
})

it('distinguishes file paths, measurements, results and list labels', () => {
  const s = '2. Aksu 1,28 m DURUM.md 870 geçti 1 hata'
  const parts = accents(s).map(x => s.slice(x.start, x.end))
  expect(parts.sort()).toEqual(['2. ', 'Aksu', '1,28 m', 'DURUM.md', '870 geçti', '1 hata'].sort())
})

it('bounds decoration counts and avoids overlapping matches', () => {
  expect(accents('file.py '.repeat(200))).toHaveLength(8)
  expect(accents('UserPromptSubmit hook timed out after 5s')).toHaveLength(2)
  expect(accents('● Background command test.py completed (exit code 0)')).toHaveLength(2)
})
