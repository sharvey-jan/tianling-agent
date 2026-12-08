/** 皮肤目录：只改变强调色与底色，不影响功能数据。 */
export interface Skin {
  id: string
  name: string
  desc: string
  /** 色板预览：强调色、浅色底、深色底 */
  swatch: [string, string, string]
}

export const SKINS: Skin[] = [
  {
    id: 'ink',
    name: '朱砂',
    desc: '宣纸、墨字与印泥，经典端墨',
    swatch: ['#c0351f', '#f6f6f7', '#131314'],
  },
  {
    id: 'celadon',
    name: '青瓷',
    desc: '青绿釉色，安静克制',
    swatch: ['#2f7d6d', '#f4f7f6', '#101514'],
  },
  {
    id: 'indigo',
    name: '黛蓝',
    desc: '远山黛色，清爽沉稳',
    swatch: ['#2f5f9e', '#f4f6fa', '#0f1218'],
  },
  {
    id: 'gold',
    name: '鎏金',
    desc: '暖金与深褐，适合长时间阅读',
    swatch: ['#9a6b16', '#faf7f1', '#14120e'],
  },
  {
    id: 'mauve',
    name: '藕荷',
    desc: '柔紫灰调，轻盈不甜腻',
    swatch: ['#8a5b87', '#f8f5f8', '#141015'],
  },
]

export const DEFAULT_SKIN = 'ink'

export type SkinId = (typeof SKINS)[number]['id']

export function isSkinId(v: unknown): v is SkinId {
  return typeof v === 'string' && SKINS.some((s) => s.id === v)
}
