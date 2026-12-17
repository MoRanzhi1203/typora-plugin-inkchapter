import { captionFeature } from './caption-runtime'
import { collectCodeFences } from '../heading-numbering/caption-code-targets'
import '../heading-numbering/caption-code.scss'

export const activate = captionFeature('code', '代码编号', collectCodeFences)
