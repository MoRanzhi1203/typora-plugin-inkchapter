import { figureBindings, firstFigureName } from '../image-management/managed-figure'
import { requireSource } from './source-safety-entry'
import { imageEditAction } from './image-actions'
import type { PackageFeature } from './package-host'
import { captionFeature } from './caption-runtime'
import { collectFigures } from '../heading-numbering/caption-figure-targets'
import '../heading-numbering/caption-figure.scss'
import '../heading-numbering/caption-figure-layout.scss'

const captions = captionFeature('figure', '图片题注', collectFigures)
export const activate: PackageFeature = (host,scope) => {
  captions(host,scope)
  const { session } = requireSource(scope)
  scope.expose(imageEditAction('figure.caption', text => figureBindings(text,session.objectConfigs()),
    (text,ref,name) => firstFigureName(session.objectOwner(),text,ref,name)))
}
