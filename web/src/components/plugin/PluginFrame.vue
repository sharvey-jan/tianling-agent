<script setup lang="ts">
/**
 * html 型插件的运行容器：用 sandbox="allow-scripts" 的 iframe（无同源权限）加载 sanitized HTML。
 * 桥接脚本必须注入到插件自身脚本之前，否则插件解析期调用 window.tianlingPlugin 会报 undefined；
 * 父窗口只接受来自本 iframe contentWindow 的消息，且 permission 由父窗口按 manifest 判定。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createMessageHandler } from '../../plugins/bridge'
import { injectBridge } from '../../plugins/frame'
import { sanitizeHtml } from '../../plugins/validate'
import type { PluginManifest, PluginUI } from '../../plugins/types'
import { theme } from '../../utils/theme'

const props = defineProps<{ pluginId: string; manifest: PluginManifest; ui: PluginUI }>()

const frame = ref<HTMLIFrameElement | null>(null)
let removeListener: (() => void) | null = null

const height = computed(() => props.ui.height ?? 360)
const frameStyle = computed(() => ({ height: `${height.value}px` }))

/**
 * 桥接脚本：暴露 window.tianlingPlugin，每个方法通过 postMessage 请求父窗口执行，
 * 按 requestId 匹配 Promise；消息格式与父窗口处理器一致（__tlPlugin: 1）。
 * 权限不由脚本判定：父窗口按 manifest.permissions 校验后决定放行或返回 error。
 * 必须注入到插件脚本之前（见 injectBridge），保证插件脚本执行时 API 已存在。
 */
function bridgeScript(pluginId: string, initialTheme: string): string {
  return [
    '<script>',
    '(function () {',
    '  document.documentElement.setAttribute("data-theme", ' + JSON.stringify(initialTheme) + ');',
    '  window.addEventListener("message", function (ev) {',
    '    var d = ev.data;',
    '    if (d && d.__tlTheme === 1 && (d.theme === "dark" || d.theme === "light")) {',
    '      document.documentElement.setAttribute("data-theme", d.theme);',
    '    }',
    '  });',
    '  var pluginId = ' + JSON.stringify(pluginId) + ';',
    '  var seq = 0;',
    '  var pending = {};',
    '  function call(method, params) {',
    '    return new Promise(function (resolve, reject) {',
    "      var requestId = pluginId + ':' + (++seq);",
    '      pending[requestId] = { resolve: resolve, reject: reject };',
    "      parent.postMessage({ __tlPlugin: 1, pluginId: pluginId, requestId: requestId, method: method, params: params || {} }, '*');",
    '    });',
    '  }',
    "  window.addEventListener('message', function (ev) {",
    '    var d = ev.data;',
    "    if (!d || d.__tlPlugin !== 1 || !d.requestId || !pending[d.requestId]) return;",
    '    var p = pending[d.requestId];',
    '    delete pending[d.requestId];',
    '    if (d.ok) p.resolve(d.data);',
    "    else p.reject(new Error(d.error || '插件调用失败'));",
    '  });',
    '  window.tianlingPlugin = {',
    '    pluginId: pluginId,',
    '    storage: {',
    "      get: function (k) { return call('storage.get', { key: k }); },",
    "      set: function (k, v) { return call('storage.set', { key: k, value: v }); },",
    "      remove: function (k) { return call('storage.remove', { key: k }); }",
    '    },',
    "    skills: { list: function () { return call('skills.list', {}); } },",
    '    kb: {',
    "      search: function (q, k) {",
    "        if (q && typeof q === 'object') return call('kb.search', { query: q.query, topK: q.topK });",
    "        return call('kb.search', { query: q, topK: k });",
    '      },',
    "      ingest: function (a, b) {",
    "        if (a && typeof a === 'object') return call('kb.ingest', { title: a.name || a.title, text: a.text });",
    "        return call('kb.ingest', { title: a, text: b });",
    '      }',
    '    },',
    '    mcp: {',
    "      list: function () { return call('mcp.list', {}); },",
    "      set: function (s) {",
    "        var servers = (s && !Array.isArray(s) && s.servers) ? s.servers : s;",
    "        return call('mcp.set', { servers: servers });",
    '      }',
    '    },',
    '    chat: {',
    "      insert: function (a, b) {",
    "        if (a && typeof a === 'object') return call('chat.insert', { text: a.text, submit: !!a.submit });",
    "        return call('chat.insert', { text: a, submit: !!b });",
    '      },',
    "      send: function (a) {",
    "        if (a && typeof a === 'object') return call('chat.send', { text: a.text });",
    "        return call('chat.send', { text: a });",
    '      }',
    '    },',
    "    notify: function (m) {",
    "      var msg = (m && typeof m === 'object') ? m.message : m;",
    "      return call('notify', { message: msg });",
    '    },',
    "    layout: { set: function (layout) { return call('layout.set', layout || {}); } },",
    '    fs: {',
    "      read: function (p) { return call('fs.read', { path: p }); },",
    "      write: function (p, c) {",
    "        if (p && typeof p === 'object') return call('fs.write', { path: p.path, content: p.content });",
    "        return call('fs.write', { path: p, content: c });",
    '      },',
    "      list: function (p) {",
    "        var path = (p && typeof p === 'object') ? p.path : p;",
    "        return call('fs.list', { path: path || '' });",
    '      },',
    "      remove: function (p) { return call('fs.remove', { path: p }); }",
    '    },',
    "    net: { fetch: function (req) { return call('net.fetch', req || {}); } },",
    '    tasks: {',
    "      list: function () { return call('tasks.list', {}); },",
    "      create: function (task) { return call('tasks.create', { task: task }); },",
    "      update: function (id, patch) {",
    "        if (id && typeof id === 'object') return call('tasks.update', id);",
    "        return call('tasks.update', Object.assign({ id: id }, patch || {}));",
    '      },',
    "      remove: function (id) { return call('tasks.remove', { id: id }); },",
    "      run: function (id) { return call('tasks.run', { id: id }); },",
    "      logs: function (id, limit) {",
    "        if (id && typeof id === 'object') return call('tasks.logs', id);",
    "        return call('tasks.logs', { id: id, limit: limit });",
    '      }',
    '    }',
    '  };',
    '})();',
    '<\/script>',
  ].join('\n')
}

const srcDoc = computed(() => {
  // 无同源权限，iframe 读不到宿主主题：首次渲染时写入 data-theme，后续切换靠 postMessage 同步
  const initialTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'
  return injectBridge(sanitizeHtml(props.ui.html ?? ''), bridgeScript(props.pluginId, initialTheme))
})

let stopThemeWatch: (() => void) | null = null

/** 同步宿主主题到插件 iframe（消息格式 __tlTheme: 1）。 */
function postTheme() {
  frame.value?.contentWindow?.postMessage({ __tlTheme: 1, theme: theme.value }, '*')
}

onMounted(() => {
  const handler = createMessageHandler({
    getManifest: () => props.manifest,
    isTrustedSource: (src) => !!frame.value && src === frame.value.contentWindow,
  })
  window.addEventListener('message', handler)
  removeListener = () => window.removeEventListener('message', handler)
  stopThemeWatch = watch(theme, postTheme)
})

onBeforeUnmount(() => {
  removeListener?.()
  removeListener = null
  stopThemeWatch?.()
  stopThemeWatch = null
})
</script>

<template>
  <iframe
    ref="frame"
    class="plugin-frame"
    sandbox="allow-scripts"
    referrerpolicy="no-referrer"
    :srcdoc="srcDoc"
    :style="frameStyle"
    :title="manifest.name"
    @load="postTheme"
  />
</template>

<style scoped>
.plugin-frame {
  display: block;
  width: 100%;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--panel);
}
</style>
