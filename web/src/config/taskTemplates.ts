/** 首页场景模板：点击后填入输入框，用户补充细节再发送，不自动产生 token 消耗。 */
export interface TaskTemplate {
  title: string
  desc: string
  prompt: string
}

export const CHAT_TEMPLATES: TaskTemplate[] = [
  {
    title: '文档问答',
    desc: '基于知识库回答并标注来源',
    prompt: '请基于我的本地知识库回答下面的问题，并标注引用来源：\n问题：',
  },
  {
    title: '会议纪要',
    desc: '结论、待办与负责人一次整理',
    prompt: '请把下面的会议记录整理成会议纪要，包含结论、待办事项、负责人和时间节点：\n',
  },
  {
    title: '表格提取',
    desc: '从附件中提取字段生成表格',
    prompt: '请从附件中提取关键信息并整理成表格，表头为：',
  },
  {
    title: '邮件撰写',
    desc: '按收件人和要点生成正式邮件',
    prompt: '请帮我写一封邮件，收件人是：，主题是：，需要包含的要点：',
  },
]

export const DEEP_TEMPLATES: TaskTemplate[] = [
  {
    title: '调研报告',
    desc: '规划步骤，输出带引用的完整报告',
    prompt: '请基于本地知识库完成一份调研报告，先规划步骤，再输出结论、数据支撑和引用来源：\n主题：',
  },
  {
    title: '市场方案',
    desc: '从目标到执行的多步骤方案',
    prompt: '请为下面的产品或活动制定一份完整的市场推广方案，包含目标、人群、渠道、预算和节奏：\n产品或活动：',
  },
  {
    title: '批量整理',
    desc: '扫描文件并给出归类与重命名建议',
    prompt: '请扫描沙箱中的文件，按主题归类，给出目录结构和重命名建议，确认后再执行：',
  },
  {
    title: '项目周报',
    desc: '汇总进展、风险与下周计划',
    prompt: '请根据最近的会话与工作记录生成项目周报，包含本周进展、风险与阻塞、下周计划。',
  },
]
