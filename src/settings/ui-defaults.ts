import type { InkChapterUiSettings } from './settings-model'

/**
 * 界面 / 文件夹树 默认值。
 *
 * `ribbon: false` = **保持 Typora 原生侧栏**：框架的 Ribbon 模式会隐藏 Typora 原生
 * 「文件 / 搜索 / 大纲」切页栏并改写侧栏布局；墨章只加自己的 `body` 类，由墨章
 * 命名空间的 CSS 恢复原生外观 —— **不写框架类、不改框架配置、不注册长期观察器**。
 * 用户可在设置页打开框架 Ribbon。
 */
export const DEFAULT_UI_SETTINGS: InkChapterUiSettings = {
  bodyTocVisible: true,
  bodyTocNumberingEnabled: true,
  fileTreeLocateFlash: true,
  emptyWorkspaceCreate: true,
  docViewMenu: {
    closeAll: true,
    copyAbsolute: true,
    copyRelative: true,
    revealTree: true,
    revealExplorer: true,
  },
  ribbon: false,
  codeBlockPreviewLines: 10,
  codeBlockAutoExpandOnEdit: true,
  diagnosticsEnabled: true,
  requireTitle: false,
  elevateHeadingIssues: true,
  diagnosticProfile: 'general',
  academicWidthPreset: 'standard',
  academicCustomWidthPx: 820,
}

/** 把可能不完整的 `ui` 配置按默认值补齐（纯函数，读取侧唯一权威）。 */
export function resolveUiSettings(
  raw: Partial<InkChapterUiSettings> | null | undefined,
): InkChapterUiSettings {
  const menu = raw?.docViewMenu
  return {
    ...(raw?.bodyTocOverrides && typeof raw.bodyTocOverrides === 'object' && !Array.isArray(raw.bodyTocOverrides)
      ? { bodyTocOverrides: Object.fromEntries(Object.entries(raw.bodyTocOverrides)
          .filter(([key, value]) => key && typeof value === 'boolean')) } : {}),
    bodyTocVisible:
      typeof raw?.bodyTocVisible === 'boolean' ? raw.bodyTocVisible : DEFAULT_UI_SETTINGS.bodyTocVisible,
    bodyTocNumberingEnabled:
      typeof raw?.bodyTocNumberingEnabled === 'boolean' ? raw.bodyTocNumberingEnabled : DEFAULT_UI_SETTINGS.bodyTocNumberingEnabled,
    fileTreeLocateFlash:
      typeof raw?.fileTreeLocateFlash === 'boolean' ? raw.fileTreeLocateFlash : DEFAULT_UI_SETTINGS.fileTreeLocateFlash,
    emptyWorkspaceCreate:
      typeof raw?.emptyWorkspaceCreate === 'boolean' ? raw.emptyWorkspaceCreate : DEFAULT_UI_SETTINGS.emptyWorkspaceCreate,
    docViewMenu: {
      closeAll: typeof menu?.closeAll === 'boolean' ? menu.closeAll : DEFAULT_UI_SETTINGS.docViewMenu.closeAll,
      copyAbsolute: typeof menu?.copyAbsolute === 'boolean' ? menu.copyAbsolute : DEFAULT_UI_SETTINGS.docViewMenu.copyAbsolute,
      copyRelative: typeof menu?.copyRelative === 'boolean' ? menu.copyRelative : DEFAULT_UI_SETTINGS.docViewMenu.copyRelative,
      revealTree: typeof menu?.revealTree === 'boolean' ? menu.revealTree : DEFAULT_UI_SETTINGS.docViewMenu.revealTree,
      revealExplorer: typeof menu?.revealExplorer === 'boolean' ? menu.revealExplorer : DEFAULT_UI_SETTINGS.docViewMenu.revealExplorer,
    },
    ribbon: typeof raw?.ribbon === 'boolean' ? raw.ribbon : DEFAULT_UI_SETTINGS.ribbon,
    codeBlockPreviewLines: raw?.codeBlockPreviewLines === 5 ? 5 : DEFAULT_UI_SETTINGS.codeBlockPreviewLines,
    codeBlockAutoExpandOnEdit:
      typeof raw?.codeBlockAutoExpandOnEdit === 'boolean'
        ? raw.codeBlockAutoExpandOnEdit
        : DEFAULT_UI_SETTINGS.codeBlockAutoExpandOnEdit,
    diagnosticsEnabled: raw?.diagnosticsEnabled !== false,
    requireTitle: raw?.requireTitle === true,
    elevateHeadingIssues: raw?.elevateHeadingIssues !== false,
    headingCheckOverrides: raw?.headingCheckOverrides,
    diagnosticProfile: raw?.diagnosticProfile === 'academic' || raw?.diagnosticProfile === 'lab-report'
      || raw?.diagnosticProfile === 'custom'
      ? raw.diagnosticProfile
      : DEFAULT_UI_SETTINGS.diagnosticProfile,
    academicWidthPreset: raw?.academicWidthPreset === 'narrow' || raw?.academicWidthPreset === 'wide'
      || raw?.academicWidthPreset === 'lab-report' || raw?.academicWidthPreset === 'custom'
      ? raw.academicWidthPreset
      : DEFAULT_UI_SETTINGS.academicWidthPreset,
    academicCustomWidthPx: typeof raw?.academicCustomWidthPx === 'number' && Number.isFinite(raw.academicCustomWidthPx)
      ? Math.round(raw.academicCustomWidthPx)
      : DEFAULT_UI_SETTINGS.academicCustomWidthPx,
  }
}
