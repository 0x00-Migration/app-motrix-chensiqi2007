const state = {
  tab: 'active', // 'active' | 'completed'
  sampleUrl: '',
  config: {
    downloadDir: '',
    maxConcurrentDownloads: 3,
    split: 8,
    maxDownloadLimit: '0',
  },
  active: [],
  waiting: [],
  stopped: [],
  globalStat: {},
  browsingDir: '',
}

const el = {
  aria2Version: document.getElementById('aria2-version'),
  addForm: document.getElementById('add-form'),
  inputUrl: document.getElementById('input-url'),
  btnFillSample: document.getElementById('btn-fill-sample'),
  btnAddTask: document.getElementById('btn-add-task'),
  currentDirLabel: document.getElementById('current-dir-label'),
  currentConcurrentLabel: document.getElementById('current-concurrent-label'),
  globalSpeedLabel: document.getElementById('global-speed-label'),
  statusText: document.getElementById('status-text'),
  errorBanner: document.getElementById('error-banner'),
  errorText: document.getElementById('error-text'),
  btnDismissError: document.getElementById('btn-dismiss-error'),
  tabActive: document.getElementById('tab-active'),
  tabCompleted: document.getElementById('tab-completed'),
  countActive: document.getElementById('count-active'),
  countCompleted: document.getElementById('count-completed'),
  tasksEmpty: document.getElementById('tasks-empty'),
  tasksList: document.getElementById('tasks-list'),
  btnOpenSettings: document.getElementById('btn-open-settings'),
  btnPurge: document.getElementById('btn-purge'),
  settingsDialog: document.getElementById('settings-dialog'),
  settingsForm: document.getElementById('settings-form'),
  inputDownloadDir: document.getElementById('input-download-dir'),
  inputConcurrent: document.getElementById('input-concurrent'),
  inputSplit: document.getElementById('input-split'),
  inputLimit: document.getElementById('input-limit'),
  btnBrowseDir: document.getElementById('btn-browse-dir'),
  btnSettingsClose: document.getElementById('btn-settings-close'),
  btnSettingsCancel: document.getElementById('btn-settings-cancel'),
  dirDialog: document.getElementById('dir-dialog'),
  dirQuickRoots: document.getElementById('dir-quick-roots'),
  btnDirUp: document.getElementById('btn-dir-up'),
  dirCurrentPath: document.getElementById('dir-current-path'),
  dirList: document.getElementById('dir-list'),
  btnDirClose: document.getElementById('btn-dir-close'),
  btnDirCancel: document.getElementById('btn-dir-cancel'),
  btnDirConfirm: document.getElementById('btn-dir-confirm'),
  fileDialog: document.getElementById('file-dialog'),
  fileInfoPath: document.getElementById('file-info-path'),
  fileInfoMeta: document.getElementById('file-info-meta'),
  fileInfoPreview: document.getElementById('file-info-preview'),
  btnFileClose: document.getElementById('btn-file-close'),
  btnFileOk: document.getElementById('btn-file-ok'),
}

function showError(msg) {
  el.errorText.textContent = msg
  el.errorBanner.hidden = false
}

function clearError() {
  el.errorBanner.hidden = true
  el.errorText.textContent = ''
}

function formatBytes(bytesInput) {
  const bytes = Number(bytesInput) || 0
  if (bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let idx = 0
  let val = bytes
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  return `${val >= 10 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`
}

function formatSpeed(bytesPerSec) {
  return `${formatBytes(bytesPerSec)}/s`
}

function getTaskName(task) {
  if (task.bittorrent?.info?.name) return task.bittorrent.info.name
  const filePath = task.files?.[0]?.path
  if (filePath) {
    const parts = filePath.split(/[\\/]/)
    const name = parts[parts.length - 1]
    if (name) return name
  }
  const uri = task.files?.[0]?.uris?.[0]?.uri
  if (uri) {
    try {
      const u = new URL(uri)
      const seg = u.pathname.split('/').filter(Boolean).pop()
      if (seg) return decodeURIComponent(seg)
    } catch {
      return uri
    }
  }
  return `任务 ${task.gid}`
}

function statusLabel(status) {
  switch (status) {
    case 'active':
      return '下载中'
    case 'waiting':
      return '等待中'
    case 'paused':
      return '已暂停'
    case 'complete':
      return '已完成'
    case 'error':
      return '下载出错'
    case 'removed':
      return '已移除'
    default:
      return status || '未知'
  }
}

function updateConfigBadges() {
  el.currentDirLabel.textContent = `下载目录: ${state.config.downloadDir}`
  el.currentConcurrentLabel.textContent = `同时下载数: ${state.config.maxConcurrentDownloads}`
}

async function refreshTasks() {
  try {
    const res = await fetch('/api/tasks')
    const data = await res.json()
    if (!res.ok) return

    state.active = data.active || []
    state.waiting = data.waiting || []
    state.stopped = data.stopped || []
    state.globalStat = data.globalStat || {}

    const activeTasks = [...state.active, ...state.waiting]
    const completedTasks = state.stopped

    el.countActive.textContent = String(activeTasks.length)
    el.countCompleted.textContent = String(completedTasks.length)
    el.globalSpeedLabel.textContent = `总速度: ${formatSpeed(state.globalStat.downloadSpeed)}`

    renderTaskList(state.tab === 'active' ? activeTasks : completedTasks)
  } catch {
    // Ignore transient polling failure
  }
}

function renderTaskList(tasks) {
  el.tasksList.innerHTML = ''
  el.tasksEmpty.hidden = tasks.length > 0

  for (const task of tasks) {
    const name = getTaskName(task)
    const total = Number(task.totalLength) || 0
    const completed = Number(task.completedLength) || 0
    const speed = Number(task.downloadSpeed) || 0
    const pct = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : task.status === 'complete' ? 100 : 0
    const filePath = task.files?.[0]?.path || ''

    const li = document.createElement('li')
    li.className = 'task-item'

    const top = document.createElement('div')
    top.className = 'task-top'

    const title = document.createElement('span')
    title.className = 'task-name'
    title.textContent = name

    const actions = document.createElement('div')
    actions.className = 'task-actions'

    if (task.status === 'active' || task.status === 'waiting') {
      const btnPause = document.createElement('button')
      btnPause.type = 'button'
      btnPause.className = 'btn btn-small'
      btnPause.textContent = '暂停'
      btnPause.setAttribute('aria-label', `暂停任务 ${name}`)
      btnPause.addEventListener('click', () => void controlTask(task.gid, 'pause'))
      actions.appendChild(btnPause)
    } else if (task.status === 'paused') {
      const btnResume = document.createElement('button')
      btnResume.type = 'button'
      btnResume.className = 'btn btn-small btn-primary'
      btnResume.textContent = '继续'
      btnResume.setAttribute('aria-label', `继续任务 ${name}`)
      btnResume.addEventListener('click', () => void controlTask(task.gid, 'resume'))
      actions.appendChild(btnResume)
    }

    if (task.status === 'complete' && filePath) {
      const btnOpen = document.createElement('button')
      btnOpen.type = 'button'
      btnOpen.className = 'btn btn-small btn-primary'
      btnOpen.textContent = '打开文件'
      btnOpen.setAttribute('aria-label', `打开已完成文件 ${name}`)
      btnOpen.addEventListener('click', () => void openDownloadedFile(filePath))
      actions.appendChild(btnOpen)
    }

    const btnRemove = document.createElement('button')
    btnRemove.type = 'button'
    btnRemove.className = 'btn btn-small btn-danger'
    btnRemove.textContent = '删除'
    btnRemove.setAttribute('aria-label', `删除任务 ${name}`)
    btnRemove.addEventListener('click', () => void controlTask(task.gid, 'remove'))
    actions.appendChild(btnRemove)

    top.appendChild(title)
    top.appendChild(actions)

    const track = document.createElement('div')
    track.className = 'progress-track'
    const fill = document.createElement('div')
    fill.className = `progress-fill${
      task.status === 'complete'
        ? ' is-complete'
        : task.status === 'paused'
          ? ' is-paused'
          : task.status === 'error'
            ? ' is-error'
            : ''
    }`
    fill.style.width = `${pct}%`
    track.appendChild(fill)

    const meta = document.createElement('div')
    meta.className = 'task-meta'

    const leftMeta = document.createElement('span')
    const errPart = task.errorMessage ? ` · ${task.errorMessage}` : ''
    leftMeta.textContent = `${statusLabel(task.status)} · ${formatBytes(completed)} / ${
      total > 0 ? formatBytes(total) : '未知大小'
    } (${pct}%)${errPart}`

    const rightMeta = document.createElement('span')
    rightMeta.textContent = task.status === 'active' ? formatSpeed(speed) : task.dir || ''

    meta.appendChild(leftMeta)
    meta.appendChild(rightMeta)

    li.appendChild(top)
    li.appendChild(track)
    li.appendChild(meta)
    el.tasksList.appendChild(li)
  }
}

async function addTask(url, dir = '', filename = '') {
  clearError()
  const res = await fetch('/api/tasks/add', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, dir, filename }),
  })
  const data = await res.json()
  if (!res.ok) {
    showError(data.error || '添加下载任务失败')
    return { ok: false, error: data.error }
  }
  el.statusText.textContent = `已添加下载任务 (${data.gid})`
  setTab('active')
  await refreshTasks()
  return { ok: true, gid: data.gid }
}

async function controlTask(gid, action) {
  clearError()
  const endpoint =
    action === 'pause'
      ? '/api/tasks/pause'
      : action === 'resume'
        ? '/api/tasks/resume'
        : '/api/tasks/remove'
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gid }),
  })
  const data = await res.json()
  if (!res.ok) {
    showError(data.error || '操作失败')
    return { ok: false, error: data.error }
  }
  el.statusText.textContent =
    action === 'pause' ? `已暂停任务 ${gid}` : action === 'resume' ? `已继续任务 ${gid}` : `已删除任务 ${gid}`
  await refreshTasks()
  return { ok: true, gid, action }
}

async function openDownloadedFile(filePath) {
  clearError()
  const res = await fetch('/api/open-file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: filePath }),
  })
  const data = await res.json()
  if (!res.ok) {
    showError(data.error || '打开文件失败')
    return { ok: false, error: data.error }
  }
  el.fileInfoPath.textContent = data.file.path
  el.fileInfoMeta.textContent = `文件名: ${data.file.name} · 大小: ${formatBytes(data.file.size)} · 系统打开: ${
    data.launched ? '已触发' : '仅应用内预览'
  }`
  if (!data.file.binary && data.file.previewText !== null) {
    el.fileInfoPreview.textContent = data.file.previewText
    el.fileInfoPreview.hidden = false
  } else {
    el.fileInfoPreview.hidden = true
  }
  el.fileDialog.showModal()
  el.statusText.textContent = `已打开文件: ${data.file.name}`
  return { ok: true, file: data.file }
}

function setTab(tab) {
  state.tab = tab
  el.tabActive.classList.toggle('is-active', tab === 'active')
  el.tabCompleted.classList.toggle('is-active', tab === 'completed')
  el.tabActive.setAttribute('aria-pressed', tab === 'active' ? 'true' : 'false')
  el.tabCompleted.setAttribute('aria-pressed', tab === 'completed' ? 'true' : 'false')
  renderTaskList(tab === 'active' ? [...state.active, ...state.waiting] : state.stopped)
}

async function loadDirBrowser(targetPath) {
  const res = await fetch(`/api/dirs?path=${encodeURIComponent(targetPath || '')}`)
  const data = await res.json()
  if (!res.ok) {
    showError(data.error || '无法读取目录')
    return
  }
  state.browsingDir = data.current
  el.dirCurrentPath.textContent = data.current
  el.btnDirUp.disabled = !data.parent
  el.btnDirUp.onclick = () => {
    if (data.parent) void loadDirBrowser(data.parent)
  }

  el.dirQuickRoots.innerHTML = ''
  for (const root of data.roots) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'btn btn-small'
    btn.textContent = root.label
    btn.addEventListener('click', () => void loadDirBrowser(root.path))
    el.dirQuickRoots.appendChild(btn)
  }

  el.dirList.innerHTML = ''
  for (const d of data.dirs) {
    const li = document.createElement('li')
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'dir-item-btn'
    btn.textContent = `📁 ${d.name}`
    btn.addEventListener('click', () => void loadDirBrowser(d.path))
    li.appendChild(btn)
    el.dirList.appendChild(li)
  }
}

async function saveSettings(next) {
  clearError()
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(next),
  })
  const data = await res.json()
  if (!res.ok) {
    showError(data.error || '保存设置失败')
    return { ok: false, error: data.error }
  }
  state.config = data
  updateConfigBadges()
  el.statusText.textContent = '下载设置已保存并立即生效。'
  return { ok: true, config: data }
}

async function registerAcdeActions() {
  try {
    const mod = await import('acde:actions')
    const actions = mod.actions
    if (!actions || typeof actions.handle !== 'function') return

    actions.handle('add_download', async (args) => {
      const url = typeof args?.url === 'string' ? args.url.trim() : ''
      if (!url) return { error: { code: 'bad_args', message: '缺少 url 参数' } }
      const res = await addTask(
        url,
        typeof args.dir === 'string' ? args.dir : '',
        typeof args.filename === 'string' ? args.filename : ''
      )
      if (!res.ok) return { error: { code: 'ADD_FAILED', message: res.error || '添加失败' } }
      return { ok: true, output: { gid: res.gid } }
    })

    actions.handle('control_task', async (args) => {
      const gid = typeof args?.gid === 'string' ? args.gid : ''
      const action = typeof args?.action === 'string' ? args.action : ''
      if (!gid || !['pause', 'resume', 'remove'].includes(action)) {
        return { error: { code: 'bad_args', message: '需要有效的 gid 和 action (pause/resume/remove)' } }
      }
      const res = await controlTask(gid, action)
      if (!res.ok) return { error: { code: 'CONTROL_FAILED', message: res.error || '操作失败' } }
      return { ok: true, output: { gid, action } }
    })

    actions.handle('list_tasks', async () => {
      await refreshTasks()
      return {
        ok: true,
        output: {
          active: state.active,
          waiting: state.waiting,
          stopped: state.stopped,
          globalStat: state.globalStat,
        },
      }
    })

    actions.handle('update_settings', async (args) => {
      const payload = {}
      if (typeof args?.downloadDir === 'string' && args.downloadDir.trim()) {
        payload.downloadDir = args.downloadDir.trim()
      }
      if (typeof args?.maxConcurrentDownloads === 'number') {
        payload.maxConcurrentDownloads = args.maxConcurrentDownloads
      }
      if (typeof args?.split === 'number') {
        payload.split = args.split
      }
      if (typeof args?.maxDownloadLimit === 'string') {
        payload.maxDownloadLimit = args.maxDownloadLimit
      }
      const res = await saveSettings(payload)
      if (!res.ok) return { error: { code: 'SETTINGS_FAILED', message: res.error || '保存设置失败' } }
      return { ok: true, output: res.config }
    })
  } catch {
    // Running outside acde action host
  }
}

async function init() {
  el.btnDismissError.addEventListener('click', clearError)
  el.tabActive.addEventListener('click', () => setTab('active'))
  el.tabCompleted.addEventListener('click', () => setTab('completed'))

  el.btnFillSample.addEventListener('click', () => {
    if (state.sampleUrl) {
      el.inputUrl.value = state.sampleUrl
      el.statusText.textContent = '已填入内置离线测试文件链接，点击「开始下载」即可测试。'
    }
  })

  el.addForm.addEventListener('submit', async (e) => {
    e.preventDefault()
    const url = el.inputUrl.value.trim()
    if (!url) {
      showError('请输入下载链接')
      return
    }
    const res = await addTask(url)
    if (res.ok) el.inputUrl.value = ''
  })

  el.btnPurge.addEventListener('click', async () => {
    clearError()
    await fetch('/api/tasks/purge', { method: 'POST' })
    await refreshTasks()
    el.statusText.textContent = '已清空已完成/已停止记录。'
  })

  el.btnOpenSettings.addEventListener('click', () => {
    el.inputDownloadDir.value = state.config.downloadDir
    el.inputConcurrent.value = String(state.config.maxConcurrentDownloads)
    el.inputSplit.value = String(state.config.split)
    el.inputLimit.value = state.config.maxDownloadLimit
    el.settingsDialog.showModal()
  })
  el.btnSettingsClose.addEventListener('click', () => el.settingsDialog.close())
  el.btnSettingsCancel.addEventListener('click', () => el.settingsDialog.close())
  el.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault()
    const res = await saveSettings({
      downloadDir: el.inputDownloadDir.value.trim(),
      maxConcurrentDownloads: Number(el.inputConcurrent.value) || 3,
      split: Number(el.inputSplit.value) || 8,
      maxDownloadLimit: el.inputLimit.value.trim() || '0',
    })
    if (res.ok) el.settingsDialog.close()
  })

  el.btnBrowseDir.addEventListener('click', () => {
    el.dirDialog.showModal()
    void loadDirBrowser(el.inputDownloadDir.value.trim() || state.config.downloadDir)
  })
  el.btnDirClose.addEventListener('click', () => el.dirDialog.close())
  el.btnDirCancel.addEventListener('click', () => el.dirDialog.close())
  el.btnDirConfirm.addEventListener('click', () => {
    if (state.browsingDir) {
      el.inputDownloadDir.value = state.browsingDir
    }
    el.dirDialog.close()
  })

  el.btnFileClose.addEventListener('click', () => el.fileDialog.close())
  el.btnFileOk.addEventListener('click', () => el.fileDialog.close())

  try {
    const res = await fetch('/api/info')
    const info = await res.json()
    if (res.ok) {
      el.aria2Version.textContent = info.aria2Version || 'aria2'
      state.sampleUrl = info.sampleUrl || ''
      if (info.config) {
        state.config = info.config
        updateConfigBadges()
      }
    } else {
      showError(info.error || '无法连接 aria2 引擎')
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err))
  }

  await refreshTasks()
  setInterval(() => {
    void refreshTasks()
  }, 800)

  await registerAcdeActions()
}

void init()
