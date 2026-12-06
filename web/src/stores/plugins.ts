/**
 * 插件状态仓库：负责安装/更新/启停/删除、内置模板、布局持久化，以及供宿主消费的 getters
 * （navPages / floating / composerActions / messageActions，均附带 pluginId）。
 *
 * 持久化键：'plugins'（已安装列表）、'plugins:layout'（布局）；加载时逐项用 validateManifest
 * 复核，非法项静默丢弃，损坏 JSON 直接忽略以兼容旧数据。
 *
 * 副作用：applyLayout 直接写根元素 CSS 变量（--sidebar-w / --chat-content-w / --seal 等），
 * accent 覆盖 --seal 与 --seal-strong，清除时移除变量恢复主题默认。
 */
import { defineStore } from 'pinia'
import { kvGet, kvSet } from '../wasm/idb'
import { clampLayout, type PluginLayout } from '../plugins/layout'
import { validateManifest } from '../plugins/validate'
import type {
  PluginComposerAction,
  PluginEntry,
  PluginFloating,
  PluginManifest,
  PluginMessageAction,
  PluginNavPage,
} from '../plugins/types'

const ITEMS_KEY = 'plugins'
const LAYOUT_KEY = 'plugins:layout'

const WEEKLY_TEMPLATE = [
  '请帮我整理本周周报，按下面结构补充：',
  '## 本周工作总结',
  '1. ',
  '2. ',
  '## 重点项目进展',
  '- 项目 / 进度 / 关键数据',
  '## 问题与风险',
  '- ',
  '## 下周工作计划',
  '1. ',
  '2. ',
].join('\n')

const BUILTIN_PLUGINS: PluginManifest[] = [
  {
    id: 'builtin.sticky-note',
    name: '灵感便签',
    version: '1.0.0',
    description: '随手记下灵感，一键写入对话框输入框。',
    author: '天灵',
    icon: 'sparkles',
    permissions: ['chat:insert'],
    contributes: {
      floating: [
        {
          id: 'sticky-note',
          title: '灵感便签',
          width: 320,
          height: 340,
          ui: {
            type: 'blocks',
            height: 340,
            blocks: [
              { type: 'text', text: '随手记下灵感，点击按钮写入输入框。' },
              { type: 'input', id: 'note', label: '便签内容', placeholder: '写点什么…', multiline: true },
              {
                type: 'row',
                blocks: [
                  {
                    type: 'button',
                    label: '写入输入框',
                    variant: 'primary',
                    action: { type: 'insertText', text: '{{input:note}}' },
                  },
                ],
              },
            ],
          },
        },
      ],
    },
  },
  {
    id: 'builtin.weekly-report',
    name: '周报模板',
    version: '1.0.0',
    description: '一键在输入框填入周报骨架，按需补充内容。',
    author: '天灵',
    icon: 'list',
    permissions: ['chat:insert'],
    contributes: {
      composerActions: [
        {
          id: 'weekly-template',
          label: '周报模板',
          icon: 'list',
          action: { type: 'insertText', text: WEEKLY_TEMPLATE },
        },
      ],
    },
  },
  {
    id: 'builtin.pomodoro',
    name: '番茄钟',
    version: '1.0.0',
    description: '悬浮窗专注计时：25 分钟倒计时，结束自动提醒。',
    author: '天灵',
    icon: 'clock',
    permissions: ['notify'],
    contributes: {
      floating: [
        {
          id: 'pomodoro',
          title: '番茄钟',
          width: 300,
          height: 268,
          ui: {
            type: 'html',
            height: 236,
            html: `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
body{margin:0;padding:14px;font:13px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f1b15;background:linear-gradient(160deg,#fffdf8,#f6efe2)}
h3{margin:0;font-size:14px}
.sub{color:#8a7f6c;font-size:11px;margin:2px 0 10px}
.time{font:600 42px/1 ui-monospace,Consolas,monospace;text-align:center;letter-spacing:1px;color:#c0351f;margin:8px 0 4px}
.state{text-align:center;color:#8a7f6c;font-size:12px;margin-bottom:12px}
.row{display:flex;gap:8px}
button{flex:1;padding:8px 0;border:0;border-radius:9px;background:#c0351f;color:#fff;font-size:13px;cursor:pointer}
button.ghost{background:#efe6d6;color:#5c5346}
</style></head><body>
<h3>番茄钟</h3>
<p class="sub">专注 25 分钟，结束自动提醒。</p>
<div id="t" class="time">25:00</div>
<div id="s" class="state">准备开始</div>
<div class="row"><button id="start">开始专注</button><button id="reset" class="ghost">重置</button></div>
<script>
var total=25*60,left=total,timer=null;
var t=document.getElementById('t'),s=document.getElementById('s');
function fmt(n){var m=Math.floor(n/60),x=n%60;return (m<10?'0':'')+m+':'+(x<10?'0':'')+x}
function paint(){t.textContent=fmt(left)}
function tick(){left--;if(left<=0){clearInterval(timer);timer=null;left=0;paint();s.textContent='专注结束';document.getElementById('start').textContent='开始专注';try{window.tianlingPlugin.notify({message:'番茄钟：25 分钟专注完成，起来活动一下'})}catch(e){}return}paint()}
document.getElementById('start').onclick=function(){var b=this;if(timer){clearInterval(timer);timer=null;b.textContent='继续专注';s.textContent='已暂停'}else{timer=setInterval(tick,1000);b.textContent='暂停';s.textContent='专注中…'}};
document.getElementById('reset').onclick=function(){clearInterval(timer);timer=null;left=total;paint();s.textContent='准备开始';document.getElementById('start').textContent='开始专注'};
paint();
</script></body></html>`,
          },
        },
      ],
    },
  },
  {
    id: 'builtin.kb-quick',
    name: '知识库速查',
    version: '1.0.0',
    description: '悬浮窗直接检索本地知识库，显示命中片段与相关度。',
    author: '天灵',
    icon: 'database',
    permissions: ['kb:search'],
    contributes: {
      floating: [
        {
          id: 'kb-quick',
          title: '知识库速查',
          width: 360,
          height: 440,
          ui: {
            type: 'html',
            height: 408,
            html: `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
body{margin:0;padding:12px;font:13px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f1b15;background:#faf8f3}
h3{margin:0 0 8px;font-size:14px}
.row{display:flex;gap:6px}
input{flex:1;padding:7px 9px;border:1px solid #d9cfba;border-radius:8px;font-size:13px;background:#fff}
button{padding:7px 12px;border:0;border-radius:8px;background:#c0351f;color:#fff;cursor:pointer;font-size:13px}
button:disabled{opacity:.5}
#list{margin-top:10px;display:flex;flex-direction:column;gap:8px;max-height:330px;overflow:auto}
.hit{background:#fff;border:1px solid #eee3d0;border-radius:9px;padding:8px 10px}
.hit b{font-size:11px;color:#c0351f;font-weight:600}
.hit p{margin:4px 0 0;color:#5c5346;white-space:pre-wrap;word-break:break-word}
.empty{color:#8a8071;font-size:12px;margin-top:12px}
</style></head><body>
<h3>知识库速查</h3>
<div class="row"><input id="q" placeholder="输入关键词，如 青鸾引擎"><button id="go">检索</button></div>
<div id="list"><div class="empty">输入关键词后检索本地知识库。</div></div>
<script>
var q=document.getElementById('q'),go=document.getElementById('go'),list=document.getElementById('list');
async function run(){
  var v=q.value.trim(); if(!v) return;
  go.disabled=true; list.innerHTML='<div class="empty">检索中…</div>';
  try{
    var hits=await window.tianlingPlugin.kb.search({query:v,topK:5});
    if(!hits.length){list.innerHTML='<div class="empty">没有命中片段。</div>';return}
    list.innerHTML='';
    hits.forEach(function(h){
      var d=document.createElement('div'); d.className='hit';
      var b=document.createElement('b');
      b.textContent=Math.round((h.score||0)*100)+'% · '+(typeof h.doc==='string'&&h.doc?h.doc:'知识库');
      var p=document.createElement('p'); p.textContent=h.text||'';
      d.appendChild(b); d.appendChild(p); list.appendChild(d);
    });
  }catch(e){list.innerHTML='<div class="empty">检索失败：'+e.message+'</div>'}
  finally{go.disabled=false}
}
go.onclick=run;
q.addEventListener('keydown',function(e){if(e.key==='Enter')run()});
</script></body></html>`,
          },
        },
      ],
    },
  },
  {
    id: 'builtin.mcp-panel',
    name: 'MCP 面板',
    version: '1.0.0',
    description: '侧栏页面读取并维护 MCP 服务器配置，无需进入设置。',
    author: '天灵',
    icon: 'terminal',
    permissions: ['mcp:read', 'mcp:write'],
    contributes: {
      navPages: [
        {
          id: 'mcp',
          title: 'MCP 面板',
          icon: 'terminal',
          ui: {
            type: 'html',
            height: 520,
            html: `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
body{margin:0;padding:18px;font:13px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f1b15;background:#faf8f3}
h3{margin:0;font-size:15px}
.sub{color:#8a7f6c;font-size:12px;margin:2px 0 14px}
.srv{display:flex;align-items:center;gap:10px;background:#fff;border:1px solid #eee3d0;border-radius:10px;padding:10px 12px;margin-bottom:8px}
.srv b{font-size:13px}
.url{color:#8a8071;font-size:11px;word-break:break-all}
.srv .del{margin-left:auto;background:#efe6d6;color:#8a3a2a;border:0;border-radius:8px;padding:5px 10px;cursor:pointer;font-size:12px}
.empty{color:#8a8071;font-size:12px;margin:10px 0}
.add{display:flex;gap:8px;margin-top:14px;flex-wrap:wrap}
.add input{flex:1;min-width:140px;padding:8px 10px;border:1px solid #d9cfba;border-radius:8px;font-size:13px;background:#fff}
.add button{padding:8px 16px;border:0;border-radius:8px;background:#c0351f;color:#fff;cursor:pointer;font-size:13px}
.msg{color:#0a5c40;font-size:12px;margin-top:8px;min-height:16px}
</style></head><body>
<h3>MCP 服务器</h3>
<p class="sub">读取并维护设置中的 MCP 服务列表，保存后立即写入配置。</p>
<div id="list"></div>
<div class="add"><input id="n" placeholder="名称，如 files"><input id="u" placeholder="SSE 地址 https://..."><button id="save">添加</button></div>
<div id="msg" class="msg"></div>
<script>
var list=document.getElementById('list'),msg=document.getElementById('msg'),servers=[];
function esc(x){return String(x==null?'':x).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function render(){
  if(!servers.length){list.innerHTML='<div class="empty">还没有配置 MCP 服务。</div>';return}
  list.innerHTML=servers.map(function(s,i){return '<div class="srv"><div><b>'+esc(s.name)+'</b><div class="url">'+esc(s.url||'')+'</div></div><button class="del" data-i="'+i+'">删除</button></div>'}).join('');
  Array.prototype.forEach.call(list.querySelectorAll('.del'),function(b){
    b.onclick=function(){servers.splice(Number(b.getAttribute('data-i')),1);save()};
  });
}
async function load(){try{servers=await window.tianlingPlugin.mcp.list();render()}catch(e){msg.textContent='读取失败：'+e.message}}
async function save(){
  try{await window.tianlingPlugin.mcp.set({servers:servers});render();msg.textContent='已保存';setTimeout(function(){msg.textContent=''},1500)}
  catch(e){msg.textContent='保存失败：'+e.message}
}
document.getElementById('save').onclick=function(){
  var n=document.getElementById('n'),u=document.getElementById('u');
  if(!n.value.trim()){msg.textContent='请填写名称';return}
  servers.push({name:n.value.trim(),url:u.value.trim()}); n.value=''; u.value=''; save();
};
load();
</script></body></html>`,
          },
        },
      ],
    },
  },
  {
    id: 'builtin.reading-mode',
    name: '沉浸阅读',
    version: '1.0.0',
    description: '一键切换宽屏阅读、紧凑布局或恢复默认，调节侧栏与内容宽度。',
    author: '天灵',
    icon: 'book',
    permissions: ['layout'],
    contributes: {
      navPages: [
        {
          id: 'reading',
          title: '沉浸阅读',
          icon: 'book',
          ui: {
            type: 'blocks',
            blocks: [
              { type: 'heading', text: '阅读布局', level: 2 },
              { type: 'text', text: '选择一种布局：宽屏适合长文稿，紧凑适合小屏，默认恢复原始比例。' },
              { type: 'divider' },
              {
                type: 'row',
                blocks: [
                  {
                    type: 'button',
                    label: '宽屏阅读',
                    variant: 'primary',
                    action: { type: 'setLayout', sidebarWidth: 210, contentWidth: 1240, sidebarCollapsed: false },
                  },
                  {
                    type: 'button',
                    label: '紧凑布局',
                    action: { type: 'setLayout', sidebarWidth: 200, contentWidth: 860, sidebarCollapsed: false },
                  },
                ],
              },
              {
                type: 'row',
                blocks: [
                  {
                    type: 'button',
                    label: '折叠侧栏',
                    action: { type: 'setLayout', sidebarCollapsed: true },
                  },
                  {
                    type: 'button',
                    label: '恢复默认',
                    action: { type: 'setLayout', sidebarWidth: 232, contentWidth: 1000, sidebarCollapsed: false },
                  },
                ],
              },
              { type: 'divider' },
              { type: 'text', text: '布局改动会立即生效并持久保存；插件停用后可通过此处恢复默认。' },
            ],
          },
        },
      ],
    },
  },
  {
    id: 'builtin.wallpaper',
    name: '页面背景',
    version: '1.0.1',
    description: '选择本地图片或填写图片链接作为页面背景，支持透明度调节与一键恢复默认。',
    author: '天灵',
    icon: 'wand',
    permissions: ['layout'],
    contributes: {
      navPages: [
        {
          id: 'wallpaper',
          title: '页面背景',
          icon: 'wand',
          ui: {
            type: 'html',
            height: 430,
            html: `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box}
:root{color-scheme:light;--w-bg:#faf8f3;--w-text:#1f1b15;--w-sub:#8a7f6c;--w-border:#d9cfba;--w-field:#fff;--w-ghost-bg:#efe6d6;--w-ghost-fg:#5c5346;--w-file-border:#c9bda6;--w-msg:#0a5c40}
:root[data-theme=dark]{color-scheme:dark;--w-bg:#1c1c1e;--w-text:#ececee;--w-sub:#9a9ca3;--w-border:#3c3c40;--w-field:#252527;--w-ghost-bg:#2d2d30;--w-ghost-fg:#d6d6db;--w-file-border:#4a4a50;--w-msg:#8fe0bd}
body{margin:0;padding:18px;font:13px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--w-text);background:var(--w-bg)}
h3{margin:0;font-size:15px}
.sub{color:var(--w-sub);font-size:12px;margin:2px 0 14px}
input[type=text]{width:100%;padding:8px 10px;border:1px solid var(--w-border);border-radius:8px;font-size:13px;background:var(--w-field);color:var(--w-text)}
input[type=text]::placeholder{color:var(--w-sub)}
.row{display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap}
button{padding:8px 16px;border:0;border-radius:8px;background:#c0351f;color:#fff;cursor:pointer;font-size:13px}
button.ghost{background:var(--w-ghost-bg);color:var(--w-ghost-fg)}
.file{display:inline-block;margin-bottom:12px;padding:8px 14px;border:1px dashed var(--w-file-border);border-radius:8px;cursor:pointer;color:var(--w-ghost-fg);background:var(--w-field)}
.file input{display:none}
label.op{display:flex;align-items:center;gap:8px;margin-top:14px;color:var(--w-ghost-fg);font-size:12px}
label.op input{flex:1}
.msg{min-height:18px;margin:10px 0 0;font-size:12px;color:var(--w-msg)}
</style></head><body>
<h3>页面背景</h3>
<p class="sub">本地图片会自动压缩到 1920px 以内；也可直接填写图片链接。背景立即生效并持久保存。</p>
<label class="file">选择本地图片<input id="file" type="file" accept="image/*"></label>
<input id="url" type="text" placeholder="或粘贴图片链接 https://…">
<label class="op">透明度<input id="op" type="range" min="10" max="100" value="60"><span id="opv">60%</span></label>
<div class="row"><button id="apply">应用背景</button><button id="clear" class="ghost">恢复默认</button></div>
<p id="msg" class="msg"></p>
<script>
var file=document.getElementById('file'),url=document.getElementById('url'),op=document.getElementById('op'),opv=document.getElementById('opv'),msg=document.getElementById('msg');
var picked='';
file.onchange=function(){
  var f=file.files&&file.files[0]; if(!f) return;
  if(!/^image[/]/.test(f.type)){msg.textContent='请选择图片文件';return}
  msg.textContent='正在处理图片…';
  var r=new FileReader();
  r.onload=function(){
    var img=new Image();
    img.onload=function(){
      var max=1920,w=img.width,h=img.height;
      if(w>max||h>max){var s=Math.min(max/w,max/h);w=Math.round(w*s);h=Math.round(h*s)}
      var c=document.createElement('canvas');c.width=w;c.height=h;
      c.getContext('2d').drawImage(img,0,0,w,h);
      picked=c.toDataURL('image/jpeg',0.82);
      url.value='';
      msg.textContent='已选择图片 '+w+'×'+h+'，点击「应用背景」';
    };
    img.onerror=function(){msg.textContent='图片读取失败'};
    img.src=String(r.result);
  };
  r.onerror=function(){msg.textContent='读取文件失败'};
  r.readAsDataURL(f);
};
op.oninput=function(){opv.textContent=op.value+'%'};
document.getElementById('apply').onclick=function(){
  var src=picked||url.value.trim();
  if(!src){msg.textContent='请先选择本地图片或填写图片链接';return}
  window.tianlingPlugin.layout.set({backgroundImage:src,backgroundOpacity:Number(op.value)/100})
    .then(function(){msg.textContent='背景已应用'})
    .catch(function(e){msg.textContent='设置失败：'+e.message});
};
document.getElementById('clear').onclick=function(){
  picked='';url.value='';file.value='';
  window.tianlingPlugin.layout.set({backgroundImage:'',backgroundOpacity:0})
    .then(function(){msg.textContent='已恢复默认背景'})
    .catch(function(e){msg.textContent='设置失败：'+e.message});
};
</script></body></html>`,
          },
        },
      ],
    },
  },
  {
    id: 'builtin.digest',
    name: '要点提炼',
    version: '1.0.0',
    description: '在助手回复上点一下，把「提炼要点」的指令和原文填入输入框。',
    author: '天灵',
    icon: 'wand',
    permissions: ['chat:insert'],
    contributes: {
      messageActions: [
        {
          id: 'digest',
          label: '提炼要点',
          icon: 'wand',
          action: {
            type: 'insertText',
            text: '请提炼以下内容的要点，输出不超过 3 条中文要点，保留关键数据：\n\n{{message}}',
          },
        },
      ],
    },
  },
]

/** 内置示例插件（每次返回深拷贝，调用方可安全安装/修改）。 */
export function builtinPlugins(): PluginManifest[] {
  return JSON.parse(JSON.stringify(BUILTIN_PLUGINS)) as PluginManifest[]
}

export const usePluginStore = defineStore('plugins', {
  state: () => ({
    items: [] as PluginEntry[],
    layout: {} as PluginLayout,
    loaded: false,
  }),
  getters: {
    enabledItems(state): PluginEntry[] {
      return state.items.filter((e) => e.enabled)
    },
    enabledManifests(): PluginManifest[] {
      return this.enabledItems.map((e) => e.manifest)
    },
    navPages(): Array<PluginNavPage & { pluginId: string }> {
      return this.enabledItems.flatMap((e) =>
        (e.manifest.contributes.navPages ?? []).map((page) => ({ ...page, pluginId: e.manifest.id })),
      )
    },
    floating(): Array<PluginFloating & { pluginId: string }> {
      return this.enabledItems.flatMap((e) =>
        (e.manifest.contributes.floating ?? []).map((item) => ({ ...item, pluginId: e.manifest.id })),
      )
    },
    composerActions(): Array<PluginComposerAction & { pluginId: string }> {
      return this.enabledItems.flatMap((e) =>
        (e.manifest.contributes.composerActions ?? []).map((item) => ({ ...item, pluginId: e.manifest.id })),
      )
    },
    messageActions(): Array<PluginMessageAction & { pluginId: string }> {
      return this.enabledItems.flatMap((e) =>
        (e.manifest.contributes.messageActions ?? []).map((item) => ({ ...item, pluginId: e.manifest.id })),
      )
    },
  },
  actions: {
    /** 载入已安装插件与布局：非法条目静默丢弃，损坏数据整体忽略，失败不阻断启动。 */
    async load() {
      if (this.loaded) return
      this.loaded = true
      try {
        const raw = await kvGet(ITEMS_KEY)
        if (raw) {
          const data = JSON.parse(raw)
          const list = Array.isArray(data) ? data : data?.items
          if (Array.isArray(list)) {
            const out: PluginEntry[] = []
            for (const item of list) {
              const entry = item as Partial<PluginEntry> | null
              const res = validateManifest(entry?.manifest)
              if (!res.ok) continue
              out.push({
                manifest: res.manifest,
                enabled: entry?.enabled !== false,
                builtin: !!entry?.builtin,
                installedAt: Number(entry?.installedAt) || Date.now(),
              })
            }
            this.items = out
          }
        }
      } catch {
        // 损坏数据忽略
      }
      try {
        const raw = await kvGet(LAYOUT_KEY)
        if (raw) {
          const data = JSON.parse(raw)
          if (data && typeof data === 'object' && !Array.isArray(data)) {
            this.layout = clampLayout(data as PluginLayout)
          }
        }
      } catch {
        // 损坏数据忽略
      }
    },

    async persist() {
      try {
        await kvSet(ITEMS_KEY, JSON.stringify(this.items))
      } catch {
        // 配额不足时不阻断使用
      }
    },

    async persistLayout() {
      try {
        await kvSet(LAYOUT_KEY, JSON.stringify(this.layout))
      } catch {
        // 配额不足时不阻断使用
      }
    },

    /** 安装/更新插件（按 id upsert）；校验失败抛中文错误。 */
    async install(raw: string | PluginManifest): Promise<PluginManifest> {
      const res = validateManifest(raw)
      if (!res.ok) throw new Error(res.error)
      const manifest = res.manifest
      const idx = this.items.findIndex((e) => e.manifest.id === manifest.id)
      if (idx >= 0) {
        const old = this.items[idx]
        this.items[idx] = {
          manifest,
          enabled: true,
          builtin: old.builtin,
          installedAt: old.installedAt || Date.now(),
        }
      } else {
        this.items.unshift({ manifest, enabled: true, installedAt: Date.now() })
      }
      await this.persist()
      return manifest
    },

    remove(id: string) {
      this.items = this.items.filter((e) => e.manifest.id !== id)
      void this.persist()
    },

    toggle(id: string) {
      const entry = this.items.find((e) => e.manifest.id === id)
      if (!entry) return
      entry.enabled = !entry.enabled
      void this.persist()
    },

    export(id: string): string {
      const entry = this.items.find((e) => e.manifest.id === id)
      if (!entry) throw new Error('插件不存在或已移除')
      return JSON.stringify(entry.manifest, null, 2)
    },

    /** 合并布局并持久化（undefined 字段视为不修改）。 */
    setLayout(partial: PluginLayout) {
      const next: Record<string, unknown> = { ...this.layout }
      for (const key of [
        'sidebarWidth', 'contentWidth', 'accent', 'sidebarCollapsed',
        'backgroundImage', 'backgroundOpacity',
      ] as const) {
        const value = partial[key]
        if (value !== undefined) next[key] = value
      }
      this.layout = clampLayout(next as PluginLayout)
      void this.persistLayout()
    },

    /**
     * 把布局写入根元素 CSS 变量：写入前先 clampLayout（侧栏 200–400px、内容 760–1400px）；
     * 字段缺失时移除对应变量恢复主题默认；accent 同时覆盖 --seal 与 --seal-strong，清除时一并移除；
     * backgroundImage 写入 --app-bg-image（url 包裹）与 --app-bg-opacity，清除时一并移除。
     */
    applyLayout() {
      if (typeof document === 'undefined') return
      const layout = clampLayout(this.layout)
      this.layout = layout
      const root = document.documentElement
      if (layout.sidebarWidth !== undefined) root.style.setProperty('--sidebar-w', `${layout.sidebarWidth}px`)
      else root.style.removeProperty('--sidebar-w')
      if (layout.contentWidth !== undefined) root.style.setProperty('--chat-content-w', `${layout.contentWidth}px`)
      else root.style.removeProperty('--chat-content-w')
      if (layout.accent) {
        root.style.setProperty('--seal', layout.accent)
        root.style.setProperty('--seal-strong', layout.accent)
      } else {
        root.style.removeProperty('--seal')
        root.style.removeProperty('--seal-strong')
      }
      if (layout.backgroundImage) {
        // 去掉引号与换行，避免拼进 url("...") 时破坏语法
        const src = layout.backgroundImage.replace(/["\\\r\n]/g, '')
        root.style.setProperty('--app-bg-image', `url("${src}")`)
        root.style.setProperty('--app-bg-opacity', String(layout.backgroundOpacity ?? 1))
      } else {
        root.style.removeProperty('--app-bg-image')
        root.style.removeProperty('--app-bg-opacity')
      }
    },

  },
})
