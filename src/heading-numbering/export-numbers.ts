import type { htmlTableBindings } from '../infrastructure/word-html-table'
import type { Typography } from './document-typography'

type Binding = { caption: string | null; below: boolean; existing?: boolean }
export type ExportNumbers = {
  headings: { level: number; prefix: string }[]
  formulas?: (string | null)[]
  links?: import('./export-object-links').ExportObjectLinks
  styled?: boolean
  figures?: Binding[]; tables?: Binding[]; fences: (Binding & { body: string })[]
  typography?: Typography; title?: boolean
  page?: import('./layout-options').PageLayout
  htmlTables?: ReturnType<typeof htmlTableBindings>
  imageParagraphs?: string[]
  imageData?: (src:string)=>string | undefined
  columns?:string[][]
}
