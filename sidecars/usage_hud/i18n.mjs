/**
 * Shared internationalization (i18n) module for AGY UsageHUD.
 * Supports Brazilian Portuguese (pt-BR), English (en), and Simplified Chinese (zh-CN).
 */

export const SUPPORTED_LOCALES = ['pt-BR', 'en', 'zh-CN']

export function normalizeLocale(raw, fallback = 'pt-BR') {
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  const value = raw.trim().toLowerCase().replace(/_/g, '-')
  if (value === 'zh' || value.startsWith('zh-')) return 'zh-CN'
  if (value === 'en' || value.startsWith('en-')) return 'en'
  if (value === 'pt' || value.startsWith('pt-')) return 'pt-BR'
  return fallback
}

export function defaultLocale(fallback = 'pt-BR') {
  const env = process.env.USAGE_HUD_LANG
  if (env) return normalizeLocale(env, fallback)
  return fallback
}

export const ACTIVITY_TEXTS = {
  'pt-BR': {
    idle: {
      label: 'À disposição',
      title: 'Aguardando próxima instrução...',
      detail: 'Aguardando sua próxima mensagem...',
    },
    web: {
      label: 'Pesquisa na web',
      title: 'Buscando referências na web...',
      detail: 'Chamada de pesquisa solicitada; aguardando retorno...',
    },
    page: {
      label: 'Lendo uma página',
      title: 'Lendo a página solicitada...',
      detail: 'Leitura de uma página solicitada...',
    },
    reading: {
      label: 'Lendo um arquivo',
      title: 'Lendo o arquivo solicitado...',
      detail: 'Leitura de arquivo solicitada...',
    },
    files: {
      label: 'Buscando no projeto',
      title: 'Buscando no conteúdo do projeto...',
      detail: 'Busca de texto ou arquivos solicitada...',
    },
    writing: {
      label: 'Editando arquivo',
      title: 'Preparando uma alteração...',
      detail: 'Edição de arquivo solicitada...',
    },
    terminal: {
      label: 'Comando no terminal',
      title: 'Acompanhando o comando...',
      detail: 'Chamada ao terminal solicitada...',
    },
    agents: {
      label: 'Coordenando subagentes',
      title: 'Pequenos Gemini, em paralelo...',
      detail: 'Subagentes em atividade...',
    },
    question: {
      label: 'Pergunta para você',
      title: 'Uma pergunta a caminho...',
      detail: 'Aguardando sua confirmação ou resposta...',
    },
    image: {
      label: 'Gerando imagem',
      title: 'Uma chamada de imagem...',
      detail: 'Geração de imagem solicitada...',
    },
    external: {
      label: 'Usando ferramenta',
      title: 'Uma ferramenta em atividade...',
      detail: 'Executando ferramenta do assistente...',
    },
    model: {
      label: 'Pensando',
      title: 'Organizando a próxima ideia...',
      detail: 'O modelo está preparando a próxima resposta...',
    },
    browser: {
      label: 'Usando o navegador',
      title: 'Navegando numa página...',
      detail: 'Ação no navegador solicitada...',
    },
    timer: {
      label: 'Timer em segundo plano',
      title: 'Esperando o timer...',
      detail: 'Aguardando um timer ou tarefa em segundo plano...',
    },
    done: {
      label: 'Concluído',
      title: 'Tarefa concluída',
      detail: 'Turno concluído, aguardando sua próxima mensagem...',
    },
    interrupted: {
      label: 'Interrompido',
      title: 'A execução foi interrompida',
      detail: 'Você interrompeu a execução',
    },
    waiting: {
      label: 'Aguardando próxima ação',
      title: 'A chamada retornou...',
      detail: 'Aguardando a próxima ação da sessão...',
    },
    ended: {
      label: 'Turno encerrado',
      title: 'O turno foi encerrado',
      detail: 'Turno finalizado',
    },
    error: {
      label: 'Erro na ferramenta',
      title: 'A ferramenta informou um erro',
      detail: 'O retorno trouxe um sinal de erro ou interrupção',
    },
  },
  en: {
    idle: {
      label: 'Idle',
      title: 'Waiting for the next instruction...',
      detail: 'Waiting for your next message...',
    },
    web: {
      label: 'Web search',
      title: 'Searching the web for references...',
      detail: 'Web search requested; waiting for results...',
    },
    page: {
      label: 'Reading a page',
      title: 'Reading the requested page...',
      detail: 'Page read requested...',
    },
    reading: {
      label: 'Reading a file',
      title: 'Reading the requested file...',
      detail: 'File read requested...',
    },
    files: {
      label: 'Searching the project',
      title: 'Searching project files...',
      detail: 'Text or file search requested...',
    },
    writing: {
      label: 'Editing a file',
      title: 'Preparing a change...',
      detail: 'File edit requested...',
    },
    terminal: {
      label: 'Terminal command',
      title: 'Following the command...',
      detail: 'Terminal command requested...',
    },
    agents: {
      label: 'Coordinating subagents',
      title: 'Mini Geminis working in parallel...',
      detail: 'Subagents active...',
    },
    question: {
      label: 'Question for you',
      title: 'A question is on the way...',
      detail: 'Waiting for your confirmation or reply...',
    },
    image: {
      label: 'Generating an image',
      title: 'Running an image call...',
      detail: 'Image generation requested...',
    },
    external: {
      label: 'Using a tool',
      title: 'A tool is running...',
      detail: 'Running assistant tool...',
    },
    model: {
      label: 'Thinking',
      title: 'Organizing the next idea...',
      detail: 'The model is preparing the next response...',
    },
    browser: {
      label: 'Using the browser',
      title: 'Browsing a page...',
      detail: 'Browser action requested...',
    },
    timer: {
      label: 'Background timer',
      title: 'Waiting on the timer...',
      detail: 'Waiting for a timer or background task...',
    },
    done: {
      label: 'Done',
      title: 'Task completed',
      detail: 'Turn completed, waiting for your next message...',
    },
    interrupted: {
      label: 'Interrupted',
      title: 'Execution was interrupted',
      detail: 'You interrupted the execution',
    },
    waiting: {
      label: 'Waiting for next action',
      title: 'The call returned...',
      detail: 'Waiting for the next session action...',
    },
    ended: {
      label: 'Turn ended',
      title: 'The turn has ended',
      detail: 'Turn finished',
    },
    error: {
      label: 'Tool error',
      title: 'The tool reported an error',
      detail: 'The tool returned an error or interruption',
    },
  },
  'zh-CN': {
    idle: {
      label: '待命中',
      title: '等待下一条指令...',
      detail: '等待您的下一条消息...',
    },
    web: {
      label: '网络搜索',
      title: '正在网上查找参考资料...',
      detail: '已发起搜索请求，等待返回...',
    },
    page: {
      label: '阅读网页',
      title: '正在阅读目标网页...',
      detail: '已请求读取网页内容...',
    },
    reading: {
      label: '读取文件',
      title: '正在读取目标文件...',
      detail: '已请求读取文件...',
    },
    files: {
      label: '搜索项目',
      title: '正在检索项目内容...',
      detail: '已请求搜索文本或文件...',
    },
    writing: {
      label: '编辑文件',
      title: '正在准备修改内容...',
      detail: '已请求编辑文件...',
    },
    terminal: {
      label: '终端命令',
      title: '正在跟踪命令执行...',
      detail: '已请求执行终端命令...',
    },
    agents: {
      label: '协调子代理',
      title: '多个子代理并行处理中...',
      detail: '子代理正在运行...',
    },
    question: {
      label: '向您提问',
      title: '有需要您确认的问题...',
      detail: '等待您的确认或回复...',
    },
    image: {
      label: '生成图片',
      title: '正在调用图片生成...',
      detail: '已请求生成图片...',
    },
    external: {
      label: '使用工具',
      title: '工具正在运行...',
      detail: '正在执行助手工具...',
    },
    model: {
      label: '思考中',
      title: '正在构思下一步回复...',
      detail: '模型正在准备下一条回复...',
    },
    browser: {
      label: '使用浏览器',
      title: '正在浏览页面...',
      detail: '已请求执行浏览器操作...',
    },
    timer: {
      label: '后台计时器',
      title: '正在等待计时器...',
      detail: '等待计时器或后台任务完成...',
    },
    done: {
      label: '已完成',
      title: '任务已完成',
      detail: '本轮已完成，等待您的下一条消息...',
    },
    interrupted: {
      label: '已中断',
      title: '执行已被中断',
      detail: '您中断了当前执行',
    },
    waiting: {
      label: '等待下一步',
      title: '工具调用已返回...',
      detail: '等待会话的下一步操作...',
    },
    ended: {
      label: '本轮已结束',
      title: '本轮执行已结束',
      detail: '本轮已结束',
    },
    error: {
      label: '工具出错',
      title: '工具返回了错误',
      detail: '返回结果包含错误或中断信号',
    },
  },
}

export const MESSAGES = {
  'pt-BR': {
    // Activity engine
    activityRunning: 'Atividade em execução',
    runningTool: 'Executando ferramenta',
    callSearch: arg => `Busca: ${arg}`,
    callSource: arg => `Fonte: ${arg}`,
    callFile: arg => `Arquivo: ${arg}`,
    callProjectSearch: arg => `Busca no projeto: ${arg}`,
    callFolder: arg => `Pasta: ${arg}`,
    callCommand: arg => `Comando: ${arg}`,
    callBackgroundTask: arg => `Tarefa em segundo plano: ${arg}`,
    callInvokeSubagent: arg => `Invocando subagente: ${arg}`,
    callAskUser: 'Aguardando sua confirmação ou resposta',
    callBrowser: arg => `Navegador: ${arg}`,
    callSendMessage: 'Mensagem para um subagente',
    callDefineSubagent: 'Definindo um subagente',
    callManageSubagents: arg => `Subagentes: ${arg}`,
    callMcpNamed: arg => `MCP: ${arg}`,
    callMcpRunning: 'Ferramenta MCP em execução',
    reasonLabels: {
      MAX_INVOCATIONS: 'limite de invocações',
      MAX_FORCED_INVOCATIONS: 'limite de invocações forçadas',
      TERMINAL_STEP_TYPE: 'passo terminal',
      TERMINAL_CUSTOM_HOOK: 'encerrado por hook',
    },
    reasonUnknown: 'motivo não informado',
    backgroundPending: 'Ainda há tarefas em segundo plano...',
    backgroundSuffix: ' Ainda há tarefas em segundo plano...',
    returnedWaiting: label => `${label} retornou. Aguardando a próxima ação...`,
    returnedError: label => `${label} retornou um erro`,
    modelThinking: 'O modelo está preparando a próxima resposta...',
    stopDoneBg: bg => `Turno concluído.${bg}`,
    stopInterrupted: bg => `Você interrompeu a execução.${bg}`,
    stopError: bg => `O turno terminou com erro.${bg}`,
    stopEnded: (reason, bg) => `Turno encerrado: ${reason}.${bg}`,
    subagentsActive: (running, total) => `${running} de ${total} subagente${total > 1 ? 's' : ''} em atividade`,
    noSessionConnected: 'Nenhuma sessão conectada',

    // Metrics
    agentLabels: { browser: 'Navegador', research: 'Pesquisa', self: 'Auxiliar' },
    subagentFallback: 'Subagente',
    taskProcessing: 'Processando tarefa',
    taskIdle: 'Sem execução ativa',
    taskFallback: 'Tarefa em segundo plano',
    tasksActive: n => `${n} tarefa${n > 1 ? 's' : ''} em segundo plano`,
    detailWaitingBg: 'Aguardando em segundo plano',
    detailWorking: 'Trabalhando',
    detailReturned: 'Chamada retornou',
    todayAt: clock => `hoje ${clock}`,
    weekdays: ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'],
    dateShort: (d, m, clock) => `${d}/${m} ${clock}`,
    resetNow: 'agora',
    resetIn: compact => `em ${compact}`,
    window5h: '5 horas',
    windowWeekly: 'semana',
    windowFallback: 'janela',
    ring5h: '5h',
    ringWeekly: 'Sem.',
    detailWeekly: 'Semana',
    detail5h: '5 horas',
    detailOwn: name => `${name} · própria`,
    notePrimary5h: 'A janela principal é a de 5 horas.',
    noteWeeklyExhausted: 'Cota semanal esgotada; a janela de 5 horas não se aplica.',

    // Server API errors
    errLsNotFound: 'Language Server não localizado',
    errCsrfNotFound: 'CSRF do Language Server não localizado',
    errStopParamsRequired: 'conversationId e agentId são obrigatórios',
    errForeignSubagent: 'subagente não pertence a esta conversa',
  },
  en: {
    // Activity engine
    activityRunning: 'Activity running',
    runningTool: 'Running tool',
    callSearch: arg => `Search: ${arg}`,
    callSource: arg => `Source: ${arg}`,
    callFile: arg => `File: ${arg}`,
    callProjectSearch: arg => `Project search: ${arg}`,
    callFolder: arg => `Folder: ${arg}`,
    callCommand: arg => `Command: ${arg}`,
    callBackgroundTask: arg => `Background task: ${arg}`,
    callInvokeSubagent: arg => `Invoking subagent: ${arg}`,
    callAskUser: 'Waiting for your confirmation or reply',
    callBrowser: arg => `Browser: ${arg}`,
    callSendMessage: 'Message to a subagent',
    callDefineSubagent: 'Defining a subagent',
    callManageSubagents: arg => `Subagents: ${arg}`,
    callMcpNamed: arg => `MCP: ${arg}`,
    callMcpRunning: 'MCP tool running',
    reasonLabels: {
      MAX_INVOCATIONS: 'invocation limit reached',
      MAX_FORCED_INVOCATIONS: 'forced invocation limit reached',
      TERMINAL_STEP_TYPE: 'terminal step',
      TERMINAL_CUSTOM_HOOK: 'stopped by hook',
    },
    reasonUnknown: 'reason not provided',
    backgroundPending: 'Background tasks are still running...',
    backgroundSuffix: ' Background tasks are still running...',
    returnedWaiting: label => `${label} returned. Waiting for the next action...`,
    returnedError: label => `${label} returned an error`,
    modelThinking: 'The model is preparing the next response...',
    stopDoneBg: bg => `Turn completed.${bg}`,
    stopInterrupted: bg => `You interrupted the execution.${bg}`,
    stopError: bg => `The turn ended with an error.${bg}`,
    stopEnded: (reason, bg) => `Turn ended: ${reason}.${bg}`,
    subagentsActive: (running, total) => `${running} of ${total} subagent${total > 1 ? 's' : ''} active`,
    noSessionConnected: 'No session connected',

    // Metrics
    agentLabels: { browser: 'Browser', research: 'Research', self: 'Helper' },
    subagentFallback: 'Subagent',
    taskProcessing: 'Processing task',
    taskIdle: 'No active run',
    taskFallback: 'Background task',
    tasksActive: n => `${n} background task${n > 1 ? 's' : ''} running`,
    detailWaitingBg: 'Waiting in background',
    detailWorking: 'Working',
    detailReturned: 'Call returned',
    todayAt: clock => `today ${clock}`,
    weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    dateShort: (d, m, clock) => `${m}/${d} ${clock}`,
    resetNow: 'now',
    resetIn: compact => `in ${compact}`,
    window5h: '5 hours',
    windowWeekly: 'weekly',
    windowFallback: 'window',
    ring5h: '5h',
    ringWeekly: 'Weekly',
    detailWeekly: 'Weekly',
    detail5h: '5 hours',
    detailOwn: name => `${name} · own`,
    notePrimary5h: 'The main window is the 5-hour window.',
    noteWeeklyExhausted: 'Weekly quota exhausted; the 5-hour window does not apply.',

    // Server API errors
    errLsNotFound: 'Language Server not found',
    errCsrfNotFound: 'Language Server CSRF token not found',
    errStopParamsRequired: 'conversationId and agentId are required',
    errForeignSubagent: 'subagent does not belong to this conversation',
  },
  'zh-CN': {
    // Activity engine
    activityRunning: '正在执行活动',
    runningTool: '正在运行工具',
    callSearch: arg => `搜索：${arg}`,
    callSource: arg => `来源：${arg}`,
    callFile: arg => `文件：${arg}`,
    callProjectSearch: arg => `项目搜索：${arg}`,
    callFolder: arg => `目录：${arg}`,
    callCommand: arg => `命令：${arg}`,
    callBackgroundTask: arg => `后台任务：${arg}`,
    callInvokeSubagent: arg => `调用子代理：${arg}`,
    callAskUser: '等待您的确认或回复',
    callBrowser: arg => `浏览器：${arg}`,
    callSendMessage: '向子代理发送消息',
    callDefineSubagent: '正在定义子代理',
    callManageSubagents: arg => `子代理：${arg}`,
    callMcpNamed: arg => `MCP：${arg}`,
    callMcpRunning: '正在运行 MCP 工具',
    reasonLabels: {
      MAX_INVOCATIONS: '达到调用次数上限',
      MAX_FORCED_INVOCATIONS: '达到强制调用上限',
      TERMINAL_STEP_TYPE: '终止步骤',
      TERMINAL_CUSTOM_HOOK: '被 Hook 终止',
    },
    reasonUnknown: '未提供原因',
    backgroundPending: '仍有后台任务在运行...',
    backgroundSuffix: ' 仍有后台任务在运行...',
    returnedWaiting: label => `${label}已返回，等待下一步操作...`,
    returnedError: label => `${label}返回了错误`,
    modelThinking: '模型正在准备下一条回复...',
    stopDoneBg: bg => `本轮已完成。${bg}`,
    stopInterrupted: bg => `您中断了当前执行。${bg}`,
    stopError: bg => `本轮执行出错。${bg}`,
    stopEnded: (reason, bg) => `本轮已结束：${reason}。${bg}`,
    subagentsActive: (running, total) => `${running}/${total} 个子代理运行中`,
    noSessionConnected: '未连接会话',

    // Metrics
    agentLabels: { browser: '浏览器', research: '研究', self: '助手' },
    subagentFallback: '子代理',
    taskProcessing: '处理任务中',
    taskIdle: '无活动任务',
    taskFallback: '后台任务',
    tasksActive: n => `${n} 个后台任务运行中`,
    detailWaitingBg: '后台等待中',
    detailWorking: '运行中',
    detailReturned: '调用已返回',
    todayAt: clock => `今天 ${clock}`,
    weekdays: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
    dateShort: (d, m, clock) => `${m}/${d} ${clock}`,
    resetNow: '现在',
    resetIn: compact => `${compact} 后`,
    window5h: '5 小时',
    windowWeekly: '每周',
    windowFallback: '窗口',
    ring5h: '5h',
    ringWeekly: '周额度',
    detailWeekly: '每周',
    detail5h: '5 小时',
    detailOwn: name => `${name} · 独立配额`,
    notePrimary5h: '当前主窗口为 5 小时配额窗口。',
    noteWeeklyExhausted: '每周配额已耗尽，5 小时窗口不适用。',

    // Server API errors
    errLsNotFound: '未找到 Language Server',
    errCsrfNotFound: '未找到 Language Server 的 CSRF 令牌',
    errStopParamsRequired: '缺少必填参数 conversationId 和 agentId',
    errForeignSubagent: '该子代理不属于当前会话',
  },
}

export function getMessages(locale) {
  const code = normalizeLocale(locale, 'pt-BR')
  return MESSAGES[code] || MESSAGES['pt-BR']
}

export function getActivityTexts(locale) {
  const code = normalizeLocale(locale, 'pt-BR')
  return ACTIVITY_TEXTS[code] || ACTIVITY_TEXTS['pt-BR']
}
