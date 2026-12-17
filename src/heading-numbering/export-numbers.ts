import type { htmlTableBindings } from '../infrastructure/word-html-table'
import type { Typography } from './document-typography'
import type { exportHeadingPrefixes } from './export-heading-prefixes'

type Binding = { caption: string | null; below: boolean; existing?: boolean }
export type ExportNumbers = {
  headings: ReturnType<typeof exportHeadingPrefixes>
  formulas?: (string | null)[]
  styled?: boolean
  figures?: Binding[]; tables?: Binding[]; fences: (Binding & { body: string })[]
  typography?: Typography; title?: boolean
  htmlTables?: ReturnType<typeof htmlTableBindings>
  imageParagraphs?: string[]
  imageData?: (src:string)=>string | undefined
  columns?:string[][]
}
