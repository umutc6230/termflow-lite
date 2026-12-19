import type { ScmFile } from '../../../../shared/ipc'

export const ROW_HEIGHT = 24
export function scmRows(files: ScmFile[], tree: boolean): (ScmFile | string)[] {
  if (!tree) return files
  const rows: (ScmFile | string)[] = []
  let previous = ''
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const dir = file.path.slice(0, Math.max(0, file.path.lastIndexOf('/')))
    if (dir !== previous) rows.push(dir || '.')
    previous = dir
    rows.push(file)
  }
  return rows
}

export function scmWindow(count: number, offset: number, height: number): [number, number] {
  if (count <= 100) return [0, count]
  const start = Math.max(0, Math.min(count, Math.floor(offset / ROW_HEIGHT) - 10))
  const end = Math.min(count, Math.max(start, Math.ceil((offset + height) / ROW_HEIGHT) + 10))
  return [start, end]
}
