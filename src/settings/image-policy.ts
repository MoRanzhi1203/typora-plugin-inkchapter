// 文档属性和用户设置共用的图片策略，不依赖图库或宿主。
export const imageLocations = ['project', 'gallery', 'cloud'] as const
export const shareModes = { mixed:'智能混合', inline:'全部内嵌', cloud:'全部公开云端', zip:'项目资源包' }
export type ImageShareMode = keyof typeof shareModes
export type ImageSaveLocation = typeof imageLocations[number]
export const locationNames = { project:'项目目录', gallery:'集中图库', cloud:'公开图库' }
export const referenceNames = { project:'项目相对路径', gallery:'集中图库路径', cloud:'公开云端链接', inline:'文档内嵌' }
export type ImagePolicy = { saveLocations:ImageSaveLocation[]; referenceMode:keyof typeof referenceNames; shareMode:ImageShareMode }
export const defaultImagePolicy: ImagePolicy = { saveLocations:['project'], referenceMode:'project', shareMode:'mixed' }
export function validLocations(value:unknown): value is ImageSaveLocation[] {
  return Array.isArray(value) && value.length <= imageLocations.length && new Set(value).size === value.length &&
    value.every(item => imageLocations.includes(item))
}
