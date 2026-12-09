import { createContext, useContext } from 'react';
import { createLocaleText, parseLocaleCatalog, selectExtensionLocale } from '../../../extension-runtime/localization.mjs';

const messages = {
  botHostOffline: ['作者主机离线，恢复后可开通。', 'The author’s host is offline. Plans will be available when it reconnects.'],
  botSourceUnavailable: ['Bot 暂停服务，恢复后可开通。', 'This Bot is temporarily unavailable. Plans will return when service resumes.'],
  noBotOffers: ['暂无可开通的套餐。', 'No plans are currently on sale.'],
  botRate: ['每百万 Token 扣 {rate} 额度', '{rate} units per million tokens'],
  botPartRate: ['每百万 Token 的额度：输入 {input}、输出 {output}、缓存读取 {cacheRead}、缓存写入 {cacheWrite}', 'Units per million tokens: input {input}, output {output}, cache read {cacheRead}, cache write {cacheWrite}'],
  onlineLicense:['在线许可','Online license'], offlineLicense:['离线许可','Offline license'],
  terminalLimit:['并发终端 {count} 个','Concurrent devices: {count}'], versionRange:['适用版本 {range}','Versions: {range}'],
  updatePeriod:['更新期 {days} 天','Updates for {days} days'],pointsPrice:['{points} 贡献积分','{points} contribution points'],
  priceAlternative:[' 或 ',' or '],usePoints:['用积分兑换','Redeem with points'],
  flowPlan:['流量包','Usage pack'],periodPlan:['周期套餐','Term plan'],botQuota:['{count} Bot 额度','{count} Bot units'],
  unlimitedQuota:['总额度不限','Unlimited total units'],botWindow:['每 {hours} 小时最多 {count} 额度','Up to {count} units per {hours} hours'],
  seriesTitle:['同系列作品','Works in this series'],seriesSource:['直接来源：','Based on:'],seriesOriginal:['原作','Original'],
  seriesCurrent:['当前商品','Current product'],seriesError:['暂时无法读取系列作品。','Could not load this series.'],
  store: ['扩展商城', 'Extension marketplace'], connecting: ['正在连接 Pinory…', 'Connecting to Pinory…'],
  selectStore: ['选择商城', 'Choose a marketplace'], searchExtensions: ['搜索扩展', 'Search extensions'],
  search: ['搜索', 'Search'], browse: ['浏览商城', 'Browse marketplace'], myReleases: ['我的发布', 'My releases'],
  refreshSources: ['刷新商城来源', 'Refresh marketplace connections'], refresh: ['刷新', 'Refresh'],
  cancel: ['取消', 'Cancel'], retry: ['重试', 'Try again'], back: ['‹ 返回', '‹ Back'],
  readingSources: ['正在读取商城来源…', 'Loading marketplace connections…'],
  sourcesFailed: ['无法读取商城来源', 'Could not load marketplace connections'],
  catalogFailed: ['未能加载商品目录', 'Could not load the catalog'],
  catalogConnectionHint: ['暂时连不上商城。请稍后重试；如果仍然失败，请联系商城管理员。', 'The marketplace could not be reached. Try again, or contact the marketplace administrator if the problem persists.'],
  noSources: ['暂无可用商城', 'No marketplaces available'],
  noSourcesHint: ['连接账号系统后，这里会显示该账号可访问的商城。', 'Connect an account service to see the marketplaces available to that account.'],
  connectHint: ['本机账号可在「设置 → 账户 → 账号系统」连接；企业账号由管理员配置商城来源。', 'Link a local account under Settings → Account → Account service. Administrators manage marketplace connections for organization accounts.'],
  app: ['应用', 'Apps'], plugin: ['插件', 'Plugins'], skill: ['Skill', 'Skills'], theme: ['主题', 'Themes'], bot: ['Bot', 'Bots'],
  loadingExtensions: ['正在载入扩展…', 'Loading extensions…'], extensionUnavailable: ['暂时无法读取扩展', 'Could not load the extension'],
  installing: ['正在下载、校验并安装…', 'Downloading, verifying, and installing…'], installProgress: ['正在安装扩展', 'Installing extension'],
  installFailed: ['安装失败', 'Installation failed'],
  installCancelled: ['已取消请求。已完成的安装会保留。', 'Request cancelled. Completed installations are kept.'],
  themeUpdated: ['已更新主题，项目布局已保留。', 'Theme updated. Project layouts were kept.'],
  themeInstalled: ['已加入主题库。可在「设置 → 主题」选择使用。', 'Theme added. Select it under Settings → Themes.'],
  extensionUpdated: ['已更新到当前项目。', 'Extension updated in this project.'],
  extensionInstalled: ['已安装到当前项目。', 'Extension installed in this project.'],
  free: ['免费下载', 'Free download'],
  licenseRequired: ['需要软件授权', 'Software license required'], licensed: ['授权', 'Licensed'],
  readingInstalled: ['正在检查已安装版本。如一直无法读取，可以重新打开商城。', 'Checking installed versions. Reopen the marketplace if this persists.'],
  installedVersion: ['已安装 {version}', 'Installed: {version}'], localVersion: ['本地版本', 'Local version'],
  themeConflict: ['此 ID 已被其他来源使用。可在「设置 → 主题」查看原安装。', 'This ID is in use by another source. See the existing installation under Settings → Themes.'],
  extensionConflict: ['此 ID 已被其他来源使用。可在「扩展」查看原安装。', 'This ID is in use by another source. See the existing installation under Extensions.'],
  sourceConflict: ['来源冲突', 'Source conflict'], installed: ['已安装', 'Installed'],
  replace: ['替换为此版本', 'Switch to this version'], installTheme: ['安装到主题库', 'Add to theme library'],
  installExtension: ['安装到当前项目', 'Install in current project'], confirmUpdate: ['确认更新', 'Confirm update'],
  replaceThemeNote: ['使用 {version} 替换已安装主题，保留项目布局。', 'Replace the installed theme with {version}. Project layouts will be kept.'],
  replaceExtensionNote: ['使用 {version} 替换当前项目的扩展代码，保留业务数据。', 'Replace the extension code with {version}. Project data will be kept.'],
  confirmReplace: ['确认替换', 'Confirm replacement'], compatibleOnly: ['适用当前系统', 'Compatible with this system'],
  checkNeeded: ['待检查', 'Compatibility not checked'], incompatiblePage: ['本页没有适用的扩展，可切换下一页或关闭筛选查看原因。', 'No compatible extensions on this page. Try the next page or turn off the filter to see why.'],
  noExtensions: ['没有找到扩展。', 'No extensions found.'], page: ['第 {number} 页', 'Page {number}'],
  previous: ['上一页', 'Previous page'], next: ['下一页', 'Next page'],
  loadingBot: ['正在读取 Bot…', 'Loading Bot…'], noBots: ['没有找到 Bot。', 'No Bots found.'],
  botOperator: ['由 {host} 运行', 'Run by {host}'], botUsage: ['开通后在 Agent 列表使用，无需安装扩展。', 'After getting access, open the Bot from the Agent list. No installation is needed.'],
  botOffers: ['Bot 套餐', 'Bot plans'], extensionOffers: ['扩展套餐', 'Extension plans'],
  offersFailed: ['套餐暂时无法读取', 'Could not load plans'], readingOffers: ['正在读取套餐…', 'Loading plans…'],
  noOffers: ['暂无公开套餐。已有授权仍可继续使用。', 'No public plans are available. Existing licenses still work.'],
  days: [{ other:'{count} 天' }, { one:'{count} day', other:'{count} days' }],
  noExpiry: ['长期有效', 'No expiry'], accountLimit: ['每账号限 {count} 次', 'Limit per account: {count}'],
  claim: ['免费领取', 'Get for free'], purchase: ['在账号中心查看购买方式', 'View payment options in Account Center'],
  redeemPoints: ['{points} 贡献积分 · 前往兑换', 'Redeem for {points} contribution points'], redeemCode: ['使用兑换码', 'Redeem a code'],
  local: ['本机', 'Local'], isolated: ['隔离', 'Isolated'], browser: ['浏览器', 'Browser'],
  requirements: ['适用环境', 'System requirements'], environmentNumber: ['可用环境 {number}', 'Supported environment {number}'],
  remove: ['移除', 'Remove'], operatingSystems: ['执行系统', 'Operating systems'], executionMode: ['执行方式', 'Execution mode'],
  localMode: ['本机模式', 'Local mode'], projectIsolation: ['项目隔离', 'Project isolation'],
  cpu: ['CPU（纯脚本无需限定）', 'CPU (optional for scripts)'], runtimes: ['必需运行环境', 'Required runtimes'],
  localPlatform: ['{platform} 本机', 'Local {platform}'], isolatedSystem: ['隔离系统', 'Isolated system'],
  localExecution: ['本机运行', 'Run locally'], isolatedExecution: ['隔离运行', 'Run in isolation'],
  targetConstraints: ['CPU 与运行环境', 'CPU and runtime requirements'], environmentLimit: ['最多可声明 16 组运行环境。', 'Choose up to 16 environment groups.'],
  requirementsHint: ['随包提供所选 CPU 架构需要的 Linux 运行依赖。', 'Include the Linux dependencies needed for each supported CPU architecture.'],
  hostApiVersion: ['扩展接口 ≥ {version}', 'Extension API ≥ {version}'], addEnvironment: ['添加另一种可用环境', 'Add another supported environment'],
  productIcon: ['商品图标', 'Product icon'], screenshot: ['商品截图', 'Product screenshot'],
  imageUnavailable: ['图片暂时无法加载', 'Could not load image'], loadingImage: ['正在载入图片…', 'Loading image…'],
  currentProject: ['当前项目', 'Current project'], global: ['全局', 'Global'], builtIn: ['内置', 'Built-in'], themeLibrary: ['工作区主题库', 'Theme library'],
  operationFailed: ['操作失败', 'Operation failed'], pickInstalled: ['请选择已安装扩展', 'Choose an installed extension'],
  submitted: ['版本已提交审核。', 'Version submitted for review.'], backToStore: ['‹ 返回商城', '‹ Back to marketplace'],
  loadingRelease: ['正在读取发布资料…', 'Loading release information…'], myExtensions: ['我的扩展', 'My extensions'],
  publishLocal: ['发布本地扩展', 'Publish a local extension'], installedExtensions: ['已安装的扩展', 'Installed extensions'],
  pickExtension: ['选择要发布的扩展', 'Choose an extension to publish'],
  installBeforePublish: ['先在 Pinory 安装要发布的扩展。', 'Install the extension in Pinory before publishing it.'],
  loadingExtensionInfo: ['正在读取扩展资料…', 'Loading extension information…'], version: ['版本', 'Version'],
  missingVersion: ['扩展清单缺少版本，请在扩展中设置版本后再发布。', 'Set a version in the extension manifest before publishing.'],
  alreadySubmitted: ['此版本已提交。发布更新时请使用新的版本号。', 'This version has already been submitted. Choose a new version number to publish an update.'],
  summary: ['简介', 'Summary'], summaryHint: ['可选，默认使用扩展自带的介绍', 'Optional. Defaults to the extension description.'],
  moreOptions: ['更多选项', 'More options'], releaseOptions: ['更新说明、适用环境', 'Release notes and system requirements'],
  listingOptions: ['默认免费 · 可设置授权和适用环境', 'Free by default · Configure licensing and system requirements'],
  licenseMode: ['授权方式', 'License mode'], freeToUse: ['免费下载', 'Free download'], verifyOnly: ['在自己的服务中识别运行用户', 'Identify users in my service at runtime'],
  description: ['详细说明', 'Description'], releaseNotes: ['更新说明', 'Release notes'], packageContents: ['打包内容', 'Package contents'],
  fileCount: [{ other:'{count} 个文件' }, { one:'{count} file', other:'{count} files' }],
  showingFiles: ['显示前 {count} 项', 'Showing the first {count} files'], excluded: ['已排除：{entries}', 'Excluded: {entries}'],
  redistributionWarning: ['安装获得的使用权不代表拥有重新分发的权利。', 'An installation license does not grant redistribution rights.'],
  redistributionConfirm: ['我拥有此扩展的发布与分发权。', 'I have the right to publish and distribute this extension.'],
  submitting: ['正在提交…', 'Submitting…'], submit: ['提交审核', 'Submit for review'],
  submissionCancelled: ['已取消请求。若版本已提交，可在版本记录查看；未提交的草稿可以重试。', 'Request cancelled. Check version history for a submitted release, or retry an unsubmitted draft.'],
  submissionProgress: ['正在提交发布包', 'Submitting release package'], manageReleases: ['在账号系统管理发布', 'Manage releases in Account Center'],
} as const;

type Key = keyof typeof messages;
const read = (language: string, index: 0 | 1, defaults?: ReturnType<typeof parseLocaleCatalog>['messages']) =>
  parseLocaleCatalog(JSON.stringify({ language, sourceVersion: '1', messages:
    Object.fromEntries(Object.entries(messages).map(([key, pair]) => [key, pair[index]])) }), { defaults });
const defaults = read('zh-CN', 0);
const packaged = { en: read('en', 1, defaults.messages) };
const textFor = (locale: string) => createLocaleText({ locale, defaults, packaged }) as
  (key: Key, args?: Record<string, string | number>) => string;
const variants = { en: textFor('en'), 'zh-CN': textFor('zh-CN') };
export function storeLanguage(hostLocale?: string) {
  const locale = selectExtensionLocale({ hostLocale, browserLocale: navigator.language, defaultLocale: defaults.language });
  return locale?.split('-')[0] === 'en' ? 'en' : 'zh-CN';
}
export const StoreLanguage = createContext<keyof typeof variants>('zh-CN');
export function useStoreText() {
  const locale = useContext(StoreLanguage);
  return { locale, text: variants[locale] };
}
