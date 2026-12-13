// The screenshots follow the same migration example across the three workflows.
export const chapters = ['start','engines','import','models','chat','meeting','lead','tracks','approval','results','tools','context','automation','updates','help','keys'];
export const languages = {
  zh: {
    locale:'zh-CN', switchTo:'English', home:'首页', guide:'使用手册', examples:'任务示例', engines:'引擎', skip:'跳到正文',
    edition:'本地预览', download:'下载 Windows 版', start:'开始使用', note:'Windows x64',
    title:['一个项目，','多模型协作。'],
    summary:'在 Windows 上用多个编程助手查代码、比较方案、分派任务。沿着每条轨道查看改动和测试结果。无需注册 Tape 账号，可沿用本机授权。',
    modes:'切换工作模式', shot:'桌面实拍 · 示例任务', expand:'放大查看', close:'关闭', zoom:'原始尺寸', fit:'适应窗口',
    items:[
      {id:'chat', name:'直聊', label:'查清一个问题', detail:'选一个引擎，沿着代码追到问题出现的那一行。',alt:'直聊中检查配置读取逻辑，回执显示两处文件改动和测试结果。',prompt:'先别修改。沿启动入口找到读取旧配置的代码。缺少版本号时会怎样？给出文件位置和一条最小复现步骤。'},
      {id:'meeting', name:'会议', label:'比较不同方案',detail:'请多个引擎各自判断，再围绕分歧追问，形成纪要。',alt:'会议中的三位成员讨论何时迁移旧配置，主持人归纳决定。',prompt:'分别评估启动时自动迁移和首次保存时迁移。重点比较原文件保护、失败恢复和兼容性。先独立回答，再列出仍有分歧的地方。'},
      {id:'lead', name:'统筹', label:'分开做，一起验收',detail:'让主代理拆分任务，在六条子轨上跟进实现、构建和评审。',alt:'统筹中的主代理和两行三列子轨，分别展示实现、测试、回滚检查、构建和交叉评审的状态。',prompt:'把旧配置迁移拆成六项，分别负责兼容读取、边界检查、单元测试、回滚验证、桌面构建和交叉评审。划分写入范围，构建结束后再做交叉评审。最后列出验证结果。'}
    ],
    exampleTitle:'一次配置迁移，三种做法', exampleIntro:'可以只选一种。也可以先在直聊里找到问题，开会定下方案，再交给统筹执行。', how:'查看步骤', copy:'复制提问', copied:'已复制', error:'请手动复制',
    engineTitle:'沿用本机账号，免去重复登录', engineBody:'已适配 Codex、Antigravity、DeepSeek Harness 和 OpenCode。默认沿用本机授权。本机 Codex 可选「主线程续接」或「全部临时」。想分开保存资料？在「引擎与账户」中为指定引擎选择「Tape 独立环境」。旧版升级保留原选择。在线模型仍需服务商授权，按原账号计算用量。',pending:'Claude Code · 待验证', connect:'查看五个引擎的接入步骤',
    security:'账户安全', securityTitle:'使用模型时，哪些数据<br>会离开电脑？',
    securityIntro:'使用 Tape 无需注册或登录。你可以先打开项目、查看本地对话。使用在线模型时可沿用本机客户端已有的授权。若尚未授权，请按服务商要求登录或配置 API 密钥。',
    securityItems:[
      ['本机账号会共用哪些资料？','本机客户端可能读写原有设置和历史。独立环境将引擎资料分开保存。两种方式都可能在本机保存登录令牌，请勿分享资料目录、密钥或验证码。'],
      ['哪些模型能看到项目内容？','问题、附件、代码片段和工具输出可能发给参与任务的服务商。开会、派发子任务或启用 AI 审核前，请逐一核对所选引擎。只读权限仍允许模型接收上下文。'],
      ['换电脑或怀疑凭据泄露时怎么办？','先到相应服务商的账户页面撤销授权，更换可能泄露的 API 密钥。归档对话或清理本机记录不会撤销登录授权。']
    ],
    securityLink:'查看数据存储与清理说明',
    privacy:'数据与隐私', terms:'使用说明', back:'回到顶部', sections:'手册目录', search:'搜索章节和正文', clear:'清空', empty:'没有匹配的章节。试试“审批”或“模型”。',found:'个匹配章节',chapter:'节',guideTitle:'Tape 使用手册',guideIntro:'使用 Tape 无需注册或登录。先选择项目，需要模型时再接入引擎。',groups:['初次使用','工作模式','执行与验收','日常管理'], next:'下一节', toc:'浏览目录'
  },
  en: {
    locale:'en', switchTo:'简体中文', home:'Home', guide:'User guide', examples:'Examples', engines:'Engines', skip:'Skip to content',
    edition:'Local preview',download:'Download for Windows',start:'Get started',note:'Windows x64',
    title:['One workspace.','Many models.'],
    summary:'Bring coding agents into one Windows project. Compare designs, delegate tasks and check each diff and test result. Use your existing sign-in without a Tape account.',
    modes:'Choose a mode', shot:'Desktop capture · Sample project',expand:'Enlarge', close:'Close', zoom:'Actual size',fit:'Fit to window',
    items:[
      {id:'chat', name:'Chat', label:'Trace an issue',detail:'Pick one engine to follow the code to the line that matters.',alt:'A chat reviews the settings reader, tests and two edited files.',prompt:'Read only. Trace settings loading from startup. What happens when a legacy file has no version? Give the file location and a minimal reproduction.'},
      {id:'meeting',name:'Meeting',label:'Compare options',detail:'Collect independent opinions, question assumptions and record a decision.',alt:'Three participants compare when to migrate settings and the host records a decision.',prompt:'Compare migration on startup with migration on first save. Consider preserving the original, recovery and compatibility. Answer independently, then list points of disagreement.'},
      {id:'lead',name:'Lead',label:'Coordinate the work',detail:'Coordinate implementation, builds and review across six task tracks.',alt:'Lead shows a coordinator and six tracks in two rows for implementation, tests, rollback, build and review.',prompt:'Split settings migration into six tasks covering legacy reads, edge cases, tests, rollback, build and review. Assign separate file scopes. Review after the build. Report verification results.'}
    ],
    exampleTitle:'One migration, three ways to work',exampleIntro:'Use a single mode or start in Chat, agree on a design in Meeting and hand the decision to Lead.',how:'See steps',copy:'Copy prompt',copied:'Copied',error:'Select text to copy',
    engineTitle:'Use your existing sign-in',engineBody:'Codex, Antigravity, DeepSeek Harness and OpenCode are supported. New installations use your existing sign-in by default. Local Codex offers Resume main thread or Temporary only. For separate profiles, choose an isolated profile per engine in Engines & accounts. Upgrades keep your choices. Online models still require provider access and use your quota.',pending:'Claude Code · Pending',connect:'Compare all five engines',
    security:'Account security', securityTitle:'What leaves your computer when you use a model?',
    securityIntro:'You can use Tape without signing in. Open a project and read local chats right away. Online models can use your local client’s existing authorization. If you need access, your provider may require a sign-in or an API key.',
    securityItems:[
      ['What does a local account share?','Local clients may read and update existing settings and history. An isolated profile stores engine data separately. Both modes may store sign-in tokens on this computer. Keep profiles, API keys and verification codes private.'],
      ['Who can see project content?','Prompts, attachments, code and tool output may reach participating providers. Check every meeting member, subagent and AI reviewer. Read-only access still allows models to receive context.'],
      ['Changing devices or suspect a leak?','Revoke access with the provider and rotate any exposed API keys. Archiving a chat or clearing local history leaves the authorization in place.']
    ],
    securityLink:'Review data storage and cleanup',
    privacy:'Data & privacy',terms:'Usage notes',back:'Back to top',sections:'Contents',search:'Search this guide',clear:'Clear',empty:'No matching sections. Try “approval” or “model”.',found:'sections found',chapter:'section',guideTitle:'Tape user guide',guideIntro:'You can use Tape without signing in. Choose a project and connect an engine when you need a model.',groups:['First steps','Modes','Run and review','Daily use'],next:'Next',toc:'Browse contents'
  }
};
