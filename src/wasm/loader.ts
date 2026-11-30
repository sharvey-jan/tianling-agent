/** 加载并启动 Go WASM 智能体内核。 */
export async function loadWasm(): Promise<void> {
  const go = new window.Go()
  const resp = await fetch('/main.wasm')
  if (!resp.ok) {
    throw new Error(`main.wasm 加载失败 (HTTP ${resp.status})，请先运行编译脚本`)
  }
  const bytes = await resp.arrayBuffer()
  const { instance } = await WebAssembly.instantiate(bytes, go.importObject)
  // 内核以 select{} 常驻，go.run 的 Promise 永不完成，不能 await
  void go.run(instance)
  // 轮询等待内核完成 API 注册（window.tianling 就绪）
  const deadline = Date.now() + 15000
  while (!window.tianling) {
    if (Date.now() > deadline) {
      throw new Error('智能体内核启动超时（15s），请查看浏览器控制台')
    }
    await new Promise((r) => setTimeout(r, 100))
  }
}
