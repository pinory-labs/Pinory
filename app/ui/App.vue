<template>
    <div class="app-shell" :class="{ dark: isDarkMode, 'web-app-mode': isStandaloneNavigationVisible, 'mobile-app-immersive': isMobileAppImmersive, 'exclusive-app-mode': isExclusiveApp }" @pointerdown.capture="handlePointerDown">
      <UserInputDialog :project-id="activeProjectId" :enabled="!isAuthChecking && (!authRequired || authAuthenticated)" :blocked="Boolean(secretApprovalRequest)" />
      <PlatformCenter v-if="!isAuthChecking && (!authRequired || authAuthenticated)" :dark="isDarkMode" />
      <SecretApprovalDialog
        v-if="secretApprovalRequest && (!authRequired || authAuthenticated)"
        :key="secretApprovalRequest.id"
        :request="secretApprovalRequest"
        :status="secretApprovalStatus"
        :plugin-label="secretApprovalPluginLabel"
        :busy="secretApprovalBusy"
        :error="secretApprovalError"
        :dark="isDarkMode"
        @approve="approveSecret"
        @deny="submitSecretApproval(false)"
      />
      <section v-if="isAuthChecking || !authStatus" class="auth-screen">
        <div class="auth-card">
          <strong>Pinory｜元栖</strong>
          <span v-if="isAuthChecking">正在检查登录状态...</span>
          <template v-else>
            <p class="auth-error">{{ authError || '暂时无法连接服务器，请重试。' }}</p>
            <button class="primary" type="button" @click="void initializeApp()">重试连接</button>
          </template>
        </div>
      </section>
      <section v-else-if="authRequired && !authAuthenticated" class="auth-screen">
        <form class="auth-card" @submit.prevent="void submitLogin()">
          <div class="auth-head">
            <strong>Pinory｜元栖</strong>
            <span>{{ authModeLabel }}</span>
          </div>
          <template v-if="authMode === 'password'">
            <label>
              账号
              <input v-model="authUsername" autocomplete="username" type="text" />
            </label>
            <label>
              密码
              <input v-model="authPassword" autocomplete="current-password" type="password" />
            </label>
          </template>
          <template v-else>
            <label>
              Token
              <input v-model="authToken" autocomplete="current-password" type="password" />
            </label>
          </template>
          <p v-if="authError" class="auth-error">{{ authError }}</p>
          <button class="primary" type="submit" :disabled="isLoggingIn">{{ isLoggingIn ? '登录中' : '登录' }}</button>
        </form>
      </section>
      <main v-else class="workspace" :class="{ 'sidebar-hidden': !isSidebarOpen, 'right-panel-hidden': !isRightPanelVisible, 'app-open': Boolean(activeAppTab), 'app-drawer-mode': Boolean(activeAppTab) && isAppDrawerMode, 'chat-drawer-open': isChatDrawerOpen, 'mobile-app-immersive': isMobileAppImmersive }" :style="workspaceStyle">
        <button
          v-if="isSidebarBackdropVisible"
          class="sidebar-backdrop"
          type="button"
          aria-label="隐藏侧边栏"
          @click="closeSidebarDrawer"
        ></button>
        <aside v-if="isSidebarOpen" class="sidebar">
          <div class="sidebar-top">
            <button class="brand-button" type="button" title="Pinory｜元栖" @click="openSettings()">
              <span class="brand-mark">π</span>
              <span class="brand-title">Pinory｜元栖</span>
            </button>
            <button class="new-button" type="button" title="新建会话" @click="createNewSession">新建</button>
            <button class="refresh-button" :class="{ spinning: isRefreshingAll, done: refreshAllDone }" type="button" :title="refreshAllDone ? '已刷新' : '刷新'" aria-label="刷新" :disabled="isRefreshingAll" @click="refreshAll">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <template v-if="refreshAllDone">
                  <path d="M20 6 9 17l-5-5"></path>
                </template>
                <template v-else>
                  <path d="M21 12a9 9 0 0 1-15.4 6.4"></path>
                  <path d="M3 12A9 9 0 0 1 18.4 5.6"></path>
                  <path d="M18 2v4h-4"></path>
                  <path d="M6 22v-4h4"></path>
                </template>
              </svg>
            </button>
            <button
              v-if="isMobileLayout"
              class="sidebar-close-button"
              type="button"
              title="隐藏侧边栏"
              aria-label="隐藏侧边栏"
              @click="closeSidebarDrawer"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M18 6 6 18"></path>
                <path d="m6 6 12 12"></path>
              </svg>
            </button>
          </div>

          <section ref="projectPicker" class="sidebar-section project-picker-section">
            <button class="project-select" type="button" @click="toggleProjectMenu">
              <strong>{{ activeProject.name }}</strong>
              <span>{{ activeProject.path }}</span>
            </button>
            <div v-if="isProjectMenuOpen" class="project-menu">
              <div v-for="project in projects" :key="project.id" class="project-menu-row">
                <template v-if="deletingProjectId === project.id">
                  <span class="project-delete-confirm">
                    <span class="project-delete-title">删除项目？</span>
                    <span class="project-delete-actions" @click.stop @mousedown.stop>
                      <button type="button" @click.stop="void confirmDeleteProject(project.id, 'keepData')">保留数据</button>
                      <button class="danger" type="button" @click.stop="void confirmDeleteProject(project.id, 'deleteData')">完全删除</button>
                      <button type="button" @click.stop="cancelDeleteProject">取消</button>
                    </span>
                  </span>
                </template>
                <template v-else-if="editingProjectId === project.id">
                  <input
                    v-model="projectNameDraft"
                    class="project-custom-input project-rename-input"
                    type="text"
                    autofocus
                    placeholder="助手名"
                    @click.stop
                    @mousedown.stop
                    @blur="void applyRenameProject()"
                    @keydown.enter.prevent="void applyRenameProject()"
                    @keydown.esc.prevent="cancelRenameProject"
                  />
                </template>
                <template v-else>
                  <button
                    class="project-menu-item"
                    :class="{ active: project.id === activeProjectId }"
                    type="button"
                    @click="void selectProject(project.id)"
                  >
                    <strong>{{ project.name }}</strong>
                    <span>{{ project.path }}</span>
                  </button>
                  <button class="project-icon-action" type="button" title="改名" aria-label="改名" @click.stop="startRenameProject(project)">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 20h9"></path>
                      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
                    </svg>
                  </button>
                  <button class="project-icon-action danger project-delete-trigger" type="button" title="删除项目" aria-label="删除项目" @click.stop="startDeleteProject(project)">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M3 6h18"></path>
                      <path d="M8 6V4h8v2"></path>
                      <path d="M19 6l-1 15H6L5 6"></path>
                      <path d="M10 11v6"></path>
                      <path d="M14 11v6"></path>
                    </svg>
                  </button>
                </template>
              </div>
              <template v-if="!isCustomProjectOpen">
                <button class="project-menu-action with-divider" type="button" @click="void openDefaultProject()">
                  <svg viewBox="0 0 10 10" aria-hidden="true">
                    <path d="M1 3a1 1 0 0 1 1-1h2l1 1.5h3.5A.5.5 0 0 1 9 4v4a.5.5 0 0 1-.5.5h-7A.5.5 0 0 1 1 8Z"></path>
                  </svg>
                  <span>添加助手</span>
                </button>
                <button class="project-menu-action" type="button" @click="openCustomProject">
                  <svg viewBox="0 0 10 10" aria-hidden="true">
                    <path d="M5 1v8M1 5h8"></path>
                  </svg>
                  <span>使用指定目录添加助手</span>
                </button>
              </template>
              <div v-else class="project-custom-box">
                <input
                  ref="customProjectInput"
                  v-model="newProjectName"
                  class="project-custom-input"
                  type="text"
                  placeholder="助手名称"
                  @click.stop
                  @keydown.enter.prevent="void applyCustomProject()"
                  @keydown.esc.prevent="cancelCustomProject"
                />
                <input
                  v-model="customProjectPath"
                  class="project-custom-input"
                  type="text"
                  :readonly="customProjectMode === 'default'"
                  :placeholder="customProjectMode === 'default' ? '正在生成默认工作目录...' : '工作目录路径'"
                  @click.stop
                  @keydown.enter.prevent="void applyCustomProject()"
                  @keydown.esc.prevent="cancelCustomProject"
                />
                <div v-if="customProjectError" class="project-custom-error">{{ customProjectError }}</div>
                <div class="project-custom-actions">
                  <button
                    class="primary"
                    type="button"
                    :disabled="isCreatingDefaultProject || !newProjectName.trim() || !customProjectPath.trim()"
                    @click="void applyCustomProject()"
                  >添加</button>
                  <button type="button" @click="cancelCustomProject">取消</button>
                </div>
              </div>
            </div>
          </section>

          <div class="sidebar-lists" :class="{ 'apps-collapsed': !isAppsExpanded }">
          <section class="sidebar-section sessions-section">
            <div class="sessions-list">
              <div
                v-for="session in visibleSessions"
                :key="session.id"
                class="session-item"
                :class="{ active: session.id === activeSessionId, branch: session.depth > 0, deleting: deletingSessionId === session.id }"
                :style="{ paddingLeft: 10 + session.depth * 12 + 'px' }"
                @click="selectSession(session.id)"
              >
                <template v-if="deletingSessionId === session.id">
                  <span class="session-delete-text">删除“{{ session.title }}”？</span>
                  <span class="session-inline-actions" @click.stop @mousedown.stop>
                    <button type="button" @click.stop="void confirmDeleteSession(session.id)">删除</button>
                    <button type="button" @click.stop="cancelDeleteSession">取消</button>
                  </span>
                </template>
                <template v-else-if="renamingSessionId === session.id">
                  <input
                    v-model="sessionNameDraft"
                    class="session-rename-input"
                    type="text"
                    autofocus
                    @click.stop
                    @mousedown.stop
                    @blur="void applyRenameSession()"
                    @keydown.enter.prevent="void applyRenameSession()"
                    @keydown.esc.prevent="cancelRenameSession"
                  />
                </template>
                <template v-else>
                  <span class="session-main">
                    <span class="session-title-line">
                      <span v-if="session.depth > 0" class="tree-mark">↳</span>
                      <strong>{{ session.title }}</strong>
                    </span>
                    <span>{{ session.time }} · {{ session.branch }}</span>
                  </span>
                  <button
                    v-if="hasSessionChildren(session)"
                    class="session-tree-toggle"
                    :class="{ collapsed: collapsedSessionIds[session.id] }"
                    type="button"
                    :title="collapsedSessionIds[session.id] ? '展开子会话' : '收起子会话'"
                    :aria-label="collapsedSessionIds[session.id] ? '展开子会话' : '收起子会话'"
                    @click.stop="toggleSessionCollapsed(session.id)"
                  >
                    <svg viewBox="0 0 10 10" aria-hidden="true">
                      <path d="M2 3.5 5 6.5 8 3.5"></path>
                    </svg>
                  </button>
                  <span class="session-hover-actions">
                    <button class="session-icon-action" type="button" title="改名" aria-label="改名" @click.stop="startRenameSession(session)">
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 20h9"></path>
                        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
                      </svg>
                    </button>
                    <button class="session-icon-action danger" type="button" title="删除" aria-label="删除" @click.stop="startDeleteSession(session.id)">
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M3 6h18"></path>
                        <path d="M8 6V4h8v2"></path>
                        <path d="M19 6l-1 15H6L5 6"></path>
                        <path d="M10 11v6"></path>
                        <path d="M14 11v6"></path>
                      </svg>
                    </button>
                  </span>
                </template>
              </div>
            </div>

          </section>
          <AppsLauncher
            :apps="isAllAppsOpen ? availableApps : pinnedApps" :pinned-keys="pinnedAppKeys" :active-key="activeAppKey" :opening-key="openingAppKey"
            :view="appListView" :expanded="isAppsExpanded" :all="isAllAppsOpen" :error="appCatalogError || appPreferencesError || appError" :catalog-error="Boolean(appCatalogError)" :preferences-error="Boolean(appPreferencesError)"
            @open="void openApp($event)" @toggle-pin="togglePinnedApp" @reorder="reorderApps"
            @toggle-expanded="isAppsExpanded = !isAppsExpanded" @expand="isAppsExpanded = true"
            @toggle-view="toggleAppListView" @toggle-all="isAllAppsOpen = !isAllAppsOpen; isAppsExpanded = true"
            @details="showAppErrorDetails"
          />

          </div>

          <div class="sidebar-footer">
            <details ref="settingsNav" class="settings-nav" @keydown.esc="settingsNav && (settingsNav.open = false)">
              <summary role="button" aria-label="设置">设置 <em v-if="securityPendingCount" class="sidebar-footer-badge">{{ securityPendingCount }}</em></summary>
              <nav aria-label="设置分类">
                <button type="button" @click="openSettings()">通用与权限 <em v-if="securityPendingCount" class="sidebar-footer-badge">{{ securityPendingCount }}</em></button>
                <HomeScreenGuide @open="settingsNav && (settingsNav.open = false)" />
              </nav>
            </details>
            <button type="button" @click="openDialog('modelManager')">模型</button>
            <button type="button" @click="openDialog('skillManager')">扩展</button>
          </div>
        </aside>

        <div
          v-if="isSidebarVisible && !isMobileLayout"
          class="column-resizer sidebar-resizer"
          role="separator"
          aria-label="调整左侧栏宽度"
          @pointerdown.stop="startColumnResize('sidebar', $event)"
        ></div>

        <section
          v-show="(!isExclusiveApp && !activeAppTab) || (activeAppTab && (!isExclusiveApp || exclusiveAgentPanel) && rightPanelTab === 'chat' && isChatDrawerOpen)"
          class="chat-panel"
          :class="{ 'blank-session-start': isBlankSessionStart, 'app-chat-drawer': activeAppTab && isAppDrawerMode }"
          :style="{ '--composer-status-clearance': composerStatusClearance }"
        >
          <div v-if="activeAppTab && isExclusiveApp" class="exclusive-agent-header"><strong>Agent 对话</strong><button type="button" class="topbar-icon-button" aria-label="关闭对话" @click="closeRightPanel">×</button></div>
          <RightPanelTabs v-else-if="activeAppTab" :active-tab="rightPanelTab" :show-chat="true" :panels="rightExtensionPanels" @select="selectRightPanelTab" @close="closeRightPanel" />
          <div class="chat-topbar">
            <button
              v-show="!activeAppTab"
              class="topbar-icon-button"
              :class="{ active: !isSidebarOpen }"
              type="button"
              :title="isSidebarOpen ? '隐藏侧边栏' : '显示侧边栏'"
              :aria-label="sidebarToggleTitle"
              @click="toggleSidebar"
            >
              <WorkspaceIcon kind="left-panel" />
            </button>
            <button
              v-show="!activeAppTab"
              class="topbar-icon-button"
              :class="{ active: isDarkMode }"
              type="button"
              :title="isDarkMode ? '切换浅色模式' : '切换深色模式'"
              :aria-label="themeToggleTitle"
              :aria-pressed="isDarkMode"
              @click="toggleTheme"
            >
              <WorkspaceIcon kind="theme" :dark="isDarkMode" />
            </button>

            <div ref="topPanelTriggerGroup" class="topbar-session-tools">
              <span class="topbar-session-inline">
              <SessionTransferMenu :blank="isBlankSession" :mobile="isMobileLayout" :dark="isDarkMode" @export="exportHtml" @import="importSession" />
              <button ref="collaborationTrigger" class="topbar-text-button" type="button" title="Agent 合作" :aria-label="collaborationPending ? `Agent 合作，${collaborationPending} 项未完成` : 'Agent 合作'" @click="collaborationView='tasks'"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="3"/><circle cx="17" cy="9" r="2"/><path d="M2 21v-3a6 6 0 0 1 12 0v3m3-6a4 4 0 0 1 5 4v2"/></svg><span>合作</span><small v-if="collaborationPending" class="collaboration-pending-count">{{ collaborationPending }}</small></button>
              <button
                class="topbar-text-button"
                :class="{ active: activeTopPanel === 'branches' }"
                type="button"
                title="分支"
                aria-label="分支"
                @click="toggleTopPanel('branches')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="6" cy="6" r="2"></circle>
                  <circle cx="18" cy="18" r="2"></circle>
                  <path d="M6 8v3a7 7 0 0 0 7 7h3"></path>
                  <path d="M6 8v10"></path>
                </svg>
                <span>分支</span>
              </button>
              <button
                class="topbar-text-button"
                :class="{ active: activeTopPanel === 'system' }"
                type="button"
                title="提示词"
                aria-label="提示词"
                @click="toggleTopPanel('system')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3 4 7v6c0 4 3.5 6.5 8 8 4.5-1.5 8-4 8-8V7l-8-4Z"></path>
                  <path d="M9 12h6"></path>
                  <path d="M12 9v6"></path>
                </svg>
                <span>提示词</span>
              </button>
              </span>
            </div>

            <details ref="tokenDetails" class="topbar-token-details" @keydown.esc="tokenDetails && (tokenDetails.open = false)">
              <summary class="topbar-token-summary" aria-label="会话统计">
                <span v-for="item in topbarStats" :key="item.label">
                  <em>{{ item.label }}</em>
                  <strong>{{ item.value }}</strong>
                </span>
              </summary>
              <div class="topbar-token-breakdown">
                <div class="topbar-token-breakdown-head">
                  <strong>会话统计</strong>
                </div>
                <div class="topbar-token-breakdown-list">
                  <span v-for="item in topbarStats" :key="item.label">
                    <em>{{ item.label }}</em>
                    <strong>{{ item.value }}</strong>
                  </span>
                </div>
                <div class="topbar-token-breakdown-head">
                  <strong>Token 来源明细</strong>
                  <span>本地估算，不代表供应商账单</span>
                </div>
                <div class="topbar-token-breakdown-list">
                  <span v-for="item in tokenBreakdownRows" :key="item.label">
                    <em>{{ item.label }}</em>
                    <strong>{{ item.value }}</strong>
                  </span>
                </div>
              </div>
            </details>
            <button
              v-show="!activeAppTab"
              class="topbar-icon-button right-panel-toggle"
              :class="{ active: !isRightPanelVisible }"
              type="button"
              :title="isRightPanelVisible ? '隐藏右侧栏' : '显示右侧栏'"
              :aria-label="rightPanelToggleTitle"
              @click="toggleRightPanel"
            >
              <WorkspaceIcon kind="right-panel" />
            </button>
          </div>

          <div v-if="activeTopPanel" ref="topPanelPopover" class="topbar-popover">
            <template v-if="activeTopPanel === 'branches'">
              <label><input v-model="carryBranchSummary" type="checkbox" :disabled="navigatingBranch" />携带离开分支的结论（会调用一次模型总结）</label>
              <button v-if="navigatingBranch" type="button" @click="abortBranchSummary">取消切换</button>
              <div v-if="branchRows.length > 0" class="branch-tree-list">
                <button
                  v-for="row in branchRows"
                  :key="row.id"
                  class="branch-tree-row"
                  :class="{ active: row.isActive, path: row.isOnPath }"
                  :disabled="navigatingBranch || isStreaming"
                  type="button"
                  @click="void selectBranchLeaf(row.id)"
                >
                  <span class="branch-tree-lines" aria-hidden="true">
                    <i v-for="(line, index) in row.parentLines" :key="index" :class="{ active: line }"></i>
                    <i class="connector" :class="{ last: row.isLast }"></i>
                  </span>
                  <span class="branch-dot"></span>
                  <span v-if="row.role" class="branch-role" :class="{ user: row.role === 'user' }">{{ row.role === 'user' ? 'U' : 'A' }}</span>
                  <span v-if="row.skipped > 0" class="branch-skipped">+{{ row.skipped }}</span>
                  <strong>{{ row.label }}</strong>
                </button>
              </div>
              <div v-else class="prompt-empty">
                <span>{{ branchEmptyText }}</span>
              </div>
            </template>
            <template v-else>
              <div v-if="systemPrompt" class="system-prompt-panel">
                <pre>{{ systemPrompt }}</pre>
              </div>
              <div v-else-if="systemPrompt === ''" class="prompt-empty">
                <span>提示词为空。</span>
              </div>
              <div v-else class="prompt-empty">
                <span>发送消息后加载提示词。</span>
              </div>
            </template>
          </div>

          <CollaborationCenter :project-id="activeProjectId" :session-id="activeSessionId" :view="collaborationView" :selection="selectedCollaboration" :anchor="collaborationTrigger" :agent-running="isStreaming || isSubmittingPrompt" @view="collaborationView=$event" @selection="selectedCollaboration=$event" @pending="collaborationPending=$event" @origin="openCollaborationOrigin" @app-origin="openCollaborationApp" @continue="continueCollaboration" @deleted="cooperationDeleted" />
          <div ref="messageList" class="message-list" :class="{ 'reading-history': showJumpToBottom }">
            <div ref="messageContent" class="message-list-content">
            <div v-if="hasEarlierConversationMessages" class="message-history-gate">
              <button type="button" :disabled="isLoadingEarlierMessages" @click="showEarlierConversationMessages">
                {{ isLoadingEarlierMessages ? '加载中...' : '显示更早消息' }}
              </button>
              <span v-if="messageWindowSummary">{{ messageWindowSummary }}</span>
            </div>
            <div v-if="isLoadingMessages && visibleMessages.length === 0 && !isBlankSessionStart" class="empty-messages">
              <strong>正在加载消息</strong>
              <span>会话内容加载完成后会自动显示。</span>
            </div>
            <div v-else-if="visibleMessages.length === 0 && !isBlankSessionStart" class="empty-messages">
              <strong>暂无消息</strong>
              <span>发送第一条消息开始会话。</span>
            </div>

            <article
              v-for="message in renderedConversationMessages"
              :key="message.id"
              class="message"
              :data-message-id="message.id"
              :class="{
                'user-message': message.role === 'user',
                'assistant-message': message.role !== 'user',
                'tool-message': message.role === 'tool',
                'system-message': message.role === 'system',
                'compact-marker-message': isCompactMarker(message),
                'message-error': isAssistantMessageError(message),
                'message-pending': message.status === 'pending',
                'message-failed': message.status === 'failed',
                'message-virtualized': shouldVirtualizeMessage(message),
                'assistant-process-hidden-message': shouldHideAssistantProcessMessage(message),
                'streaming-message': message.id === visibleStreamingMessage?.id,
                'assistant-turn-continuation': isAssistantTurnContinuation(message),
                'assistant-turn-final': isAssistantTurnFinal(message),
                'active-user-message': isActiveUserMessage(message),
                'user-message-collapsible': isCollapsibleUserMessage(message),
                'user-message-expanded': isUserMessageExpanded(message)
              }"
            >
              <template v-if="message.role === 'user'">
                <div class="user-bubble">
                  <div class="user-bubble-content">
                  <template v-for="(block, index) in messageDisplayBlocks(message)" :key="block.type + '-' + index">
                    <LinkedText v-if="block.type === 'text'" :text="block.text" @file="openChatFile" />
                    <span v-else-if="block.type === 'image' && messageImageSrc(block, activeProjectId, activeProject.path)" class="message-media">
                      <img class="message-image" :src="messageImageSrc(block, activeProjectId, activeProject.path)" alt="图片附件" loading="lazy" decoding="async" />
                      <span class="message-media-actions">
                        <button class="message-media-action" type="button" title="查看大图" aria-label="查看大图" @click.stop="openMessageImage(block, activeProjectId, activeProject.path)">
                          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5"></path></svg>
                        </button>
                        <button v-if="canReferenceMediaBlock(block)" class="message-media-action" type="button" title="引用媒体" aria-label="引用媒体" @click.stop="referenceMediaBlock(block)">
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path>
                            <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path>
                          </svg>
                        </button>
                      </span>
                    </span>
                    <span v-else-if="block.type === 'video' && messageVideoSrc(block, activeProjectId, activeProject.path)" class="message-media">
                      <video class="message-video" :src="messageVideoSrc(block, activeProjectId, activeProject.path)" controls preload="metadata"></video>
                      <button v-if="canReferenceMediaBlock(block)" class="message-media-reference" type="button" title="引用媒体" aria-label="引用媒体" @click.stop="referenceMediaBlock(block)">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path>
                          <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path>
                        </svg>
                      </button>
                    </span>
                    <span v-else-if="block.type === 'attachment'" class="message-attachment">
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                        <path d="M14 2v6h6"></path>
                      </svg>
                      <span>{{ block.name }}</span>
                    </span>
                    <div v-else-if="block.type === 'code'" class="message-code">
                      <div class="message-code-head">
                        <span class="message-code-language">{{ codeBlockLanguage(block) }}</span>
                        <button
                          type="button"
                          :class="{ copied: copiedCodeBlockId === codeBlockId(message, index) }"
                          :title="copiedCodeBlockId === codeBlockId(message, index) ? '已复制代码' : '复制代码'"
                          @click.stop="void copyCodeBlock(message, block, index)"
                        >
                          <svg v-if="copiedCodeBlockId === codeBlockId(message, index)" viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M20 6 9 17l-5-5"></path>
                          </svg>
                          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="9" y="9" width="13" height="13" rx="2"></rect>
                            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                          </svg>
                          <span class="message-code-copy-label">{{ copiedCodeBlockId === codeBlockId(message, index) ? '已复制' : '复制' }}</span>
                        </button>
                      </div>
                      <pre class="message-code-body"><code>{{ block.code }}</code></pre>
                    </div>
                  </template>
                  <small v-if="message.error">{{ message.error }}</small>
                  </div>
                  <button
                    v-if="isCollapsibleUserMessage(message)"
                    class="user-message-expand"
                    type="button"
                    :title="isUserMessageExpanded(message) ? '收起问题' : '展开完整问题'"
                    :aria-label="isUserMessageExpanded(message) ? '收起问题' : '展开完整问题'"
                    @click="toggleUserMessageExpansion(message)"
                  >
                    <svg viewBox="0 0 10 10" aria-hidden="true">
                      <path d="M2 3.5 5 6.5 8 3.5"></path>
                    </svg>
                  </button>
                </div>
                <div class="message-actions user-actions">
                  <button type="button" :class="{ copied: copiedMessageId === message.id }" :title="copiedMessageId === message.id ? '已复制' : '复制消息'" @click="void copyMessage(message)">
                    <svg v-if="copiedMessageId === message.id" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5"></path>
                    </svg>
                    <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="9" y="9" width="13" height="13" rx="2"></rect>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                    </svg>
                    <span>{{ copiedMessageId === message.id ? '已复制' : '复制' }}</span>
                  </button>
                  <button
                    v-if="canEditFromMessage(message)"
                    type="button"
                    :disabled="isStreaming || isStoppingGeneration"
                    :title="isStreaming || isStoppingGeneration ? '回复停止后可编辑' : '从这里编辑'"
                    @click="editFromMessage(message)"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m15 10 5 5-5 5"></path>
                      <path d="M4 4v7a4 4 0 0 0 4 4h12"></path>
                    </svg>
                    <span>从这里编辑</span>
                  </button>
                  <button v-if="canForkFromMessage(message)" type="button" title="从这里创建子会话" @click="void forkFromMessage(message)">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 3v12"></path>
                      <circle cx="18" cy="6" r="3"></circle>
                      <circle cx="6" cy="18" r="3"></circle>
                      <path d="M18 9a9 9 0 0 1-9 9"></path>
                    </svg>
                    <span>分叉</span>
                  </button>
                  <span>{{ message.time ?? '' }}</span>
                </div>
              </template>

              <template v-else-if="message.role === 'system' && isCompactMarker(message)">
                <div class="compact-marker">
                  <span class="compact-marker-line"></span>
                  <div class="compact-marker-pill">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 14h6v6"></path>
                      <path d="M20 10h-6V4"></path>
                      <path d="m10 14-7 7"></path>
                      <path d="m21 3-7 7"></path>
                    </svg>
                    <strong>上下文已总结</strong>
                    <span>{{ compactMarkerText(message) }}</span>
                    <em v-if="message.time">{{ message.time }}</em>
                  </div>
                  <span class="compact-marker-line"></span>
                </div>
              </template>

              <template v-else-if="message.role === 'tool'">
                <div class="assistant-meta">
                  <span>{{ isToolMessageError(message) ? '工具失败' : '工具结果' }}</span>
                  <span v-if="message.time">{{ message.time }}</span>
                </div>
                <ToolActivityGroup :items="toolMessageActivityItems(message)" @toggle="toggleToolActivity" />
              </template>

              <template v-else>
                <div v-if="message.role === 'system' || shouldShowAssistantHeader(message)" class="assistant-meta">
                  <span>{{ message.role === 'system' ? systemMetaLabel(message) : assistantTurnMetaLabel(message) }}</span>
                </div>
                <div class="assistant-content">
                  <template v-if="message.role === 'assistant'">
                    <button
                      v-if="shouldShowCompletedAssistantProcess(message)"
                      class="assistant-completed-process"
                      type="button"
                      :aria-expanded="isCompletedAssistantProcessExpanded(message)"
                      @click="toggleCompletedAssistantProcess(message)"
                    >
                      <strong>{{ completedAssistantProcessLabel(message) }}</strong>
                      <svg class="assistant-completed-process-chevron" viewBox="0 0 10 10" aria-hidden="true">
                        <path d="M3.5 2 6.5 5 3.5 8"></path>
                      </svg>
                    </button>
                    <div
                      v-for="(item, itemIndex) in assistantDisplayItems(message)"
                      v-show="shouldShowAssistantDisplayItem(message, itemIndex)"
                      :key="item.key"
                      class="assistant-display-item"
                    >
                      <div
                        v-if="shouldShowAssistantReplyDivider(message, itemIndex)"
                        class="assistant-reply-divider"
                        role="separator"
                        aria-label="最终回复"
                      >
                        <span>最终回复</span>
                      </div>
                      <ToolActivityGroup
                        v-if="item.kind === 'toolGroup'"
                        :items="toolActivityItems(message, item.blocks)"
                        @toggle="toggleToolActivity"
                      />
                      <AssistantProcessGroup
                        v-else-if="item.kind === 'processGroup'"
                        :active="isAssistantProcessActive(message, item)"
                        :entries="assistantProcessEntries(message, item)"
                        @toggle="toggleToolActivity"
                      />
                      <LinkedText
                        v-else-if="item.kind === 'block' && item.block.type === 'text'"
                        :text="item.block.text"
                        :class="{ 'assistant-process-commentary': item.block.phase === 'commentary' }"
                        @file="openChatFile"
                      />
                      <span v-else-if="item.kind === 'block' && item.block.type === 'image' && messageImageSrc(item.block, activeProjectId, activeProject.path)" class="message-media">
                        <img class="message-image" :src="messageImageSrc(item.block, activeProjectId, activeProject.path)" alt="图片附件" loading="lazy" decoding="async" />
                        <span class="message-media-actions">
                          <button class="message-media-action" type="button" title="查看大图" aria-label="查看大图" @click.stop="openMessageImage(item.block, activeProjectId, activeProject.path)">
                            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5"></path></svg>
                          </button>
                          <button v-if="canReferenceMediaBlock(item.block)" class="message-media-action" type="button" title="引用媒体" aria-label="引用媒体" @click.stop="referenceMediaBlock(item.block)">
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path>
                              <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path>
                            </svg>
                          </button>
                        </span>
                      </span>
                      <span v-else-if="item.kind === 'block' && item.block.type === 'video' && messageVideoSrc(item.block, activeProjectId, activeProject.path)" class="message-media">
                        <video class="message-video" :src="messageVideoSrc(item.block, activeProjectId, activeProject.path)" controls preload="metadata"></video>
                        <button v-if="canReferenceMediaBlock(item.block)" class="message-media-reference" type="button" title="引用媒体" aria-label="引用媒体" @click.stop="referenceMediaBlock(item.block)">
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9"></path>
                            <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1"></path>
                          </svg>
                        </button>
                      </span>
                      <span v-else-if="item.kind === 'block' && item.block.type === 'attachment'" class="message-attachment">
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                          <path d="M14 2v6h6"></path>
                        </svg>
                        <span>{{ item.block.name }}</span>
                      </span>
                      <div v-else-if="item.kind === 'block' && item.block.type === 'code'" class="message-code">
                        <div class="message-code-head">
                          <span class="message-code-language">{{ codeBlockLanguage(item.block) }}</span>
                          <button
                            type="button"
                            :class="{ copied: copiedCodeBlockId === codeBlockId(message, item.index) }"
                            :title="copiedCodeBlockId === codeBlockId(message, item.index) ? '已复制代码' : '复制代码'"
                            @click.stop="void copyCodeBlock(message, item.block, item.index)"
                          >
                            <svg v-if="copiedCodeBlockId === codeBlockId(message, item.index)" viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M20 6 9 17l-5-5"></path>
                            </svg>
                            <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                              <rect x="9" y="9" width="13" height="13" rx="2"></rect>
                              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                            </svg>
                            <span class="message-code-copy-label">{{ copiedCodeBlockId === codeBlockId(message, item.index) ? '已复制' : '复制' }}</span>
                          </button>
                        </div>
                        <pre class="message-code-body"><code>{{ item.block.code }}</code></pre>
                      </div>
                    </div>
                  </template>
                  <p v-else-if="message.text" class="message-text">{{ message.text }}</p>
                  <details v-if="isAssistantMessageError(message)" class="assistant-error-block">
                    <summary>
                      <span class="assistant-error-state" aria-hidden="true">
                        <svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"></circle><path d="M8 4.8v3.8M8 11.2h.01"></path></svg>
                      </span>
                      <strong>{{ assistantErrorTitle(message) }}</strong>
                      <span class="assistant-error-preview">{{ message.errorMessage || 'PiAgent 返回了错误，但没有提供错误详情。' }}</span>
                      <svg class="assistant-error-chevron" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5"></path></svg>
                    </summary>
                    <pre>{{ message.errorMessage || 'PiAgent 返回了错误，但没有提供错误详情。' }}</pre>
                  </details>
                </div>
                <div v-if="message.role === 'system' || shouldShowAssistantFooter(message)" class="assistant-footer">
                  <span v-if="message.role === 'system'">{{ systemMetaLabel(message) }}</span>
                  <span v-else-if="assistantTurnUsageLabel(message)">{{ assistantTurnUsageLabel(message) }}</span>
                  <button
                    v-if="message.role === 'assistant' && speechOutputAvailable && assistantSpeechText(message)"
                    class="message-speech-button"
                    type="button"
                    :class="{ speaking: activeSpeechKey === message.id }"
                    :aria-label="activeSpeechKey === message.id ? '停止朗读' : '朗读回复'"
                    :aria-pressed="activeSpeechKey === message.id"
                    :title="activeSpeechKey === message.id ? '停止朗读' : '朗读回复'"
                    @click="toggleMessageSpeech(message)"
                  >
                    <svg v-if="activeSpeechKey === message.id" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>
                    <svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4z"></path><path d="M16 9a5 5 0 0 1 0 6M18.5 6.5a9 9 0 0 1 0 11"></path></svg>
                    <span>{{ activeSpeechKey === message.id ? '停止' : '朗读' }}</span>
                  </button>
                  <button type="button" :class="{ copied: copiedMessageId === message.id }" :title="copiedMessageId === message.id ? '已复制' : '复制最终回复'" @click="void copyMessage(message)">
                    <svg v-if="copiedMessageId === message.id" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5"></path>
                    </svg>
                    <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="9" y="9" width="13" height="13" rx="2"></rect>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                    </svg>
                    <span>{{ copiedMessageId === message.id ? '已复制' : '复制' }}</span>
                  </button>
                  <em v-if="message.time">{{ message.time }}</em>
                </div>
              </template>
            </article>

            </div>
          </div>

          <div class="composer-shell">
            <button
              v-if="showJumpToBottom"
              class="conversation-jump-button"
              type="button"
              title="回到底部"
              aria-label="回到底部"
              @click="scrollMessagesToBottom('smooth')"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 5v14"></path>
                <path d="m6 13 6 6 6-6"></path>
              </svg>
              <span v-if="isStreaming" aria-hidden="true"></span>
            </button>
            <div v-if="isBlankSessionStart" class="blank-session-brand" aria-label="新会话">
              <div>
                <span class="blank-session-mark">π</span>
                <strong>Pinory｜元栖</strong>
                <em>新会话</em>
              </div>
            </div>
            <div
              v-if="securityPendingCount || securityApprovalNotice || secretApprovalNotice || turnPlan || isSubmittingPrompt || isStreaming || activeBackgroundMediaTask"
              ref="composerStatusStack"
              class="composer-status-stack"
              :class="{ muted: showJumpToBottom && !securityPendingCount && !secretApprovalNotice, 'with-approvals': securityPendingCount > 0 }"
              aria-live="polite"
            >
              <SecurityApprovalPanel pending-only :active-session-id="activeSessionId" :sessions="securitySessions" :plugins="securityPlugins" />
              <section v-if="secretApprovalNotice" class="composer-approval-expired" role="status">
                <span>{{ secretApprovalNotice }}</span>
                <button type="button" class="security-text-button" aria-label="关闭审批提示" @click="dismissSecretApprovalNotice">关闭</button>
              </section>
              <section v-if="turnPlan" class="composer-turn-plan" :class="{ expanded: isTurnPlanExpanded, finished: turnPlan.finished }">
                <button
                  class="composer-turn-plan-summary"
                  type="button"
                  :aria-expanded="isTurnPlanExpanded"
                  title="展开或收起本轮计划"
                  @click="toggleTurnPlanExpanded"
                >
                  <svg class="composer-turn-plan-icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M9 6h11"></path>
                    <path d="M9 12h11"></path>
                    <path d="M9 18h11"></path>
                    <path d="M4 6h.01"></path>
                    <path d="M4 12h.01"></path>
                    <path d="M4 18h.01"></path>
                  </svg>
                  <strong>本轮计划 {{ turnPlanProgressLabel }}</strong>
                  <span>{{ turnPlanCurrentLabel }}</span>
                  <svg class="composer-turn-plan-chevron" viewBox="0 0 10 10" aria-hidden="true">
                    <path d="M2 3.5 5 6.5 8 3.5"></path>
                  </svg>
                </button>
                <ol v-if="isTurnPlanExpanded" class="composer-turn-plan-items">
                  <li v-for="item in turnPlan.items" :key="item.id" :class="`status-${item.status}`">
                    <span class="composer-turn-plan-state" aria-hidden="true"></span>
                    <span>{{ item.title }}</span>
                    <em>{{ turnPlanItemStateLabel(item.status) }}</em>
                  </li>
                </ol>
              </section>
              <div v-if="activeBackgroundMediaTask" class="composer-live-status composer-media-status">
                <span class="composer-live-spinner" aria-hidden="true"></span>
                <strong>{{ activeBackgroundMediaTaskLabel }}</strong>
                <span>完成后自动继续</span>
              </div>
              <div v-if="isSubmittingPrompt" class="composer-live-status composer-submit-status" role="status">
                <span class="composer-live-spinner" aria-hidden="true"></span>
                <strong>正在准备发送</strong>
                <span>正在整理消息和会话上下文</span>
              </div>
              <div v-if="isStreaming" class="composer-live-status">
                <span class="composer-live-spinner" aria-hidden="true"></span>
                <strong>{{ liveStreamStatusLabel }}</strong>
                <span class="composer-live-elapsed">{{ streamElapsedSeconds }}s</span>
                <span v-if="streamingTokenStats.tokensPerSecond !== null" class="composer-live-speed">
                  {{ formatStreamingSpeed(streamingTokenStats.tokensPerSecond) }}
                </span>
                <span v-if="streamingTokenStats.estimatedTokens > 0" class="composer-live-tokens">
                  约 {{ streamingTokenStats.estimatedTokens }} tokens
                </span>
              </div>
            </div>
            <form
              ref="composerForm"
              class="composer"
              :class="{ expanded: isComposerExpanded, 'drag-active': isAttachmentDragActive }"
              @dragenter.prevent="handleAttachmentDragEnter"
              @dragover.prevent="handleAttachmentDragOver"
              @dragleave="handleAttachmentDragLeave"
              @drop.prevent="void handleAttachmentDrop($event)"
              @submit.prevent="submitPrompt"
            >
            <div v-if="compactError || compactStatus" class="composer-compact-feedback" :class="`compact-status-${compactError ? 'error' : compactStatusKind}`" role="status">{{ compactError || compactStatus }}</div>
            <input ref="fileInput" class="composer-file-input" type="file" multiple @change="void handleAttachmentChange($event)" />
            <div v-if="isAttachmentDragActive" class="composer-drop-target" aria-hidden="true">
              <strong>松开添加附件</strong>
              <span>文件将上传到当前项目</span>
            </div>
            <div class="composer-input-row">
              <div class="composer-body">
                <div v-if="selectedCapabilities.length > 0" class="composer-capability-strip">
                  <span
                    v-for="capability in selectedCapabilities"
                    :key="capability.id"
                    class="composer-capability-chip"
                    :class="`availability-${capability.availability}`"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 5h16v14H4z"></path>
                      <path d="M8 9h8M8 13h5"></path>
                    </svg>
                    <span>{{ capability.label }}</span>
                    <em v-if="capability.pluginEnabled === false">启用后发送</em>
                    <em v-else-if="capability.availability === 'metadata-pending'">发送时加载</em>
                    <button type="button" title="移除所选能力" aria-label="移除所选能力" @click="removeSelectedCapability(capability.id)">×</button>
                  </span>
                </div>
                <div v-if="selectedCollaboration" class="composer-capability-strip"><span class="composer-capability-chip"><button class="composer-collaboration-label" type="button" @click="collaborationView='select'">合作 · {{ selectedCollaboration.projects.slice(0,2).map(p=>projects.find(project=>project.id===p.projectId)?.name??'项目').join('、') }}{{ selectedCollaboration.projects.length>2?` +${selectedCollaboration.projects.length-2}`:'' }}</button><button type="button" title="移除本条消息的合作" @click="selectedCollaboration=null">×</button></span></div>
                <div v-if="attachments.length > 0" class="attachment-strip">
                  <span v-for="attachment in attachments" :key="attachment.id" class="attachment-chip">
                    <img v-if="attachment.mimeType.startsWith('image/')" :src="attachmentImageSrc(attachment)" alt="" />
                    <span>{{ attachment.name }}</span>
                    <button type="button" title="移除附件" @click="removeAttachment(attachment.id)">×</button>
                  </span>
                </div>
                <div v-if="isUploadingAttachments" class="attachment-upload-status" role="status">
                  <span class="composer-live-spinner" aria-hidden="true"></span>
                  <span>正在上传 {{ pendingAttachmentUploadCount }} 个附件</span>
                </div>
                <textarea
                  ref="draftInput"
                  v-model="draft"
                  rows="1"
                  enterkeyhint="enter"
                  placeholder="输入你的问题或任务..."
                  @compositionend="handleDraftCompositionEnd"
                  @compositionstart="handleDraftCompositionStart"
                  @input="handleDraftInput"
                  @keydown="handleDraftKeydown"
                  @paste="handleAttachmentPaste"
                ></textarea>
              </div>
              <div class="composer-submit-column">
                <VoiceControls
                  ref="voiceController"
                  :project-id="activeProjectId"
                  :session-id="activeSessionId"
                  :speech-input-available="speechInputAvailable"
                  :speech-output-available="speechOutputAvailable"
                  :can-auto-send="canAutoVoiceSend"
                  :is-streaming="isStreaming"
                  :latest-reply-id="latestAssistantSpeech.id"
                  :latest-reply-text="latestAssistantSpeech.text"
                  @transcript="handleVoiceTranscript"
                  @configure="openVoiceModelSettings"
                />
                <button v-if="isStreaming" class="stop-inline-button" type="button" title="停止生成" :disabled="isStoppingGeneration" @click="stopGeneration">
                  <svg viewBox="0 0 10 10" aria-hidden="true">
                    <rect x="1.5" y="1.5" width="7" height="7" rx="1.5"></rect>
                  </svg>
                  <span>{{ isStoppingGeneration ? '停止中' : '停止' }}</span>
                </button>
                <button v-else class="send-button" type="submit" :disabled="isSubmittingPrompt">
                  {{ isSubmittingPrompt ? '准备中' : '发送' }}
                </button>
              </div>
            </div>
            <div class="composer-footer">
              <HorizontalToolStrip label="消息选项">
                <button v-if="isStreaming" class="composer-tool-button" type="button" title="引导当前生成" @click="sendSteer">引导</button>
                <button v-if="isStreaming" class="composer-tool-button" type="button" title="排队到当前生成之后" @click="sendFollowUp">跟进</button>
                <button class="composer-icon-button" type="button" title="添加图片" @click="openFilePicker('image/*')">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="3" y="3" width="18" height="18" rx="2"></rect>
                    <circle cx="8.5" cy="8.5" r="1.5"></circle>
                    <path d="m21 15-5-5L5 21"></path>
                  </svg>
                </button>
                <button class="composer-icon-button" type="button" title="添加文件" @click="openFilePicker()">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                    <path d="M14 2v6h6"></path>
                  </svg>
                </button>
                <button class="composer-tool-button" type="button" title="添加合作" aria-label="添加合作" @click="collaborationView='select'"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M2 21v-3a6 6 0 0 1 12 0v3m4-13v8m-4-4h8"/></svg><span>添加合作</span></button>
                <button class="composer-tool-button composer-capability-button" type="button" title="选择 Skill 或能力" @click="toggleCapabilityPicker">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 5h16v14H4z"></path>
                    <path d="M8 9h8M8 13h5"></path>
                  </svg>
                  <span>{{ selectedCapabilityButtonLabel }}</span>
                </button>
                <button class="composer-model-chip" type="button" title="切换模型" @click="toggleModelDropdown">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <rect x="4" y="4" width="16" height="16" rx="2"></rect>
                    <rect x="9" y="9" width="6" height="6"></rect>
                    <path d="M9 1v3"></path>
                    <path d="M15 1v3"></path>
                    <path d="M9 20v3"></path>
                    <path d="M15 20v3"></path>
                  </svg>
                  <span>{{ sendModel.label || '未配置模型' }}{{ routedModelLabel ? ` · 实际 ${routedModelLabel}` : '' }}</span>
                </button>
                <button class="composer-tool-button" type="button" title="切换思考等级" @click="toggleThinkingDropdown">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M9.5 2A5.5 5.5 0 0 0 4 7.5c0 1.7.78 3.21 2 4.21V14a1 1 0 0 0 1 1h5a1 1 0 0 0 1-1v-2.29c1.22-1 2-2.51 2-4.21A5.5 5.5 0 0 0 9.5 2z"></path>
                    <path d="M7 18h5"></path>
                    <path d="M8 21h3"></path>
                  </svg>
                  <span>{{ thinkingLabel }}</span>
                </button>
                <button class="composer-tool-button" type="button" title="功能模型" @click="toggleCapabilityQuickPanel">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 7h5"></path>
                    <path d="M15 7h5"></path>
                    <circle cx="12" cy="7" r="2"></circle>
                    <path d="M4 17h9"></path>
                    <path d="M19 17h1"></path>
                    <circle cx="16" cy="17" r="2"></circle>
                  </svg>
                  <span>功能模型</span>
                </button>
                <button
                  class="composer-tool-button context-pruning-button"
                  :class="{ enabled: compressOldToolResults }"
                  type="button"
                  :title="contextPruningTooltip"
                  aria-label="压缩旧结果"
                  :aria-pressed="compressOldToolResults"
                  @click="toggleSessionContextPruning"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 4l5 5"></path>
                    <path d="M4 9h5V4"></path>
                    <path d="m20 4-5 5"></path>
                    <path d="M15 4v5h5"></path>
                    <path d="m4 20 5-5"></path>
                    <path d="M4 15h5v5"></path>
                    <path d="m20 20-5-5"></path>
                    <path d="M15 20v-5h5"></path>
                  </svg>
                  <span>压缩旧结果</span>
                </button>
                <button
                  v-if="gitReviewChangeCount > 0"
                  class="composer-review-chip"
                  type="button"
                  title="查看工作区改动"
                  @click="selectRightPanelTab('review')"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="6" cy="5" r="2"></circle>
                    <circle cx="6" cy="19" r="2"></circle>
                    <circle cx="18" cy="12" r="2"></circle>
                    <path d="M6 7v10M8 5h3a7 7 0 0 1 7 7"></path>
                  </svg>
                  <span>{{ gitReviewChangeCount }} 个改动</span>
                  <em>+{{ gitReviewAdditions }} -{{ gitReviewDeletions }}</em>
                </button>
                <button
                  class="composer-tool-button compact-button"
                  :class="{ compacting: isCompacting }"
                  type="button"
                  :title="isCompacting ? '停止总结' : '总结上下文'"
                  :disabled="isStreaming && !isCompacting"
                  @click="void compactSession()"
                >
                  <svg v-if="isCompacting" viewBox="0 0 10 10" aria-hidden="true">
                    <rect x="2" y="2" width="6" height="6" rx="1"></rect>
                  </svg>
                  <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 14h6v6"></path>
                    <path d="M20 10h-6V4"></path>
                    <path d="m10 14-7 7"></path>
                    <path d="m21 3-7 7"></path>
                  </svg>
                  <span>{{ isCompacting ? '总结中...' : '总结' }}</span>
                </button>

              </HorizontalToolStrip>
            </div>
            </form>
          </div>
        </section>

        <section v-if="activeAppTab" class="app-workspace-panel" aria-label="应用工作区">
          <nav v-if="!isExclusiveApp" class="app-workspace-tabs" aria-label="打开的应用">
            <button type="button" class="app-nav-action topbar-icon-button" :class="{ active: !isSidebarOpen }" :aria-label="sidebarToggleTitle" :title="sidebarToggleTitle" @click="toggleSidebar">
              <WorkspaceIcon kind="left-panel" />
            </button>
            <div class="app-tab-list">
              <div v-for="tab in appTabs" :key="tab.id" class="app-tab" :class="{ active: activeAppKey === tab.definition.key }">
                <button type="button" @click="activeAppKey = tab.definition.key"><span>{{ tab.definition.label }}</span><span v-if="appDirty[tab.id]" title="有未保存的修改">●</span></button>
                <button type="button" class="app-tab-close" :aria-label="'关闭 ' + tab.definition.label" :title="'关闭 ' + tab.definition.label" @click="void closeApp(tab.definition.key)">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"></path></svg>
                </button>
              </div>
            </div>
            <AppActionsMenu :busy="appBusy" :dark="isDarkMode" @action="void platformMenuAction($event)" />
            <button type="button" class="app-nav-action topbar-icon-button" :class="{ active: isDarkMode }" :aria-label="themeToggleTitle" :title="themeToggleTitle" :aria-pressed="isDarkMode" @click="toggleTheme">
              <WorkspaceIcon kind="theme" :dark="isDarkMode" />
            </button>
            <button type="button" class="app-nav-action topbar-icon-button right-panel-toggle" :class="{ active: !isRightPanelVisible && !isChatDrawerOpen }" :aria-label="rightPanelToggleTitle" :title="rightPanelToggleTitle" @click="toggleRightPanel">
              <WorkspaceIcon kind="right-panel" />
            </button>
          </nav>
          <WorkspaceAppView
            v-for="tab in appTabs"
            :key="tab.id"
            v-show="tab.definition.key === activeAppKey"
            :tab="tab"
            :active="tab.definition.key === activeAppKey"
            :session-id="activeSessionId" :session-pending="isBlankSession" :project-id="activeProjectId" :project-path="activeProject.path" :refresh-key="fileTreeRefreshKey"
            :dark="isDarkMode"
            :dirty="Boolean(appDirty[tab.id])"
            :mobile="isMobilePlatform"
            :exclusive="isExclusiveApp" :agent-panel="!isExclusiveApp || exclusiveAgentPanel"
            :mobile-immersive="isExclusiveApp || tab.mobileDisplayMode === 'fullscreen'"
            :overlay-open="isImmersiveAppOverlayOpen"
            :menu-open="isImmersiveAppMenuOpen"
            :request-display-mode="(mode: 'inline' | 'fullscreen') => handleAppDisplayModeRequest(tab.definition.key, mode)"
            @close="void closeApp(tab.definition.key)"

            @dirty="appDirty[tab.id] = $event"
            @invalidated="tab.connection && handleAppInvalidated(tab.connection, $event)"
            @connection-recovered="replaceAppConnection"
            @details="void showAppDetails($event, tab.definition.key)"
            @compose="composeFromApp"
            @agent-work="void handleAppAgentWork($event)"
            :open-file-handoff="openAppFileHandoff"
            :open-document="openDocument" :open-target="openPlatformApp" :open-agent="openPlatformAgent"
            @share-file="enqueueAppShare($event)"
            @share-file-cancel="cancelAppShareRequest($event)"
            @chat="openImmersiveAppChat"
            @reload="void changeAppView('reload')"
            @refresh="void changeAppView('refresh')"
            @clear-session="clearAppSessionConfirm = true"
            @menu-open="setImmersiveAppMenuOpen"
          />
        </section>

        <section v-if="isExclusiveApp && !activeAppTab" class="exclusive-app-start" role="status">
          <p>{{ appLaunchError || (appLaunchLoading ? '正在打开应用…' : '应用暂时不可用') }}</p>
          <button v-if="!appLaunchLoading" type="button" @click="void loadBootstrap()">重新打开</button>
        </section>
        <div
          v-if="!isMobileLayout && (activeAppTab ? !isAppDrawerMode && (isChatDrawerOpen || isRightPanelVisible) : isRightPanelVisible)"
          class="column-resizer right-panel-resizer"
          role="separator"
          aria-label="调整右侧栏宽度"
          @pointerdown.stop="startColumnResize('right', $event)"
        ></div>

        <button
          v-if="isRightPanelBackdropVisible"
          class="right-panel-backdrop"
          type="button"
          aria-label="隐藏右侧栏"
          @click="closeRightPanel"
        ></button>

        <button
          v-if="activeAppTab && isAppDrawerMode && isChatDrawerOpen"
          class="chat-drawer-backdrop"
          type="button"
          aria-label="隐藏对话"
          @click="closeChatDrawer"
        ></button>

        <aside v-show="isRightPanelVisible && (!activeAppTab || rightPanelTab !== 'chat')" class="right-panel with-tabs" :class="{ 'app-aux-drawer': activeAppTab && isAppDrawerMode }" aria-label="右侧面板">
          <RightPanelTabs
            :active-tab="rightPanelTab"
            :show-chat="Boolean(activeAppTab)"
            :panels="rightExtensionPanels"
            @select="selectRightPanelTab"
            @close="closeRightPanel"
          />
          <div class="right-panel-body" :class="{ 'extension-active': activeRightExtensionPanel }">
            <ReviewPanel
              v-if="isRightPanelVisible && rightPanelTab === 'review'"
              :project-id="activeProjectId"
              :summary="gitReviewSummary"
              :loading="isGitReviewLoading"
              :error="gitReviewError"
              @refresh="void refreshGitReview()"
              @updated="updateGitReviewSummary"
            />
            <BrowserPanel v-else-if="isRightPanelVisible && rightPanelTab === 'browser'" :key="activeProjectId" :project-id="activeProjectId" :session-id="activeSessionId" />
            <div v-else-if="isRightPanelVisible && activeRightExtensionPanel" class="extension-panel-host">
              <iframe
                v-if="extensionPanelSourceUrl"
                :key="extensionPanelSourceUrl"
                :src="extensionPanelSourceUrl"
                :title="activeRightExtensionPanel.label"
                sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
                referrerpolicy="no-referrer"
              ></iframe>
              <div v-else class="right-panel-empty">
                <strong>{{ activeRightExtensionPanel.label }}</strong>
                <span>当前没有可加载的持久会话。</span>
              </div>
            </div>
            <div v-else class="right-panel-empty">
              <strong>选择右侧视图</strong>
              <span>查看文件改动、浏览器或扩展面板。</span>
            </div>
          </div>
        </aside>
      </main>

      <StandaloneBottomBar
        v-if="isStandaloneNavigationVisible"
        :apps="pinnedApps"
        :active-key="activeAppKey"
        :sidebar-open="isSidebarOpen"
        :dark="isDarkMode"
        :show-close="Boolean(activeAppTab)"
        :show-chat="Boolean(activeAppTab)"
        :chat-open="isChatDrawerOpen"
        @open-sidebar="openStandaloneSidebar"
        @open-app="void openApp($event)"
        @close-app="void closeApp(activeAppKey)"
        @toggle-theme="toggleTheme"
        @open-chat="openStandaloneChat"
      />

      <DialogFrame v-if="closeConfirmAppKey" title="应用有未保存的修改" @close="closeConfirmAppKey = ''">
        可以返回应用保存，或放弃修改并{{ appConfirmAction === 'close' ? '关闭标签' : appConfirmAction === 'refresh' ? '刷新界面' : '重载应用' }}。
        <template #footer><button type="button" @click="closeConfirmAppKey = ''">返回应用</button><button type="button" class="manager-danger" :disabled="appBusy" @click="void confirmAppAction()">放弃并{{ appConfirmAction === 'close' ? '关闭' : appConfirmAction === 'refresh' ? '刷新' : '重载' }}</button></template>
      </DialogFrame>
      <DialogFrame v-if="clearAppSessionConfirm" title="清空当前会话？" @close="clearAppSessionConfirm = false">
        将永久删除当前会话的全部消息和历史分支，继续使用这条空会话。应用数据不会删除。
        <template #footer><button type="button" @click="clearAppSessionConfirm = false">取消</button><button type="button" class="manager-danger" :disabled="clearingAppSession || isStreaming || isSubmittingPrompt" @click="void clearAppSession()">{{ clearingAppSession ? '正在清空…' : '清空会话' }}</button></template>
      </DialogFrame>
      <AppDetailsDialog v-if="appDetails" :details="appDetails" @close="appDetails = null" />
      <AppShareSheet v-if="activeAppSharePrompt" :prompt="activeAppSharePrompt" @select="selectAppShareTarget" @close="closeAppShare" />
      <DialogFrame v-if="fileOpenError" title="文件操作未完成" @close="fileOpenError = ''; failedDocument = undefined">
        <p role="alert">{{ fileOpenError }}</p>
        <template #footer><button v-if="failedDocument" type="button" @click="void chooseDocumentApp()">选择其他应用</button><button type="button" @click="fileOpenError = ''; failedDocument = undefined">关闭</button></template>
      </DialogFrame>

      <DialogFrame
        v-if="activeDialog" :key="activeDialog"
        :inert="uninstallRequest !== null || pendingModelNavigation !== null"
        :title="activeDialog === 'modelManager' ? '模型' : activeDialog === 'skillManager' ? '扩展' : activeDialog === 'settings' ? '设置' : activeDialog === 'fork' ? '从当前消息分叉' : activeDialog === 'newSession' ? '新建空白会话' : '总结会话'"
        :subtitle="activeDialog === 'settings' || activeDialog === 'skillManager' ? activeProject.name : activeDialog === 'modelManager' ? '管理供应商、模型与默认设置' : undefined"
        :settings="['modelManager', 'skillManager', 'settings'].includes(activeDialog)"
        :wide="activeDialog === 'modelManager' || activeDialog === 'skillManager'"
        :panel-class="activeDialog === 'modelManager' ? 'model-settings-dialog' : activeDialog === 'skillManager' ? 'extension-settings-dialog' : activeDialog === 'settings' ? (settingsTab === 'general' ? 'permission-settings-dialog general-settings-dialog' : 'permission-settings-dialog') : undefined"
        @close="closeDialog"
      >
            <template v-if="activeDialog === 'modelManager'">
              <div class="manager-layout model-manager" :inert="isDeletingModelProvider || isSavingModelProvider || isSavingCapabilityModels">
                <aside class="manager-list model-manager-sidebar">
                  <div class="manager-section-titlebar model-section-titlebar">
                    <strong>供应商与模型</strong>
                    <button class="manager-section-action" type="button" title="新增供应商" @click="startNewProviderDraft">新增</button>
                  </div>
                  <input v-model="modelManagerSearch" class="model-manager-search" type="search" placeholder="搜索供应商或模型" aria-label="搜索供应商或模型" />
                  <select v-model="modelManagerFilter" class="model-manager-filter" aria-label="按用途筛选模型">
                    <option value="all">全部用途</option>
                    <option value="chat">聊天</option>
                    <option v-for="tab in capabilityManagerTabs" :key="tab.id" :value="tab.id">{{ tab.label }}</option>
                  </select>
                  <div class="manager-section-panel model-provider-tree">
                    <template v-for="providerItem in visibleProviderTreeItems" :key="providerItem.key">
                      <button class="manager-list-item provider-node tree-parent-node"
                        :class="{ active: !showModelDefaults && activeModelManagerTab === 'chat' && selectedModelDraft === null && providerItem.key === activeChatProviderKey }"
                        type="button" @click="selectChatProviderTreeItem(providerItem)">
                        <strong>{{ providerItem.label }}</strong>
                        <em>{{ providerItem.models.length + providerCapabilityNodes(providerItem.key).length }}</em>
                      </button>
                      <div v-if="providerItem.key === activeChatProviderKey" class="provider-model-list tree-child-list">
                        <template v-for="(model, index) in providerItem.models" :key="'chat:' + index">
                          <button v-if="matchesModelFilter('chat', model.id, model.name, providerItem.label)" class="manager-list-item child model-node tree-child-node"
                            :class="{ active: !showModelDefaults && activeModelManagerTab === 'chat' && index === selectedModelIndex }"
                            type="button" @click="openChatModelManager(); selectModelDraft(index)">
                            <span class="model-kind-badge">聊天</span><strong>{{ model.name || model.id || '新模型' }}</strong>
                          </button>
                        </template>
                        <template v-for="node in providerCapabilityNodes(providerItem.key)" :key="node.kind + ':' + node.index">
                          <button v-if="matchesModelFilter(node.kind, node.model.id, node.model.name, providerItem.label)" class="manager-list-item child model-node capability-model-node tree-child-node"
                            :class="{ active: !showModelDefaults && activeCapabilityKind === node.kind && selectedCapabilityModelIndex === node.index }"
                            type="button" @click="selectProviderCapability(node.kind, node.index)">
                            <span class="model-kind-badge">{{ node.label }}</span><strong>{{ capabilityModelTitle(node.model) }}</strong>
                          </button>
                        </template>
                      </div>
                    </template>
                    <template v-if="standaloneCapabilityNodes.length">
                      <strong class="model-tree-group-label">独立连接</strong>
                      <button v-for="node in standaloneCapabilityNodes" :key="node.kind + ':' + node.index"
                        class="manager-list-item child capability-model-node" type="button"
                        :class="{ active: !showModelDefaults && activeCapabilityKind === node.kind && selectedCapabilityModelIndex === node.index }"
                        @click="selectCapabilityModel(node.kind, node.index)">
                        <span class="model-kind-badge">{{ node.label }}</span><strong>{{ capabilityModelTitle(node.model) }}</strong>
                      </button>
                    </template>
                  </div>
                  <button class="manager-list-item model-defaults-node" :class="{ active: showModelDefaults }" type="button" @click="openModelDefaults">
                    <strong>默认用途与工具</strong>
                  </button>
                </aside>
                <section class="manager-detail">
                  <section v-if="showModelDefaults" class="model-defaults-panel">
                    <div class="manager-title"><strong>默认用途与工具</strong></div>
                    <p class="settings-note">默认模型用于新会话和未指定模型的功能调用。工具开关仅影响当前助手。</p>
                    <label class="field-line">默认聊天模型
                      <select v-model="defaultChatModelDraft" aria-label="默认聊天模型">
                        <option value="">自动选择</option>
                        <option v-for="option in defaultChatModelOptions" :key="option.key" :value="option.key">{{ option.label }}</option>
                      </select>
                    </label>
                    <div v-for="tab in capabilityManagerTabs" :key="tab.id" class="model-default-row">
                      <label class="field-line">{{ tab.label }}默认模型
                        <select v-model="capabilityModelDrafts[tab.id].defaultModel" :disabled="!capabilityModelDrafts[tab.id].models.length">
                          <option value="">未配置</option>
                          <option v-for="model in capabilityModelDrafts[tab.id].models.filter(item => item.id.trim())" :key="capabilityModelKey(model)" :value="capabilityModelKey(model)">
                            {{ capabilityProvider(model)?.displayName || model.provider || '独立连接' }} / {{ capabilityModelTitle(model) }}
                          </option>
                        </select>
                      </label>
                      <label v-if="isExecutableCapabilityKind(tab.id)" class="capability-tool-toggle">
                        <input type="checkbox" :checked="isCapabilityToolEnabled(tab.id)" @change="handleCapabilityToolEnabledChange(tab.id, $event)" />启用工具
                      </label>
                      <button class="manager-secondary" type="button" @click="openCapabilityModelManager(tab.id)">配置模型</button>
                    </div>
                  </section>
                  <template v-else-if="activeModelManagerTab === 'chat' && selectedModelDraft === null">
                    <div class="manager-title">
                      <span class="manager-heading">
                        <strong>供应商</strong>
                      </span>
                      <span class="manager-title-actions">
                        <button
                          v-if="selectedProviderName"
                          class="manager-danger"
                          type="button"
                          :disabled="isDeletingModelProvider || isSavingModelProvider || isFetchingProviderModels || !!testingModelKey"
                          @click="void deleteModelProvider()"
                        >
                          {{ isDeletingModelProvider ? '删除中' : '删除供应商' }}
                        </button>
                        <button class="manager-secondary" type="button" :disabled="isFetchingProviderModels || !providerSupportsChat" @click="fetchProviderModels">
                          {{ isFetchingProviderModels ? '拉取中' : '拉取模型' }}
                        </button>
                        <button class="manager-secondary" type="button" :disabled="!providerSupportsChat" @click="addManualModel">添加聊天模型</button>
                        <select class="manager-add-capability" aria-label="添加功能模型" @change="handleAddProviderCapability">
                          <option value="">添加功能模型…</option>
                          <option v-for="tab in capabilityManagerTabs" :key="tab.id" :value="tab.id">{{ tab.label }}</option>
                        </select>
                      </span>
                    </div>
                    <section v-if="modelSetupHint" class="manager-empty detail">{{ modelSetupHint }}</section>
                    <p v-if="!providerSupportsChat" class="settings-note">此供应商用于功能模型。保存连接后，到相应功能中选择模型。</p>
                    <section class="model-auth-card">
                      <div class="provider-grid">
                        <label class="field-line wide-field">
                          供应商类型
                          <select v-model="providerProfileDraft" aria-label="供应商类型" @change="applyProviderProfile">
                            <option v-for="profile in providerProfiles" :key="profile.id" :value="profile.id">{{ profile.label }}</option>
                          </select>
                        </label>
                        <label class="field-line">
                          显示名称（可选）
                          <input v-model="providerDisplayNameDraft" type="text" placeholder="例如：工作账号 / 本地中转" />
                        </label>
                        <label class="field-line wide-field">
                          默认 API 地址
                          <input v-model="providerBaseUrl" type="text" placeholder="http://127.0.0.1:8090/v1" />
                        </label>
                        <label class="field-line secret-field">
                          API Key
                          <span class="secret-input">
                            <input ref="apiKeyInput" v-model="providerApiKey" :type="showApiKey ? 'text' : 'password'" placeholder="sk-... 或 $NEWAPI_API_KEY" />
                            <button type="button" :title="showApiKey ? '隐藏 API Key' : '显示 API Key'" @click="showApiKey = !showApiKey">
                              <svg v-if="showApiKey" viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M3 3l18 18"></path>
                                <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"></path>
                                <path d="M9.9 4.2A10.7 10.7 0 0 1 12 4c5 0 8.6 4.2 10 8a13.5 13.5 0 0 1-3.1 4.5"></path>
                                <path d="M6.6 6.6A13.5 13.5 0 0 0 2 12c1.4 3.8 5 8 10 8 1.7 0 3.3-.5 4.6-1.3"></path>
                              </svg>
                              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M2 12s3.6-8 10-8 10 8 10 8-3.6 8-10 8-10-8-10-8z"></path>
                                <circle cx="12" cy="12" r="3"></circle>
                              </svg>
                            </button>
                          </span>
                        </label>
                      </div>
                      <div class="provider-grid">
                        <label class="field-line">
                          供应商标识（Provider ID）
                          <input v-model="providerNameDraft" type="text" required placeholder="自动填入，可修改" />
                        </label>
                        <label v-if="providerSupportsChat" class="field-line">
                          默认聊天接口
                          <select v-model="providerApiType" aria-label="默认聊天接口">
                            <option v-for="api in apiOptions" :key="api.id" :value="api.id">{{ api.label }}</option>
                          </select>
                        </label>
                      </div>
                      <p class="settings-note">标识自动生成，用于稳定引用。地址和密钥共用于该供应商的聊天与功能模型。</p>
                      <div class="provider-grid">
                        <label class="field-line">认证覆盖
                          <select v-model="providerAuthHeader" aria-label="认证覆盖">
                            <option :value="false">自动（按协议与供应商）</option>
                            <option :value="true">额外发送 Bearer 认证头</option>
                          </select>
                        </label>
                        <label v-if="providerSupportsChat" class="field-line">默认消息角色
                          <select v-model="providerDeveloperRoleMode" aria-label="默认消息角色">
                            <option value="inherit">自动（按协议与模型）</option>
                            <option value="supported">使用 developer</option>
                            <option value="unsupported">使用 system</option>
                          </select>
                        </label>
                      </div>
                    </section>
                    <section v-if="selectedProviderAuth?.oauthSupported" class="model-oauth-card">
                      <div class="model-oauth-head">
                        <div>
                          <strong>Pi OAuth</strong>
                          <span>{{ selectedProviderAuth?.oauthName || '由 Pi 管理的供应商登录' }}</span>
                        </div>
                        <span class="model-oauth-status" :class="{ connected: selectedProviderAuth.oauthConfigured }">
                          {{ selectedProviderAuth.oauthConfigured ? '已登录' : '未登录' }}
                        </span>
                      </div>
                      <p class="settings-note">
                        OAuth 凭据由 Pi 保存并自动刷新，Pinory 只负责发起登录和显示状态，不会读取或展示 Token。
                      </p>
                      <div class="model-oauth-actions">
                        <button
                          v-if="!selectedProviderAuth.oauthConfigured"
                          class="manager-primary"
                          type="button"
                          :disabled="modelAuthBusy || isSavingModelProvider || !modelAuthProviderId"
                          @click="void startModelOAuthLogin()"
                        >
                          {{ modelAuthBusy ? '登录处理中…' : (selectedProviderAuth.oauthLoginLabel || '使用 Pi OAuth 登录') }}
                        </button>
                        <button
                          v-else
                          class="manager-secondary"
                          type="button"
                          :disabled="modelAuthBusy"
                          @click="void logoutModelOAuth()"
                        >
                          {{ modelAuthBusy ? '处理中…' : '退出 OAuth' }}
                        </button>
                        <span v-if="selectedProviderAuth?.oauthSubscription" class="model-oauth-subscription">订阅登录</span>
                      </div>
                      <div v-if="modelAuthOperation" class="model-oauth-progress">
                        <div class="model-oauth-progress-head">
                          <strong>
                            {{ modelAuthOperation.status === 'waiting_for_prompt' ? '等待授权输入' : modelAuthOperation.status === 'succeeded' ? '登录完成' : modelAuthOperation.status === 'failed' ? '登录失败' : '正在登录' }}
                          </strong>
                          <span>{{ modelAuthOperation.providerId }}</span>
                        </div>
                        <div v-if="modelAuthEvents.length" class="model-oauth-events">
                          <div v-for="(event, index) in modelAuthEvents" :key="index" class="model-oauth-event">
                            <template v-if="event.type === 'auth_url'">
                              <span>{{ event.instructions || '请打开授权页面完成登录。' }}</span>
                              <a :href="event.url" target="_blank" rel="noreferrer">打开授权页面</a>
                            </template>
                            <template v-else-if="event.type === 'device_code'">
                              <span>设备码：<code>{{ event.userCode }}</code></span>
                              <a :href="event.verificationUri" target="_blank" rel="noreferrer">打开验证页面</a>
                            </template>
                            <span v-else>{{ event.message }}</span>
                          </div>
                        </div>
                        <form v-if="modelAuthOperation.status === 'waiting_for_prompt' && modelAuthOperation.prompt" class="model-oauth-prompt" @submit.prevent="void submitModelAuthPrompt()">
                          <label v-if="modelAuthOperation.prompt.type !== 'select'" class="field-line">
                            {{ modelAuthOperation.prompt.message }}
                            <input
                              v-model="modelAuthPromptValue"
                              :type="modelAuthOperation.prompt.type === 'secret' ? 'password' : 'text'"
                              :placeholder="modelAuthOperation.prompt.placeholder || ''"
                              autocomplete="off"
                              autofocus
                            />
                          </label>
                          <label v-else class="field-line">
                            {{ modelAuthOperation.prompt.message }}
                            <select v-model="modelAuthPromptValue">
                              <option value="" disabled>请选择</option>
                              <option v-for="option in modelAuthOperation.prompt.options" :key="option.id" :value="option.id">
                                {{ option.label }}{{ option.description ? ` · ${option.description}` : '' }}
                              </option>
                            </select>
                          </label>
                          <button class="manager-primary" type="submit" :disabled="!modelAuthPromptValue.trim()">提交</button>
                        </form>
                        <p v-if="modelAuthError" class="model-oauth-error">{{ modelAuthError }}</p>
                      </div>
                      <p v-else-if="modelAuthError" class="model-oauth-error">{{ modelAuthError }}</p>
                    </section>
                    <section v-if="hasFetchedProviderModels" class="fetched-models-panel">
                      <div class="fetched-models-head">
                        <strong>模型目录</strong>
                        <span>{{ selectedFetchedModelCount }} / {{ fetchedProviderModelIds.length }} 个模型将保存</span>
                      </div>
                      <p class="settings-note">{{ catalogStatusLabel(providerCatalogStatus ?? undefined) }}</p>
                      <p v-if="providerCatalogStatus?.warning" class="model-catalog-warning">{{ providerCatalogStatus.warning }}</p>
                      <p class="settings-note">目录不代表当前账号可调用；添加后可单独测试模型。</p>
                      <div class="model-catalog-toolbar">
                        <input v-model="providerModelSearch" type="search" placeholder="搜索目录模型" aria-label="搜索目录模型" />
                        <button type="button" @click="selectFilteredFetchedModels(true)">选择筛选结果</button>
                        <button type="button" @click="selectFilteredFetchedModels(false)">取消筛选结果</button>
                        <button type="button" @click="applyFetchedModelSelection">添加所选模型</button>
                      </div>
                      <div v-if="fetchedProviderModelIds.length > 0" class="fetched-model-list">
                        <label v-for="modelId in filteredFetchedProviderModels" :key="modelId" class="fetched-model-row">
                          <input
                            :checked="selectedFetchedModelIds[modelId] ?? false"
                            :disabled="modelDrafts.some(model => model.id === modelId)"
                            type="checkbox"
                            @change="setFetchedModelSelected(modelId, $event)"
                          />
                          <span>{{ modelId }}</span>
                        </label>
                      </div>
                      <div v-else class="manager-empty detail">供应商没有返回模型。</div>
                    </section>
                  </template>
                  <section v-else-if="activeModelManagerTab === 'chat' && selectedModelDraft" class="model-section">
                    <div class="model-section-head">
                      <span>
                        <strong>模型</strong>
                      </span>
                      <span class="model-section-actions">
                        <select v-model="modelTestKind" aria-label="模型测试内容" :disabled="Boolean(testingModelKey)">
                          <option value="generation">文字生成</option>
                          <option value="tools">工具调用</option>
                        </select>
                        <button type="button" :disabled="Boolean(testingModelKey)" @click="void testSelectedModel()">
                          {{ testingModelKey ? '测试中' : '测试模型' }}
                        </button>
                        <button class="model-danger" type="button" @click="removeManualModel(selectedModelIndex ?? 0)">移除</button>
                      </span>
                    </div>
                    <div
                      v-if="modelTestResult"
                      class="model-test-result"
                      :class="{ ok: modelTestResult.ok, error: !modelTestResult.ok }"
                    >
                      <strong>{{ modelTestResult.ok ? '测试通过' : '测试失败' }}</strong>
                      <span>{{ modelTestResult.message }}</span>
                      <em v-if="modelTestResult.latencyMs">{{ modelTestResult.latencyMs }}ms</em>
                    </div>
                    <p class="settings-note">测试发送少量请求，按供应商计费；工具测试仅检查返回参数，不执行工具。</p>
                    <p class="model-availability" :class="{ ok: selectedModelAvailability?.ok, error: selectedModelAvailability && !selectedModelAvailability.ok }">
                      {{ selectedModelAvailability ? (selectedModelAvailability.ok ? '已通过' : '测试失败') + ' · ' + new Date(selectedModelAvailability.checkedAt).toLocaleString() : '当前配置未测试' }}
                    </p>
                    <p class="model-effective-connection">
                      使用 {{ selectedProviderDisplayName }} · {{ apiOptions.find(item => item.id === selectedModelConnection.api)?.label || selectedModelConnection.api }}
                      · {{ selectedModelConnection.addressInherited ? '地址继承供应商' : '单独地址' }}
                      <button v-if="selectedModelDraft.api || selectedModelDraft.baseUrl" type="button" @click="resetChatConnection(selectedModelDraft)">恢复继承</button>
                    </p>
                    <article class="model-card">
                        <h3 class="model-form-heading">模型与连接</h3>
                        <div class="model-card-grid">
                          <label class="field-line">
                            模型 ID
                            <input v-model="selectedModelDraft.id" type="text" placeholder="gpt-5.5" />
                          </label>
                          <label class="field-line">
                            显示名称
                            <input v-model="selectedModelDraft.name" type="text" placeholder="可空，默认用模型 ID" />
                          </label>
                        </div>
                        <div class="model-card-grid">
                          <label class="field-line">
                            聊天接口
                            <select v-model="selectedModelDraft.api" aria-label="聊天接口">
                              <option value="">继承供应商（{{ apiOptions.find(api => api.id === providerApiType)?.label || providerApiType }}）</option>
                              <option v-for="api in apiOptions" :key="api.id" :value="api.id">{{ api.label }}</option>
                            </select>
                          </label>
                          <label class="field-line">
                            API 地址（可选）
                            <input v-model="selectedModelDraft.baseUrl" type="text" placeholder="留空继承供应商地址" />
                          </label>
                        </div>
                        <h3 class="model-form-heading">能力与限制</h3>
                        <div class="model-card-grid">
                          <label class="field-line">思考能力
                            <select v-model="selectedModelDraft.reasoningMode" aria-label="思考能力">
                              <option value="auto">自动 · {{ capabilityStateLabel(selectedModelDraft.catalog?.reasoning ?? null) }}</option>
                              <option value="supported">支持</option>
                              <option value="unsupported">不支持</option>
                            </select>
                          </label>
                          <label class="field-line">图像输入
                            <select v-model="selectedModelDraft.visionMode" aria-label="图像输入">
                              <option value="auto">自动 · {{ capabilityStateLabel(selectedModelDraft.catalog?.vision ?? null) }}</option>
                              <option value="supported">支持</option>
                              <option value="unsupported">不支持</option>
                            </select>
                          </label>
                          <label class="field-line">单次输入预算（token）
                            <input v-model.number="selectedModelDraft.inputTokenLimit" type="number" min="1" step="1" placeholder="留空使用默认策略" />
                          </label>
                          <label class="field-line">单次回复输出上限（token）
                            <input v-model.number="selectedModelDraft.maxTokens" type="number" min="1" step="1" :placeholder="selectedModelDraft.catalog?.maxTokens ? '自动 · ' + selectedModelDraft.catalog.maxTokens : '自动 · 资料未知'" />
                          </label>
                        </div>
                        <p v-if="selectedModelDraft.reasoning" class="settings-note">思考等级：{{ selectedModelThinkingSummary }}。在聊天输入框中选择；请求参数自动适配接口。</p>
                        <p class="settings-note">输入预算包含系统提示、工具、历史、图片和缓存输入，也适用于总结请求。准确计数超过预算时会先缩减并重新检查。模型总容量还要留出回复空间。留空时使用默认总结策略，不额外计数。</p>
                        <p class="settings-note">优先使用供应商 SDK 计数；接口不支持时自动使用默认估算并预留余量，无法精确保证价格档位。</p>
                        <p v-if="selectedModelDraft.inputTokenLimit && selectedModelInputCounting" class="settings-note">当前计数：{{ selectedModelInputCounting.note }}</p>
                        <p v-if="selectedModelCapabilityState.reasoning === null || selectedModelCapabilityState.vision === null" class="settings-note">缺少能力资料时使用保守默认；可获取模型目录或手动指定。</p>
                        <details class="capability-advanced-panel">
                          <summary>高级设置</summary>
                          <p class="settings-note">通常使用自动设置。特殊代理需要时可覆盖；已有手动配置会继续保留。</p>
                          <div class="model-card-options model-compat-grid">
                            <label class="field-line">模型总容量（token）
                              <input v-model.number="selectedModelDraft.contextWindow" type="number" min="1" step="1" :placeholder="selectedModelDraft.catalog?.contextWindow ? '自动 · ' + selectedModelDraft.catalog.contextWindow : '自动 · 资料未知'" />
                            </label>
                            <label title="请求上游严格按工具 Schema 生成参数。默认关闭，不影响本地参数校验。">
                              <input v-model="selectedModelDraft.strictTools" type="checkbox" /> 严格工具参数（可选）
                            </label>
                            <p class="settings-note">连接级认证和默认消息角色在供应商页设置。</p>
                            <template v-if="selectedModelUsesOpenAICompat">
                              <label v-if="selectedModelUsesOpenAICompletions && selectedModelDraft.reasoning">
                                思考参数格式
                                <select v-model="selectedModelDraft.thinkingCompat">
                                  <option v-for="item in thinkingCompatOptions" :key="item.id || 'default'" :value="item.id">{{ item.label }}</option>
                                </select>
                              </label>
                              <label>
                                会话标识格式
                                <select v-model="selectedModelDraft.sessionAffinityFormat">
                                  <option v-for="item in sessionAffinityOptions" :key="item.id || 'default'" :value="item.id">{{ item.label }}</option>
                                </select>
                              </label>
                              <label v-if="selectedModelUsesOpenAICompletions">
                                输出长度字段
                                <select v-model="selectedModelDraft.maxTokensField">
                                  <option value="">自动（按接口）</option>
                                  <option value="max_completion_tokens">max_completion_tokens</option>
                                  <option value="max_tokens">max_tokens</option>
                                </select>
                              </label>
                              <label>
                                模型消息角色
                                <select v-model="selectedModelDraft.developerRoleMode">
                                  <option value="inherit">自动 / 继承供应商覆盖</option>
                                  <option value="supported">使用 developer</option>
                                  <option value="unsupported">使用 system</option>
                                </select>
                              </label>
                            </template>
                          </div>
                          <details v-if="selectedModelDraft.reasoning" class="thinking-map-panel">
                            <summary>高级选项：思考等级</summary>
                            <p class="settings-note">通常不用修改，Pinory 会按模型资料自动匹配。</p>
                            <div class="thinking-map-grid">
                              <div v-for="level in thinkingLevels" :key="level.id" class="thinking-map-row">
                                <span>{{ level.label }}</span>
                                <select :value="thinkingLevelMode(selectedModelDraft, level.id)" @change="handleThinkingLevelModeChange(selectedModelDraft, level.id, $event)">
                                  <option value="inherit">自动</option>
                                  <option value="disabled">禁用</option>
                                  <option value="mapped">映射为</option>
                                </select>
                                <input :disabled="thinkingLevelMode(selectedModelDraft, level.id) !== 'mapped'" :value="thinkingLevelValue(selectedModelDraft, level.id)" type="text" placeholder="例如 high / max" @input="handleThinkingLevelValueInput(selectedModelDraft, level.id, $event)" />
                              </div>
                            </div>
                          </details>
                        </details>
                        <details class="model-price-section">
                          <summary>价格（可选）</summary>
                          <div class="model-price-title">
                            <strong>文字模型 Token 价格</strong>
                            <span>美元 / 100 万 Token · 留空使用模型目录价格</span>
                          </div>
                          <div class="model-price-grid">
                            <label class="field-line">
                              输入
                              <input v-model.number="selectedModelDraft.cost.input" type="number" min="0" step="0.0001" placeholder="未设置" />
                            </label>
                            <label class="field-line">
                              输出
                              <input v-model.number="selectedModelDraft.cost.output" type="number" min="0" step="0.0001" placeholder="未设置" />
                            </label>
                            <label class="field-line">
                              缓存读取
                              <input v-model.number="selectedModelDraft.cost.cacheRead" type="number" min="0" step="0.0001" placeholder="未设置" />
                            </label>
                            <label class="field-line">
                              缓存写入
                              <input v-model.number="selectedModelDraft.cost.cacheWrite" type="number" min="0" step="0.0001" placeholder="未设置" />
                            </label>
                          </div>
                        </details>
                    </article>
                  </section>
                  <section v-else-if="activeCapabilityKind && activeCapabilityGroup" class="capability-model-manager">
                    <div class="manager-title">
                      <span class="manager-heading">
                        <strong>{{ activeCapabilityLabel }}</strong>
                        <em>{{ activeCapabilityDescription }}</em>
                      </span>
                      <span class="manager-title-actions">
                        <label v-if="isExecutableCapabilityKind(activeCapabilityKind)" class="capability-tool-toggle">
                          <input
                            :checked="isCapabilityToolEnabled(activeCapabilityKind)"
                            type="checkbox"
                            @change="handleCapabilityToolEnabledChange(activeCapabilityKind, $event)"
                          />
                          <span>启用内置工具</span>
                        </label>
                        <button class="manager-secondary" type="button" @click="addCapabilityModel(activeCapabilityKind)">添加模型</button>
                      </span>
                    </div>
                    <section v-if="activeCapabilityGroup.models.length === 0" class="manager-empty detail">
                      当前没有配置 {{ activeCapabilityLabel }} 模型。添加后，相关插件和工具才能在自己的配置里选择它。
                    </section>
                    <section v-else-if="selectedCapabilityModel && selectedCapabilityModelIndex !== null" class="capability-model-list">
                      <article class="capability-model-card">
                        <div class="model-card-head">
                          <span>
                            <strong>{{ capabilityModelTitle(selectedCapabilityModel) }}</strong>
                            <em>{{ selectedCapabilityModel.provider || 'custom' }} / {{ selectedCapabilityModel.id || '未填写模型 ID' }}</em>
                          </span>
                          <button type="button" @click="removeCapabilityModel(activeCapabilityKind, selectedCapabilityModelIndex)">移除</button>
                        </div>
                        <div class="model-card-grid capability-model-grid">
                          <label class="field-line">
                            供应商
                            <select :value="selectedCapabilityModel.provider" @change="handleCapabilityProviderChange(activeCapabilityKind, selectedCapabilityModel, $event)">
                              <option value="">自定义</option>
                              <option v-for="provider in capabilityProviderOptions" :key="provider.name" :value="provider.name">
                                {{ provider.displayName || provider.name }}
                              </option>
                            </select>
                          </label>
                          <div
                            class="field-line capability-model-id-field"
                            @focusin="showCapabilityModelPicker(activeCapabilityKind, selectedCapabilityModelIndex)"
                            @focusout="hideCapabilityModelPickerSoon(activeCapabilityKind, selectedCapabilityModelIndex, $event)"
                          >
                            模型 ID
                            <span class="capability-model-id-row">
                              <input v-model="selectedCapabilityModel.id" type="text" placeholder="例如 text-embedding-3-large / gpt-image-1" @change="resetCapabilityModelDetails(selectedCapabilityModel)" />
                              <button
                                type="button"
                                :disabled="capabilityFetchingKey === capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)"
                                @click="void fetchCapabilityModels(activeCapabilityKind, selectedCapabilityModel, selectedCapabilityModelIndex)"
                              >
                                {{ capabilityFetchingKey === capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex) ? '拉取中' : '拉取' }}
                              </button>
                            </span>
                            <div
                              v-if="activeCapabilityPickerKey === capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)"
                              class="capability-model-picker"
                              role="radiogroup"
                            >
                              <input v-model="capabilityModelSearch" type="search" placeholder="搜索目录模型" aria-label="搜索功能模型目录" />
                              <span v-if="capabilityFetchedModels(activeCapabilityKind, selectedCapabilityModelIndex).length === 0" class="settings-note">没有匹配的模型，可直接输入模型 ID。</span>
                              <label
                                v-for="modelId in capabilityFetchedModels(activeCapabilityKind, selectedCapabilityModelIndex)"
                                :key="modelId"
                                class="capability-model-choice"
                                :class="{ active: selectedCapabilityModel.id === modelId }"
                              >
                                <input v-model="selectedCapabilityModel.id" type="radio" :value="modelId" @change="resetCapabilityModelDetails(selectedCapabilityModel); activeCapabilityPickerKey = ''" />
                                <span>{{ modelId }}</span>
                              </label>
                            </div>
                          </div>
                          <label class="field-line">
                            显示名称
                            <input v-model="selectedCapabilityModel.name" type="text" placeholder="可空，默认用模型 ID" />
                          </label>
                          <label v-if="activeCapabilityKind === 'embedding'" class="field-line">
                            向量维度
                            <input v-model.number="selectedCapabilityModel.dimensions" type="number" min="1" step="1" placeholder="可空" />
                          </label>

                        </div>
                        <p class="model-effective-connection">
                          使用 {{ capabilityProvider(selectedCapabilityModel)?.displayName || selectedCapabilityModel.provider || '独立连接' }}
                          · {{ capabilityProtocolTitle(capabilityConnection(selectedCapabilityModel, activeCapabilityKind).api, activeCapabilityKind) }}
                          · {{ capabilityConnection(selectedCapabilityModel, activeCapabilityKind).addressInherited ? '地址继承供应商' : '单独地址' }}
                          <button v-if="selectedCapabilityModel.provider && (selectedCapabilityModel.protocolMode !== 'auto' || selectedCapabilityModel.baseUrl || selectedCapabilityModel.apiKey)" type="button" @click="resetCapabilityConnection(selectedCapabilityModel, activeCapabilityKind)">恢复继承</button>
                        </p>
                        <p class="settings-note">当前模型尚未进行实际生成测试。</p>
                        <p v-if="capabilityCatalogStatus[capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)]" class="settings-note">{{ catalogStatusLabel(capabilityCatalogStatus[capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)]) }}</p>
                        <p v-if="capabilityCatalogStatus[capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)]?.warning" class="model-catalog-warning">{{ capabilityCatalogStatus[capabilityFetchKey(activeCapabilityKind, selectedCapabilityModelIndex)].warning }}</p>
                        <p v-if="selectedCapabilityModel.api === 'openai-responses-images'" class="settings-note">此处模型 ID 填支持 image_generation 工具的聊天模型；图片模型与格式在默认参数中设置。</p>
                        <section class="model-connection-panel">
                          <h3 class="model-form-heading">连接与协议</h3>
                          <div class="model-card-grid capability-model-grid">
                          <label class="field-line">
                            协议
                            <select :value="selectedCapabilityModel.protocolMode === 'auto' ? '' : selectedCapabilityModel.api" aria-label="协议" @change="changeCapabilityProtocol(activeCapabilityKind, selectedCapabilityModel, $event)">
                              <option value="">自动 · {{ capabilityProtocolTitle(capabilityProtocolRecommendation(activeCapabilityKind, selectedCapabilityModel), activeCapabilityKind) }}</option>
                              <optgroup label="当前供应商推荐">
                                <option :value="capabilityProtocolRecommendation(activeCapabilityKind, selectedCapabilityModel)">{{ capabilityProtocolTitle(capabilityProtocolRecommendation(activeCapabilityKind, selectedCapabilityModel), activeCapabilityKind) }}（固定使用）</option>
                              </optgroup>
                              <optgroup label="其它已支持协议">
                                <option v-for="api in capabilityVisibleProtocolOptions(activeCapabilityKind, selectedCapabilityModel)" :key="api.id" :value="api.id">{{ api.label }}</option>
                              </optgroup>
                            </select>
                          </label>
                          <label class="field-line wide-field">
                            API 地址
                            <input v-model="selectedCapabilityModel.baseUrl" type="text" placeholder="留空继承供应商地址" />
                          </label>
                          <label class="field-line">
                            API Key
                            <input v-model="selectedCapabilityModel.apiKey" type="password" placeholder="留空继承供应商密钥；可用 $ENV" />
                          </label>
                          <label class="field-line">
                            超时（秒）
                            <input v-model.number="capabilityTimeoutSeconds" type="number" min="1" step="1" placeholder="留空使用系统超时" />
                          </label>
                          </div>
                          <p class="settings-note">地址和密钥留空继承供应商。默认生成参数仅作用于当前模型。</p>
                        </section>
                        <div class="model-card-options">
                          <label>
                            <input
                              :checked="activeCapabilityGroup.defaultModel === capabilityModelKey(selectedCapabilityModel)"
                              name="capability-default-model"
                              type="radio"
                              @change="setCapabilityDefaultModel(activeCapabilityKind, capabilityModelKey(selectedCapabilityModel))"
                            />
                            默认
                          </label>
                        </div>
                        <CapabilityParameterSettings :model="selectedCapabilityModel" :kind="activeCapabilityKind" />
                        <p v-if="activeCapabilityKind === 'embedding'" class="settings-note">留空使用模型默认维度。已有知识库索引使用的维度应保持一致。</p>
                      </article>
                    </section>
                  </section>
                </section>
              </div>
            </template>
            <template v-else-if="activeDialog === 'skillManager'">
              <nav class="extension-category-tabs" aria-label="扩展分类">
                <button type="button" :class="{ active: extensionTab === 'apps' }" @click="selectExtensionTab('apps')">应用</button>
                <button type="button" :class="{ active: extensionTab === 'plugins' }" @click="selectExtensionTab('plugins')">插件</button>
                <button type="button" :class="{ active: extensionTab === 'skills' }" @click="selectExtensionTab('skills')">Skill</button>
              </nav>
              <div class="manager-layout skill-manager" :class="{ 'resource-import-active': skillAddMode }">
                <aside class="manager-list">
                  <template v-if="extensionTab === 'apps'">
                    <button v-for="app in apps" :key="app.key" class="manager-list-item skill-list-item" :class="{ active: selectedApp?.key === app.key, muted: !app.enabled || !app.available }" type="button" @click="selectApp(app)">
                      <span class="skill-status-dot" :class="{ muted: !app.enabled || !app.available }"></span><strong>{{ app.label }}</strong>
                    </button>
                    <div v-if="!apps.length" class="manager-empty">{{ appCatalogError || appError || '没有扫描到应用。导入含 app.json 的应用包后即可使用。' }}</div>
                  </template>
                  <template v-if="extensionTab === 'skills'">
                  <span class="manager-group-label">Skill</span>
                  <div v-if="isLoadingSkills" class="manager-empty">正在加载 Skill...</div>
                  <div v-else-if="skillError" class="manager-empty error">{{ skillError }}</div>
                  <template v-else>
                    <button
                      v-for="skill in skills"
                      :key="skill.filePath"
                      class="manager-list-item skill-list-item"
                      :class="{ active: selectedSkillPath === skill.filePath, muted: skill.disableModelInvocation }"
                      type="button"
                      @click="selectedSkillPath = skill.filePath; skillAddMode = false; skillPluginMode = false"
                    >
                      <span class="skill-status-dot"></span>
                      <strong>{{ skill.name }}</strong>
                    </button>
                    <div v-if="skills.length === 0" class="manager-empty">当前没有 Skill。</div>
                  </template>
                  </template>
                  <template v-if="extensionTab === 'plugins'">
                  <span class="manager-group-label">插件</span>
                  <button
                    v-for="resource in extensionResources"
                    :key="resource.path"
                    class="manager-list-item skill-list-item"
                    :class="{ active: skillPluginMode && selectedExtensionPath === resource.path }"
                    type="button"
                    @click="selectExtensionResource(resource)"
                  >
                    <span class="skill-status-dot" :class="{ muted: !resource.enabled }"></span>
                    <strong>{{ resource.name }}</strong>
                  </button>
                  <div v-if="extensionResources.length === 0" class="manager-empty">没有扫描到插件。</div>
                  </template>
                  <button
                    class="manager-list-item skill-add-item"
                    :class="{ active: skillAddMode }"
                    type="button"
                    @click="skillAddMode = true; skillPluginMode = false; selectedSkillPath = ''; setResourceImportKind(extensionTab === 'skills' ? 'skill' : extensionTab === 'apps' ? 'app' : 'plugin')"
                  >
                    <strong>{{ extensionTab === 'skills' ? '添加 Skill' : extensionTab === 'apps' ? '导入应用包' : '导入插件包' }}</strong>
                  </button>
                </aside>
                <section class="manager-detail">
                  <template v-if="extensionTab === 'apps' && !skillAddMode">
                    <div v-if="appError" class="manager-empty error">{{ appError }}</div>
                    <div v-if="selectedApp" class="extension-detail">
                      <div class="manager-title skill-detail-title">
                        <span><strong>{{ selectedApp.label }}</strong><em>{{ { system: '内置', global: '全局安装', project: '项目安装' }[selectedApp.installationScope] }} · {{ selectedApp.packageId }} · {{ selectedApp.packageVersion || '未标记版本' }}</em></span>
                        <span class="extension-toggle-group">
                          <button v-if="selectedApp.installationScope !== 'system'" class="manager-danger" type="button" :disabled="appAvailabilityBusy" @click="void uninstallApp(selectedApp)">卸载</button>
                          <button v-if="selectedApp.hasBackgroundServices" class="skill-toggle labeled" :class="{ active: appBackgroundEnabled(selectedApp) }" type="button" :disabled="appAvailabilityBusy" title="允许当前项目定时工作或消息监听；关闭后仍可手动使用应用" @click="toggleAppBackground(selectedApp)"><em>后台运行</em><span></span></button>
                          <button class="skill-toggle labeled" :class="{ active: appSettingEnabled(selectedApp) }" type="button" :disabled="appAvailabilityBusy" title="仅影响当前项目" @click="toggleAppEnabled(selectedApp)"><em>启用</em><span></span></button>
                        </span>
                      </div>
                      <nav class="extension-detail-tabs" role="tablist" aria-label="应用设置页面" @keydown="handleSettingsTabsKeydown">
                        <button id="app-detail-tab-settings" type="button" role="tab" aria-controls="app-detail-panel-settings" :aria-selected="extensionDetailTab === 'settings'" :tabindex="extensionDetailTab === 'settings' ? 0 : -1" @click="extensionDetailTab = 'settings'">设置</button>
                        <button id="app-detail-tab-permissions" type="button" role="tab" aria-controls="app-detail-panel-permissions" :aria-selected="extensionDetailTab === 'permissions'" :tabindex="extensionDetailTab === 'permissions' ? 0 : -1" @click="extensionDetailTab = 'permissions'">权限</button>
                      </nav>
                      <section v-show="extensionDetailTab === 'settings'" id="app-detail-panel-settings" class="extension-settings-panel" role="tabpanel" aria-labelledby="app-detail-tab-settings">
                      <div class="extension-summary">
                        <p v-if="selectedApp.description">{{ selectedApp.description }}</p>
                        <div class="list-row"><strong>配置位置</strong><span>.pi/settings.json · apps.entries.{{ selectedApp.packageId }}.config</span></div>
                        <div v-if="selectedApp.skills.length" class="list-row"><strong>附带 Skill</strong><span>{{ selectedApp.skills.join('、') }}</span></div>
                        <div class="list-row"><strong>应用数据</strong><span>{{ selectedApp.instanceScope === 'global' ? '全局共享' : '当前项目' }}</span></div>
                        <div class="list-row"><strong>状态</strong><span>{{ selectedApp.error || (selectedApp.enabled ? '可用' : '已关闭') }}</span></div>
                      </div>
                      <div class="extension-app-actions">
                        <button class="primary" type="button" :disabled="!selectedApp.available || !selectedApp.enabled" @click="void openApp(selectedApp); closeDialog()">打开</button>
                        <button type="button" @click="togglePinnedApp(selectedApp)">{{ appIsPinned(selectedApp) ? '取消固定' : '固定到常用' }}</button>
                      </div>
                      <div class="extension-config-head">
                        <span><strong>应用配置</strong><em>当前项目的有效配置；按系统、全局、项目依次覆盖，保存时只写项目差异</em></span>
                        <button v-if="hiddenAppFieldCount" class="manager-add compact-add extension-advanced-toggle" type="button" @click="appAdvancedOpen = !appAdvancedOpen">{{ appAdvancedOpen ? '收起高级配置' : '显示高级配置' }}</button>
                      </div>
                      <div v-if="selectedApp.configPanel && selectedApp.enabled" class="extension-panel-host"><iframe class="extension-config-panel-frame" :src="appConfigPanelUrl(selectedApp)" :style="{ height: `${selectedApp.configPanel.height || 640}px` }" title="应用配置面板" sandbox="allow-scripts allow-forms allow-same-origin allow-modals" allow="clipboard-write"></iframe></div>
                      <p v-else-if="selectedApp.configPanel && !selectedApp.enabled" class="manager-empty detail">启用并保存后可使用应用面板。</p>
                      <ExtensionConfigForm v-if="selectedAppFields.length" :key="selectedApp.packageId" :fields="visibleAppFields" :model-options="pluginModelOptionsForField" @update="updateAppConfigFieldValue" />
                      <div v-else-if="!selectedApp.configPanel" class="manager-empty detail">这个应用没有声明可配置项。</div>
                      </section>
                      <section v-if="extensionDetailTab === 'permissions'" id="app-detail-panel-permissions" role="tabpanel" aria-labelledby="app-detail-tab-permissions">
                        <WorkspaceAccessPanel :project-id="activeProjectId" :source-only="{kind:'app',id:selectedApp.packageId}" />
                      </section>
                    </div>
                    <div v-else class="manager-empty detail">导入应用包以添加应用。</div>
                  </template>
                  <template v-else-if="extensionTab === 'plugins' && !skillAddMode">
                    <div v-if="extensionError" class="manager-empty error">{{ extensionError }}</div>
                    <div v-if="selectedExtension" class="extension-detail">
                      <div class="manager-title skill-detail-title">
                        <span>
                          <strong>{{ selectedExtension.name }}</strong>
                          <em>{{ extensionLevelLabel(selectedExtension) }} · {{ selectedExtension.manifest?.format === 'plugin' ? 'plugin.json' : '无 manifest' }} · {{ shortPath(selectedExtension.path) }}</em>
                        </span>
                        <span class="extension-toggle-group">
                          <button
                            v-if="selectedExtension.canUninstall"
                            class="manager-danger"
                            type="button"
                            :disabled="isSavingExtensions"
                            @click="void uninstallExtensionResource(selectedExtension)"
                          >卸载</button>
                          <button
                            v-if="extensionHasBackground(selectedExtension)"
                            class="skill-toggle labeled"
                            :class="{ active: extensionBackgroundEnabled(selectedExtension) }"
                            type="button"
                            :disabled="isSavingExtensions"
                            title="允许当前项目定时工作或消息监听；关闭后仍可手动使用插件"
                            @click="toggleExtensionBackground(selectedExtension)"
                          >
                            <em>后台运行</em>
                            <span></span>
                          </button>
                          <button
                            class="skill-toggle labeled"
                            :class="{ active: extensionSettingEnabled(selectedExtension) }"
                            type="button"
                            :disabled="isSavingExtensions"
                            title="仅影响当前项目"
                            @click="void toggleExtensionResource(selectedExtension)"
                          >
                            <em>启用</em>
                            <span></span>
                          </button>
                        </span>
                      </div>
                      <nav class="extension-detail-tabs" role="tablist" aria-label="插件设置页面" @keydown="handleSettingsTabsKeydown">
                        <button id="plugin-detail-tab-settings" type="button" role="tab" aria-controls="plugin-detail-panel-settings" :aria-selected="extensionDetailTab === 'settings'" :tabindex="extensionDetailTab === 'settings' ? 0 : -1" @click="extensionDetailTab = 'settings'">设置</button>
                        <button id="plugin-detail-tab-permissions" type="button" role="tab" aria-controls="plugin-detail-panel-permissions" :aria-selected="extensionDetailTab === 'permissions'" :tabindex="extensionDetailTab === 'permissions' ? 0 : -1" @click="extensionDetailTab = 'permissions'">权限</button>
                      </nav>
                      <section v-show="extensionDetailTab === 'settings'" id="plugin-detail-panel-settings" class="extension-settings-panel" role="tabpanel" aria-labelledby="plugin-detail-tab-settings">
                      <div class="extension-summary">
                        <p v-if="selectedExtension.description">{{ selectedExtension.description }}</p>
                        <div class="list-row"><strong>配置位置</strong><span>.pi/settings.json · plugins.entries.{{ selectedExtension.pluginId || selectedExtension.manifest?.id }}.config</span></div>
                        <div v-if="selectedExtension.manifest?.skills?.length" class="list-row"><strong>附带 Skill</strong><span>{{ selectedExtension.manifest.skills.join('、') }}</span></div>
                      </div>
                      <div v-if="selectedExtension.manifest?.mcp?.servers" class="extension-mcp-list">
                        <div class="extension-config-head compact">
                          <span>
                            <strong>MCP</strong>
                            <em>随插件启用加载，停用时不启动、不注册工具</em>
                          </span>
                        </div>
                        <div
                          v-for="(server, serverName) in selectedExtension.manifest.mcp.servers"
                          :key="serverName"
                          class="extension-mcp-card"
                        >
                          <span>
                            <strong>{{ serverName }}</strong>
                            <em>{{ server.transport }}</em>
                          </span>
                          <code>{{ mcpServerSummary(server) }}</code>
                          <small :title="mcpServerRuntimeTitle(selectedExtension, serverName)">{{ mcpServerRuntimeLabel(selectedExtension, serverName) }}</small>
                        </div>
                      </div>
                      <div class="extension-config-head">
                        <span>
                          <strong>插件配置</strong>
                          <em>当前项目的有效配置；按系统、全局、项目依次覆盖，保存时只写项目差异</em>
                        </span>
                        <button v-if="hiddenExtensionFieldCount > 0" class="manager-add compact-add extension-advanced-toggle" type="button" @click="extensionAdvancedOpen = !extensionAdvancedOpen">
                          {{ extensionAdvancedOpen ? '收起高级配置' : '显示高级配置' }}
                        </button>
                      </div>
                      <div v-if="selectedExtension.manifest?.configPanel && selectedExtension.enabled" class="extension-panel-host">
                        <iframe
                          class="extension-config-panel-frame"
                          :src="extensionConfigPanelUrl(selectedExtension)"
                          :style="{ height: extensionConfigPanelHeight(selectedExtension) }"
                          title="插件配置面板"
                          sandbox="allow-scripts allow-forms allow-same-origin allow-modals"
                          allow="clipboard-write"
                        ></iframe>
                      </div>
                      <p v-else-if="selectedExtension.manifest?.configPanel && !selectedExtension.enabled" class="manager-empty detail">启用并保存后可使用插件面板。</p>
                      <ExtensionConfigForm v-if="selectedExtensionHasConfig" :key="selectedExtension.path" :fields="visibleExtensionFields" :model-options="pluginModelOptionsForField" @update="updateExtensionConfigFieldValue" />
                      <div v-else-if="!selectedExtension.manifest?.configPanel" class="manager-empty detail">这个插件没有声明可配置项。</div>
                      </section>
                      <section v-if="extensionDetailTab === 'permissions'" id="plugin-detail-panel-permissions" role="tabpanel" aria-labelledby="plugin-detail-tab-permissions">
                        <WorkspaceAccessPanel v-if="selectedExtension.pluginId || selectedExtension.manifest?.id" :project-id="activeProjectId" :source-only="{kind:'plugin',id:selectedExtension.pluginId || selectedExtension.manifest?.id || ''}" />
                        <p v-else class="manager-empty detail">此扩展没有独立的应用或插件身份，操作沿用 Agent 权限。</p>
                      </section>
                    </div>
                    <div v-else class="manager-empty detail">没有扫描到插件。</div>
                  </template>
                  <template v-else-if="skillAddMode">
                    <div class="manager-title skill-detail-title">
                      <span>
                        <strong>{{ extensionTab === 'skills' ? '添加 Skill' : extensionTab === 'apps' ? '导入应用包' : '导入插件包' }}</strong>
                      </span>
                    </div>
                    <nav v-if="extensionTab === 'skills'" class="extension-detail-tabs" role="tablist" aria-label="添加 Skill 方式" @keydown="handleSettingsTabsKeydown">
                      <button id="skill-add-tab-search" type="button" role="tab" aria-controls="skill-add-panel-search" :aria-selected="skillAddSource === 'search'" :tabindex="skillAddSource === 'search' ? 0 : -1" @click="skillAddSource = 'search'">在线搜索</button>
                      <button id="skill-add-tab-local" type="button" role="tab" aria-controls="skill-add-panel-local" :aria-selected="skillAddSource === 'local'" :tabindex="skillAddSource === 'local' ? 0 : -1" @click="skillAddSource = 'local'">本地导入</button>
                    </nav>
                    <section v-if="extensionTab === 'skills' && skillAddSource === 'search'" id="skill-add-panel-search" class="skill-discovery-panel" role="tabpanel" aria-labelledby="skill-add-tab-search">
                      <div class="resource-import-field">
                        <span id="skill-search-scope-label" class="resource-import-label">安装位置</span>
                        <div class="skill-scope-tabs" role="group" aria-labelledby="skill-search-scope-label">
                          <button type="button" :class="{ active: skillInstallScope === 'project' }" :aria-pressed="skillInstallScope === 'project'" @click="skillInstallScope = 'project'">当前项目</button>
                          <button type="button" :class="{ active: skillInstallScope === 'global' }" :aria-pressed="skillInstallScope === 'global'" @click="skillInstallScope = 'global'">全局</button>
                        </div>
                      </div>
                      <div class="resource-import-field">
                        <label for="skill-add-search" class="resource-import-label">搜索 Skill</label>
                        <div class="skill-search-row">
                          <input
                            id="skill-add-search"
                            v-model="skillSearchQuery"
                            type="text"
                            placeholder="例如 react、测试、部署"
                            @keydown.enter="searchSkills"
                          />
                          <button type="button" :disabled="isSearchingSkills || !skillSearchQuery.trim()" @click="void searchSkills()">
                            {{ isSearchingSkills ? '搜索中' : '搜索' }}
                          </button>
                        </div>
                        <p class="resource-import-hint">从 skills.sh 搜索并安装。</p>
                      </div>
                      <div v-if="skillSearchError" class="manager-empty error">{{ skillSearchError }}</div>
                      <div v-if="skillSearchResults.length > 0" class="skill-search-results">
                        <div v-for="result in skillSearchResults" :key="result.package" class="skill-search-result">
                          <span>
                            <strong>{{ result.package.split('@').pop() }}</strong>
                            <em>{{ result.package }}</em>
                          </span>
                          <small>{{ result.installs }}</small>
                          <button
                            type="button"
                            :disabled="!!installingSkillPackage"
                            @click="void installSkillPackage(result)"
                          >
                            {{ installingSkillPackage === result.package ? '安装中' : '安装' }}
                          </button>
                        </div>
                      </div>
                    </section>
                    <section v-if="extensionTab !== 'skills' || skillAddSource === 'local'" :id="extensionTab === 'skills' ? 'skill-add-panel-local' : undefined" class="resource-import-panel" :role="extensionTab === 'skills' ? 'tabpanel' : undefined" :aria-labelledby="extensionTab === 'skills' ? 'skill-add-tab-local' : undefined">
                      <div class="resource-import-field">
                        <span id="resource-import-scope-label" class="resource-import-label">安装位置</span>
                        <div class="skill-scope-tabs" role="group" aria-labelledby="resource-import-scope-label">
                          <button type="button" :class="{ active: resourceImportScope === 'project' }" :aria-pressed="resourceImportScope === 'project'" @click="setResourceImportScope('project')">当前项目</button>
                          <button type="button" :class="{ active: resourceImportScope === 'global' }" :aria-pressed="resourceImportScope === 'global'" @click="setResourceImportScope('global')">全局</button>
                        </div>
                      </div>
                      <div class="resource-import-field">
                        <label for="resource-import-path" class="resource-import-label">来源路径</label>
                        <div class="skill-search-row resource-import-row">
                          <input
                            id="resource-import-path"
                            v-model="resourceImportPath"
                            type="text"
                            placeholder="填写文件或文件夹的完整路径"
                            aria-describedby="resource-import-path-hint"
                            spellcheck="false"
                            @input="resourceImportPreview = null; resourceImportError = ''"
                            @keydown.enter="previewResourceImport"
                          />
                          <button type="button" :disabled="isPreviewingResourceImport || !resourceImportPath.trim()" @click="void previewResourceImport()">
                            {{ isPreviewingResourceImport ? '检查中…' : '检查并预览' }}
                          </button>
                        </div>
                        <p id="resource-import-path-hint" class="resource-import-hint">{{ resourceImportKind === 'app' ? '应用目录内需有 app.json。' : resourceImportKind === 'plugin' ? '支持插件目录或单个 .ts / .js 文件。' : '支持 SKILL.md 文件或所在目录。' }}使用运行 Pinory 的电脑上的路径。</p>
                      </div>
                      <div v-if="resourceImportError" class="manager-empty error">{{ resourceImportError }}</div>
                      <div v-if="resourceImportPreview" class="resource-import-preview">
                        <div class="list-row"><strong>名称</strong><span>{{ resourceImportPreview.name }}</span></div>
                        <div class="list-row"><strong>来源</strong><span>{{ resourceImportPreview.manifestFormat === 'openclaw' ? 'OpenClaw manifest' : resourceImportPreview.kind === 'plugin' ? 'plugin.json' : resourceImportPreview.kind === 'app' ? 'app.json' : 'SKILL.md' }}</span></div>
                        <div class="list-row"><strong>安装到</strong><span>{{ resourceImportPreview.targetLabel }}</span></div>
                        <div v-if="resourceImportPreview.skills.length" class="list-row"><strong>附带 Skill</strong><span>{{ resourceImportPreview.skills.join('、') }}</span></div>
                        <div class="resource-import-actions">
                          <label v-if="resourceImportPreview.exists" class="check-line compact-check">
                            <input v-model="resourceImportOverwrite" type="checkbox" />
                            <span>覆盖已存在目标</span>
                          </label>
                          <button
                            class="primary"
                            type="button"
                            :disabled="isApplyingResourceImport || (resourceImportPreview.exists && !resourceImportOverwrite)"
                            @click="void applyResourceImport()"
                          >
                            {{ isApplyingResourceImport ? '导入中' : '确认导入' }}
                          </button>
                        </div>
                        <p v-for="warning in resourceImportPreview.warnings" :key="warning" class="settings-note">{{ warning }}</p>
                      </div>
                    </section>
                  </template>
                  <template v-else-if="selectedSkill">
                    <div class="manager-title skill-detail-title">
                      <span>
                        <strong>{{ selectedSkill.name }}</strong>
                        <em>{{ skillSourceLabel(selectedSkill) }}</em>
                      </span>
                      <span class="extension-toggle-group">
                      <button v-if="selectedSkillUninstallResource" class="manager-danger" type="button" :disabled="isSavingExtensions" @click="uninstallExtensionResource(selectedSkillUninstallResource)">卸载</button>
                      <button
                        class="skill-toggle labeled"
                        :class="{ active: !selectedSkill.disableModelInvocation }"
                        type="button"
                        :disabled="skillTogglePath === selectedSkill.filePath || !skillCanToggleModelInvocation(selectedSkill)"
                        :title="skillToggleTitle(selectedSkill)"
                        @click="void toggleSkillModelInvocation(selectedSkill)"
                      >
                        <em>{{ selectedSkill.disableModelInvocation ? '关闭' : '开启' }}</em>
                        <span></span>
                      </button>
                      </span>
                    </div>
                    <div v-if="skillError" class="manager-empty error">{{ skillError }}</div>
                    <div class="skill-detail-block">
                      <small>路径</small>
                      <code>{{ shortPath(selectedSkill.filePath) }}</code>
                    </div>
                    <div class="skill-detail-block">
                      <small>描述</small>
                      <p>{{ selectedSkill.description || '无描述' }}</p>
                    </div>
                    <div class="skill-detail-block">
                      <small>模型可见性</small>
                      <p>{{ selectedSkill.disableModelInvocation ? '默认不放进模型提示词，只能手动 /skill:name 调用。' : '会出现在模型提示词里，模型可以自动选择调用。' }}</p>
                    </div>
                  </template>
                  <div v-else class="manager-empty detail">选择左侧 Skill 查看详情。</div>
                </section>
              </div>
            </template>
            <template v-else-if="activeDialog === 'settings'">
              <nav class="extension-category-tabs settings-tabs" role="tablist" aria-label="设置页面" @keydown="handleSettingsTabsKeydown">
                <button id="settings-tab-general" type="button" role="tab" aria-label="通用" aria-controls="settings-panel-general" :aria-selected="settingsTab === 'general'" :tabindex="settingsTab === 'general' ? 0 : -1" :class="{ active: settingsTab === 'general' }" @click="settingsTab = 'general'">通用<span v-if="fileAssociationsDirty || promptSettingsDirty" class="settings-tab-dot" aria-label="有未保存修改"></span></button>
                <button id="settings-tab-permissions" type="button" role="tab" aria-label="权限" aria-controls="settings-panel-permissions" :aria-selected="settingsTab === 'permissions'" :tabindex="settingsTab === 'permissions' ? 0 : -1" :class="{ active: settingsTab === 'permissions' }" @click="settingsTab = 'permissions'">权限<span v-if="executionPolicyDirty" class="settings-tab-dot" aria-label="有未保存修改"></span><em v-if="securityPendingCount" class="sidebar-footer-badge">{{ securityPendingCount }}</em></button>
              </nav>
              <div class="manager-layout settings-manager permissions-manager">
                <section class="manager-detail settings-detail">
                  <p v-if="fileAssociationsError" class="settings-save-error" role="alert">{{ fileAssociationsError }}</p>
                  <div v-if="settingsTab === 'general'" id="settings-panel-general" class="settings-section general-settings-panel" role="tabpanel" aria-labelledby="settings-tab-general">
                    <PromptSettings :state="promptSettingsState" :dirty="promptSettingsDirty" :busy="isSavingExecutionPolicy" @reload="void reloadPromptSettings()" />
                    <section class="file-association-settings">
                      <strong>默认打开方式</strong>
                      <p>适用于所有项目。打开文件时选择应用，可勾选以后默认使用。</p>
                      <p v-if="!fileAssociationsLoaded">正在读取…</p>
                      <p v-else-if="!Object.keys(fileAssociations).length">尚未设置默认应用。</p>
                      <div v-for="(key, type) in fileAssociations" :key="type" class="file-association-row">
                        <code>{{ String(type).startsWith('name:') ? String(type).slice(5) : type === 'inode/directory' ? '文件夹' : type }}</code>
                        <select v-model="fileAssociations[type]" :aria-label="String(type) + ' 的默认应用'" :disabled="isSavingExecutionPolicy">
                          <option v-if="!associationApps(String(type)).some(app => app.key === key)" :value="key">{{ apps.find(app => app.key === key)?.label ?? key }}（当前不可用）</option>
                          <option v-for="app in associationApps(String(type))" :key="app.key" :value="app.key">{{ app.label }}</option>
                        </select>
                        <button type="button" :disabled="isSavingExecutionPolicy" @click="removeFileAssociation(String(type))">取消关联</button>
                      </div>
                    </section>
                  </div>
                  <div v-else id="settings-panel-permissions" role="tabpanel" aria-labelledby="settings-tab-permissions">
                  <div class="settings-section permission-settings-section">
                    <div class="permission-header">
                      <div>
                        <p class="permissions-project">当前项目</p>
                        <strong class="permission-project-name">{{ activeProject.name }}</strong>
                      </div>
                      <span class="permission-save-state" :class="{ dirty: executionPolicyDirty || fileAssociationsDirty }">{{ executionPolicyDirty || fileAssociationsDirty ? '有未保存修改' : '已保存' }}</span>
                    </div>
                    <p class="permission-settings-intro">这里分开设置三件事：能访问哪里、在哪里运行、哪些操作需要先问你。应用和扩展的私有数据各自保存。</p>
                    <div class="permission-control-list">
                      <section class="permission-control-row">
                        <div class="permission-control-copy"><span class="permission-step">01</span><div><strong>访问范围</strong><p><template v-if="directoryRestriction === 'project'">当前项目和已加入的共享文件。跟随 Agent 的应用、插件使用相同范围。</template><template v-else>允许服务器项目外的业务文件；跟随 Agent 的应用、插件也会使用这个范围。自有数据、凭据和隔离限制仍然有效。</template></p></div></div>
                        <label class="permission-control-input"><span class="sr-only">访问范围</span><select v-model="directoryRestriction" :disabled="isSavingExecutionPolicy" @change="markExecutionPolicyDirty"><option v-for="option in directoryRestrictionOptions" :key="option.id" :value="option.id">{{ option.label }}</option></select></label>
                      </section>
                      <section class="permission-control-row">
                        <div class="permission-control-copy"><span class="permission-step">02</span><div><strong>运行位置</strong><p><template v-if="executionProfile === 'isolated-strict'">本项目的 Agent 命令、App 和插件统一在隔离环境中运行；环境不可用时停止执行。</template><template v-else>本项目的 Agent 命令、App 和插件统一在这台电脑上运行；第三方代码可直接使用本机资源，不受隔离保护。</template></p></div></div>
                        <label class="permission-control-input"><span class="sr-only">运行位置</span><select v-model="executionProfile" :disabled="isSavingExecutionPolicy" @change="markExecutionPolicyDirty"><option value="trusted-local">这台电脑</option><option value="isolated-strict">严格隔离环境</option></select></label>
                      </section>
                      <section class="permission-control-row permission-control-row-approval">
                        <div class="permission-control-copy"><span class="permission-step">03</span><div><strong>什么时候确认</strong><p id="approval-mode-description" class="approval-mode-description"><template v-if="approvalMode === 'smart'">普通文件读写、命令、外部工具和已启用扩展直接通过；后台任务、密码和密钥仍需单独授权。</template><template v-else-if="approvalMode === 'manual'">读取文件无需确认；修改文件、运行命令、调用外部工具和启动扩展等先问你。</template><template v-else-if="approvalMode === 'trusted'">需要确认的操作直接通过。文件范围、隔离环境和密码密钥库仍按各自设置生效。</template><template v-else>不弹出审批；没有授权的操作会停止，适合无人值守任务。</template></p></div></div>
                        <label class="permission-control-input"><span class="sr-only">哪些操作先问你</span><select v-model="approvalMode" aria-describedby="approval-mode-description" :disabled="isSavingExecutionPolicy" @change="markExecutionPolicyDirty"><option value="smart">日常操作自动通过（推荐）</option><option value="manual">涉及修改或外部操作时确认</option><option value="off">没有授权就停止</option><option value="trusted">完全信任，不确认</option></select></label>
                      </section>
                      <section class="permission-control-row">
                        <div class="permission-control-copy"><span class="permission-step">04</span><div><strong>审批等待时间</strong><p>你未点击时，操作会在此时间后取消，不会自动执行。</p></div></div>
                        <label class="permission-control-input"><span class="sr-only">审批等待时间</span><select v-model.number="approvalTimeoutMs" :disabled="isSavingExecutionPolicy" @change="markExecutionPolicyDirty"><option :value="30_000">30 秒</option><option :value="60_000">1 分钟（推荐）</option><option :value="120_000">2 分钟</option><option :value="300_000">5 分钟</option></select></label>
                      </section>
                    </div>
                    <SecurityRunnerSettings :execution-profile="executionProfile" />
                    <WorkspaceAccessPanel :project-id="activeProjectId" />
                    <SecurityApprovalPanel :active-session-id="activeSessionId" :sessions="securitySessions" :plugins="securityPlugins" />
                  </div>
                  </div>
                </section>
              </div>
            </template>
            <template v-else-if="activeDialog === 'fork'">
              <div v-if="forkMessages.length > 0" class="fork-list">
                <button
                  v-for="message in forkMessages"
                  :key="message.entryId"
                  class="fork-list-item"
                  type="button"
                  @click="void forkFromMessage(message.entryId)"
                >
                  <strong>从这里分叉</strong>
                  <span>{{ message.text }}</span>
                </button>
              </div>
              <div v-else class="dialog-empty">
                <strong>没有可分叉的用户消息</strong>
                <span>发送过至少一条用户消息后，PiAgent 才能从指定消息分叉。</span>
              </div>
            </template>
            <p v-else-if="activeDialog === 'compact'">总结对应 compact，可以减少长会话上下文占用。</p>
            <p v-else>新会话对应 new_session，会继承当前项目配置。</p>
            <template v-if="activeDialog !== 'modelManager' && activeDialog !== 'skillManager' && activeDialog !== 'settings'">
              <div class="list-row"><strong>项目</strong><span>{{ activeProject.name }}</span></div>
              <div class="list-row"><strong>路径</strong><span>{{ activeProject.path }}</span></div>
            </template>
          <template #footer>
            <template v-if="activeDialog === 'settings'">
              <button type="button" :disabled="isSavingExecutionPolicy" @click="closeDialog">关闭</button>
              <button class="primary dialog-save-button" type="button" :disabled="isSavingExecutionPolicy || promptSettingsState.loading" @click="void saveExecutionPolicySettings()">{{ isSavingExecutionPolicy ? '保存中' : '保存设置' }}</button>
            </template>
            <template v-else-if="activeDialog === 'modelManager'">
              <span v-if="modelSaveFeedback" class="dialog-status" :class="{ error: modelSaveFeedback.includes('失败') }">{{ modelSaveFeedback }}</span>
              <button type="button" :disabled="isDeletingModelProvider" @click="closeDialog">关闭</button>
              <button
                class="primary dialog-save-button"
                type="button"
                :disabled="isDeletingModelProvider || (!showModelDefaults && activeModelManagerTab === 'chat' ? isSavingModelProvider || !isChatModelConfigDirty : isSavingCapabilityModels || !isCapabilityModelConfigDirty)"
                @click="!showModelDefaults && activeModelManagerTab === 'chat' ? void saveModelProvider() : void saveCapabilityModels()"
              >
                {{ isSavingModelProvider || isSavingCapabilityModels ? '保存中' : '保存设置' }}
              </button>
            </template>
            <template v-else-if="activeDialog === 'skillManager'">
              <span v-if="extensionTab === 'apps' ? appSaveStatus : extensionSaveStatus" class="dialog-status" :class="{ error: (extensionTab === 'apps' ? appSaveStatus : extensionSaveStatus).includes('失败') }">{{ extensionTab === 'apps' ? appSaveStatus : extensionSaveStatus }}</span>
              <button type="button" @click="closeDialog">关闭</button>
              <button
                v-if="!skillAddMode && (extensionTab === 'apps' || extensionTab === 'plugins')"
                class="primary dialog-save-button"
                type="button"
                :disabled="extensionTab === 'apps' ? appAvailabilityBusy || !hasAppDraftChanges : isSavingExtensions || !hasExtensionDraftChanges"
                @click="extensionTab === 'apps' ? void saveAppChanges() : void saveExtensionChanges()"
              >
                {{ isSavingExtensions || appAvailabilityBusy ? '保存中' : '保存并重载' }}
              </button>
            </template>
            <template v-else>
              <button type="button" @click="closeDialog">取消</button>
              <button v-if="activeDialog === 'newSession'" class="primary" type="button" @click="void createNewSession()">新建</button>
              <button v-else-if="activeDialog === 'compact'" class="primary" type="button" @click="void compactSession()">总结</button>
              <button v-else-if="activeDialog === 'fork'" class="primary" type="button" @click="void cloneSession()">克隆当前</button>
              <button v-else class="primary" type="button" @click="closeDialog">确认</button>
            </template>
          </template>
      </DialogFrame>
      <DialogFrame v-if="pendingModelNavigation" title="有未保存的模型修改" panel-class="model-navigation-confirm-dialog" @close="cancelModelProviderNavigation">
        <p>当前供应商或聊天模型有修改。保存或放弃这些修改后，就可以继续切换或新增供应商。</p>
        <p v-if="modelSaveStatus.includes('保存失败')" class="dialog-status error" role="alert">{{ modelSaveStatus }}</p>
        <template #footer>
          <button type="button" :disabled="isSavingModelProvider" @click="cancelModelProviderNavigation">继续编辑</button>
          <button type="button" :disabled="isSavingModelProvider" @click="void confirmModelProviderNavigation(false)">放弃修改并继续</button>
          <button class="primary" type="button" :disabled="isSavingModelProvider" @click="void confirmModelProviderNavigation(true)">{{ isSavingModelProvider ? '保存中' : '保存并继续' }}</button>
        </template>
      </DialogFrame>
      <ExtensionUninstallDialog v-if="uninstallRequest" :request="uninstallRequest" @close="uninstallRequest = null" @completed="handleUninstallCompleted" />
      <ComposerPopover
        v-if="isComposerPopoverOpen"
        :anchor="composerPopoverAnchor"
        :mobile="isMobileLayout"
        :dark="isDarkMode"
        :label="isModelDropdownOpen ? '切换模型' : isThinkingDropdownOpen ? '思考等级' : isCapabilityQuickOpen ? '功能模型' : '选择 Skill 或能力'"
        :width="isCapabilityPickerOpen || isCapabilityQuickOpen ? 420 : 360"
        @close="closeComposerPopovers"
      >
        <template v-if="isModelDropdownOpen">
          <button
            v-for="model in models"
            :key="model.id"
            class="composer-menu-item"
            :class="{ active: model.id === sendModelId }"
            type="button"
            @click="sendModelId = model.id; isModelDropdownOpen = false; void applyModelInline()"
          >
            <span>{{ model.label }}</span>
            <em>{{ model.providerLabel || model.provider }}</em>
          </button>
          <div v-if="models.length === 0" class="composer-menu-empty">未配置模型</div>
        </template>
        <template v-else-if="isThinkingDropdownOpen">
          <button
            v-for="level in availableSendThinkingLevels"
            :key="level.id"
            class="composer-menu-item"
            :class="{ active: level.id === sendThinkingLevel }"
            type="button"
            @click="void applyThinkingInline(level.id)"
          >
            <span>{{ level.label }}</span>
            <em>{{ level.description }}</em>
          </button>
        </template>
        <template v-else-if="isCapabilityQuickOpen">
          <div class="capability-quick-head">
            <strong>功能模型</strong>
            <button type="button" @click="openCapabilityQuickSettings">完整设置</button>
          </div>
          <section
            v-for="item in capabilityQuickItems"
            :key="item.kind"
            class="capability-quick-item"
            :class="{ disabled: !item.enabled, missing: !item.configured }"
          >
            <label class="capability-quick-toggle">
              <input
                type="checkbox"
                :checked="item.enabled"
                :disabled="isSavingCapabilityModels"
                @change="void applyCapabilityQuickToolEnabled(item.kind, $event)"
              />
              <span>
                <strong>{{ item.label }}</strong>
                <em>{{ item.statusLabel }}</em>
              </span>
            </label>
            <div class="capability-quick-controls">
              <select
                :value="item.defaultModel"
                :disabled="!item.configured || isSavingCapabilityModels"
                @change="void applyCapabilityQuickDefaultModel(item.kind, $event)"
              >
                <option v-if="!item.configured" value="">未配置</option>
                <option v-for="model in item.modelOptions" :key="model.key" :value="model.key">{{ model.label }}</option>
              </select>
              <button type="button" @click="openCapabilityQuickManager(item.kind)">{{ item.configured ? '管理' : '配置' }}</button>
            </div>
          </section>
          <span v-if="isSavingCapabilityModels" class="capability-quick-saving">保存中...</span>
        </template>
        <template v-else-if="isCapabilityPickerOpen">
          <input v-model="capabilitySearch" class="capability-picker-search" type="search" placeholder="搜索 Skill 或能力" />
          <button
            v-for="item in visibleCapabilities"
            :key="item.id"
            class="capability-picker-item"
            :class="{ active: selectedCapabilityIds.has(item.id), disabled: item.availability === 'unavailable' }"
            type="button"
            :disabled="item.availability === 'unavailable'"
            @click="selectCapability(item)"
          >
            <span><strong>{{ item.label }}</strong><em>{{ item.description }}</em></span>
            <small v-if="item.availability === 'plugin-disabled'">插件未启用</small>
            <small v-else-if="item.availability === 'metadata-pending'">发送时加载</small>
            <small v-else-if="item.manualOnly">手动调用</small>
          </button>
          <div v-if="isCapabilitiesLoading" class="composer-menu-empty">加载中...</div>
          <div v-else-if="visibleCapabilities.length === 0" class="composer-menu-empty">没有匹配的能力</div>
        </template>
      </ComposerPopover>
      <Teleport to="body">
        <div v-if="imageViewer" class="image-viewer" :class="{ dark: isDarkMode }" role="dialog" aria-modal="true" aria-label="图片查看器" @click.self="closeImageViewer">
          <header class="image-viewer-toolbar">
            <div class="image-viewer-info">
              <strong :title="imageViewer.name">{{ imageViewer.name }}</strong>
              <span v-if="imageViewerMeta">{{ imageViewerMeta }}</span>
              <span v-if="imageViewer.path" class="image-viewer-path" :title="imageViewer.path">{{ imageViewer.path }}</span>
            </div>
            <div class="image-viewer-actions">
              <button type="button" title="缩小" aria-label="缩小" @click="zoomImageViewer(1 / 1.2)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-4-4M8 11h6"></path></svg>
              </button>
              <output class="image-viewer-zoom">{{ imageViewerZoomLabel }}</output>
              <button type="button" title="放大" aria-label="放大" @click="zoomImageViewer(1.2)">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-4-4M11 8v6M8 11h6"></path></svg>
              </button>
              <button type="button" title="适应窗口" aria-label="适应窗口" @click="fitImageViewer">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5"></path></svg>
              </button>
              <button class="image-viewer-actual" type="button" title="原始大小" aria-label="原始大小" @click="showImageAtActualSize">1:1</button>
              <a :href="imageViewer.downloadUrl" :download="imageViewer.name" title="下载" aria-label="下载">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"></path></svg>
              </a>
              <button type="button" title="关闭" aria-label="关闭" @click="closeImageViewer">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"></path></svg>
              </button>
            </div>
          </header>
          <div ref="imageViewerViewport" class="image-viewer-viewport" tabindex="0" @wheel.prevent="handleImageViewerWheel" @dblclick="fitImageViewer">
            <div class="image-viewer-canvas">
              <img
                :key="imageViewer.src"
                ref="imageViewerImage"
                :src="imageViewer.src"
                :alt="imageViewer.name"
                :style="imageViewerStyle"
                draggable="false"
                @load="handleImageViewerLoad"
              />
            </div>
          </div>
        </div>
      </Teleport>
    </div>
</template>

<script lang="ts">
import App from "./App";

export default App;
</script>

<style src="./styles.css"></style>
