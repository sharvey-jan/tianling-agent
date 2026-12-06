import { describe, expect, it } from 'vitest'
import { decryptTeamPack, encryptTeamPack, packStats, type TeamPack } from '../src/utils/teamPack'
import { webdavFileUrl } from '../src/utils/webdav'

const pack: TeamPack = {
  app: 'tianling',
  kind: 'team-pack',
  version: 1,
  createdAt: '2026-12-06T00:00:00.000Z',
  data: {
    'rag:index': JSON.stringify({ docs: [{}, {}] }),
    skillpacks: JSON.stringify([{ name: '周报' }]),
    workflows: JSON.stringify([{ name: '整理资料' }]),
  },
}

describe('团队知识包加解密', () => {
  it('同一口令可还原，密文不含明文', async () => {
    const text = await encryptTeamPack(pack, 'secret-123')
    expect(text).not.toContain('skillpacks')
    expect(text).not.toContain('周报')
    const back = await decryptTeamPack(text, 'secret-123')
    expect(back.data).toEqual(pack.data)
  })

  it('统计知识包规模', async () => {
    const back = await decryptTeamPack(await encryptTeamPack(pack, 'secret-123'), 'secret-123')
    expect(packStats(back)).toEqual({ docs: 2, skills: 1, workflows: 1 })
  })

  it('错误口令给出可读提示', async () => {
    const text = await encryptTeamPack(pack, 'secret-123')
    await expect(decryptTeamPack(text, 'wrong-456')).rejects.toThrow('口令不正确')
  })

  it('非知识包文件直接拒绝', async () => {
    await expect(decryptTeamPack('{"hello":1}', 'secret-123')).rejects.toThrow('不是有效的知识包')
  })
})

describe('WebDAV 地址拼接', () => {
  it('拼接服务地址、目录与文件名', () => {
    expect(webdavFileUrl({ baseUrl: 'https://dav.example.com/dav/', username: '', password: '', dir: '/team/' }, 'a.tlpack')).toBe(
      'https://dav.example.com/dav/team/a.tlpack',
    )
  })

  it('目录为空时不产生多余斜杠', () => {
    expect(webdavFileUrl({ baseUrl: 'https://dav.example.com/dav', username: '', password: '', dir: '' }, 'a.tlpack')).toBe(
      'https://dav.example.com/dav/a.tlpack',
    )
  })
})
