import { captionFeature } from './caption-runtime'
import { collectFigures } from '../heading-numbering/caption-figure-targets'
import '../heading-numbering/caption-figure.scss'
import '../heading-numbering/caption-figure-layout.scss'

export const activate = captionFeature('figure', '图片题注', collectFigures)
