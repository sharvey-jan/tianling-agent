import { defineStore } from 'pinia'
import { api, type KbDoc, type KbStats, type RagHit } from '../api/tianling'
import { useToastStore } from './toast'
import { extractPdfText } from '../utils/pdf'

/** 本地知识库状态：文档列表、摄取进度、检索测试。 */
export const useKbStore = defineStore('kb', {
  state: () => ({
    docs: [] as KbDoc[],
    stats: null as KbStats | null,
    ingesting: false,
    ingestCurrent: '',
    ingestDone: 0,
    ingestTotal: 0,
    searchQuery: '',
    searchHits: [] as RagHit[],
    searching: false,
  }),
  actions: {
    refresh() {
      try {
        this.docs = api.ragList()
        this.stats = api.ragStats()
      } catch {
        // 内核未就绪时静默跳过（面板挂载早于内核启动）
      }
    },
    async ingestFiles(files: File[]) {
      const toast = useToastStore()
      if (!files.length || this.ingesting) return
      this.ingesting = true
      this.ingestDone = 0
      this.ingestTotal = files.length
      let ok = 0
      try {
        for (const f of files) {
          this.ingestCurrent = f.name
          try {
            if (f.name.toLowerCase().endsWith('.pdf')) {
              // PDF：前端 pdf.js 逐页抽取文本后走 ingestText 通道
              await api.ingestText(
                f.name,
                await extractPdfText(f, (p, t) => {
                  this.ingestCurrent = `${f.name} · 第 ${p}/${t} 页`
                }),
              )
            } else {
              const buf = new Uint8Array(await f.arrayBuffer())
              await api.ingestDoc(f.name, buf)
            }
            ok++
          } catch (e) {
            toast.error(`「${f.name}」摄取失败: ${(e as Error).message}`)
          }
          this.ingestDone++
        }
        this.refresh()
        if (ok > 0) toast.success(`已索引 ${ok} 个文档（本地完成，未上传）`)
      } finally {
        this.ingesting = false
        this.ingestCurrent = ''
      }
    },
    async reembed() {
      const toast = useToastStore()
      this.ingesting = true
      this.ingestTotal = 0
      try {
        const n = await api.reembed((done, total) => {
          this.ingestDone = done
          this.ingestTotal = total
          this.ingestCurrent = '向量化分块'
        })
        this.refresh()
        toast.success(`已为 ${n} 个分块补充向量`)
      } catch (e) {
        toast.error((e as Error).message)
      } finally {
        this.ingesting = false
      }
    },
    async removeDoc(id: string) {
      const toast = useToastStore()
      if (api.ragDelete(id)) {
        this.refresh()
        toast.success('文档已移除')
      } else {
        toast.error('移除失败')
      }
    },
    async search() {
      const toast = useToastStore()
      const q = this.searchQuery.trim()
      if (!q) return
      this.searching = true
      try {
        this.searchHits = await api.ragSearch(q, 5)
        if (!this.searchHits.length) toast.info('未检索到相关内容')
      } finally {
        this.searching = false
      }
    },
  },
})
