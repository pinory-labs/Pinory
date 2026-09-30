<template>
    <div class="app-shell" :class="{ dark: isDarkMode }" @pointerdown.capture="handlePointerDown">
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
          <strong>PiAgentUI</strong>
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
            <strong>PiAgentUI</strong>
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
      <main v-else class="workspace" :class="{ 'sidebar-hidden': !isSidebarOpen, 'right-panel-hidden': !isRightPanelVisible }" :style="workspaceStyle">
        <button
          v-if="isSidebarBackdropVisible"
          class="sidebar-backdrop"
          type="button"
          aria-label="隐藏侧边栏"
          @click="closeSidebarDrawer"
        ></button>
        <aside v-if="isSidebarOpen" class="sidebar">
          <div class="sidebar-top">
            <button class="brand-button" type="button" @click="openDialog('settings')">
              <span class="brand-mark">π</span>
              <span class="brand-title">PiAgentUI</span>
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

            <ProjectExplorer
              :project-id="activeProjectId"
              :refresh-key="fileTreeRefreshKey"
              :workspace-open="isFileWorkspaceOpen"
              @preview="previewProjectFile"
              @reference="referenceProjectEntry"
              @open-workspace="openFileWorkspace"
              @toggle-workspace="toggleFileWorkspace"
            />
          </section>

          <div class="sidebar-footer">
            <button type="button" @click="openDialog('modelManager')">模型</button>
            <button type="button" @click="openDialog('skillManager')">Skill/插件</button>
            <button type="button" @click="openDialog('settings')">
              <span>任务</span>
              <em v-if="planRunStats.errors" class="sidebar-footer-badge">{{ planRunStats.errors }}</em>
            </button>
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
          v-show="!isFileWorkspaceOpen"
          class="chat-panel"
          :class="{ 'blank-session-start': isBlankSessionStart }"
          :style="{ '--composer-status-clearance': composerStatusClearance }"
        >
          <div class="chat-topbar">
            <button
              class="topbar-icon-button"
              :class="{ active: !isSidebarOpen }"
              type="button"
              :title="isSidebarOpen ? '隐藏侧边栏' : '显示侧边栏'"
              :aria-label="sidebarToggleTitle"
              @click="toggleSidebar"
            >
              <svg v-if="isSidebarOpen" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2"></rect>
                <path d="M9 3v18"></path>
              </svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 6h16"></path>
                <path d="M4 12h16"></path>
                <path d="M4 18h16"></path>
              </svg>
            </button>
            <button
              class="topbar-icon-button"
              :class="{ active: isDarkMode }"
              type="button"
              :title="isDarkMode ? '切换浅色模式' : '切换深色模式'"
              :aria-label="themeToggleTitle"
              :aria-pressed="isDarkMode"
              @click="toggleTheme"
            >
              <svg v-if="isDarkMode" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="4"></circle>
                <path d="M12 2v2"></path>
                <path d="M12 20v2"></path>
                <path d="m4.93 4.93 1.41 1.41"></path>
                <path d="m17.66 17.66 1.41 1.41"></path>
                <path d="M2 12h2"></path>
                <path d="M20 12h2"></path>
                <path d="m6.34 17.66-1.41 1.41"></path>
                <path d="m19.07 4.93-1.41 1.41"></path>
              </svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
              </svg>
            </button>

            <div ref="topPanelTriggerGroup" class="topbar-session-tools">
              <button class="topbar-text-button" type="button" title="导出 HTML" :disabled="isBlankSession" @click="exportHtml">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3v12"></path>
                  <path d="m7 10 5 5 5-5"></path>
                  <path d="M5 21h14"></path>
                </svg>
                <span>导出</span>
              </button>
              <button
                class="topbar-text-button"
                :class="{ active: activeTopPanel === 'branches' }"
                type="button"
                title="分支"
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
                @click="toggleTopPanel('system')"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3 4 7v6c0 4 3.5 6.5 8 8 4.5-1.5 8-4 8-8V7l-8-4Z"></path>
                  <path d="M9 12h6"></path>
                  <path d="M12 9v6"></path>
                </svg>
                <span>提示词</span>
              </button>
            </div>

            <details class="topbar-token-details">
              <summary class="topbar-token-summary" aria-label="会话统计">
                <span v-for="item in topbarStats" :key="item.label">
                  <em>{{ item.label }}</em>
                  <strong>{{ item.value }}</strong>
                </span>
              </summary>
              <div class="topbar-token-breakdown">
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
              class="topbar-icon-button right-panel-toggle"
              :class="{ active: !isRightPanelVisible }"
              type="button"
              :title="isRightPanelVisible ? '隐藏右侧栏' : '显示右侧栏'"
              :aria-label="rightPanelToggleTitle"
              @click="toggleRightPanel"
            >
              <svg v-if="isRightPanelVisible" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2"></rect>
                <path d="M15 3v18"></path>
              </svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 6h16"></path>
                <path d="M4 12h16"></path>
                <path d="M4 18h16"></path>
              </svg>
            </button>
          </div>

          <div v-if="activeTopPanel" ref="topPanelPopover" class="topbar-popover">
            <template v-if="activeTopPanel === 'branches'">
              <div v-if="branchRows.length > 0" class="branch-tree-list">
                <button
                  v-for="row in branchRows"
                  :key="row.id"
                  class="branch-tree-row"
                  :class="{ active: row.isActive, path: row.isOnPath }"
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
                    <p v-if="block.type === 'text'" class="message-text">{{ block.text }}</p>
                    <span v-else-if="block.type === 'image' && messageImageSrc(block, activeProjectId, activeProject.path)" class="message-media">
                      <img class="message-image" :src="messageImageSrc(block, activeProjectId, activeProject.path)" alt="图片附件" />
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
                      <p
                        v-else-if="item.kind === 'block' && item.block.type === 'text'"
                        class="message-text"
                        :class="{ 'assistant-process-commentary': item.block.phase === 'commentary' }"
                      >{{ item.block.text }}</p>
                      <span v-else-if="item.kind === 'block' && item.block.type === 'image' && messageImageSrc(item.block, activeProjectId, activeProject.path)" class="message-media">
                        <img class="message-image" :src="messageImageSrc(item.block, activeProjectId, activeProject.path)" alt="图片附件" />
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
                <strong>PiAgentUI</strong>
                <em>新会话</em>
              </div>
            </div>
            <div
              v-if="turnPlan || isStreaming || activeBackgroundMediaTask"
              ref="composerStatusStack"
              class="composer-status-stack"
              :class="{ muted: showJumpToBottom }"
              aria-live="polite"
            >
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
                  placeholder="输入你的问题或任务..."
                  @compositionend="handleDraftCompositionEnd"
                  @compositionstart="handleDraftCompositionStart"
                  @input="handleDraftInput"
                  @keydown="handleDraftKeydown"
                  @paste="handleAttachmentPaste"
                ></textarea>
              </div>
              <div class="composer-submit-column">
                <div class="composer-submit-row">
                  <button v-if="isStreaming" class="guide-button" type="button" title="引导当前生成" @click="sendSteer">引导</button>
                  <button v-if="isStreaming" class="follow-button" type="button" title="排队到当前生成之后" @click="sendFollowUp">跟进</button>
                  <button v-else class="send-button" type="submit">发送</button>
                </div>
              </div>
            </div>
            <div class="composer-footer">
              <div class="composer-left">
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
                <div class="composer-popover-anchor">
                  <button class="composer-tool-button composer-capability-button" type="button" title="选择 Skill 或能力" @click="toggleCapabilityPicker">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 5h16v14H4z"></path>
                      <path d="M8 9h8M8 13h5"></path>
                    </svg>
                    <span>{{ selectedCapabilityButtonLabel }}</span>
                  </button>
                  <div v-if="isCapabilityPickerOpen && !isMobileLayout" class="composer-popover capability-picker-popover">
                    <input v-model="capabilitySearch" class="capability-picker-search" type="search" placeholder="搜索 Skill 或能力" />
                    <div class="capability-picker-list">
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
                    </div>
                  </div>
                </div>
                <div class="composer-popover-anchor">
                  <button class="composer-model-chip" type="button" title="切换模型" @click="toggleModelDropdown">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="4" y="4" width="16" height="16" rx="2"></rect>
                      <rect x="9" y="9" width="6" height="6"></rect>
                      <path d="M9 1v3"></path>
                      <path d="M15 1v3"></path>
                      <path d="M9 20v3"></path>
                      <path d="M15 20v3"></path>
                    </svg>
                    <span>{{ sendModel.label || '未配置模型' }}</span>
                  </button>
                  <div v-if="isModelDropdownOpen && !isMobileLayout" class="composer-popover menu-wide">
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
                  </div>
                </div>
                <div class="composer-popover-anchor">
                  <button class="composer-tool-button" type="button" title="切换思考等级" @click="toggleThinkingDropdown">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M9.5 2A5.5 5.5 0 0 0 4 7.5c0 1.7.78 3.21 2 4.21V14a1 1 0 0 0 1 1h5a1 1 0 0 0 1-1v-2.29c1.22-1 2-2.51 2-4.21A5.5 5.5 0 0 0 9.5 2z"></path>
                      <path d="M7 18h5"></path>
                      <path d="M8 21h3"></path>
                    </svg>
                    <span>{{ thinkingLabel }}</span>
                  </button>
                  <div v-if="isThinkingDropdownOpen && !isMobileLayout" class="composer-popover thinking-popover">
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
                  </div>
                </div>
                <div class="composer-popover-anchor" @focusout="handleCapabilityQuickFocusOut">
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
                  <div v-if="isCapabilityQuickOpen && !isMobileLayout" class="composer-popover capability-quick-popover">
                    <div class="capability-quick-head">
                      <strong>功能模型</strong>
                      <button type="button" @click="openCapabilityQuickSettings">完整设置</button>
                    </div>
                    <div class="capability-quick-list">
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
                    </div>
                    <span v-if="isSavingCapabilityModels" class="capability-quick-saving">保存中...</span>
                  </div>
                </div>
              </div>
              <div class="composer-right">
                <div class="composer-popover-anchor">
                  <button
                    class="composer-tool-button"
                    type="button"
                    title="目录限制"
                    :disabled="isSavingDirectoryRestriction || isStreaming"
                    @click="toggleDirectoryRestrictionDropdown"
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M3 6h5l2 2h11v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>
                      <path d="M3 6v12"></path>
                    </svg>
                    <span>{{ directoryRestrictionLabel }}</span>
                  </button>
                  <div v-if="isDirectoryRestrictionOpen && !isMobileLayout" class="composer-popover tool-preset-popover">
                    <button
                      v-for="option in directoryRestrictionOptions"
                      :key="option.id"
                      class="tool-preset-option"
                      :class="{ active: directoryRestriction === option.id }"
                      type="button"
                      @click="void applyDirectoryRestriction(option.id)"
                    >
                      <span>{{ option.label }}</span>
                      <em>{{ option.description }}</em>
                    </button>
                  </div>
                </div>
                <div class="composer-popover-anchor">
                  <button class="composer-tool-button" type="button" title="工具预设" @click="toggleToolPresetDropdown">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"></path>
                    </svg>
                    <span>{{ currentToolPresetLabel }}</span>
                  </button>
                  <div v-if="isToolPresetOpen && !isMobileLayout" class="composer-popover tool-preset-popover">
                    <button
                      v-for="preset in toolPresetOptions"
                      :key="preset.id"
                      class="tool-preset-option"
                      :class="{ active: currentToolPreset === preset.id }"
                      type="button"
                      @click="void applyToolPreset(preset.id)"
                    >
                      <span>{{ preset.label }}</span>
                      <em>{{ preset.description }}</em>
                    </button>
                    <span class="tool-preset-desc">{{ activeToolSummary }}</span>
                  </div>
                </div>
                <div class="composer-popover-anchor">
                  <div v-if="compactError" class="compact-error-popover">{{ compactError }}</div>
                  <div
                    v-else-if="compactStatus"
                    class="compact-status-popover"
                    :class="`compact-status-${compactStatusKind}`"
                  >
                    {{ compactStatus }}
                  </div>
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
                </div>
                <button v-if="isStreaming" class="composer-tool-button stop-inline-button" type="button" title="停止生成" :disabled="isStoppingGeneration" @click="stopGeneration">
                  <svg viewBox="0 0 10 10" aria-hidden="true">
                    <rect x="1.5" y="1.5" width="7" height="7" rx="1.5"></rect>
                  </svg>
                  <span>{{ isStoppingGeneration ? '停止中' : '停止' }}</span>
                </button>
              </div>
            </div>
            </form>
          </div>
        </section>

        <FileWorkspace
          v-if="isFileWorkspaceOpen"
          :project-id="activeProjectId"
          :project-path="activeProject.path"
          :refresh-key="fileTreeRefreshKey"
          :initial-path="fileWorkspaceInitialPath"
          :initial-type="fileWorkspaceInitialType"
          :navigation-key="fileWorkspaceNavigationKey"
          @close="closeFileWorkspace"
          @preview="previewProjectFile"
          @reference="referenceProjectEntry"
          @changed="handleFileWorkspaceChanged"
        />

        <div
          v-if="isRightPanelVisible && !isMobileLayout"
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

        <aside v-if="isRightPanelVisible" class="right-panel with-tabs" aria-label="右侧面板">
          <nav class="right-panel-tabs" aria-label="右侧面板视图">
            <button
              type="button"
              :class="{ active: rightPanelTab === 'resources' }"
              title="资源预览"
              @click="selectRightPanelTab('resources')"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 5h7l2 2h9v12H3Z"></path>
              </svg>
              <span>资源</span>
            </button>
            <button
              type="button"
              :class="{ active: rightPanelTab === 'review' }"
              title="审核文件改动"
              @click="selectRightPanelTab('review')"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="6" cy="5" r="2"></circle>
                <circle cx="6" cy="19" r="2"></circle>
                <circle cx="18" cy="12" r="2"></circle>
                <path d="M6 7v10M8 5h3a7 7 0 0 1 7 7"></path>
              </svg>
              <span>审核</span>
            </button>
            <button
              v-for="panel in rightPluginPanels"
              :key="panel.key"
              type="button"
              :class="{ active: activeRightPluginPanel?.key === panel.key }"
              :title="`${panel.pluginName} · ${panel.label}`"
              @click="selectRightPanelTab(panel.key)"
            >
              <svg v-if="panel.icon === 'browser'" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2"></rect>
                <path d="M3 9h18"></path>
                <path d="M7 6.5h.01M10 6.5h.01"></path>
              </svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2"></rect>
                <path d="M9 3v18"></path>
              </svg>
              <span>{{ panel.label }}</span>
            </button>
            <button class="right-panel-tabs-close" type="button" title="关闭右侧栏" @click="closeRightPanel">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M18 6 6 18"></path>
                <path d="m6 6 12 12"></path>
              </svg>
            </button>
          </nav>
          <div class="right-panel-body" :class="{ 'plugin-active': activeRightPluginPanel }">
            <ReviewPanel
              v-if="rightPanelTab === 'review'"
              :project-id="activeProjectId"
              :summary="gitReviewSummary"
              :loading="isGitReviewLoading"
              :error="gitReviewError"
              @refresh="void refreshGitReview()"
              @updated="updateGitReviewSummary"
            />
            <div v-else-if="activeRightPluginPanel" class="plugin-panel-host">
              <iframe
                v-if="pluginPanelSourceUrl"
                :key="pluginPanelSourceUrl"
                :src="pluginPanelSourceUrl"
                :title="activeRightPluginPanel.label"
                sandbox="allow-scripts allow-forms allow-same-origin allow-downloads"
                referrerpolicy="no-referrer"
              ></iframe>
              <div v-else class="right-panel-empty">
                <strong>{{ activeRightPluginPanel.label }}</strong>
                <span>当前没有可加载的持久会话。</span>
              </div>
            </div>
            <div v-else-if="previewResource" class="right-panel-preview">
              <div class="right-panel-preview-head">
                <span class="preview-title">
                  <strong>{{ previewResource.name }}</strong>
                  <em>{{ shortPath(previewResource.path) }}</em>
                </span>
                <span class="preview-meta">{{ previewResourceMeta(previewResource) }}</span>
                <a class="preview-action" :href="previewDownloadUrl" :download="previewResource.name" title="下载文件">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                    <path d="M7 10l5 5 5-5"></path>
                    <path d="M12 15V3"></path>
                  </svg>
                </a>
                <template v-if="canEditPreviewText">
                  <button v-if="!isPreviewEditing" type="button" title="编辑文本" @click="startPreviewEdit">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 20h9"></path>
                      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
                    </svg>
                  </button>
                  <button v-else type="button" title="保存" :disabled="isSavingPreview" @click="void savePreviewEdit()">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5"></path>
                    </svg>
                  </button>
                  <button v-if="isPreviewEditing" type="button" title="取消编辑" :disabled="isSavingPreview" @click="cancelPreviewEdit">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M18 6 6 18"></path>
                      <path d="m6 6 12 12"></path>
                    </svg>
                  </button>
                </template>
                <button v-if="previewResource.kind === 'text' && !isPreviewMarkdown && !isPreviewHtml" type="button" :title="previewWrapLines ? '关闭自动换行' : '开启自动换行'" @click="togglePreviewWrapLines">
                  <span>{{ previewWrapLines ? '换行' : '不换行' }}</span>
                </button>
                <button
                  v-if="isPreviewMarkdown || isPreviewHtml || previewResource.kind === 'docx'"
                  class="preview-mode-toggle"
                  type="button"
                  :title="previewMode === 'preview' ? '查看源码' : '查看预览'"
                  :aria-label="previewMode === 'preview' ? '查看源码' : '查看预览'"
                  @click="previewMode = previewMode === 'preview' ? 'source' : 'preview'"
                >
                  <svg v-if="previewMode === 'preview'" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m16 18 6-6-6-6"></path>
                    <path d="m8 6-6 6 6 6"></path>
                  </svg>
                  <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"></path>
                    <circle cx="12" cy="12" r="3"></circle>
                  </svg>
                  <span>{{ previewMode === 'preview' ? '源码' : '预览' }}</span>
                </button>
                <button type="button" title="关闭预览" @click="closePreviewResource">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M18 6 6 18"></path>
                    <path d="m6 6 12 12"></path>
                  </svg>
                </button>
              </div>
              <div class="right-panel-preview-content">
                <textarea
                  v-if="isPreviewEditing"
                  v-model="previewEditContent"
                  class="preview-editor"
                  :class="{ nowrap: !previewWrapLines }"
                  spellcheck="false"
                ></textarea>
                <div v-else-if="isPreviewMarkdown && previewMode === 'preview'" class="markdown-preview" v-html="renderMarkdownPreview(previewResource.content)"></div>
                <iframe v-else-if="isPreviewHtml && previewMode === 'preview'" :srcdoc="previewResource.content" sandbox="allow-scripts" :title="previewResource.name"></iframe>
                <div v-else-if="previewResource.kind === 'docx' && previewMode === 'preview'" class="docx-preview" v-html="previewResource.content || previewResource.message"></div>
                <pre v-else-if="previewResource.kind === 'text'" :class="{ nowrap: !previewWrapLines }">{{ previewResource.content }}</pre>
                <pre v-else-if="previewResource.kind === 'docx'">{{ previewResource.content || previewResource.message }}</pre>
                <button v-else-if="previewResource.kind === 'image'" class="preview-image-button" type="button" title="查看大图" @click="openPreviewImage">
                  <img :src="previewSourceUrl" :alt="previewResource.name" />
                </button>
                <video v-else-if="previewResource.kind === 'video'" controls :src="previewSourceUrl" preload="metadata"></video>
                <audio v-else-if="previewResource.kind === 'audio'" controls :src="previewSourceUrl" preload="metadata"></audio>
                <iframe v-else-if="previewResource.kind === 'pdf'" :src="previewSourceUrl" :title="previewResource.name"></iframe>
                <div v-else class="right-panel-empty inline">
                  <strong>{{ previewResource.name }}</strong>
                  <span>{{ previewResource.message || '暂不支持预览这个文件类型。' }}</span>
                </div>
              </div>
            </div>
            <div v-else class="right-panel-empty">
              <strong>未打开文件</strong>
              <span>从左侧工作目录点击文件后会在这里预览。</span>
            </div>
          </div>
        </aside>
      </main>

      <div v-if="activeDialog" class="dialog-backdrop" @click.self="closeDialog">
        <section class="dialog" :class="{ 'model-settings-dialog': activeDialog === 'modelManager' }">
          <header>
            <span class="dialog-title-block">
              <strong v-if="activeDialog === 'newSession'">新建空白会话</strong>
              <strong v-else-if="activeDialog === 'modelManager'">模型</strong>
              <strong v-else-if="activeDialog === 'skillManager'">Skill/插件</strong>
              <strong v-else-if="activeDialog === 'settings'">任务</strong>
              <strong v-else-if="activeDialog === 'fork'">从当前消息分叉</strong>
              <strong v-else>总结会话</strong>
              <code v-if="activeDialog === 'modelManager'">~/.pi/models.json</code>
              <code v-else-if="activeDialog === 'skillManager'">{{ activeProject.path }}</code>
            </span>
            <span class="dialog-header-actions">
              <span v-if="activeDialog === 'settings' && planSaveStatus" class="dialog-status" :class="{ error: planSaveStatus.includes('失败') }">{{ planSaveStatus }}</span>
              <button
                v-if="activeDialog === 'settings' && !isUserTaskPanel"
                class="primary dialog-save-button"
                type="button"
                :disabled="isSavingPlan || !isTasksPluginEnabled"
                @click="void saveTasksConfig()"
              >
                {{ isSavingPlan ? '保存中' : '保存并重载' }}
              </button>
              <button type="button" @click="closeDialog">关闭</button>
            </span>
          </header>

          <div class="dialog-body">
            <template v-if="activeDialog === 'modelManager'">
              <div class="manager-layout model-manager" :inert="isDeletingModelProvider">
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
                            type="button" @click="selectProviderCapability(providerItem, node.kind, node.index)">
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
                          <label class="field-line">上下文窗口
                            <input v-model.number="selectedModelDraft.contextWindow" type="number" min="1" step="1" :placeholder="selectedModelDraft.catalog?.contextWindow ? '自动 · ' + selectedModelDraft.catalog.contextWindow : '自动 · 资料未知'" />
                          </label>
                          <label class="field-line">最大输出 tokens
                            <input v-model.number="selectedModelDraft.maxTokens" type="number" min="1" step="1" :placeholder="selectedModelDraft.catalog?.maxTokens ? '自动 · ' + selectedModelDraft.catalog.maxTokens : '自动 · 资料未知'" />
                          </label>
                        </div>
                        <p v-if="selectedModelCapabilityState.reasoning === null || selectedModelCapabilityState.vision === null" class="settings-note">缺少能力资料时使用保守默认；可获取模型目录或手动指定。</p>
                        <p v-if="selectedModelDraft.reasoning" class="settings-note">思考等级：{{ selectedModelThinkingSummary }}。在聊天输入框中选择；请求参数自动适配接口。</p>
                        <details class="capability-advanced-panel">
                          <summary>手动兼容覆盖</summary>
                          <p class="settings-note">通常使用自动设置。特殊代理需要时可覆盖；已有手动配置会继续保留。</p>
                          <div class="model-card-options model-compat-grid">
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
                          <div v-if="selectedModelDraft.reasoning" class="thinking-map-panel">
                            <p class="settings-note">思考等级映射（可选）：默认由适配器匹配，只有特殊接口需要填写。</p>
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
                          </div>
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
                              <option v-for="provider in capabilitySelectableProviders(activeCapabilityKind, selectedCapabilityModel)" :key="provider.name" :value="provider.name">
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
              <div class="manager-layout skill-manager">
                <aside class="manager-list">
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
                  <button
                    class="manager-list-item skill-add-item"
                    :class="{ active: skillAddMode }"
                    type="button"
                    @click="skillAddMode = true; skillPluginMode = false; selectedSkillPath = ''"
                  >
                    <strong>添加 Skill</strong>
                  </button>
                </aside>
                <section class="manager-detail">
                  <template v-if="skillPluginMode">
                    <div v-if="extensionError" class="manager-empty error">{{ extensionError }}</div>
                    <div v-if="selectedExtension" class="extension-detail">
                      <div class="manager-title skill-detail-title">
                        <span>
                          <strong>{{ selectedExtension.name }}</strong>
                          <em>{{ extensionLevelLabel(selectedExtension) }} · {{ selectedExtension.manifest?.format === 'openclaw' ? 'OpenClaw manifest' : selectedExtension.manifest?.format === 'plugin' ? 'plugin.json' : '无 manifest' }} · {{ shortPath(selectedExtension.path) }}</em>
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
                            v-if="extensionCanUseGlobalScope(selectedExtension)"
                            class="skill-toggle labeled"
                            :class="{ active: extensionGlobalEnabled(selectedExtension) }"
                            type="button"
                            :disabled="isSavingExtensions"
                            :title="extensionGlobalEnabled(selectedExtension) ? '关闭全局启用' : '打开全局启用'"
                            @click="void toggleExtensionResource(selectedExtension, 'global')"
                          >
                            <em>全局</em>
                            <span></span>
                          </button>
                          <button
                            class="skill-toggle labeled"
                            :class="{ active: extensionProjectEnabled(selectedExtension) }"
                            type="button"
                            :disabled="isSavingExtensions"
                            :title="extensionProjectEnabled(selectedExtension) ? '关闭当前项目启用' : '打开当前项目启用'"
                            @click="void toggleExtensionResource(selectedExtension, 'project')"
                          >
                            <em>项目</em>
                            <span></span>
                          </button>
                        </span>
                      </div>
                      <div class="extension-summary">
                        <p v-if="selectedExtension.description">{{ selectedExtension.description }}</p>
                        <div class="list-row"><strong>配置位置</strong><span>{{ extensionConfigScopeFor(selectedExtension) === 'project' ? '.pi/settings.json' : '~/.pi/settings.json' }} · plugins.entries.{{ selectedExtension.pluginId || selectedExtension.manifest?.id }}.config</span></div>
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
                          <em>{{ extensionConfigScopeFor(selectedExtension) === 'project' ? '当前项目生效值，保存时只写项目差异' : '全局生效值，保存时只写全局差异' }}</em>
                        </span>
                        <span v-if="extensionCanUseGlobalScope(selectedExtension)" class="skill-scope-tabs">
                          <button type="button" :class="{ active: extensionConfigScope === 'project' }" @click="extensionConfigScope = 'project'">项目</button>
                          <button type="button" :class="{ active: extensionConfigScope === 'global' }" @click="extensionConfigScope = 'global'">全局</button>
                        </span>
                        <button v-if="hiddenExtensionFieldCount > 0" class="manager-add compact-add extension-advanced-toggle" type="button" @click="extensionAdvancedOpen = !extensionAdvancedOpen">
                          {{ extensionAdvancedOpen ? '收起高级配置' : '显示高级配置' }}
                        </button>
                      </div>
                      <div v-if="selectedExtension.manifest?.configPanel" class="extension-panel-host">
                        <iframe
                          class="extension-config-panel-frame"
                          :src="extensionConfigPanelUrl(selectedExtension)"
                          :style="{ height: extensionConfigPanelHeight(selectedExtension) }"
                          title="插件配置面板"
                          sandbox="allow-scripts allow-forms allow-same-origin allow-modals"
                          allow="clipboard-write"
                        ></iframe>
                      </div>
                      <div v-if="selectedExtensionHasConfig" class="plugin-config-form">
                        <div v-for="field in visibleExtensionFields" :key="field.path" class="plugin-config-field" :class="{ boolean: field.type === 'boolean', wide: field.type === 'object' || field.type === 'array' || field.type === 'json' || field.help.length > 16 || field.path === 'sourceDir' || field.path.endsWith('.sourceDir') }">
                          <span>
                            <strong>{{ field.label }}</strong>
                            <em v-if="field.help">{{ field.help }}</em>
                          </span>
                          <input
                            v-if="field.type === 'boolean'"
                            type="checkbox"
                            :checked="Boolean(field.value)"
                            @change="updateExtensionConfigField(field, $event)"
                          />
                          <select
                            v-else-if="field.type === 'enum'"
                            :value="pluginConfigFieldTextValue(field)"
                            @change="updateExtensionConfigField(field, $event)"
                          >
                            <option v-if="!field.enumValues.includes('')" value="">默认</option>
                            <option v-for="item in field.enumValues" :key="item" :value="item">{{ pluginEnumLabel(field, item) }}</option>
                          </select>
                          <div v-else-if="field.type === 'array' && field.itemEnumValues.length > 0" class="plugin-model-checklist plugin-array-checklist">
                            <label v-for="item in field.itemEnumValues" :key="item">
                              <input
                                type="checkbox"
                                :checked="pluginArrayEnumSelected(field, item)"
                                @change="updatePluginArrayEnumField(field, item, $event)"
                              />
                              <span>{{ pluginItemEnumLabel(field, item) }}</span>
                              <em>{{ item }}</em>
                            </label>
                          </div>
                          <input
                            v-else-if="field.type === 'number' || field.type === 'integer'"
                            type="number"
                            :value="pluginConfigFieldTextValue(field)"
                            @input="updateExtensionConfigField(field, $event)"
                          />
                          <select
                            v-else-if="isModelPrimaryPluginField(field)"
                            :value="pluginConfigFieldTextValue(field)"
                            @change="updatePluginPrimaryModelField(field, $event)"
                          >
                            <option value="">默认模型</option>
                            <option v-for="option in pluginModelOptionsForField(field)" :key="option.value" :value="option.value">
                              {{ pluginModelOptionLabel(option) }}
                            </option>
                          </select>
                          <details v-else-if="isModelFallbackPluginField(field)" class="plugin-model-multiselect">
                            <summary>{{ pluginFallbackModelSummary(field) }}</summary>
                            <div class="plugin-model-checklist">
                              <label v-for="option in pluginModelOptionsForField(field)" :key="option.value">
                                <input
                                  type="checkbox"
                                  :checked="pluginFallbackModelSelected(field, option.value)"
                                  @change="updatePluginFallbackModelField(field, option.value, $event)"
                                />
                                <span>{{ option.label }}</span>
                                <em>{{ option.value }}</em>
                              </label>
                              <small v-if="pluginModelOptionsForField(field).length === 0">还没有可选模型。</small>
                            </div>
                          </details>
                          <textarea
                            v-else-if="field.multiline"
                            rows="4"
                            :value="pluginConfigFieldTextValue(field)"
                            :placeholder="field.placeholder"
                            @input="updateExtensionConfigField(field, $event)"
                          ></textarea>
                          <span v-else-if="field.sensitive" class="secret-input">
                            <input
                              :type="visibleSecretFields[field.path] ? 'text' : 'password'"
                              :value="pluginConfigFieldTextValue(field)"
                              :placeholder="field.placeholder"
                              @input="updateExtensionConfigField(field, $event)"
                            />
                            <button type="button" :title="visibleSecretFields[field.path] ? '隐藏' : '显示'" @click="toggleSecretField(field.path)">
                              <svg viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"></path>
                                <circle cx="12" cy="12" r="3"></circle>
                              </svg>
                            </button>
                          </span>
                          <textarea
                            v-else-if="field.type === 'object' || field.type === 'array' || field.type === 'json'"
                            rows="5"
                            :value="pluginConfigFieldTextValue(field)"
                            @input="updateExtensionConfigField(field, $event)"
                          ></textarea>
                          <input
                            v-else
                            type="text"
                            :value="pluginConfigFieldTextValue(field)"
                            :placeholder="field.placeholder"
                            @input="updateExtensionConfigField(field, $event)"
                          />
                        </div>
                      </div>
                      <div v-else class="manager-empty detail">这个插件没有声明可配置项。</div>
                    </div>
                    <div v-else class="manager-empty detail">没有扫描到插件。</div>
                  </template>
                  <template v-else-if="skillAddMode">
                    <div class="manager-title skill-detail-title">
                      <span>
                        <strong>添加 Skill</strong>
                        <em>{{ skillInstallScope === 'project' ? activeProject.path + '\\.pi\\skills' : (configSummary?.agentDir ?? '~/.pi') + '\\skills' }}</em>
                      </span>
                    </div>
                    <div class="skill-search-row">
                      <input
                        v-model="skillSearchQuery"
                        type="text"
                        placeholder="搜索 skills.sh，例如 react / test / deploy"
                        @keydown.enter="searchSkills"
                      />
                      <button type="button" :disabled="isSearchingSkills || !skillSearchQuery.trim()" @click="void searchSkills()">
                        {{ isSearchingSkills ? '搜索中' : '搜索' }}
                      </button>
                    </div>
                    <div class="skill-scope-tabs">
                      <button type="button" :class="{ active: skillInstallScope === 'global' }" @click="skillInstallScope = 'global'">全局</button>
                      <button type="button" :class="{ active: skillInstallScope === 'project' }" @click="skillInstallScope = 'project'">项目</button>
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
                    <div v-else-if="!skillSearchError" class="manager-empty detail">搜索并安装 Skill。安装动作会调用 skills 工具，不会写进 PiAgentUI 自己的依赖。</div>
                    <div class="resource-import-panel">
                      <div class="extension-config-head">
                        <span>
                          <strong>本地导入</strong>
                          <em>OpenClaw 来源会迁移到 PiAgentUI 目录规则，不会运行时扫描原路径。</em>
                        </span>
                      </div>
                      <div class="resource-import-controls">
                        <span class="skill-scope-tabs">
                          <button type="button" :class="{ active: resourceImportKind === 'skill' }" @click="setResourceImportKind('skill')">Skill</button>
                          <button type="button" :class="{ active: resourceImportKind === 'plugin' }" @click="setResourceImportKind('plugin')">插件</button>
                        </span>
                        <span class="skill-scope-tabs">
                          <button type="button" :class="{ active: resourceImportScope === 'project' }" @click="setResourceImportScope('project')">项目</button>
                          <button type="button" :class="{ active: resourceImportScope === 'global' }" @click="setResourceImportScope('global')">全局</button>
                        </span>
                      </div>
                      <div class="skill-search-row resource-import-row">
                        <input
                          v-model="resourceImportPath"
                          type="text"
                          :placeholder="resourceImportKind === 'plugin' ? '插件目录、plugin.json 所在目录，或单个 .ts/.js 文件' : 'SKILL.md 文件或包含 SKILL.md 的目录'"
                          @input="resourceImportPreview = null; resourceImportError = ''"
                          @keydown.enter="previewResourceImport"
                        />
                        <button type="button" :disabled="isPreviewingResourceImport || !resourceImportPath.trim()" @click="void previewResourceImport()">
                          {{ isPreviewingResourceImport ? '预检中' : '预检' }}
                        </button>
                      </div>
                      <div v-if="resourceImportError" class="manager-empty error">{{ resourceImportError }}</div>
                      <div v-if="resourceImportPreview" class="resource-import-preview">
                        <div class="list-row"><strong>名称</strong><span>{{ resourceImportPreview.name }}</span></div>
                        <div class="list-row"><strong>来源</strong><span>{{ resourceImportPreview.manifestFormat === 'openclaw' ? 'OpenClaw manifest' : resourceImportPreview.kind === 'plugin' ? 'plugin.json' : 'SKILL.md' }}</span></div>
                        <div class="list-row"><strong>目标</strong><span>{{ resourceImportPreview.targetLabel }}</span></div>
                        <div v-if="resourceImportPreview.skills.length" class="list-row"><strong>附带 Skill</strong><span>{{ resourceImportPreview.skills.join('、') }}</span></div>
                        <div class="resource-import-actions">
                          <span>
                            <small v-for="action in resourceImportPreview.actions" :key="action">{{ action }}</small>
                          </span>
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
                    </div>
                  </template>
                  <template v-else-if="selectedSkill">
                    <div class="manager-title skill-detail-title">
                      <span>
                        <strong>{{ selectedSkill.name }}</strong>
                        <em>{{ skillSourceLabel(selectedSkill) }}</em>
                      </span>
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
              <div class="manager-layout settings-manager plan-manager">
                <aside class="manager-list task-manager-list">
                  <div class="task-nav-main">
                    <button class="manager-list-item" :class="{ active: selectedPlanTaskId === 'custom' }" type="button" @click="selectedPlanTaskId = 'custom'">
                      <strong>待办事项</strong>
                      <span>{{ openUserTasks.length }} 条</span>
                    </button>
                    <button class="manager-list-item task-filter-item" :class="{ active: selectedPlanTaskId === 'open' }" type="button" @click="selectedPlanTaskId = 'open'">
                      <strong>未完成任务</strong>
                      <span>{{ openTaskItems.length }} 条</span>
                    </button>
                    <button class="manager-list-item task-filter-item" :class="{ active: selectedPlanTaskId === 'recurring' }" type="button" @click="selectedPlanTaskId = 'recurring'">
                      <strong>周期任务</strong>
                      <span>{{ recurringUserTasks.length }} 条</span>
                    </button>
                    <button class="manager-list-item" :class="{ active: selectedPlanTaskId === 'completed' }" type="button" @click="selectedPlanTaskId = 'completed'">
                      <strong>已完成事项</strong>
                      <span>{{ completedUserTasks.length }} 条</span>
                    </button>
                  </div>
                  <div class="task-nav-system">
                    <span class="manager-group-label">系统任务</span>
                    <button class="manager-list-item" :class="{ active: selectedPlanTaskId === 'heartbeat' }" type="button" @click="selectedPlanTaskId = 'heartbeat'">
                      <strong>心跳</strong>
                      <span>{{ taskStatusLabel(heartbeatTask) }}</span>
                    </button>
                    <button class="manager-list-item" :class="{ active: selectedPlanTaskId === 'dream' }" type="button" @click="selectedPlanTaskId = 'dream'">
                      <strong>梦境</strong>
                      <span>{{ taskStatusLabel(dreamTask) }}</span>
                    </button>
                  </div>
                </aside>
                <section class="manager-detail settings-detail">
                  <div v-if="isLoadingPlan" class="manager-empty detail">正在加载任务...</div>
                  <div v-else-if="!isTasksPluginEnabled" class="manager-empty detail">{{ tasksDisabledMessage }}</div>
                  <div v-else-if="planError" class="manager-empty error">{{ planError }}</div>
                  <template v-else>
                    <template v-if="selectedPlanTaskId === 'heartbeat'">
                      <div class="settings-section">
                        <div class="settings-section-head">
                          <strong>心跳</strong>
                          <span>{{ taskScheduleLabel(heartbeatTask) }}</span>
                        </div>
                        <label class="check-line compact-check">
                          <input v-model="planForm.heartbeat.enabled" type="checkbox" />
                          <span>启用心跳巡检</span>
                        </label>
                        <div class="settings-grid">
                          <div class="list-row"><strong>状态</strong><span>{{ taskStatusLabel(heartbeatTask) }}</span></div>
                          <div class="list-row"><strong>上次运行</strong><span>{{ heartbeatTask?.lastRunAt ? heartbeatTask.lastRunAt : '暂无' }}</span></div>
                          <div class="list-row"><strong>下次运行</strong><span>{{ heartbeatTask?.nextRunAt ? heartbeatTask.nextRunAt : '暂无' }}</span></div>
                          <div class="list-row"><strong>失败次数</strong><span>{{ heartbeatTask?.failureCount ?? 0 }}</span></div>
                        </div>
                        <div class="settings-grid compact-fields">
                          <label class="field-line">
                            周期（分钟）
                            <input :value="planMinutes('heartbeat', 'intervalMs')" type="number" min="1" step="1" @input="setPlanMinutes('heartbeat', 'intervalMs', $event)" />
                          </label>
                          <label class="field-line">
                            首次延迟（分钟）
                            <input :value="planMinutes('heartbeat', 'firstDelayMs')" type="number" min="0" step="1" @input="setPlanMinutes('heartbeat', 'firstDelayMs', $event)" />
                          </label>
                          <label class="field-line">
                            失败提醒阈值
                            <input v-model.number="planForm.heartbeat.maxFailures" type="number" min="0" max="100" step="1" />
                          </label>
                        </div>
                        <label class="field-line wide-field">
                          心跳巡检说明
                          <textarea v-model="planForm.heartbeat.prompt" class="plan-prompt-textarea" rows="8"></textarea>
                        </label>
                        <p class="settings-note">心跳只做轻量巡检和提醒；提示词覆盖保存到 .pi/data/pi-tasks/prompts-override.json。</p>
                        <div v-if="planRunsForTask('heartbeat').length > 0" class="plan-run-list compact-list">
                          <div v-for="run in planRunsForTask('heartbeat').slice(0, 5)" :key="run.runId" class="plan-run-row compact" :class="runStatusClass(run)">
                            <span class="plan-run-status" :class="runStatusClass(run)">{{ runStatusLabel(run) }}</span>
                            <strong>{{ runTimeLabel(run) }}</strong>
                            <em>{{ runTriggerLabel(run) }} · {{ runDeliveryLabel(run) }} · {{ runDurationLabel(run) }}</em>
                            <p>{{ runMessagePreview(run) || '无输出' }}</p>
                          </div>
                        </div>
                        <p v-if="heartbeatTask?.lastError" class="settings-note error">{{ heartbeatTask.lastError }}</p>
                      </div>
                    </template>

                    <template v-else-if="selectedPlanTaskId === 'dream'">
                      <div class="settings-section">
                        <div class="settings-section-head">
                          <strong>梦境</strong>
                          <span>{{ taskScheduleLabel(dreamTask) }}</span>
                        </div>
                        <label class="check-line compact-check">
                          <input v-model="planForm.dream.enabled" type="checkbox" />
                          <span>启用梦境任务</span>
                        </label>
                        <div class="settings-grid">
                          <div class="list-row"><strong>状态</strong><span>{{ taskStatusLabel(dreamTask) }}</span></div>
                          <div class="list-row"><strong>上次运行</strong><span>{{ dreamTask?.lastRunAt ? dreamTask.lastRunAt : '暂无' }}</span></div>
                          <div class="list-row"><strong>下次运行</strong><span>{{ dreamTask?.nextRunAt ? dreamTask.nextRunAt : '暂无' }}</span></div>
                          <div class="list-row"><strong>失败次数</strong><span>{{ dreamTask?.failureCount ?? 0 }}</span></div>
                        </div>
                        <div class="settings-grid compact-fields">
                          <label class="field-line">
                            周期（分钟）
                            <input :value="planMinutes('dream', 'intervalMs')" type="number" min="1" step="1" @input="setPlanMinutes('dream', 'intervalMs', $event)" />
                          </label>
                          <label class="field-line">
                            首次延迟（分钟）
                            <input :value="planMinutes('dream', 'firstDelayMs')" type="number" min="0" step="1" @input="setPlanMinutes('dream', 'firstDelayMs', $event)" />
                          </label>
                          <label class="field-line">
                            失败提醒阈值
                            <input v-model.number="planForm.dream.maxFailures" type="number" min="0" max="100" step="1" />
                          </label>
                        </div>
                        <div class="plan-mode-row">
                          <label class="check-line compact-check">
                            <input v-model="planForm.dream.govern" type="checkbox" />
                            <span>整理记忆</span>
                          </label>
                          <label class="check-line compact-check">
                            <input v-model="planForm.dream.discover" type="checkbox" />
                            <span>挖掘信息</span>
                          </label>
                        </div>
                        <div class="plan-advanced-prompt">
                          <div class="plan-advanced-prompt-head">
                            <span>
                              <strong>梦境提示词</strong>
                              <em>影响长期记忆写入、合并和删除，默认使用内置稳定提示词。</em>
                            </span>
                            <span class="plan-advanced-prompt-actions">
                              <button type="button" @click="isDreamPromptEditorOpen = !isDreamPromptEditorOpen">
                                {{ isDreamPromptEditorOpen ? '收起' : '高级编辑' }}
                              </button>
                              <button type="button" :disabled="isSavingPlan" @click="void resetDreamPrompt()">恢复默认</button>
                            </span>
                          </div>
                          <label v-if="isDreamPromptEditorOpen" class="field-line wide-field">
                            <textarea v-model="planForm.dream.prompt" class="plan-prompt-textarea" rows="10"></textarea>
                          </label>
                        </div>
                        <p class="settings-note">提示词覆盖保存到 .pi/data/pi-tasks/prompts-override.json；不编辑则使用内置默认。</p>
                        <div v-if="planRunsForTask('dream').length > 0" class="plan-run-list compact-list">
                          <div v-for="run in planRunsForTask('dream').slice(0, 5)" :key="run.runId" class="plan-run-row compact" :class="runStatusClass(run)">
                            <span class="plan-run-status" :class="runStatusClass(run)">{{ runStatusLabel(run) }}</span>
                            <strong>{{ runTimeLabel(run) }}</strong>
                            <em>{{ runTriggerLabel(run) }} · {{ runDeliveryLabel(run) }} · {{ runDurationLabel(run) }}</em>
                            <p>{{ runMessagePreview(run) || '无输出' }}</p>
                          </div>
                        </div>
                        <p v-if="dreamTask?.lastError" class="settings-note error">{{ dreamTask.lastError }}</p>
                      </div>
                    </template>

                    <template v-else>
                      <div class="settings-section task-board-section" :class="{ 'with-entry': selectedPlanTaskId === 'custom' || isTaskDraftVisible }">
                        <div class="settings-section-head">
                          <strong>{{ selectedUserTaskPanelTitle }}</strong>
                          <span>{{ selectedUserTaskPanelCount }} 条</span>
                        </div>
                        <div v-if="visibleUserTasks.length === 0" class="manager-empty detail">暂无任务。</div>
                        <div v-else class="settings-resource-list task-list">
                          <div v-for="task in visibleUserTasks" :key="task.id" class="task-note-row" :class="{ completed: task.completed, running: hasActiveTaskRun(task) }">
                            <div class="task-note-head">
                              <form v-if="editingTaskId === task.id" class="task-title-edit" @submit.prevent="void saveTaskTitleEdit(task)">
                                <input v-model="taskTitleDraft" type="text" />
                                <button class="primary" type="submit" :disabled="taskMutationId === task.id || !taskTitleDraft.trim()">保存</button>
                                <button type="button" @click="cancelTaskTitleEdit()">取消</button>
                              </form>
                              <div v-else class="task-note-main">
                                <strong>
                                  <span class="task-note-title-text">{{ task.title || task.id }}</span>
                                  <button class="task-inline-icon" type="button" title="修改内容" aria-label="修改内容" :disabled="taskMutationId === task.id" @click="startTaskTitleEdit(task)">
                                    <svg viewBox="0 0 24 24" aria-hidden="true">
                                      <path d="M12 20h9"></path>
                                      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
                                    </svg>
                                  </button>
                                </strong>
                              </div>
                              <label class="task-complete-check" :title="task.completed ? '取消完成' : '标记完成'">
                                <input type="checkbox" :checked="task.completed" :disabled="taskMutationId === task.id" @change="void setUserTaskCompletedFromEvent(task, $event)" />
                                <span>{{ task.completed ? '已完成' : '完成' }}</span>
                              </label>
                            </div>
                            <div class="task-note-meta">
                              <span class="task-note-info">
                                <em>{{ taskTimelineLabel(task) }}</em>
                                <span class="task-note-badges">
                                  <small v-for="label in taskBadgeLabels(task)" :key="label" :class="taskBadgeClass(label)">{{ label }}</small>
                                </span>
                              </span>
                              <span class="task-note-actions" :class="{ confirming: deletingTaskId === task.id }">
                                <template v-if="deletingTaskId === task.id">
                                  <small class="task-delete-text">确认删除？</small>
                                  <button class="danger" type="button" :disabled="taskMutationId === task.id" @click="void confirmDeleteUserTask(task)">删除</button>
                                  <button type="button" :disabled="taskMutationId === task.id" @click="cancelDeleteUserTask()">取消</button>
                                </template>
                                <template v-else>
                                  <button v-if="!isExecutableTask(task) && !task.completed" type="button" :disabled="taskMutationId === task.id" @click="void createTaskDraftFromTask(task)">转任务</button>
                                  <button v-if="isExecutableTask(task) && !task.completed" type="button" :disabled="taskMutationId === task.id" @click="void createTaskDraftFromTask(task)">任务详情</button>
                                  <button type="button" :disabled="taskMutationId === task.id" @click="startDeleteUserTask(task)">删除</button>
                                </template>
                              </span>
                            </div>
                            <div v-if="planRunsForTask(task.id).length > 0" class="plan-run-list compact-list">
                              <div v-for="run in planRunsForTask(task.id).slice(0, 3)" :key="run.runId" class="plan-run-row compact" :class="runStatusClass(run)">
                                <span class="plan-run-status" :class="runStatusClass(run)">{{ runStatusLabel(run) }}</span>
                                <strong>{{ runTimeLabel(run) }}</strong>
                                <em>{{ runTriggerLabel(run) }} · {{ runDeliveryLabel(run) }} · {{ runDurationLabel(run) }}</em>
                                <p>{{ runMessagePreview(run) || '无输出' }}</p>
                                <div v-if="run.executionMode === 'loop'" class="plan-loop-run">
                                  <div class="plan-loop-head">
                                    <span>{{ loopRunSummary(run) }}</span>
                                    <span class="plan-loop-actions">
                                      <button type="button" :disabled="loopRunMutationId.startsWith(run.runId)" @click="toggleLoopRunExpanded(run)">
                                        {{ isLoopRunExpanded(run) ? '收起' : '过程' }}
                                      </button>
                                      <button v-if="canPauseLoopRun(run)" type="button" :disabled="loopRunMutationId.startsWith(run.runId)" @click="void controlLoopRun(run, 'pause')">暂停</button>
                                      <button v-if="canResumeLoopRun(run)" type="button" class="primary" :disabled="loopRunMutationId.startsWith(run.runId)" @click="void controlLoopRun(run, 'resume')">继续</button>
                                      <button v-if="canCancelLoopRun(run)" type="button" class="danger" :disabled="loopRunMutationId.startsWith(run.runId)" @click="void controlLoopRun(run, 'cancel')">取消</button>
                                    </span>
                                  </div>
                                  <div v-if="isLoopRunExpanded(run)" class="plan-loop-events">
                                    <div v-if="run.loopEvents.length === 0" class="plan-loop-empty">暂无轮次记录</div>
                                    <div v-for="event in run.loopEvents" :key="`${event.runId}-${event.step}-${event.createdAt}-${event.status}`" class="plan-loop-event" :class="event.status">
                                      <span>第 {{ event.step }} 轮 · {{ loopEventStatusLabel(event) }}</span>
                                      <em>{{ event.durationMs === null ? '-' : runDurationLabel({ ...run, durationMs: event.durationMs }) }}</em>
                                      <p>{{ loopEventPreview(event) || '无输出' }}</p>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                        <div v-if="selectedPlanTaskId === 'custom'" class="task-entry-panel">
                          <form class="task-capture" @submit.prevent="void createUserTask()">
                            <input v-model="newTaskText" type="text" placeholder="记录任务，例如：明天上午 9 点提醒我检查日志" />
                            <button class="primary" type="submit" :disabled="!isTasksPluginEnabled || taskMutationId === 'draft' || taskMutationId === 'confirm' || !newTaskText.trim()">
                              {{ taskMutationId === 'draft' ? '解析中' : '提交' }}
                            </button>
                          </form>
                        </div>
                        <div v-if="taskDraft && isTaskDraftVisible" class="task-draft-card">
                          <div class="task-draft-head">
                            <strong>解析确认</strong>
                            <span>{{ taskDraftSourceLabel(taskDraft) }}</span>
                          </div>
                          <div class="task-draft-grid">
                            <label class="wide">
                              <strong>任务内容</strong>
                              <input v-model="taskDraft.title" type="text" />
                            </label>
                            <label>
                              <strong>类型</strong>
                              <select v-model="taskDraft.mode" @change="normalizeTaskDraftSchedule()">
                                <option value="agent">自动任务</option>
                                <option value="reminder">提醒</option>
                                <option value="todo">待办事项（不提醒不执行）</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode !== 'todo'">
                              <strong>时间</strong>
                              <select :value="taskDraft.scheduleKind" @change="setTaskDraftScheduleKind($event)">
                                <option value="none">无时间</option>
                                <option value="once">一次性</option>
                                <option value="interval">间隔周期</option>
                                <option value="preset">常用预设</option>
                                <option value="cron">高级 cron</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'once'">
                              <strong>一次性时间</strong>
                              <input :value="taskDraftOnceLocalValue()" type="datetime-local" @input="setTaskDraftOnceAt($event)" />
                            </label>
                            <label v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'interval'">
                              <strong>周期分钟</strong>
                              <input :value="taskDraftEveryMinutes()" type="number" min="1" step="1" @input="setTaskDraftEveryMinutes($event)" />
                            </label>
                            <label v-if="taskDraft.mode === 'agent'">
                              <strong>执行方式</strong>
                              <select v-model="taskDraft.delivery">
                                <option value="headless">后台执行</option>
                                <option value="new-session">新会话执行</option>
                                <option v-if="taskDraft.executionMode !== 'loop'" value="current-session">当前会话执行</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode === 'reminder'">
                              <strong>提醒通道</strong>
                              <select v-model="taskDraft.channelTarget" :disabled="taskChannelOptions.length === 0">
                                <option v-if="taskChannelOptions.length === 0" value="">无可用通道</option>
                                <option v-for="option in taskChannelOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode === 'agent'">
                              <strong>执行策略</strong>
                              <select v-model="taskDraft.executionMode">
                                <option value="single">普通执行</option>
                                <option value="loop">长任务</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode === 'agent' && taskDraft.executionMode === 'loop'">
                              <strong>最大轮次</strong>
                              <input v-model.number="taskDraft.loopMaxSteps" type="number" min="1" max="20" step="1" />
                            </label>
                            <label v-if="taskDraft.mode === 'agent' && taskDraft.executionMode === 'loop'">
                              <strong>最长分钟</strong>
                              <input v-model.number="taskDraft.loopMaxMinutes" type="number" min="1" max="180" step="1" />
                            </label>
                            <div v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'preset'" class="wide task-choice-grid compact">
                              <strong>预设</strong>
                              <span>
                                <button
                                  v-for="preset in taskSchedulePresetOptions"
                                  :key="preset.id"
                                  type="button"
                                  :class="{ active: taskDraft.schedulePreset === preset.id }"
                                  @click="setTaskDraftPreset(preset.id)"
                                >{{ preset.label }}</button>
                              </span>
                            </div>
                            <label v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'cron'" class="wide">
                              <strong>cron 表达式</strong>
                              <input :value="taskDraft.cronExpr" type="text" placeholder="0 9 * * *" @input="setTaskDraftCronExpr($event)" />
                            </label>
                            <label v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'cron'">
                              <strong>时区</strong>
                              <input :value="taskDraft.cronTz" type="text" placeholder="Asia/Shanghai" @input="setTaskDraftCronTz($event)" />
                            </label>
                            <div v-if="taskDraft.notes.length > 0" class="wide"><strong>备注</strong><span>{{ taskDraft.notes.join('；') }}</span></div>
                          </div>
                          <div class="task-draft-actions">
                            <button type="button" :disabled="taskMutationId === 'confirm'" @click="cancelTaskDraft()">取消</button>
                            <button class="primary" type="button" :disabled="taskMutationId === 'confirm'" @click="void confirmTaskDraft()">
                              {{ taskMutationId === 'confirm' ? '保存中' : '确认保存' }}
                            </button>
                          </div>
                        </div>
                      </div>
                    </template>
                  </template>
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
          </div>

          <footer v-if="activeDialog !== 'settings'">
            <template v-if="activeDialog === 'modelManager'">
              <span v-if="modelSaveStatus" class="dialog-status" :class="{ error: modelSaveStatus.includes('失败') }">{{ modelSaveStatus }}</span>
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
              <span v-if="extensionSaveStatus" class="dialog-status" :class="{ error: extensionSaveStatus.includes('失败') }">{{ extensionSaveStatus }}</span>
              <button type="button" @click="closeDialog">关闭</button>
              <button
                v-if="skillPluginMode"
                class="primary dialog-save-button"
                type="button"
                :disabled="isSavingExtensions || !hasExtensionDraftChanges"
                @click="void saveExtensionChanges()"
              >
                {{ isSavingExtensions ? '保存中' : '保存并重载' }}
              </button>
            </template>
            <template v-else>
              <button type="button" @click="closeDialog">取消</button>
              <button v-if="activeDialog === 'newSession'" class="primary" type="button" @click="void createNewSession()">新建</button>
              <button v-else-if="activeDialog === 'compact'" class="primary" type="button" @click="void compactSession()">总结</button>
              <button v-else-if="activeDialog === 'fork'" class="primary" type="button" @click="void cloneSession()">克隆当前</button>
              <button v-else class="primary" type="button" @click="closeDialog">确认</button>
            </template>
          </footer>
        </section>
      </div>
      <Teleport to="body">
        <div
          v-if="isMobileComposerPopoverOpen"
          class="composer-mobile-popover-layer"
          :class="{ dark: isDarkMode }"
          @pointerdown.self="closeComposerPopovers"
        >
          <div class="composer-popover composer-mobile-popover" @pointerdown.stop>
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
            <template v-else-if="isDirectoryRestrictionOpen">
              <button
                v-for="option in directoryRestrictionOptions"
                :key="option.id"
                class="tool-preset-option"
                :class="{ active: directoryRestriction === option.id }"
                type="button"
                @click="void applyDirectoryRestriction(option.id)"
              >
                <span>{{ option.label }}</span>
                <em>{{ option.description }}</em>
              </button>
            </template>
            <template v-else-if="isToolPresetOpen">
              <button
                v-for="preset in toolPresetOptions"
                :key="preset.id"
                class="tool-preset-option"
                :class="{ active: currentToolPreset === preset.id }"
                type="button"
                @click="void applyToolPreset(preset.id)"
              >
                <span>{{ preset.label }}</span>
                <em>{{ preset.description }}</em>
              </button>
              <span class="tool-preset-desc">{{ activeToolSummary }}</span>
            </template>
          </div>
        </div>
      </Teleport>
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
