import { captionFeature } from './caption-runtime'
import { collectTables, bindTableCaptionGap } from '../heading-numbering/caption-table-targets'
import '../heading-numbering/caption-table.scss'
import '../heading-numbering/caption-table-layout.scss'

export const activate = captionFeature('table', '表格题注', collectTables, bindTableCaptionGap)
