/* ===================================================
   TASKEARN - Application Logic
   =================================================== */

'use strict';

// ── Production constants ──────────────────────────────
// Admin accounts are verified by the backend role inside the JWT/user profile.
let MIN_WITHDRAW    = 250000;
let MIN_TASKS       = 10;
let MILESTONE_BONUS = 50000;
let MILESTONE_TASK_COUNT = 10;
let MAX_UPLOAD_IMAGE_BYTES = 8 * 1024 * 1024;
let MAX_IMAGES_PER_SUBMISSION = 6;
const API_BASE        = localStorage.getItem('taskearn_api_base') || (window.location.protocol === 'file:' ? 'http://localhost:4000' : '');
const SESSION_KEY     = 'taskearn_session';

const BASIC_TASK_CATEGORIES = [
  { value: 'maps', label: 'Đánh giá Google Maps', icon: '⭐', iconClass: 'maps' },
  { value: 'youtube', label: 'YouTube', icon: '▶', iconClass: 'youtube' },
  { value: 'tiktok', label: 'TikTok', icon: '♪', iconClass: 'tiktok' },
  { value: 'threads', label: 'Threads', icon: '@', iconClass: 'threads' },
  { value: 'bank', label: 'Ngân hàng', icon: '🏦', iconClass: 'bank' },
  { value: 'zalo', label: 'Zalo', icon: 'ZALO', iconClass: 'zalo' },
  { value: 'facebook', label: 'Facebook', icon: 'f', iconClass: 'facebook' },
  { value: 'custom', label: 'Khác', icon: '📋', iconClass: 'custom' },
];

function getTaskVisualByCategory(category) {
  const normalized = String(category || 'custom').toLowerCase();
  return BASIC_TASK_CATEGORIES.find(c => c.value === normalized) || BASIC_TASK_CATEGORIES.find(c => c.value === 'custom');
}

function applyTaskVisual(task) {
  const visual = getTaskVisualByCategory(task?.category);
  return Object.assign({}, task, {
    icon: visual.icon,
    iconClass: visual.iconClass,
  });
}

// ── Task definitions ──────────────────────────────────
// Task thật chỉ lấy từ backend/database. Không giữ task mẫu hard-code ở frontend để tránh user thấy nhiệm vụ đã bị xóa hoặc tạm dừng.
let TASK_LIST = [];
const TASK_AUDIENCE_COUNTS = new Map();

// Do not load tasks from localStorage. Tasks must come from backend/database to avoid showing deleted or inactive tasks.
try { localStorage.removeItem('taskearn_tasks'); } catch(e) {}
function savePersistedTasks() {}
normalizeTaskFlags();

function getAuthToken() {
  return state.authToken || JSON.parse(localStorage.getItem(SESSION_KEY) || 'null')?.token || '';
}

function setSession(session) {
  if (!session) {
    localStorage.removeItem(SESSION_KEY);
    return;
  }
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

async function apiRequest(path, options = {}) {
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const baseHeaders = isFormData ? {} : { 'Content-Type': 'application/json' };
  const headers = Object.assign(baseHeaders, options.headers || {});
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, Object.assign({}, options, { headers }));
  } catch (networkError) {
    throw new Error(getFriendlyErrorMessage(networkError, 'Không kết nối được server.'));
  }

  let data = null;
  try { data = await response.json(); } catch(e) {}
  if (!response.ok) {
    const serverMessage = (data && (data.error || data.message || data.detail)) || `Request failed (${response.status})`;
    throw new Error(getFriendlyErrorMessage(serverMessage, serverMessage));
  }
  return data;
}

async function loadSystemConfig() {
  try {
    const cfg = await apiRequest('/api/config', { method: 'GET', headers: {} });
    if (cfg && typeof cfg === 'object') {
      MIN_WITHDRAW = Number(cfg.minWithdraw ?? MIN_WITHDRAW);
      MIN_TASKS = Number(cfg.minApprovedTasks ?? MIN_TASKS);
      MILESTONE_BONUS = Number(cfg.milestoneBonus ?? MILESTONE_BONUS);
      MILESTONE_TASK_COUNT = Number(cfg.milestoneTaskCount ?? MILESTONE_TASK_COUNT);
      MAX_UPLOAD_IMAGE_BYTES = Number(cfg.maxImageBytes ?? MAX_UPLOAD_IMAGE_BYTES);
      MAX_IMAGES_PER_SUBMISSION = Number(cfg.maxImagesPerSubmission ?? MAX_IMAGES_PER_SUBMISSION);
    }
    return true;
  } catch (error) {
    console.warn('loadSystemConfig failed, using frontend defaults:', error.message);
    return false;
  }
}

async function loadTasksFromApi() {
  try {
    const path = isAdminUser() ? '/api/tasks/admin/all' : '/api/tasks';
    const tasks = await apiRequest(path, { method: 'GET', headers: {} });
    if (Array.isArray(tasks)) {
      TASK_LIST = tasks.filter(Boolean);
      normalizeTaskFlags();
      return true;
    }
  } catch (error) {
    console.warn('loadTasksFromApi failed, task list will stay empty:', error.message);
    TASK_LIST = [];
    normalizeTaskFlags();
  }
  return false;
}

async function loadUserSnapshotFromApi() {
  const me = await apiRequest('/api/users/me', { method: 'GET', headers: {} });
  const submissions = await apiRequest('/api/submissions/mine', { method: 'GET', headers: {} });
  state.currentUser = {
    username: me.username,
    name: me.name,
    phone: me.phone,
    birth: me.birth,
    email: me.email,
    role: me.role,
    banned: me.banned,
  };
  state.balance = Math.max(0, Number(me.balance || 0));
  state.totalWithdrawn = Math.max(0, Number(me.totalWithdrawn || 0));
  state.totalIncome = Math.max(0, Number(me.totalIncome || 0));
  state.milestoneBonusesClaimed = Array.isArray(me.milestoneBonusesClaimed) ? me.milestoneBonusesClaimed : [];
  state.tasks = Array.isArray(submissions) ? submissions.map(s => ({
    _id: s._id,
    taskId: s.taskId,
    status: s.status,
    submittedAt: s.submittedAt || s.createdAt || '',
    reviewedAt: s.reviewedAt || '',
    name: s.name,
    phone: s.phone,
    birth: s.birth,
    screenshots: s.screenshots || [],
    taskCategory: s.taskCategory,
    isBasicTask: s.isBasicTask,
    rewardAmount: Number(s.rewardAmount || 0),
    bonusAmount: Number(s.bonusAmount || 0),
    paidAmount: Number(s.paidAmount || 0),
    rejectionReason: s.rejectionReason || '',
  })).sort((a, b) => getTimeValue(b.submittedAt) - getTimeValue(a.submittedAt)) : [];
  state.weeklyEarning = 0;
}

function clearSessionState() {
  state.authToken = '';
  setSession(null);
  localStorage.removeItem('taskearn_last_user');
}

function buildSubmissionStatusMap(submissions) {
  return new Map((submissions || []).map(sub => [String(sub._id || sub.taskId || ''), sub]));
}

function notifyUserSnapshotChanges(previousBalance, previousTasks) {
  if (isAdminUser()) return;
  const before = buildSubmissionStatusMap(previousTasks);
  const newlyApproved = state.tasks.filter(sub => {
    const old = before.get(String(sub._id || sub.taskId || ''));
    return sub.status === 'approved' && old && old.status !== 'approved';
  });
  const newlyRejected = state.tasks.filter(sub => {
    const old = before.get(String(sub._id || sub.taskId || ''));
    return sub.status === 'rejected' && old && old.status !== 'rejected';
  });
  const balanceDelta = Math.max(0, Number(state.balance || 0) - Number(previousBalance || 0));

  if (newlyApproved.length) {
    const first = newlyApproved[0];
    const task = getTaskById(first.taskId) || { name: first.taskId || 'Nhiệm vụ' };
    const reward = Number(first.paidAmount || first.rewardAmount || 0);
    const amountText = balanceDelta > 0 ? formatMoney(balanceDelta) : (reward > 0 ? formatMoney(reward) : 'tiền thưởng');
    const extra = newlyApproved.length > 1 ? ` và ${newlyApproved.length - 1} nhiệm vụ khác` : '';
    showToast('success', 'Nhiệm vụ đã được duyệt', `${task.name}${extra}. Đã cộng ${amountText} vào tài khoản.`, 7000);
    return;
  }

  if (newlyRejected.length) {
    const first = newlyRejected[0];
    const task = getTaskById(first.taskId) || { name: first.taskId || 'Nhiệm vụ' };
    const reason = String(first.rejectionReason || '').trim();
    const extra = newlyRejected.length > 1 ? ` và ${newlyRejected.length - 1} nhiệm vụ khác` : '';
    const message = reason
      ? `${task.name}${extra}. Lý do: ${reason}`
      : `${task.name}${extra}. Hãy kiểm tra lại yêu cầu và nộp lại nếu được phép.`;
    showToast('warning', 'Nhiệm vụ bị từ chối', message, 8000);
    return;
  }

  if (balanceDelta > 0) {
    showToast('success', 'Số dư đã được cộng', `Tài khoản của bạn vừa tăng ${formatMoney(balanceDelta)}.`, 7000);
  }
}

async function bootstrapConnectedSession() {
  if (!getAuthToken()) return false;
  await loadSystemConfig();
  await loadUserSnapshotFromApi();
  await loadTasksFromApi();
  return true;
}

function isAdminUser() {
  if (!state.currentUser) return false;
  return state.currentUser.role === 'admin';
}

// ── State ─────────────────────────────────────────────
let state = {
  currentUser: null,
  authToken: '',
  tasks: [],          // { taskId, taskCategory, isBasicTask, status, submittedAt, screenshots, name, phone, birth }
  balance: 0,
  totalWithdrawn: 0,
  weeklyEarning: 0,
  totalIncome: 0,
  sidebarOpen: false,
  activeView: 'home',
  activeAdminTab: 'overview',
  currentTaskId: null,
  proofFiles: [],
  milestoneBonusesClaimed: [],
  activityExpanded: false,
  mobileTaskSheetTab: 'basic',
  supportChatOpen: false,
  supportConversation: null,
  supportAdminList: [],
  supportAdminActiveId: null,
};

// ── Utils ─────────────────────────────────────────────
function formatMoney(n) {
  return n.toLocaleString('vi-VN') + 'đ';
}
function formatXu(n) {
  return Number(n || 0).toLocaleString('vi-VN');
}
function getGreeting() {
  const h = new Date().getHours();
  if (h < 6)  return 'Khuya rồi';
  if (h < 12) return 'Buổi sáng';
  if (h < 18) return 'Buổi chiều';
  return 'Buổi tối';
}
function getTaskById(id) { return TASK_LIST.find(t => t.id === id); }
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>'"]/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' }[ch]));
}
function normalizeVietnamPhone(phone) {
  let digits = String(phone || '').trim().replace(/[^0-9]/g, '');
  if (digits.startsWith('84') && digits.length === 11) digits = '0' + digits.slice(2);
  return digits;
}
function isValidVietnamMobile(phone) {
  return /^0(3|5|7|8|9)\d{8}$/.test(normalizeVietnamPhone(phone));
}

function getFriendlyErrorMessage(error, fallback = 'Đã xảy ra lỗi. Vui lòng thử lại.') {
  const raw = typeof error === 'string' ? error : (error && error.message) || '';
  const msg = String(raw || '').trim();
  if (!msg) return fallback;
  const lower = msg.toLowerCase();
  const map = [
    ['failed to fetch', 'Không kết nối được server. Hãy kiểm tra server đã chạy chưa hoặc API_BASE có đúng không.'],
    ['networkerror', 'Không kết nối được server. Hãy kiểm tra mạng hoặc server backend.'],
    ['missing fields', 'Bạn chưa nhập đủ thông tin bắt buộc.'],
    ['invalid credentials', 'Tên đăng nhập hoặc mật khẩu không đúng.'],
    ['banned', 'Tài khoản này đã bị khóa. Vui lòng liên hệ admin.'],
    ['no token', 'Bạn chưa đăng nhập hoặc phiên đăng nhập đã mất. Hãy đăng nhập lại.'],
    ['invalid token', 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Hãy đăng nhập lại.'],
    ['forbidden', 'Bạn không có quyền thực hiện thao tác này.'],
    ['username exists', 'Tên đăng nhập này đã tồn tại. Hãy chọn tên khác.'],
    ['email already in use', 'Email này đã được sử dụng.'],
    ['phone number already in use', 'Số điện thoại này đã được đăng ký cho một tài khoản khác.'],
    ['invalid email', 'Email không hợp lệ.'],
    ['invalid phone', 'Số điện thoại không hợp lệ. Hãy nhập số di động Việt Nam dạng 0xxxxxxxxx hoặc +84xxxxxxxxx.'],
    ['invalid birth', 'Năm sinh không hợp lệ.'],
    ['must be 18+', 'Bạn phải từ 18 tuổi trở lên để đăng ký.'],
    ['weak password', 'Mật khẩu yếu: cần ít nhất 8 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt.'],
    ['số điện thoại này đã được đăng ký', 'Số điện thoại này đã được đăng ký cho một tài khoản khác.'],
    ['số điện thoại không hợp lệ', 'Số điện thoại không hợp lệ. Hãy nhập số di động Việt Nam dạng 0xxxxxxxxx hoặc +84xxxxxxxxx.'],
    ['server error', 'Lỗi server. Hãy kiểm tra terminal backend để xem chi tiết.'],
    ['cors blocked', 'Lỗi CORS: domain frontend chưa được cho phép trong CLIENT_URL.'],
    ['request failed (404)', 'Không tìm thấy API hoặc đường dẫn backend không đúng.'],
    ['request failed (500)', 'Lỗi server 500. Hãy kiểm tra log backend.']
  ];
  for (const [key, value] of map) if (lower.includes(key)) return value;
  return msg;
}
function showInlineError(el, error, fallback) {
  if (!el) return;
  el.textContent = getFriendlyErrorMessage(error, fallback);
  el.style.display = 'block';
  el.classList.add('show');
}
function isBasicTask(task) {
  return task && task.isBasic !== false;
}
function getTaskCategory(task) {
  return task?.category || 'custom';
}
function getBasicCategoryLabel(category) {
  return (BASIC_TASK_CATEGORIES.find(c => c.value === category) || {}).label || category || 'Khác';
}
function getSubmissionForTask(task) {
  if (!task) return null;
  return state.tasks.find(s => s.taskId === task.id && ['pending','approved'].includes(s.status)) || state.tasks.find(s => s.taskId === task.id);
}
function getTaskAccessInfo(task) {
  const empty = { submission: null, status: null, canStart: true, lockedByCategory: false, label: isBasicTask(task) ? 'BẮT ĐẦU' : 'NHẬN NGAY', buttonClass: 'available', cardClass: 'available' };
  if (!task) return Object.assign({}, empty, { canStart: false, label: 'KHÔNG TỒN TẠI', buttonClass: 'locked', cardClass: 'locked' });
  if (task.isActive === false) return { submission: null, status: 'paused', canStart: true, lockedByCategory: false, label: 'TẠM DỪNG', buttonClass: 'paused', cardClass: 'paused' };

  const direct = state.tasks.find(s => s.taskId === task.id && ['pending','approved','rejected'].includes(s.status));
  const submission = direct || null;
  const status = submission ? submission.status : null;
  if (status === 'approved') return { submission, status, canStart: false, lockedByCategory: false, label: 'ĐÃ HOÀN THÀNH', buttonClass: 'approved', cardClass: 'approved' };
  if (status === 'pending') return { submission, status, canStart: false, lockedByCategory: false, label: 'ĐANG CHỜ DUYỆT', buttonClass: 'pending', cardClass: 'pending' };
  if (status === 'rejected') return { submission, status, canStart: true, lockedByCategory: false, label: 'BỊ TỪ CHỐI · LÀM LẠI', buttonClass: 'rejected', cardClass: 'rejected' };
  return empty;
}

function getTaskSortWeight(task) {
  const access = getTaskAccessInfo(task);
  if (!access.status) return 0;              // chưa làm: luôn đưa lên trên
  if (access.status === 'rejected') return 1; // bị từ chối: cho làm lại, ưu tiên sau chưa làm
  if (access.status === 'pending') return 2;  // đang chờ duyệt
  if (access.status === 'approved') return 3; // hoàn thành: đưa xuống dưới
  return 4;
}
function sortTasksForUser(tasks) {
  return [...tasks].sort((a, b) => {
    const wa = getTaskSortWeight(a);
    const wb = getTaskSortWeight(b);
    if (wa !== wb) return wa - wb;
    return String(a.name || '').localeCompare(String(b.name || ''), 'vi');
  });
}

function normalizeTaskFlags() {
  TASK_LIST = TASK_LIST.map(task => {
    const id = String(task.id || '').toLowerCase();
    const name = String(task.name || '').toLowerCase();
    const advanced = /(advanced|premium|vip|nâng cao|bank_|ngân hàng|mb bank|techcombank|vpbank|uob)/i.test(id + ' ' + name);
    const normalized = Object.assign({}, task, {
      category: String(task.category || 'custom').toLowerCase(),
      isBasic: typeof task.isBasic === 'boolean' ? task.isBasic : !advanced,
    });
    return applyTaskVisual(normalized);
  });
}
function getStatusLabel(status) {
  const map = {
    pending:   { label: 'Chờ duyệt',   cls: 'reviewing' },
    approved:  { label: 'Hoàn thành',   cls: 'done' },
    rejected:  { label: 'Từ chối',      cls: 'rejected' },
    paused:    { label: 'Tạm dừng',     cls: 'rejected' },
  };
  return map[status] || { label: '❓ Không rõ', cls: 'pending' };
}
function getTimeValue(value) {
  const time = new Date(value || 0).getTime();
  return Number.isFinite(time) ? time : 0;
}
function getRankInfo(approved) {
  if (approved >= 50) return { label: '💎 Kim Cương', badge: 'Kim Cương', color: '#38bdf8' };
  if (approved >= 30) return { label: '🥇 Vàng',      badge: 'Vàng',      color: '#f59e0b' };
  if (approved >= 15) return { label: '🥈 Bạc',       badge: 'Bạc',       color: '#94a3b8' };
  if (approved >= 5)  return { label: '🥉 Đồng',      badge: 'Đồng',      color: '#b45309' };
  return { label: 'Thành viên mới', badge: 'Mới', color: '#a855f7' };
}

// ── LocalStorage persistence ──────────────────────────
const LS_KEY = 'taskearn_state';
function saveState() {
  localStorage.setItem(LS_KEY, JSON.stringify(state));
}
function loadState() {
  const raw = localStorage.getItem(LS_KEY);
  if (raw) { try { Object.assign(state, JSON.parse(raw)); } catch(e) {} }
}

// ── Screen management ─────────────────────────────────
function clearAuthInlineErrors() {
  ['loginError', 'registerError', 'forgotMsg', 'resetMsg'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('show');
    el.style.display = 'none';
    el.textContent = '';
  });
}
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  const target = document.getElementById(id);
  if (target) target.classList.add('active');
}
function switchView(name) {
  state.activeView = name;
  updateBottomNavActive(name);
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  const targetView = document.getElementById(name === 'home' ? 'viewHome' : 'viewProfile');
  if (targetView) targetView.classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  const targetNav = document.getElementById(name === 'home' ? 'navHome' : 'navProfile');
  if (targetNav) targetNav.classList.add('active');

  // Mobile UX: when choosing Home/Profile from the sidebar drawer, close it automatically.
  if ((name === 'home' || name === 'profile') && state.sidebarOpen && window.innerWidth < 1024) {
    state.sidebarOpen = false;
    applySidebarState();
  }

  if (name === 'profile') {
    renderProfile();
  } else {
    updateStats();
  }
  renderSidebar();
}

// ── Auth ──────────────────────────────────────────────
const introStartBtn = document.getElementById('introStartBtn');
const introLearnBtn = document.getElementById('introLearnBtn');
const introLoginTopBtn = document.getElementById('introLoginTopBtn');
const introRegisterTopBtn = document.getElementById('introRegisterTopBtn');
const introAccountBtn = document.getElementById('introAccountBtn');

[introStartBtn, introRegisterTopBtn].forEach(btn => {
  if (btn) btn.addEventListener('click', () => showScreen('registerScreen'));
});
[introLoginTopBtn, introAccountBtn].forEach(btn => {
  if (btn) btn.addEventListener('click', () => showScreen('loginScreen'));
});
if (introLearnBtn) introLearnBtn.addEventListener('click', () => {
  document.getElementById('introJobs')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
document.getElementById('goRegister')?.addEventListener('click', () => showScreen('registerScreen'));
document.getElementById('goLogin')?.addEventListener('click',    () => showScreen('loginScreen'));

document.getElementById('btnLogin')?.addEventListener('click', doLogin);
document.getElementById('loginPassword')?.addEventListener('keydown', e => { if (e.key==='Enter') doLogin(); });
// forgot password link — open Facebook profile instead of showing modal
const fpLink = document.getElementById('forgotPasswordLink');
if (fpLink) fpLink.addEventListener('click', e => {
  e.preventDefault();
  window.open('https://www.facebook.com/profile.php?id=61590267998348', '_blank');
});

function closeForgotModal(e) { if (e.target === document.getElementById('forgotModalOverlay')) closeForgotModalDirect(); }
function closeForgotModalDirect() { hideModalOverlay('forgotModalOverlay'); const m=document.getElementById('forgotMsg'); if(m) m.style.display='none'; }
function closeResetModal(e) { if (e.target === document.getElementById('resetModalOverlay')) closeResetModalDirect(); }
function closeResetModalDirect() { hideModalOverlay('resetModalOverlay'); const m=document.getElementById('resetMsg'); if(m) m.style.display='none'; }

async function doForgotRequest() {
  const val = document.getElementById('forgotUsernameOrEmail').value.trim();
  const msg = document.getElementById('forgotMsg'); msg.style.display='none';
  if (!val) { msg.textContent='Nhập tên đăng nhập hoặc email.'; msg.style.display='block'; return; }
  try {
    const res = await fetch('/api/auth/forgot', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ usernameOrEmail: val }) });
    const data = await res.json();
    if (!res.ok) { msg.textContent = getFriendlyErrorMessage(data.error || 'Lỗi'); msg.style.display='block'; return; }
    msg.style.background = 'var(--success-soft)'; msg.style.borderColor='rgba(16,185,129,0.2)'; msg.style.color='var(--success)'; msg.textContent = 'Đã gửi email hướng dẫn (nếu tồn tại).'; msg.style.display='block';
  } catch(e){ msg.textContent='Không kết nối được server. Hãy kiểm tra backend đã chạy chưa.'; msg.style.display='block'; }
}

async function doResetPassword() {
  const token = document.getElementById('resetToken').value.trim();
  const newPwd = document.getElementById('resetPassword').value;
  const msg = document.getElementById('resetMsg'); msg.style.display='none';
  if (!token || !newPwd) { msg.textContent='Vui lòng nhập mã và mật khẩu mới'; msg.style.display='block'; return; }
  const pwdRe = /(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\da-zA-Z]).{8,}/;
  if (!pwdRe.test(newPwd)) { msg.textContent='Mật khẩu yếu: cần chữ hoa, thường, số và ký tự đặc biệt, tối thiểu 8 ký tự'; msg.style.display='block'; return; }
  try {
    const res = await fetch('/api/auth/reset', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ token, newPassword: newPwd }) });
    const data = await res.json();
    if (!res.ok) { msg.textContent = getFriendlyErrorMessage(data.error || 'Lỗi'); msg.style.display='block'; return; }
    msg.style.background = 'var(--success-soft)'; msg.style.borderColor='rgba(16,185,129,0.2)'; msg.style.color='var(--success)'; msg.textContent = 'Đặt lại thành công. Bạn có thể đăng nhập bằng mật khẩu mới.'; msg.style.display='block';
  } catch(e){ msg.textContent='Không kết nối được server. Hãy kiểm tra backend đã chạy chưa.'; msg.style.display='block'; }
}

async function doLogin() {
  const username = document.getElementById('loginUsername').value.trim();
  const password = document.getElementById('loginPassword').value;
  const errEl = document.getElementById('loginError');
  errEl.classList.remove('show');
  errEl.style.display = 'none';
  if (!username || !password) {
    showInlineError(errEl, 'Bạn chưa nhập tên đăng nhập hoặc mật khẩu.');
    return;
  }

  try {
    const auth = await apiRequest('/api/auth/login', {
      method: 'POST',
      headers: {},
      body: JSON.stringify({ username, password }),
    });
    state.authToken = auth.token;
    setSession({ token: auth.token, user: auth.user });
    localStorage.setItem('taskearn_last_user', auth.user.username);
    await bootstrapConnectedSession();
    initApp();
    return;
  } catch (apiError) {
    showInlineError(errEl, apiError, 'Đăng nhập thất bại.');
    return;
  }
}


document.getElementById('btnRegister').addEventListener('click', doRegister);

async function doRegister() {
  const name     = document.getElementById('regName').value.trim();
  const phone    = document.getElementById('regPhone').value.trim();
  const email    = document.getElementById('regEmail') ? document.getElementById('regEmail').value.trim() : '';
  const birth    = document.getElementById('regBirth').value.trim();
  const username = document.getElementById('regUsername').value.trim();
  const password = document.getElementById('regPassword').value;
  const errEl    = document.getElementById('registerError');
  const sucEl    = document.getElementById('registerSuccess');

  errEl.style.display = 'none'; sucEl.style.display = 'none';

  if (!name || !phone || !birth || !username || !password) {
    errEl.textContent = 'Vui lòng điền đầy đủ thông tin bắt buộc, bao gồm số điện thoại.';
    errEl.style.display = 'block'; return;
  }
  if (!isValidVietnamMobile(phone)) {
    errEl.textContent = 'Số điện thoại không hợp lệ. Hãy nhập số di động Việt Nam dạng 0xxxxxxxxx hoặc +84xxxxxxxxx.';
    errEl.style.display = 'block'; return;
  }
  const normalizedPhone = normalizeVietnamPhone(phone);
  // Validate name: letters and spaces only (unicode letters)
  try {
    const nameOk = /^[\p{L}\s]+$/u.test(name);
    if (!nameOk) { errEl.textContent = 'Họ và tên chỉ được chứa chữ cái và khoảng trắng.'; errEl.style.display='block'; return; }
  } catch(e) {
    // fallback simple latin check
    if (!/^[A-Za-z\s]+$/.test(name)) { errEl.textContent = 'Họ và tên chỉ được chứa chữ cái và khoảng trắng.'; errEl.style.display='block'; return; }
  }
  // Validate birth: must be year and age >= 18
  const by = parseInt(birth,10);
  const thisYear = new Date().getFullYear();
  if (!by || by < 1900 || by > thisYear) { errEl.textContent = 'Năm sinh không hợp lệ.'; errEl.style.display='block'; return; }
  if (thisYear - by < 18) { errEl.textContent = 'Bạn phải từ 18 tuổi trở lên để đăng ký.'; errEl.style.display='block'; return; }
  // Username must not equal password
  if (username === password) { errEl.textContent = 'Tên đăng nhập và mật khẩu không được giống nhau.'; errEl.style.display='block'; return; }
  // Strong password: min 8, uppercase, lowercase, digit, special
  const pwdRe = /(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\da-zA-Z]).{8,}/;
  if (!pwdRe.test(password)) { errEl.textContent = 'Mật khẩu ít nhất 8 ký tự, có chữ hoa, chữ thường, chữ số và ký tự đặc biệt.'; errEl.style.display='block'; return; }
  try {
    await loadSystemConfig();
    await apiRequest('/api/auth/register', {
      method: 'POST',
      headers: {},
      body: JSON.stringify({ username, password, name, phone: normalizedPhone, birth, email }),
    });
    sucEl.textContent = 'Đăng ký thành công! Bạn có thể đăng nhập ngay bây giờ.';
    sucEl.style.display = 'block';
    setTimeout(() => {
      document.getElementById('loginUsername').value = username;
      showScreen('loginScreen');
    }, 2000);
    return;
  } catch (apiError) {
    showInlineError(errEl, apiError, 'Không thể đăng ký.');
    return;
  }
}

function resetUiAfterLogout() {
  document.body.classList.remove('modal-open', 'sidebar-mobile-open', 'admin-mode', 'mobile-task-sheet-open');
  document.querySelectorAll('.modal-overlay, .logout-confirm-overlay, .withdraw-modal-overlay, .mobile-work-sheet-overlay').forEach(el => {
    el.classList.remove('show', 'active');
    el.style.display = 'none';
  });
  const nav = document.getElementById('bottomNav');
  if (nav) {
    nav.classList.remove('admin-bottom-nav');
    nav.style.display = '';
  }
  const chatWidget = document.getElementById('supportChatWidget');
  if (chatWidget) chatWidget.remove();
  state.sidebarOpen = false;
  try { applySidebarState(); } catch (e) {}
}

function requestLogout() {
  showModalOverlay('logoutConfirmOverlay');
}

function closeLogoutConfirm(event) {
  if (event && event.target !== document.getElementById('logoutConfirmOverlay')) return;
  closeLogoutConfirmDirect();
}

function closeLogoutConfirmDirect() {
  hideModalOverlay('logoutConfirmOverlay');
}

function confirmLogout() {
  closeLogoutConfirmDirect();
  doLogout();
}

function doLogout() {
  // Stop polling
  if (pollingIntervalId) {
    clearInterval(pollingIntervalId);
    pollingIntervalId = null;
  }
  clearSessionState();
  state.currentUser = null;
  state.tasks = [];
  state.balance = 0;
  state.totalWithdrawn = 0;
  state.weeklyEarning = 0;
  state.totalIncome = 0;
  state.supportChatOpen = false;
  state.supportConversation = null;
  state.supportAdminList = [];
  state.supportAdminActiveId = null;
  clearAuthInlineErrors();
  resetUiAfterLogout();
  syncModalOpenState();
  showScreen('loginScreen');
  showToast('info', '👋 Đã đăng xuất', 'Hẹn gặp lại bạn!');
}

// ── App init ──────────────────────────────────────────
// Polling interval ID (để có thể stop)
let pollingIntervalId = null;
let userSnapshotRefreshInFlight = false;

async function refreshUserSnapshotWithNotifications() {
  if (!getAuthToken() || isAdminUser() || userSnapshotRefreshInFlight) return;
  userSnapshotRefreshInFlight = true;
  try {
    const previousBalance = state.balance;
    const previousTasks = state.tasks.map(task => Object.assign({}, task));
    await loadUserSnapshotFromApi();
    notifyUserSnapshotChanges(previousBalance, previousTasks);
    updateStats();
    renderActivityLog();
    renderSidebar();
    if (state.activeView === 'profile') renderProfile();
    await refreshSupportChat(false);
  } finally {
    userSnapshotRefreshInFlight = false;
  }
}

// Start auto-refresh data.
function startDataPolling() {
  if (pollingIntervalId) clearInterval(pollingIntervalId);
  
  pollingIntervalId = setInterval(async () => {
    if (!getAuthToken()) return; // Stop if logged out
    try {
      await refreshUserSnapshotWithNotifications();
      if (isAdminUser() && state.activeAdminTab === 'support') {
        const replyDraft = String(document.getElementById('adminSupportReply')?.value || '').trim();
        await adminLoadSupportConversations(!replyDraft);
      }
    } catch (err) {
      console.log('Polling refresh skipped:', err.message);
    }
  }, 10000); // 10 seconds
}


async function claimMilestoneBonus(clickedBtn) {
  if (isAdminUser()) {
    showToast('warning', 'Không thể nhận thưởng', 'Tài khoản admin không dùng chức năng nhận thưởng.');
    return;
  }

  const buttons = Array.from(document.querySelectorAll('.milestone-claim-btn'));
  const activeButtons = buttons.length ? buttons : (clickedBtn ? [clickedBtn] : []);
  activeButtons.forEach(b => {
    b.disabled = true;
    b.dataset.oldText = b.textContent;
    b.textContent = 'Đang cộng thưởng...';
  });

  try {
    const result = await apiRequest('/api/users/me/claim-milestone', { method: 'POST', headers: {} });
    const bonus = Number(result?.milestoneBonus || MILESTONE_BONUS);

    if (result && result.user) {
      state.balance = Math.max(0, Number(result.user.balance || 0));
      state.totalIncome = Math.max(0, Number(result.user.totalIncome || 0));
      state.totalWithdrawn = Math.max(0, Number(result.user.totalWithdrawn || 0));
      state.milestoneBonusesClaimed = Array.isArray(result.user.milestoneBonusesClaimed)
        ? result.user.milestoneBonusesClaimed.map(Number)
        : [MILESTONE_TASK_COUNT];
    }

    await loadUserSnapshotFromApi();
    updateStats();
    renderSidebar();
    renderProfile();
    showToast('success', 'Đã nhận thưởng', `Đã cộng ${formatMoney(bonus)} vào số dư tài khoản của bạn.`);
  } catch (error) {
    activeButtons.forEach(b => {
      b.disabled = false;
      b.textContent = b.dataset.oldText || 'Nhận thưởng';
    });
    showToast('error', 'Không nhận được thưởng', error.message || 'Vui lòng thử lại.');
  }
}

function initApp() {
  showScreen('appScreen');
  restoreSidebarPreference();
  renderSidebar();
  renderTaskCards();
  renderActivityLog();
  updateStats();
  renderAdminPanel();
  // default view
  switchView(state.activeView || 'home');
  // Greeting
  document.getElementById('greetingName').textContent =
    `${getGreeting()}, ${(state.currentUser.name || state.currentUser.username || 'bạn').split(' ').pop()}`;
  // Animate balance
  animateNumber('statBalance', state.balance, formatMoney);
  const topBarTitle = document.getElementById('topbarBalance'); if (topBarTitle) topBarTitle.textContent = formatMoney(state.balance);
  ensureSupportChatWidget();
  refreshSupportChat(false).catch(err => console.log('Support chat init skipped:', err.message));
  // Start auto-polling to get updates from admin approvals
  startDataPolling();
}

// Render admin panel controls (users, submissions)
function renderAdminPanel() {
  const panel = document.getElementById('adminPanel');
  if (!panel) return;
  const hero = document.querySelector('.hero-layout');
  const titles = document.querySelectorAll('.section-title');
  const tasksGrid = document.getElementById('tasksGrid');
  const activityLog = document.querySelector('.activity-log');
  const faq = document.querySelector('.faq-list');
  const siteFooter = document.querySelector('.site-footer');
  if (isAdminUser()) {
    panel.style.display = 'block';
    panel.innerHTML = `
      <section class="admin-shell">
        <div class="admin-shell-head">
          <div>
            <div class="admin-shell-eyebrow">MMO PRO · ADMIN CONTROL CENTER</div>
            <h2>Quản trị hệ thống</h2>
          </div>
        </div>
        <div class="admin-tabs" id="adminTabsNav">
          <button class="admin-tab-btn active" data-tab="overview" onclick="showAdminTab('overview')">Tổng quan</button>
          <button class="admin-tab-btn" data-tab="submissions" onclick="adminOpenSubmissionsEntry()">Kiểm duyệt đơn</button>
          <button class="admin-tab-btn" data-tab="tasks" onclick="showAdminTab('tasks')">Nhiệm vụ</button>
          <button class="admin-tab-btn" data-tab="users" onclick="showAdminTab('users')">Người dùng</button>
          <button class="admin-tab-btn" data-tab="withdrawals" onclick="showAdminTab('withdrawals')">Yêu cầu rút</button>
          <button class="admin-tab-btn" data-tab="transactions" onclick="showAdminTab('transactions')">Lịch sử giao dịch</button>
          <button class="admin-tab-btn" data-tab="support" onclick="showAdminTab('support')">Hỗ trợ</button>
        </div>
        <div id="adminTabContent" class="admin-tab-content"></div>
      </section>
    `;
    if (hero) hero.style.display = 'none';
    titles.forEach(el => el.style.display = 'none');
    if (tasksGrid) tasksGrid.style.display = 'none';
    if (activityLog) activityLog.style.display = 'none';
    if (faq) faq.style.display = 'none';
    if (siteFooter) siteFooter.style.display = 'none';
    showAdminTab('overview');
  } else {
    panel.style.display = 'none';
    if (hero) hero.style.display = '';
    titles.forEach(el => el.style.display = '');
    if (tasksGrid) tasksGrid.style.display = '';
    if (activityLog) activityLog.style.display = '';
    if (faq) faq.style.display = '';
    if (siteFooter) siteFooter.style.display = '';
  }
}

let adminSubmissionImageIndex = {};
let adminSubmissionImageMap = {};

function renderAdminTaskGroup(title, tasks, type) {
  const rows = tasks.map(task => `
    <div class="admin-task-row ${task.isActive === false ? 'is-paused' : ''}">
      <div class="admin-task-main">
        <div class="admin-task-icon ${escapeHtml(task.iconClass || 'custom')}">${escapeHtml(task.icon || '📋')}</div>
        <div>
          <div class="admin-task-title">${escapeHtml(task.name)} <span class="admin-task-id">${escapeHtml(task.id)}</span> <span class="admin-task-state ${task.isActive === false ? 'paused' : 'active'}">${task.isActive === false ? 'Tạm dừng' : 'Đang chạy'}</span></div>
          <div class="admin-task-desc">${escapeHtml(task.desc || '')}</div>
          <div class="admin-task-meta">${type === 'basic' ? 'Cơ bản: mỗi user chỉ được duyệt 1 lần theo nhóm' : 'Nâng cao: có thể đặt giới hạn riêng'} · Nhóm: ${escapeHtml(getBasicCategoryLabel(task.category))}</div>
        </div>
      </div>
      <div class="admin-task-actions">
        <div class="admin-task-reward">${formatMoney(Number(task.reward || 0))}</div>
        <button class="btn-secondary" onclick="adminEditTask('${escapeHtml(task.id)}')">Sửa</button>
        <button class="${task.isActive === false ? 'btn-secondary' : 'btn-danger'}" onclick="adminSetTaskActive('${escapeHtml(task.id)}', ${task.isActive === false ? 'true' : 'false'})">${task.isActive === false ? 'Tiếp tục' : 'Tạm dừng'}</button>
      </div>
    </div>
  `).join('');
  return `
    <section class="admin-section-block">
      <div class="admin-section-head">
        <h3>${escapeHtml(title)}</h3>
        <span>${tasks.length} nhiệm vụ</span>
      </div>
      <div class="admin-task-list">${rows || '<div class="admin-empty">Chưa có nhiệm vụ</div>'}</div>
    </section>
  `;
}

function groupBySubmissionDate(rows) {
  return rows.reduce((acc, row) => {
    const key = new Date(row.submittedAt || row.createdAt || Date.now()).toLocaleDateString('vi-VN', { weekday:'long', day:'2-digit', month:'2-digit', year:'numeric' });
    if (!acc[key]) acc[key] = [];
    acc[key].push(row);
    return acc;
  }, {});
}

function getSubmissionDateKey(row) {
  const d = new Date(row?.submittedAt || row?.createdAt || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isSubmissionType(row, type) {
  return type === 'basic' ? row?.isBasicTask !== false : row?.isBasicTask === false;
}

function renderAdminSubmissionReviewColumn(title, items, type, dateKey) {
  const pendingInDate = items.filter(row => row.status === 'pending' && getSubmissionDateKey(row) === dateKey);
  const empty = type === 'basic' ? 'Chưa có đơn cơ bản trong ngày này.' : 'Chưa có đơn VIP trong ngày này.';
  return `
    <section class="admin-review-column ${escapeHtml(type)}">
      <div class="admin-review-column-head">
        <div>
          <h4>${escapeHtml(title)}</h4>
          <span>${items.length} đơn · ${pendingInDate.length} chờ duyệt trong ngày</span>
        </div>
        <button class="btn-confirm btn-mini admin-bulk-approve-btn" type="button" onclick="adminApproveTodaySubmissions('${escapeHtml(type)}', '${escapeHtml(dateKey)}')" ${pendingInDate.length ? '' : 'disabled'}>
          Duyệt tất cả ngày này
        </button>
      </div>
      <div class="admin-submissions-grid">${items.length ? items.map(renderAdminSubmissionCard).join('') : `<div class="admin-empty">${empty}</div>`}</div>
    </section>`;
}

function renderAdminSubmissionDateGroup(date, items) {
  const dateKey = getSubmissionDateKey(items[0]);
  const basicItems = items.filter(row => isSubmissionType(row, 'basic'));
  const vipItems = items.filter(row => isSubmissionType(row, 'vip'));
  return `
    <section class="admin-date-group">
      <div class="admin-date-title">${escapeHtml(date)} <span>${items.length} đơn</span></div>
      <div class="admin-submission-review-columns">
        ${renderAdminSubmissionReviewColumn('Duyệt nhiệm vụ cơ bản', basicItems, 'basic', dateKey)}
        ${renderAdminSubmissionReviewColumn('Duyệt nhiệm vụ VIP', vipItems, 'vip', dateKey)}
      </div>
    </section>`;
}

function getAdminSubmissionSortWeight(row) {
  const status = String(row?.status || '').toLowerCase();
  if (status === 'pending') return 0;
  if (status === 'rejected') return 1;
  if (status === 'approved') return 2;
  return 3;
}
function sortAdminSubmissions(rows) {
  return [...(rows || [])].sort((a, b) => {
    const wa = getAdminSubmissionSortWeight(a);
    const wb = getAdminSubmissionSortWeight(b);
    if (wa !== wb) return wa - wb;
    return getTimeValue(b.submittedAt || b.createdAt) - getTimeValue(a.submittedAt || a.createdAt);
  });
}

function renderAdminSubmissionCard(r) {
  const task = getTaskById(r.taskId) || { name: r.taskId, reward: r.rewardAmount || 0 };
  const screenshots = r.screenshots || [];
  adminSubmissionImageMap[r._id] = screenshots;
  if (adminSubmissionImageIndex[r._id] == null) adminSubmissionImageIndex[r._id] = 0;
  const idx = Math.min(adminSubmissionImageIndex[r._id], Math.max(screenshots.length - 1, 0));
  const currentImage = screenshots[idx];
  const st = getStatusLabel(r.status);
  const imageHtml = screenshots.length ? `
    <div class="admin-proof-carousel">
      <button class="carousel-arrow left" type="button" onclick="adminChangeSubmissionImage('${r._id}', -1)" ${screenshots.length <= 1 ? 'disabled' : ''}>‹</button>
      <a id="adminProofImageLink-${r._id}" class="admin-proof-image-link" href="${escapeHtml(currentImage)}" target="_blank" rel="noopener noreferrer">
        <img id="adminProofImage-${r._id}" src="${escapeHtml(currentImage)}" alt="Anh minh chung" />
      </a>
      <button class="carousel-arrow right" type="button" onclick="adminChangeSubmissionImage('${r._id}', 1)" ${screenshots.length <= 1 ? 'disabled' : ''}>›</button>
      <div class="carousel-counter" id="adminProofCounter-${r._id}">${idx + 1}/${screenshots.length}</div>
    </div>` : '<div class="admin-no-proof">Chưa có ảnh minh chứng</div>';
  const canApprove = r.status === 'pending';
  const canReject = r.status === 'pending' || r.status === 'approved' || r.status === 'rejected';
  const rejectLabel = r.status === 'approved' ? 'Thu hồi & từ chối' : (r.status === 'rejected' ? 'Sửa lý do' : 'Từ chối');
  return `<div class="admin-submission-card status-${escapeHtml(r.status || 'unknown')}" data-status="${escapeHtml(r.status || 'unknown')}">
    <div class="admin-submission-header">
      <div>
        <div class="admin-submission-title">${escapeHtml(task.name)}</div>
        <div class="admin-submission-meta">${new Date(r.submittedAt).toLocaleString('vi-VN')}</div>
        <div class="admin-submission-meta">Người nộp: ${escapeHtml(r.name || 'N/A')} — ${escapeHtml(r.phone || 'N/A')}</div>
        <div class="admin-submission-meta">Tài khoản: ${escapeHtml(r.username || '')}</div>
        <div class="admin-submission-meta">Nhóm: ${escapeHtml(getBasicCategoryLabel(r.taskCategory || task.category))} · ${r.isBasicTask ? 'Cơ bản' : 'Nâng cao'}</div>
      </div>
      <span class="task-status ${st.cls}">${st.label}</span>
    </div>
    ${imageHtml}
    ${r.rejectionReason ? `<div class="admin-warning-note">${escapeHtml(r.rejectionReason)}</div>` : ''}
    <div class="admin-submission-actions">
      <button class="btn-confirm" onclick="adminApproveSubmission('${r._id}')" ${!canApprove ? 'disabled' : ''}>Duyệt</button>
      <button class="btn-danger" onclick="adminRejectSubmission('${r._id}', '${r.status}')" ${!canReject ? 'disabled' : ''}>${rejectLabel}</button>
    </div>
  </div>`;
}

function adminChangeSubmissionImage(id, delta) {
  const images = adminSubmissionImageMap[id] || [];
  if (!images.length) return;
  const next = (adminSubmissionImageIndex[id] || 0) + delta;
  adminSubmissionImageIndex[id] = (next + images.length) % images.length;
  const img = document.getElementById(`adminProofImage-${id}`);
  const link = document.getElementById(`adminProofImageLink-${id}`);
  const counter = document.getElementById(`adminProofCounter-${id}`);
  if (img) img.src = images[adminSubmissionImageIndex[id]];
  if (link) link.href = images[adminSubmissionImageIndex[id]];
  if (counter) counter.textContent = `${adminSubmissionImageIndex[id] + 1}/${images.length}`;
}

function showAdminTab(tab) {
  state.activeAdminTab = tab || 'overview';
  if (state.activeView !== 'home') switchView('home');
  renderBottomNav();
  closeMobileSidebarIfNeeded();
  const cont = document.getElementById('adminTabContent');
  if (!cont) return;
  document.querySelectorAll('.admin-tab-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tab));
  document.querySelectorAll('.sidebar-nav .nav-item').forEach(n => n.classList.remove('active'));
  const navMap = {
    overview: 'navAdminOverview', submissions: 'navAdminSubmissions', tasks: 'navAdminTasks', users: 'navAdminUsers', withdrawals: 'navAdminWithdrawals', transactions: 'navAdminTransactions', support: 'navAdminSupport'
  };
  const activeNav = document.getElementById(navMap[tab]); if (activeNav) activeNav.classList.add('active');

  if (tab === 'overview') {
    cont.innerHTML = '<div class="admin-empty">Đang tải dữ liệu tổng quan...</div>';
    Promise.all([
      apiRequest('/api/users', { method: 'GET', headers: {} }),
      apiRequest('/api/submissions', { method: 'GET', headers: {} }),
      apiRequest('/api/withdrawals', { method: 'GET', headers: {} }),
      apiRequest('/api/transactions', { method: 'GET', headers: {} })
    ]).then(([users, submissions, withdrawals, transactions]) => {
      const pendingSubs = submissions.filter(r => r.status === 'pending');
      const approvedSubs = submissions.filter(r => r.status === 'approved');
      const pendingWd = withdrawals.filter(r => r.status === 'pending');
      const paidWd = withdrawals.filter(r => r.status === 'paid');
      const totalHold = pendingWd.reduce((sum, r) => sum + Number(r.amount || 0), 0);
      const paidAmount = paidWd.reduce((sum, r) => sum + Number(r.amount || 0), 0);
      const recentSubs = pendingSubs.slice(0, 4).map(renderAdminSubmissionCard).join('') || '<div class="admin-empty">Không có đơn chờ duyệt.</div>';
      const withdrawalCards = pendingWd.slice(0, 4).map(renderAdminWithdrawalCard).join('') || '<div class="admin-empty">Không có yêu cầu rút tiền chờ xử lý.</div>';
      const transactionRows = renderAdminTransactionsTable(transactions.slice(0, 8));
      cont.innerHTML = `
        <div class="admin-kpi-grid">
          <div class="admin-kpi-card"><span>Tổng người dùng</span><strong>${users.length}</strong><small>${users.filter(u => !u.banned).length} đang hoạt động</small></div>
          <div class="admin-kpi-card"><span>Đơn chờ duyệt</span><strong>${pendingSubs.length}</strong><small>${approvedSubs.length} đơn đã duyệt</small></div>
          <div class="admin-kpi-card"><span>Rút tiền chờ xử lý</span><strong>${pendingWd.length}</strong><small>Tạm giữ ${formatMoney(totalHold)}</small></div>
          <div class="admin-kpi-card"><span>Tổng đã chi trả</span><strong>${formatMoney(paidAmount)}</strong><small>${paidWd.length} lệnh đã hoàn tất</small></div>
        </div>
        <div class="admin-overview-grid">
          <section class="admin-overview-panel">
            <div class="admin-section-head"><h3>Đơn chờ duyệt gần nhất</h3><span>${pendingSubs.length} đơn</span></div>
            <div class="admin-submissions-grid">${recentSubs}</div>
          </section>
          <section class="admin-overview-panel">
            <div class="admin-section-head"><h3>Yêu cầu rút tiền cần xử lý</h3><span>${pendingWd.length} yêu cầu</span></div>
            <div class="admin-submissions-grid">${withdrawalCards}</div>
          </section>
        </div>
        <section class="admin-overview-panel">
          <div class="admin-section-head"><h3>Giao dịch gần đây</h3><span>${transactions.length} bản ghi</span></div>
          ${transactionRows}
        </section>
      `;
    }).catch(error => {
      cont.innerHTML = `<div class="admin-empty" style="color:var(--danger)">${escapeHtml(error.message)}</div>`;
    });
    return;
  }

  if (tab === 'tasks') {
    const activeTasks = TASK_LIST.filter(t => t && t.isActive !== false);
    const pausedTasks = TASK_LIST.filter(t => t && t.isActive === false);
    const basicTasks = activeTasks.filter(isBasicTask);
    const advancedTasks = activeTasks.filter(t => !isBasicTask(t));
    cont.innerHTML = `
      <div class="admin-toolbar">
        <div><h3>Quản lý nhiệm vụ</h3><p style="color:var(--text-muted);font-size:13px">Chia rõ nhiệm vụ cơ bản và nâng cao để hạn chế sai sót khi vận hành.</p></div>
        <button class="btn-secondary" onclick="adminAddTask()">Thêm nhiệm vụ</button>
      </div>
      ${renderAdminTaskGroup('Nhiệm vụ cơ bản', basicTasks, 'basic')}
      ${renderAdminTaskGroup('Nhiệm vụ nâng cao', advancedTasks, 'advanced')}
      ${renderAdminTaskGroup('Nhiệm vụ tạm dừng', pausedTasks, 'paused')}
    `;
    return;
  }

  if (tab === 'users') {
    cont.innerHTML = `
      <div class="admin-toolbar">
        <input id="adminUserSearch" placeholder="Tìm theo tên / username / email / sđt" />
        <button class="btn-secondary" onclick="adminSearchUsers()">Tìm</button>
        <button class="btn-secondary" onclick="adminCreateUser()">Thêm người dùng</button>
      </div>
      <div id="adminUsersList">Đang tải...</div>
    `;
    const input = document.getElementById('adminUserSearch');
    if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') adminSearchUsers(); });
    adminSearchUsers();
    return;
  }

  if (tab === 'submissions') {
    cont.innerHTML = '<div class="admin-empty">Đang tải đơn kiểm duyệt...</div>';
    apiRequest('/api/submissions', { method: 'GET', headers: {} })
      .then(rows => {
        if (!rows.length) { cont.innerHTML = '<div class="admin-empty">Chưa có đơn nào từ người dùng</div>'; return; }
        rows = sortAdminSubmissions(rows);
        adminSubmissionImageMap = {};
        const grouped = groupBySubmissionDate(rows);
        cont.innerHTML = `
          <div class="admin-kpi-grid compact">
            <div class="admin-kpi-card"><span>Tổng đơn</span><strong>${rows.length}</strong><small>Toàn bộ lịch sử</small></div>
            <div class="admin-kpi-card"><span>Chờ duyệt</span><strong>${rows.filter(r => r.status === 'pending').length}</strong><small>Cần xử lý ngay</small></div>
            <div class="admin-kpi-card"><span>Đã duyệt</span><strong>${rows.filter(r => r.status === 'approved').length}</strong><small>Đơn hợp lệ</small></div>
            <div class="admin-kpi-card"><span>Từ chối</span><strong>${rows.filter(r => r.status === 'rejected').length}</strong><small>Cần theo dõi lý do</small></div>
          </div>
          ${Object.entries(grouped).map(([date, items]) => renderAdminSubmissionDateGroup(date, items)).join('')}
        `;
      })
      .catch(error => { cont.innerHTML = `<div style="color:var(--danger)">${escapeHtml(error.message)}</div>`; });
    return;
  }

  if (tab === 'withdrawals') {
    cont.innerHTML = '<div class="admin-empty">Đang tải yêu cầu rút tiền...</div>';
    apiRequest('/api/withdrawals', { method: 'GET', headers: {} })
      .then(rows => {
        if (!rows.length) { cont.innerHTML = '<div class="admin-empty">Chưa có yêu cầu rút tiền</div>'; return; }
        const pending = rows.filter(r => r.status === 'pending');
        const paid = rows.filter(r => r.status === 'paid');
        const rejected = rows.filter(r => r.status === 'rejected');
        cont.innerHTML = `
          <div class="admin-kpi-grid compact">
            <div class="admin-kpi-card"><span>Pending</span><strong>${pending.length}</strong><small>Tạm giữ ${formatMoney(pending.reduce((s,r)=>s+Number(r.amount||0),0))}</small></div>
            <div class="admin-kpi-card"><span>Đã thanh toán</span><strong>${paid.length}</strong><small>${formatMoney(paid.reduce((s,r)=>s+Number(r.amount||0),0))}</small></div>
            <div class="admin-kpi-card"><span>Từ chối</span><strong>${rejected.length}</strong><small>Cần theo dõi lý do</small></div>
          </div>
          <div class="admin-submissions-grid">${rows.map(renderAdminWithdrawalCard).join('')}</div>
        `;
      })
      .catch(error => cont.innerHTML = `<div class="admin-empty" style="color:var(--danger)">${escapeHtml(error.message)}</div>`);
    return;
  }

  if (tab === 'transactions') {
    cont.innerHTML = '<div class="admin-empty">Đang tải giao dịch...</div>';
    apiRequest('/api/transactions', { method: 'GET', headers: {} })
      .then(rows => {
        cont.innerHTML = `
          <div class="admin-toolbar"><div><h3>Lịch sử giao dịch</h3><p style="color:var(--text-muted);font-size:13px">Theo dõi toàn bộ thay đổi số dư, bonus và các yêu cầu rút tiền.</p></div></div>
          ${renderAdminTransactionsTable(rows)}
        `;
      })
      .catch(error => cont.innerHTML = `<div class="admin-empty" style="color:var(--danger)">${escapeHtml(error.message)}</div>`);
    return;
  }

  if (tab === 'support') {
    cont.innerHTML = '<div class="admin-empty">Đang tải tin nhắn hỗ trợ...</div>';
    adminLoadSupportConversations(true)
      .catch(error => cont.innerHTML = `<div class="admin-empty" style="color:var(--danger)">${escapeHtml(error.message)}</div>`);
    return;
  }
}

// Admin: search users and render list
function adminSearchUsers() {
  const q = (document.getElementById('adminUserSearch') || {}).value || '';
  const listEl = document.getElementById('adminUsersList'); if (!listEl) return;
  listEl.innerHTML = 'Đang tìm...';
  const url = '/api/users' + (q.trim() ? ('?search=' + encodeURIComponent(q.trim())) : '');
  apiRequest(url, { method: 'GET', headers: {} })
    .then(users => {
      if (!users || !users.length) return listEl.innerHTML = '<div class="admin-empty">Không tìm thấy người dùng</div>';
      const rows = users.map(u => {
        const banned = u.banned ? '<span class="status-chip rejected">Đã khóa</span>' : '<span class="status-chip done">Đang hoạt động</span>';
        return `<article class="admin-user-card">
          <div class="admin-user-head">
            <div>
              <h4>${escapeHtml(u.name || u.username)}</h4>
              <div class="admin-submission-meta">@${escapeHtml(u.username)} · ${escapeHtml(u.phone || 'Chưa cập nhật SĐT')}</div>
            </div>
            ${banned}
          </div>
          <div class="admin-user-stats">
            <div><span>Số dư</span><strong>${formatMoney(u.balance || 0)}</strong></div>
            <div><span>Đã rút</span><strong>${formatMoney(u.totalWithdrawn || 0)}</strong></div>
            <div><span>Đơn hoàn thành</span><strong>${u.completedTasksCount || 0}</strong></div>
            <div><span>Từ chối</span><strong>${u.rejectedTasksCount || 0}</strong></div>
          </div>
          <div class="admin-user-actions">
            <button class="btn-secondary" onclick="adminEditUser('${u.username}')">Sửa</button>
            <button class="btn-secondary" onclick="adminToggleBan('${u.username}')">Khóa/Mở</button>
            <button class="btn-danger" onclick="adminDeleteUser('${u.username}')">Xóa</button>
          </div>
        </article>`;
      }).join('');
      listEl.innerHTML = `<div class="admin-user-grid">${rows}</div>`;
    })
    .catch(err => { listEl.innerHTML = `<div class="admin-empty" style="color:var(--danger)">${err.message}</div>`; });
}

// Admin user actions
function adminCreateUser() {
  adminOpenModal({ type: 'user', mode: 'create' });
}
function adminEditUser(username) {
  adminOpenModal({ type: 'user', mode: 'edit', username });
}
function adminDeleteUser(username) {
  if (!confirm('Xóa người dùng?')) return;
  apiRequest(`/api/users/${encodeURIComponent(username)}`, { method: 'DELETE', headers: {} })
    .then(() => showAdminTab('users'))
    .catch(error => alert(getFriendlyErrorMessage(error)));
}
function adminToggleBan(username) {
  apiRequest(`/api/users/${encodeURIComponent(username)}/ban`, { method: 'PATCH', headers: {} })
    .then(() => showAdminTab('users'))
    .catch(error => alert(getFriendlyErrorMessage(error)));
}

// Admin submission actions: approve/reject and update user state
function adminApproveSubmission(submissionId) {
  apiRequest(`/api/submissions/${encodeURIComponent(submissionId)}/approve`, { method: 'POST', headers: {} })
    .then(res => {
      showToast('success', 'Duyệt đơn', 'Đã duyệt đơn và cập nhật số dư người dùng');
      refreshAdminSubmissionUi();
    })
    .catch(error => showToast('error', 'Lỗi', getFriendlyErrorMessage(error, 'Không thể duyệt đơn')));
}

async function adminApproveTodaySubmissions(type, dateKey) {
  const label = type === 'basic' ? 'nhiệm vụ cơ bản' : 'nhiệm vụ VIP';
  try {
    const rows = await apiRequest('/api/submissions', { method: 'GET', headers: {} });
    const targets = (rows || []).filter(row =>
      row.status === 'pending' &&
      getSubmissionDateKey(row) === dateKey &&
      isSubmissionType(row, type)
    );
    if (!targets.length) {
      showToast('info', 'Không có đơn', `Không có đơn ${label} đang chờ duyệt trong ngày này.`);
      return;
    }
    const ok = confirm(`Duyệt ${targets.length} đơn ${label} đang chờ duyệt trong ngày ${dateKey}?`);
    if (!ok) return;
    for (const row of targets) {
      await apiRequest(`/api/submissions/${encodeURIComponent(row._id)}/approve`, { method: 'POST', headers: {} });
    }
    showToast('success', 'Duyệt tất cả', `Đã duyệt ${targets.length} đơn ${label} trong ngày ${dateKey}.`);
    refreshAdminSubmissionUi();
  } catch (error) {
    showToast('error', 'Lỗi', getFriendlyErrorMessage(error, 'Không thể duyệt tất cả đơn trong ngày này.'));
  }
}

function adminRejectSubmission(submissionId, currentStatus = 'pending') {
  const message = currentStatus === 'approved'
    ? 'Đơn này đã được duyệt. Khi từ chối lại, hệ thống sẽ trừ lại tiền đã cộng cho user. Nhập lý do từ chối:'
    : currentStatus === 'rejected'
      ? 'Đơn này đã bị từ chối. Nhập lý do mới để cập nhật cho user:'
      : 'Nhập lý do từ chối đơn này:';
  const reason = prompt(message + '\n\nCó thể để trống nếu không muốn nhập lý do.');
  if (reason === null) return;
  apiRequest(`/api/submissions/${encodeURIComponent(submissionId)}/reject`, { method: 'POST', headers: {}, body: JSON.stringify({ reason: String(reason || '').trim() }) })
    .then(res => {
      const reversed = Number(res?.reversedAmount || 0);
      const msg = reversed > 0
        ? `Đơn đã bị từ chối và đã trừ lại ${formatMoney(reversed)} từ số dư user.`
        : 'Đơn đã được từ chối và lý do đã hiển thị cho user.';
      showToast('success', 'Từ chối đơn', msg);
      refreshAdminSubmissionUi();
    })
    .catch(err => showToast('error', 'Lỗi', getFriendlyErrorMessage(err, 'Không thể từ chối đơn')));
}


function renderAdminWithdrawalCard(item) {
  const status = item.status === 'paid' ? { label: 'Đã thanh toán', cls: 'done' } : item.status === 'rejected' ? { label: 'Đã từ chối', cls: 'rejected' } : { label: 'Chờ xử lý', cls: 'reviewing' };
  const canAction = item.status === 'pending';
  return `<article class="admin-submission-card admin-withdraw-card">
    <div class="admin-submission-header">
      <div>
        <div class="admin-submission-title">${escapeHtml(item.username)}</div>
        <div class="admin-submission-meta">${formatMoney(item.amount || 0)} · ${escapeHtml(item.bankName || '')}</div>
        <div class="admin-submission-meta">${escapeHtml(item.bankAccount || '')} — ${escapeHtml(item.accountHolder || '')}</div>
        <div class="admin-submission-meta">${new Date(item.createdAt).toLocaleString('vi-VN')}</div>
      </div>
      <span class="task-status ${status.cls}">${status.label}</span>
    </div>
    ${item.adminNote ? `<div class="admin-warning-note">${escapeHtml(item.adminNote)}</div>` : ''}
    <div class="admin-submission-actions">
      <button class="btn-confirm" onclick="adminMarkWithdrawalPaid('${item._id}')" ${!canAction ? 'disabled' : ''}>Đã chuyển</button>
      <button class="btn-danger" onclick="adminRejectWithdrawal('${item._id}')" ${!canAction ? 'disabled' : ''}>Từ chối</button>
    </div>
  </article>`;
}
function renderAdminTransactionsTable(rows) {
  if (!rows || !rows.length) return '<div class="admin-empty">Chưa có giao dịch.</div>';
  const body = rows.map(r => `<tr>
      <td>${new Date(r.createdAt).toLocaleString('vi-VN')}</td>
      <td>${escapeHtml(r.username || '-')}</td>
      <td>${escapeHtml(r.type || '-')}</td>
      <td class="${Number(r.amount||0) >= 0 ? 'pos' : 'neg'}">${Number(r.amount||0) >= 0 ? '+' : ''}${formatMoney(Number(r.amount || 0))}</td>
      <td>${escapeHtml(r.status || '-')}</td>
      <td>${escapeHtml(r.note || '')}</td>
    </tr>`).join('');
  return `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Thời gian</th><th>User</th><th>Loại</th><th>Số tiền</th><th>Trạng thái</th><th>Ghi chú</th></tr></thead><tbody>${body}</tbody></table></div>`;
}
function adminMarkWithdrawalPaid(id) {
  apiRequest(`/api/withdrawals/${encodeURIComponent(id)}/paid`, { method: 'POST', headers: {}, body: JSON.stringify({ note: 'Đã chuyển khoản thủ công' }) })
    .then(() => { showToast('success', 'Đã xác nhận thanh toán', 'Yêu cầu rút tiền đã được cập nhật'); showAdminTab('withdrawals'); })
    .catch(error => showToast('error', 'Lỗi', error.message));
}
function adminRejectWithdrawal(id) {
  const reason = prompt('Nhập lý do từ chối yêu cầu rút tiền nếu cần. Có thể để trống:');
  if (reason === null) return;
  apiRequest(`/api/withdrawals/${encodeURIComponent(id)}/reject`, { method: 'POST', headers: {}, body: JSON.stringify({ reason: String(reason || '').trim() }) })
    .then(() => { showToast('success', 'Đã từ chối yêu cầu', 'Số dư đã được hoàn lại cho user'); showAdminTab('withdrawals'); })
    .catch(error => showToast('error', 'Lỗi', error.message));
}


function closeMobileSidebarIfNeeded() {
  if (window.innerWidth < 1024 && state.sidebarOpen) {
    state.sidebarOpen = false;
    applySidebarState();
  }
}

function renderBottomNav() {
  const nav = document.getElementById('bottomNav');
  if (!nav) return;

  if (isAdminUser()) {
    nav.classList.remove('admin-bottom-nav');
    nav.innerHTML = '';
    nav.style.display = 'none';
    return;
  }

  nav.classList.remove('admin-bottom-nav');
  nav.style.display = '';
  const active = document.body.classList.contains('mobile-task-sheet-open') ? 'work' : (state.activeView || 'home');
  const userItems = [
    ['work', 'fa-solid fa-briefcase', 'Công việc', "openMobileTaskSheet('basic')"],
    ['profile', 'fa-solid fa-user', 'Hồ sơ', "switchView('profile')"],
    ['withdraw', 'fa-solid fa-coins', 'Rút tiền', "openWithdrawModal()"],
    ['history', 'fa-solid fa-chart-line', 'Lịch sử', "renderActivityLog(); switchView('home'); setTimeout(()=>document.querySelector('.activity-log')?.scrollIntoView({behavior:'smooth'}),80)"],
    ['logout', 'fa-solid fa-right-from-bracket', 'Đăng xuất', 'requestLogout()'],
  ];
  nav.innerHTML = userItems.map(([view, icon, label, action]) => `
    <button type="button" class="bottom-nav-item ${active === view ? 'active' : ''} ${view === 'logout' ? 'bottom-nav-logout' : ''}" onclick="${action}">
      <span class="bottom-nav-icon"><i class="${icon}"></i></span>
      <span>${label}</span>
    </button>`).join('');
}

function updateBottomNavActive(view) {
  renderBottomNav();
}

// ── Sidebar ───────────────────────────────────────────
function applySidebarState() {
  const sb = document.getElementById('sidebar');
  const mc = document.getElementById('mainContent');
  const tg = document.getElementById('sidebarToggle');
  if (!sb || !mc || !tg) return;
  sb.classList.toggle('open', state.sidebarOpen);
  mc.classList.toggle('sidebar-open', state.sidebarOpen);
  document.body.classList.toggle('sidebar-mobile-open', state.sidebarOpen);
  tg.textContent = state.sidebarOpen ? '☰' : '☰';
  tg.classList.toggle('open', state.sidebarOpen);
  localStorage.setItem('taskearn_sidebar_open', state.sidebarOpen ? '1' : '0');
}
function syncModalOpenState() {
  const isAnyModalOpen = !!document.querySelector('.modal-overlay.show');
  document.body.classList.toggle('modal-open', isAnyModalOpen);
  const tg = document.getElementById('sidebarToggle');
  if (tg) tg.setAttribute('aria-hidden', isAnyModalOpen ? 'true' : 'false');
}
function showModalOverlay(id) {
  const overlay = document.getElementById(id);
  if (!overlay) return;
  overlay.classList.add('show');
  document.body.style.overflow = 'hidden';
  syncModalOpenState();
}
function hideModalOverlay(id) {
  const overlay = document.getElementById(id);
  if (!overlay) return;
  overlay.classList.remove('show');
  document.body.style.overflow = document.querySelector('.modal-overlay.show') ? 'hidden' : '';
  syncModalOpenState();
}
function setupModalObserver() {
  const overlays = document.querySelectorAll('.modal-overlay');
  overlays.forEach(overlay => {
    const observer = new MutationObserver(syncModalOpenState);
    observer.observe(overlay, { attributes: true, attributeFilter: ['class'] });
  });
  syncModalOpenState();
}
function restoreSidebarPreference() {
  const saved = localStorage.getItem('taskearn_sidebar_open');
  state.sidebarOpen = saved === '1' || (saved == null && window.innerWidth >= 1024);
  applySidebarState();
}
function toggleSidebar() {
  state.sidebarOpen = !state.sidebarOpen;
  applySidebarState();
}

function renderSidebarTaskShortcuts() {
  if (!Array.isArray(TASK_LIST) || !TASK_LIST.length) {
    return '<div class="sidebar-task-empty">Chưa có nhiệm vụ</div>';
  }
  const list = sortTasksForUser(TASK_LIST
    .filter(Boolean))
    .slice(0, 10);
  return list.map(task => {
    const visual = applyTaskVisual(task);
    return `
      <button class="sidebar-task-link" type="button" onclick="openSidebarTask('${escapeHtml(visual.id)}')" title="${escapeHtml(visual.name)}">
        <span class="sidebar-task-icon ${escapeHtml(visual.iconClass || visual.category || 'custom')}">${escapeHtml(visual.icon || '📋')}</span>
        <span class="sidebar-task-text">
          <strong>${escapeHtml(visual.name)}</strong>
          <small>${formatXu(Number(visual.reward || 0))} xu</small>
        </span>
        <span class="sidebar-task-hot">HOT</span>
      </button>`;
  }).join('');
}

function openSidebarTask(taskId) {
  switchView('home');
  if (window.innerWidth < 1024) {
    state.sidebarOpen = false;
    applySidebarState();
  }
  const task = getTaskById(taskId);
  if (task && task.isActive === false) {
    showPausedTaskPopup(task);
    return;
  }
  const access = getTaskAccessInfo(task);
  if (!access.canStart) {
    const message = access.lockedByCategory
      ? 'Bạn đã có đơn cùng nhóm nhiệm vụ này đang chờ duyệt hoặc đã hoàn thành.'
      : (access.status === 'approved' ? 'Nhiệm vụ này đã hoàn thành, bạn không thể làm lại.' : 'Nhiệm vụ này đang chờ duyệt, vui lòng chờ admin kiểm tra.');
    showToast('warning', 'Nhiệm vụ đang khóa', message);
    renderTaskCards();
    return;
  }
  setTimeout(() => openTaskModal(taskId), 120);
}

function renderSidebar() {
  document.getElementById('sidebarBalance').textContent  = formatMoney(state.balance);
  document.getElementById('sidebarWithdrawn').textContent = `Đã rút: ${formatMoney(state.totalWithdrawn)}`;
  const topBarBalance = document.getElementById('topbarBalance');
  if (topBarBalance) topBarBalance.textContent = formatMoney(state.balance);
  const nav = document.querySelector('.sidebar-nav');
  if (!nav) return;
  const walletBox = document.querySelector('.sidebar-wallet');
  const footer = document.querySelector('.site-footer');
  document.body.classList.toggle('admin-mode', isAdminUser());
  if (isAdminUser()) {
    if (walletBox) walletBox.style.display = 'none';
    if (footer) footer.style.display = 'none';
    const activeTab = state.activeAdminTab || 'overview';
    const adminNav = [
      ['overview', 'navAdminOverview', 'fa-solid fa-chart-pie', 'Tổng Quan'],
      ['submissions', 'navAdminSubmissions', 'fa-solid fa-clipboard-check', 'Kiểm Duyệt Đơn'],
      ['tasks', 'navAdminTasks', 'fa-solid fa-folder', 'Quản Lý Nhiệm Vụ'],
      ['users', 'navAdminUsers', 'fa-solid fa-users', 'Người Dùng'],
      ['withdrawals', 'navAdminWithdrawals', 'fa-solid fa-building-columns', 'Yêu Cầu Rút'],
      ['transactions', 'navAdminTransactions', 'fa-solid fa-receipt', 'Giao Dịch'],
      ['support', 'navAdminSupport', 'fa-solid fa-headset', 'Hỗ Trợ'],
    ];
    nav.innerHTML = adminNav.map(([tab, id, icon, label]) => `
      <div class="nav-item ${activeTab === tab ? 'active' : ''}" id="${id}" onclick="${tab === 'submissions' ? 'adminOpenSubmissionsEntry()' : `showAdminTab('${tab}')`}">
        <div class="nav-icon"><i class="${icon}"></i></div><span class="nav-label">${label}</span>
      </div>`).join('') + `
      <div class="nav-divider"></div>`;
    renderBottomNav();
    return;
  }
  if (walletBox) walletBox.style.display = '';
  if (footer) footer.style.display = '';
  const activeId = state.activeView === 'profile' ? 'navProfile' : state.activeView === 'withdraw' ? 'navWithdraw' : 'navHome';
  nav.innerHTML = `
    <div class="nav-item ${activeId === 'navHome' ? 'active' : ''}" id="navHome" onclick="switchView('home')"><div class="nav-icon"><i class="fa-solid fa-house"></i></div><span class="nav-label">Trang Chủ</span></div>
    <div class="nav-item ${activeId === 'navProfile' ? 'active' : ''}" id="navProfile" onclick="switchView('profile')"><div class="nav-icon"><i class="fa-solid fa-user"></i></div><span class="nav-label">Hồ Sơ Cá Nhân</span></div>
    <div class="nav-divider"></div>
    <div class="nav-item ${activeId === 'navWithdraw' ? 'active' : ''}" id="navWithdraw" onclick="openWithdrawModal()"><div class="nav-icon"><i class="fa-solid fa-coins"></i></div><span class="nav-label">Rút Tiền</span></div>
    <div class="sidebar-task-panel">
      <div class="sidebar-section-title">Nhiệm vụ hôm nay</div>
      <div class="sidebar-task-list">${renderSidebarTaskShortcuts()}</div>
    </div>
  `;
  renderBottomNav();
}

// ── Stats update ──────────────────────────────────────
function updateStats() {
  const approved = state.tasks.filter(t => t.status === 'approved').length;
  const rank     = getRankInfo(approved);

  document.getElementById('statBalance').textContent   = formatMoney(state.balance);
  document.getElementById('statWithdrawn').textContent = formatMoney(state.totalWithdrawn);
  document.getElementById('statRank').textContent      = rank.label;
  document.getElementById('statRankBadge').textContent = rank.badge;
  document.getElementById('statWeekly').textContent    = formatMoney(state.weeklyEarning);
  document.getElementById('sidebarBalance').textContent  = formatMoney(state.balance);
  document.getElementById('sidebarWithdrawn').textContent = `Đã rút: ${formatMoney(state.totalWithdrawn)}`;
  const topBalance = document.getElementById('topbarBalance');
  if (topBalance) topBalance.textContent = formatMoney(state.balance);
  const profileIncomeEl = document.getElementById('profileTotalIncome');
  if (profileIncomeEl && !isAdminUser()) profileIncomeEl.textContent = formatMoney(state.balance);

  // Progress bars
  const maxBalance = 2000000;
  document.getElementById('statBalanceBar').style.width  = Math.max(0, Math.min((state.balance / maxBalance) * 100, 100)) + '%';
  document.getElementById('statWeeklyBar').style.width   = Math.min((state.weeklyEarning / 500000) * 100, 100) + '%';
}

// ── Task Cards ────────────────────────────────────────
function getTaskAudienceCount(task) {
  const key = String(task?.id || task?.name || Math.random());
  if (!TASK_AUDIENCE_COUNTS.has(key)) {
    TASK_AUDIENCE_COUNTS.set(key, Math.floor(150 + Math.random() * 2800));
  }
  return TASK_AUDIENCE_COUNTS.get(key).toLocaleString('vi-VN');
}
function renderTaskSection(title, tasks, type) {
  if (!tasks.length) return '';
  const eyebrow = type === 'basic' ? '⚡ CƠ BẢN — NHANH & DỄ' : '👑 VIP — THU NHẬP CAO';
  const cards = tasks.map(task => {
    const access = getTaskAccessInfo(task);
    const sub = access.submission;
    const status = access.status;
    const statusObj = status ? getStatusLabel(status) : null;
    const canStart = access.canStart;
    const lockedByCategory = access.lockedByCategory;
    const themeClass = `task-theme-${escapeHtml(task.category || 'custom')}`;
    const badge = isBasicTask(task)
      ? (task.category === 'threads' ? 'TREND ✍️' : task.category === 'custom' ? 'HOT 🔥' : 'CƠ BẢN')
      : 'VIP 💎';
    const actionLabel = access.label;
    const pausedOverlay = task.isActive === false ? `<button type="button" class="task-paused-overlay" data-task-start="${escapeHtml(task.id)}" onclick="handleStartTaskClick(event)"><div class="task-paused-icon">🚧</div><div class="task-paused-pill">TẠM DỪNG</div><small>Bấm vào để xem chi tiết</small></button>` : '';
    return `
      <article class="task-card user-task-card ${themeClass} ${!isBasicTask(task) ? 'vip-card' : 'basic-card'} task-state-${escapeHtml(access.cardClass)}">
        <div class="task-card-header"><div class="task-type-icon ${escapeHtml(task.iconClass || task.category || 'custom')}">${escapeHtml(task.icon || '📋')}</div></div>
        <div class="task-content-main">
          <div class="task-name">${escapeHtml(task.name).toUpperCase()}</div>
          <div class="task-desc">${escapeHtml(task.desc || '')}</div>
          <div class="task-reward-label">THƯỞNG NGAY:</div>
          <div class="task-reward-big">${formatXu(Number(task.reward || 0))}<span>XU</span></div>
          <div class="task-meta-line">● ${lockedByCategory ? 'Đã khóa theo nhóm cơ bản' : (statusObj ? statusObj.label : `Đang mở đăng ký — ${getTaskAudienceCount(task)} người đã nhận`)}</div>
        </div>
        <div class="task-card-footer">
          <button class="btn-start ${!isBasicTask(task) ? 'bank' : ''} task-btn-${escapeHtml(access.buttonClass)}" type="button" data-task-start="${escapeHtml(task.id)}" onclick="handleStartTaskClick(event)" ${!canStart ? 'disabled' : ''}>${actionLabel}</button>
        </div>
        ${pausedOverlay}
      </article>
    `;
  }).join('');
  return `
    <section class="task-section ${type}">
      <div class="task-section-title">${escapeHtml(eyebrow)}</div>
      <div class="tasks-grid">${cards}</div>
    </section>
  `;
}

function renderTaskCards() {
  const grid = document.getElementById('tasksGrid');
  if (!grid) return;
  grid.innerHTML = '';
  if (isAdminUser()) return;
  const basicTasks = sortTasksForUser(TASK_LIST.filter(isBasicTask));
  const advancedTasks = sortTasksForUser(TASK_LIST.filter(t => !isBasicTask(t)));
  grid.innerHTML = `${renderTaskSection('Nhiệm vụ cơ bản', basicTasks, 'basic')}${renderTaskSection('Nhiệm vụ nâng cao', advancedTasks, 'advanced')}`;
}


function isMobileSheetViewport() {
  return window.matchMedia && window.matchMedia('(max-width: 960px)').matches;
}

function ensureMobileTaskSheet() {
  let overlay = document.getElementById('mobileTaskSheetOverlay');
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.id = 'mobileTaskSheetOverlay';
  overlay.className = 'mobile-work-sheet-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <section class="mobile-work-sheet" role="dialog" aria-modal="true" aria-label="Danh sách công việc" onclick="event.stopPropagation()">
      <div class="mobile-work-grabber"></div>
      <div class="mobile-work-head">
        <h3>CHỌN CÔNG VIỆC</h3>
        <button type="button" class="mobile-work-close" onclick="closeMobileTaskSheet()" aria-label="Đóng"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div id="mobileTaskSheetContent" class="mobile-work-content"></div>
    </section>`;
  overlay.addEventListener('click', closeMobileTaskSheet);
  document.body.appendChild(overlay);
  return overlay;
}

function openMobileTaskSheet(tab = 'basic') {
  if (isAdminUser()) return;
  state.mobileTaskSheetTab = tab || state.mobileTaskSheetTab || 'basic';
  const overlay = ensureMobileTaskSheet();
  overlay.classList.add('show');
  overlay.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open', 'mobile-task-sheet-open');
  renderMobileTaskSheetContent(state.mobileTaskSheetTab);
  renderBottomNav();
}

function closeMobileTaskSheet() {
  const overlay = document.getElementById('mobileTaskSheetOverlay');
  if (overlay) {
    overlay.classList.remove('show');
    overlay.setAttribute('aria-hidden', 'true');
  }
  document.body.classList.remove('mobile-task-sheet-open');
  syncModalOpenState();
  renderBottomNav();
}

function renderMobileTaskSheetContent(tab = 'basic') {
  state.mobileTaskSheetTab = tab || state.mobileTaskSheetTab || 'basic';
  ensureMobileTaskSheet();
  const content = document.getElementById('mobileTaskSheetContent');
  if (!content) return;
  const basicTasks = sortTasksForUser(TASK_LIST.filter(isBasicTask));
  const advancedTasks = sortTasksForUser(TASK_LIST.filter(task => !isBasicTask(task)));
  content.innerHTML = `
    ${renderMobileTaskSheetSection('basic', 'Thu nhập thấp', 'fa-solid fa-bolt', basicTasks)}
    ${renderMobileTaskSheetSection('advanced', 'Thu nhập cao', 'fa-solid fa-fire', advancedTasks)}
  `;
}

function renderMobileTaskSheetSection(type, title, icon, tasks) {
  const empty = '<div class="mobile-work-empty">Chưa có công việc phù hợp.</div>';
  return `
    <section class="mobile-work-section ${type}">
      <div class="mobile-work-section-head">
        <span><i class="${icon}"></i> ${escapeHtml(title)}</span>
        <small>Kéo ngang để xem thêm</small>
      </div>
      <div class="mobile-work-row ${type}">
        ${tasks.length ? tasks.map(task => renderMobileTaskSheetCard(task, type)).join('') : empty}
      </div>
    </section>
  `;
}

function renderMobileTaskSheetCard(task, tab) {
  const access = getTaskAccessInfo(task);
  const st = access.status ? getStatusLabel(access.status) : null;
  const visual = applyTaskVisual(task);
  const categoryLabel = getBasicCategoryLabel(task.category || 'custom');
  const badge = !isBasicTask(task) ? 'VIP' : (task.category === 'threads' ? 'TREND' : task.category === 'custom' ? 'HOT' : 'CƠ BẢN');
  const cardTone = tab === 'advanced' ? 'high' : 'low';
  const pausedOverlay = task.isActive === false ? '<div class="mobile-task-paused-overlay"><div class="task-paused-icon">🚧</div><div class="task-paused-pill">TẠM DỪNG</div></div>' : '';
  return `
    <article class="mobile-work-card ${cardTone} task-theme-${escapeHtml(task.category || 'custom')} task-state-${escapeHtml(access.cardClass)}">
      <div class="mobile-work-badge">${escapeHtml(badge)}</div>
      <div class="mobile-work-icon ${escapeHtml(visual.iconClass || visual.category || 'custom')}">${escapeHtml(visual.icon || '📋')}</div>
      <div class="mobile-work-name">${escapeHtml(task.name || 'Nhiệm vụ').toUpperCase()}</div>
      <div class="mobile-work-category">${escapeHtml(categoryLabel)}</div>
      <div class="mobile-work-reward">${formatXu(Number(task.reward || 0))} <span>xu</span></div>
      <div class="mobile-work-status">${st ? escapeHtml(st.label) : 'Đang mở đăng ký'}</div>
      <button type="button" class="mobile-work-start" data-mobile-task-start="${escapeHtml(task.id)}" onclick="handleMobileTaskStart(event)" ${!access.canStart ? 'disabled' : ''}>${escapeHtml(access.label || 'Bắt đầu')} <i class="fa-solid fa-bolt"></i></button>
      ${pausedOverlay}
    </article>`;
}

function handleMobileTaskStart(event) {
  const btn = event.currentTarget || event.target.closest('[data-mobile-task-start]');
  if (!btn || btn.disabled) return;
  event.preventDefault();
  event.stopPropagation();
  const taskId = btn.dataset.mobileTaskStart;
  const task = getTaskById(taskId);
  closeMobileTaskSheet();
  if (task && task.isActive === false) {
    setTimeout(() => showPausedTaskPopup(task), 120);
    return;
  }
  setTimeout(() => openTaskModal(taskId), 120);
}

function ensureAdminReviewSheet() {
  let overlay = document.getElementById('mobileAdminReviewOverlay');
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.id = 'mobileAdminReviewOverlay';
  overlay.className = 'mobile-admin-review-overlay';
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <section class="mobile-admin-review-sheet" role="dialog" aria-modal="true" aria-label="Duyệt đơn" onclick="event.stopPropagation()">
      <div class="mobile-work-grabber"></div>
      <div class="mobile-work-head">
        <div>
          <h3>DUYỆT ĐƠN</h3>
          <p>Danh sách đơn người dùng gửi lên</p>
        </div>
        <button type="button" class="mobile-work-close" onclick="closeAdminReviewSheet()" aria-label="Đóng"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div id="mobileAdminReviewContent" class="mobile-admin-review-content"><div class="admin-empty">Đang tải...</div></div>
    </section>`;
  overlay.addEventListener('click', closeAdminReviewSheet);
  document.body.appendChild(overlay);
  return overlay;
}

function adminOpenSubmissionsEntry() {
  showAdminTab('submissions');
}

function openAdminReviewSheet() {
  if (!isAdminUser()) return;
  const overlay = ensureAdminReviewSheet();
  overlay.classList.add('show');
  overlay.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open', 'mobile-admin-review-open');
  renderAdminReviewSheetContent();
}

function closeAdminReviewSheet() {
  const overlay = document.getElementById('mobileAdminReviewOverlay');
  if (overlay) {
    overlay.classList.remove('show');
    overlay.setAttribute('aria-hidden', 'true');
  }
  document.body.classList.remove('mobile-admin-review-open');
  syncModalOpenState();
}

function renderAdminReviewSheetContent() {
  const content = document.getElementById('mobileAdminReviewContent');
  if (!content) return;
  content.innerHTML = '<div class="admin-empty">Đang tải đơn kiểm duyệt...</div>';
  apiRequest('/api/submissions', { method: 'GET', headers: {} })
    .then(rows => {
      rows = sortAdminSubmissions(rows || []);
      adminSubmissionImageMap = {};
      const pending = rows.filter(r => r.status === 'pending').length;
      content.innerHTML = rows.length ? `
        <div class="mobile-admin-review-summary">
          <span>${rows.length} đơn</span>
          <strong>${pending} chờ duyệt</strong>
        </div>
        <div class="mobile-admin-review-list">${rows.map(renderAdminSubmissionCard).join('')}</div>
      ` : '<div class="admin-empty">Chưa có đơn nào từ người dùng</div>';
    })
    .catch(error => {
      content.innerHTML = `<div class="admin-empty" style="color:var(--danger)">${escapeHtml(error.message)}</div>`;
    });
}

function refreshAdminSubmissionUi() {
  showAdminTab('submissions');
}

function closePausedTaskPopup() {
  const overlay = document.getElementById('pausedTaskOverlay');
  if (overlay) overlay.remove();
  syncModalOpenState();
}

function showPausedTaskPopup(task) {
  const old = document.getElementById('pausedTaskOverlay');
  if (old) old.remove();
  const overlay = document.createElement('div');
  overlay.className = 'paused-task-overlay show';
  overlay.id = 'pausedTaskOverlay';
  overlay.innerHTML = `
    <section class="paused-task-dialog" role="dialog" aria-modal="true" onclick="event.stopPropagation()">
      <div class="paused-task-icon">🚧</div>
      <h3>ĐANG TẠM DỪNG</h3>
      <p>Công việc <strong>${escapeHtml(task?.name || 'này')}</strong> hiện đang <span>TẠM DỪNG</span>.</p>
      <p>Vui lòng chọn công việc khác hoặc quay lại sau. Admin sẽ thông báo khi chiến dịch mở trở lại.</p>
      <button type="button" class="btn-confirm" onclick="closePausedTaskPopup()">ĐÃ HIỂU</button>
    </section>`;
  overlay.addEventListener('click', closePausedTaskPopup);
  document.body.appendChild(overlay);
  document.body.classList.add('modal-open');
}

function handleStartTaskClick(event) {
  const startBtn = event.currentTarget || event.target.closest('[data-task-start]');
  if (!startBtn || startBtn.disabled) return;
  event.preventDefault();
  event.stopPropagation();
  const taskId = startBtn.dataset.taskStart;
  if (!taskId) {
    showToast('error', 'Không mở được nhiệm vụ', 'Nút bắt đầu thiếu mã nhiệm vụ. Hãy tải lại trang.');
    return;
  }
  const task = getTaskById(taskId);
  if (task && task.isActive === false) {
    showPausedTaskPopup(task);
    return;
  }
  openTaskModal(taskId);
}

document.addEventListener('click', (event) => {
  const startBtn = event.target.closest('[data-task-start]');
  if (!startBtn || startBtn.disabled) return;
  handleStartTaskClick(Object.assign(event, { currentTarget: startBtn }));
});

// ----- Admin task CRUD -----
function adminAddTask() {
  adminOpenModal({ type: 'task', mode: 'create' });
}
function adminEditTask(id) {
  adminOpenModal({ type: 'task', mode: 'edit', id });
}
function adminDeleteTask(id) {
  return adminSetTaskActive(id, false);
}
function adminSetTaskActive(id, isActive) {
  const action = isActive ? 'mở lại' : 'tạm dừng';
  if (!confirm(`Bạn muốn ${action} nhiệm vụ này?`)) return;
  apiRequest(`/api/tasks/${encodeURIComponent(id)}/active`, {
    method: 'PATCH',
    headers: {},
    body: JSON.stringify({ isActive })
  })
    .then(() => loadTasksFromApi().then(() => { showAdminTab('tasks'); renderTaskCards(); }))
    .catch(error => alert(getFriendlyErrorMessage(error)));
}

function updateAdminTaskIconPreview() {
  const categoryEl = document.getElementById('adminTaskCategory');
  const preview = document.getElementById('adminTaskIconPreview');
  const label = document.getElementById('adminTaskIconLabel');
  if (!categoryEl || !preview) return;
  const visual = getTaskVisualByCategory(categoryEl.value);
  preview.textContent = visual.icon;
  preview.className = `admin-task-icon-preview ${visual.iconClass}`;
  if (label) label.textContent = `Icon tự động theo nhóm: ${visual.label}`;
}

function normalizeInstructionStep(step) {
  if (typeof step === 'string') return { title: '', text: step, tagTitle: '', tagText: '', links: [], images: [], samples: [] };
  const links = Array.isArray(step?.links) ? step.links : [];
  const images = Array.isArray(step?.images) ? step.images : [];
  const samples = Array.isArray(step?.samples) ? step.samples : [];

  const normalized = {
    title: String(step?.title || step?.stepTitle || step?.heading || '').trim(),
    text: String(step?.text || '').trim(),
    tagTitle: String(step?.tagTitle || step?.tagLabel || step?.badgeTitle || '').trim(),
    tagText: String(step?.tagText || step?.tag || step?.badgeText || step?.importantText || '').trim(),
    linkUrl: String(step?.linkUrl || step?.url || '').trim(),
    linkLabel: String(step?.linkLabel || '').trim(),
    imageUrl: String(step?.imageUrl || step?.image || '').trim(),
    imageAlt: String(step?.imageAlt || '').trim(),
    links: links.map(item => ({
      url: String(item?.url || item?.linkUrl || '').trim(),
      label: String(item?.label || item?.linkLabel || '').trim()
    })).filter(item => item.url || item.label),
    images: images.map(item => ({
      url: String(item?.url || item?.imageUrl || '').trim(),
      alt: String(item?.alt || item?.imageAlt || '').trim()
    })).filter(item => item.url || item.alt),
    samples: samples.map(item => ({
      title: String(item?.title || item?.label || '').trim(),
      text: String(item?.text || item?.content || '').trim()
    })).filter(item => item.text || item.title)
  };

  if (normalized.linkUrl && !normalized.links.some(item => item.url === normalized.linkUrl)) {
    normalized.links.unshift({ url: normalized.linkUrl, label: normalized.linkLabel });
  }
  if (normalized.imageUrl && !normalized.images.some(item => item.url === normalized.imageUrl)) {
    normalized.images.unshift({ url: normalized.imageUrl, alt: normalized.imageAlt });
  }
  return normalized;
}
function renderAdminInstructionRows(instructions) {
  const rows = (Array.isArray(instructions) && instructions.length ? instructions : [{ text: '' }]).map(normalizeInstructionStep);
  return rows.map((step, index) => adminInstructionRowHtml(step, index)).join('');
}
function adminLinkRowHtml(link = {}) {
  return `<div class="admin-mini-row" data-link-row>
    <input class="adminInstructionLinkLabel" value="${escapeHtml(link.label || '')}" placeholder="Tên nút, ví dụ: Mở link đăng ký">
    <input class="adminInstructionLink" value="${escapeHtml(link.url || '')}" placeholder="https://...">
    <button type="button" class="btn-danger btn-mini" onclick="removeAdminNestedRow(this, '[data-link-row]')">Xóa</button>
  </div>`;
}
function adminImageRowHtml(image = {}) {
  const url = String(image.url || '');
  const imgPreview = url ? `<img class="admin-step-image-preview" src="${escapeHtml(url)}" alt="Ảnh minh họa">` : '';
  return `<div class="admin-mini-row image-row" data-image-row>
    <div class="admin-step-image-box">${imgPreview || '<span>Chưa có ảnh</span>'}</div>
    <input class="adminInstructionImage" value="${escapeHtml(url)}" placeholder="Link ảnh hoặc ảnh tải lên từ máy">
    <input class="adminInstructionImageAlt" value="${escapeHtml(image.alt || '')}" placeholder="Mô tả ảnh">
    <button type="button" class="btn-danger btn-mini" onclick="removeAdminNestedRow(this, '[data-image-row]')">Xóa</button>
  </div>`;
}
function adminSampleRowHtml(sample = {}) {
  return `<div class="admin-sample-row" data-sample-row>
    <div class="admin-mini-row sample-head">
      <input class="adminInstructionSampleTitle" value="${escapeHtml(sample.title || '')}" placeholder="Tiêu đề mẫu, ví dụ: Mẫu bình luận 1">
      <button type="button" class="btn-danger btn-mini" onclick="removeAdminNestedRow(this, '[data-sample-row]')">Xóa</button>
    </div>
    <textarea class="adminInstructionSampleText" placeholder="Nhập đoạn văn mẫu để user copy...">${escapeHtml(sample.text || '')}</textarea>
  </div>`;
}
function adminInstructionRowHtml(step = {}, index = 0) {
  step = normalizeInstructionStep(step);
  const links = step.links.length ? step.links : [{ label: '', url: '' }];
  const images = step.images.length ? step.images : [];
  const samples = step.samples.length ? step.samples : [];
  return `
    <div class="admin-instruction-row" data-instruction-row>
      <div class="admin-instruction-row-head">
        <strong>B&#432;&#7899;c <span data-step-index>${index + 1}</span></strong>
        <button type="button" class="btn-danger btn-mini" onclick="removeAdminInstructionStep(this)">X&#243;a b&#432;&#7899;c</button>
      </div>
      <div class="form-group compact">
        <label>Ti&#234;u &#273;&#7873; b&#432;&#7899;c</label>
        <input class="adminInstructionTitle" value="${escapeHtml(step.title || '')}" placeholder="V&#237; d&#7909;: Truy c&#7853;p link v&#224; &#273;&#259;ng k&#253;">
      </div>
      <div class="form-group compact">
        <label>Chi ti&#7871;t b&#432;&#7899;c *</label>
        <textarea class="adminInstructionText" placeholder="V&#237; d&#7909;: M&#7903; link gi&#7899;i thi&#7879;u v&#224; &#273;&#259;ng k&#253; t&#224;i kho&#7843;n...">${escapeHtml(step.text || '')}</textarea>
      </div>
      <div class="admin-step-tag-fields">
        <div class="form-group compact">
          <label>Tag nh&#7887; b&#234;n c&#7841;nh</label>
          <input class="adminInstructionTagTitle" value="${escapeHtml(step.tagTitle || '')}" placeholder="V&#237; d&#7909;: TH&#212;NG TIN QUAN TR&#7884;NG">
        </div>
        <div class="form-group compact">
          <label>N&#7897;i dung tag</label>
          <textarea class="adminInstructionTagText" placeholder="V&#237; d&#7909;: NH&#7852;P M&#195;: AT09 (B&#7854;T BU&#7896;C)">${escapeHtml(step.tagText || '')}</textarea>
        </div>
      </div>

      <div class="admin-nested-section">
        <div class="admin-nested-head"><strong>Link thao t&#225;c</strong><button type="button" class="btn-secondary btn-mini" onclick="addAdminInstructionLink(this)">+ Th&#234;m link</button></div>
        <div class="admin-link-list" data-link-list>${links.map(adminLinkRowHtml).join('')}</div>
      </div>

      <div class="admin-nested-section">
        <div class="admin-nested-head"><strong>&#7842;nh minh h&#7885;a</strong><button type="button" class="btn-secondary btn-mini" onclick="addAdminInstructionImage(this)">+ Th&#234;m &#7843;nh</button></div>
        <input type="file" accept="image/png,image/jpeg,image/webp" multiple class="adminInstructionImageUpload" onchange="handleAdminStepImageUpload(this)">
        <small class="admin-help-text">C&#243; th&#7875; ch&#7885;n nhi&#7873;u &#7843;nh t&#7915; m&#225;y. &#7842;nh s&#7869; &#273;&#432;&#7907;c n&#233;n v&#224; l&#432;u v&#224;o nhi&#7879;m v&#7909;.</small>
        <div class="admin-image-list" data-image-list>${images.map(adminImageRowHtml).join('')}</div>
      </div>

      <div class="admin-nested-section">
        <div class="admin-nested-head"><strong>&#272;o&#7841;n v&#259;n m&#7851;u cho user copy</strong><button type="button" class="btn-secondary btn-mini" onclick="addAdminInstructionSample(this)">+ Th&#234;m &#273;o&#7841;n m&#7851;u</button></div>
        <div class="admin-sample-list" data-sample-list>${samples.map(adminSampleRowHtml).join('')}</div>
      </div>
      <div class="admin-instruction-row-foot">
        <button type="button" class="btn-secondary btn-mini" onclick="addAdminInstructionStep(this)">+ Th&#234;m b&#432;&#7899;c</button>
      </div>
    </div>`;
}
function refreshAdminInstructionIndexes() {
  document.querySelectorAll('[data-instruction-row]').forEach((row, index) => {
    const el = row.querySelector('[data-step-index]');
    if (el) el.textContent = String(index + 1);
  });
}
function addAdminInstructionStep(button) {
  const list = document.getElementById('adminInstructionRows');
  if (!list) return;
  const currentRow = button?.closest?.('[data-instruction-row]');
  const html = adminInstructionRowHtml({}, list.querySelectorAll('[data-instruction-row]').length);
  if (currentRow) {
    currentRow.insertAdjacentHTML('afterend', html);
  } else {
    list.insertAdjacentHTML('beforeend', html);
  }
  refreshAdminInstructionIndexes();
  const inserted = currentRow ? currentRow.nextElementSibling : list.querySelector('[data-instruction-row]:last-child');
  const firstInput = inserted?.querySelector('.adminInstructionTitle, textarea, input');
  if (firstInput) firstInput.focus();
}
function removeAdminInstructionStep(button) {
  const list = document.getElementById('adminInstructionRows');
  const row = button?.closest('[data-instruction-row]');
  if (!list || !row) return;
  if (list.querySelectorAll('[data-instruction-row]').length <= 1) {
    row.querySelectorAll('textarea,input').forEach(el => { if (el.type !== 'file') el.value = ''; });
    row.querySelectorAll('[data-image-row],[data-sample-row]').forEach(el => el.remove());
    return;
  }
  row.remove();
  refreshAdminInstructionIndexes();
}
function addAdminInstructionLink(button) {
  const row = button.closest('[data-instruction-row]');
  const list = row?.querySelector('[data-link-list]');
  if (list) list.insertAdjacentHTML('beforeend', adminLinkRowHtml({}));
}
function addAdminInstructionImage(button, image = {}) {
  const row = button.closest('[data-instruction-row]');
  const list = row?.querySelector('[data-image-list]');
  if (list) list.insertAdjacentHTML('beforeend', adminImageRowHtml(image));
}
function addAdminInstructionSample(button) {
  const row = button.closest('[data-instruction-row]');
  const list = row?.querySelector('[data-sample-list]');
  if (list) list.insertAdjacentHTML('beforeend', adminSampleRowHtml({}));
}
function removeAdminNestedRow(button, selector) {
  const row = button?.closest(selector);
  if (row) row.remove();
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Không thể đọc ảnh. Hãy chọn lại ảnh khác.'));
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });
}

async function readAdminImageFileAsDataUrl(file) {
  const maxMb = 8;
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type) || file.size > maxMb * 1024 * 1024) {
    throw new Error(`Chỉ hỗ trợ PNG/JPG/WEBP dưới ${maxMb}MB mỗi ảnh minh họa.`);
  }
  const dataUrl = await readFileAsDataURL(file);
  return dataUrl;
}
async function handleAdminStepImageUpload(input) {
  const row = input.closest('[data-instruction-row]');
  const list = row?.querySelector('[data-image-list]');
  if (!row || !list) return;
  const files = Array.from(input.files || []);
  input.value = '';
  for (const file of files) {
    try {
      const dataUrl = await readAdminImageFileAsDataUrl(file);
      list.insertAdjacentHTML('beforeend', adminImageRowHtml({ url: dataUrl, alt: file.name }));
    } catch (err) {
      alert(err.message || 'Không thể tải ảnh minh họa.');
    }
  }
}
function collectAdminInstructions() {
  return Array.from(document.querySelectorAll('[data-instruction-row]')).map(row => {
    const title = row.querySelector('.adminInstructionTitle')?.value.trim() || '';
    const text = row.querySelector('.adminInstructionText')?.value.trim() || '';
    const tagTitle = row.querySelector('.adminInstructionTagTitle')?.value.trim() || '';
    const tagText = row.querySelector('.adminInstructionTagText')?.value.trim() || '';
    const links = Array.from(row.querySelectorAll('[data-link-row]')).map(linkRow => ({
      label: linkRow.querySelector('.adminInstructionLinkLabel')?.value.trim() || '',
      url: linkRow.querySelector('.adminInstructionLink')?.value.trim() || ''
    })).filter(item => item.label || item.url);
    const images = Array.from(row.querySelectorAll('[data-image-row]')).map(imageRow => ({
      url: imageRow.querySelector('.adminInstructionImage')?.value.trim() || '',
      alt: imageRow.querySelector('.adminInstructionImageAlt')?.value.trim() || ''
    })).filter(item => item.url || item.alt);
    const samples = Array.from(row.querySelectorAll('[data-sample-row]')).map(sampleRow => ({
      title: sampleRow.querySelector('.adminInstructionSampleTitle')?.value.trim() || '',
      text: sampleRow.querySelector('.adminInstructionSampleText')?.value.trim() || ''
    })).filter(item => item.title || item.text);
    return {
      title,
      text,
      tagTitle,
      tagText,
      linkUrl: links[0]?.url || '',
      linkLabel: links[0]?.label || '',
      imageUrl: images[0]?.url || '',
      imageAlt: images[0]?.alt || '',
      links,
      images,
      samples
    };
  }).filter(step => step.title || step.text || step.tagTitle || step.tagText || step.links.length || step.images.length || step.samples.length);
}
function isSafeExternalUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url, window.location.origin);
    return ['http:', 'https:'].includes(parsed.protocol);
  } catch (_) {
    return false;
  }
}
function isSafeImageSource(url) {
  if (!url) return false;
  const value = String(url).trim();
  if (/^data:image\/(png|jpe?g|webp);base64,/i.test(value)) return true;
  return isSafeExternalUrl(value);
}
async function copyTextToClipboard(text) {
  const value = String(text || '').trim();
  if (!value) throw new Error('Không có nội dung để copy.');
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(value);
    return true;
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', 'readonly');
  area.style.position = 'fixed';
  area.style.left = '-9999px';
  area.style.top = '0';
  document.body.appendChild(area);
  area.focus();
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('Trình duyệt không cho phép copy tự động.');
  return true;
}
function copyInstructionSample(button) {
  const card = button?.closest('.instruction-sample-card');
  const node = card?.querySelector('[data-sample-text]');
  const text = node?.innerText || node?.textContent || '';
  if (!text.trim()) {
    showToast('warning', 'Không có nội dung', 'Đoạn mẫu này đang trống.');
    return;
  }
  copyTextToClipboard(text)
    .then(() => {
      if (button) {
        const old = button.textContent;
        button.textContent = 'Đã copy';
        setTimeout(() => { button.textContent = old || 'Copy'; }, 1200);
      }
      showToast('success', 'Đã sao chép', 'Đoạn văn mẫu đã được copy vào bộ nhớ tạm.');
    })
    .catch((error) => {
      console.error('Copy failed:', error);
      showToast('error', 'Không copy được', 'Hãy chọn và copy thủ công đoạn mẫu.');
    });
}

// ----- Admin modal (task/user editor) -----
let adminModalState = null;
function adminOpenModal(opts) {
  const overlay = document.getElementById('adminModalOverlay');
  const body = document.getElementById('adminModalBody');
  const title = document.getElementById('adminModalTitle');
  adminModalState = opts || {};
  if (opts.type === 'task') {
    title.textContent = opts.mode === 'edit' ? 'Sửa nhiệm vụ' : 'Thêm nhiệm vụ';
    let task = { id: '', name: '', reward: 10000, desc: '', instructionWarning: '', category: 'custom', isBasic: true, maxSubmissionsPerUser: 1 };
    if (opts.mode === 'edit') {
      task = TASK_LIST.find(t => t.id === opts.id) || task;
    }
    const instructionRows = renderAdminInstructionRows(task.instructions || []);
    body.innerHTML = `
      <div class="form-group"><label>ID (không đổi khi sửa)</label><input id="adminTaskId" value="${escapeHtml(task.id)}" ${opts.mode==='edit'?'readonly':''}></div>
      <div class="form-group"><label>Tên nhiệm vụ</label><input id="adminTaskName" value="${escapeHtml(task.name)}"></div>
      <div class="form-group"><label>Thưởng (số)</label><input id="adminTaskReward" value="${escapeHtml(task.reward)}"></div>
      <div class="form-group"><label>Loại nhiệm vụ</label><select id="adminTaskIsBasic"><option value="1" ${isBasicTask(task)?'selected':''}>Nhiệm vụ cơ bản</option><option value="0" ${!isBasicTask(task)?'selected':''}>Nhiệm vụ nâng cao</option></select></div>
      <div class="form-group"><label>Nhóm nhiệm vụ</label><select id="adminTaskCategory" onchange="updateAdminTaskIconPreview()">${BASIC_TASK_CATEGORIES.map(c => `<option value="${c.value}" ${task.category===c.value?'selected':''}>${c.label}</option>`).join('')}</select></div>
      <div class="admin-icon-preview-row"><div id="adminTaskIconPreview" class="admin-task-icon-preview">${getTaskVisualByCategory(task.category).icon}</div><div><strong>Icon tự động</strong><small id="adminTaskIconLabel">Icon tự động theo nhóm: ${getTaskVisualByCategory(task.category).label}</small></div></div>
      <div class="form-group"><label>Giới hạn lượt nộp/user</label><input id="adminTaskMaxSubmissions" type="number" min="0" value="${task.maxSubmissionsPerUser ?? 1}"><small style="color:var(--text-muted)">0 = không giới hạn. Nhóm ngân hàng cho phép làm nhiều nhiệm vụ khác nhau, nhưng không nộp trùng cùng task khi đang pending/approved.</small></div>
      <div class="form-group"><label>Mô tả</label><textarea id="adminTaskDesc">${escapeHtml(task.desc || '')}</textarea></div>
      <div class="form-group"><label>C&#7843;nh b&#225;o ph&#237;a tr&#234;n c&#225;c b&#432;&#7899;c</label><textarea id="adminTaskInstructionWarning" placeholder="V&#237; d&#7909;: B&#7855;t bu&#7897;c t&#7915; 18 tu&#7893;i...">${escapeHtml(task.instructionWarning || task.warningText || task.ageWarning || '')}</textarea></div>
      <div class="form-group">
        <div class="admin-instruction-title-row">
          <div>
            <label>Các bước hướng dẫn</label>
            <small>Mỗi bước có thể thêm nhiều link, nhiều ảnh minh họa tải từ máy và nhiều đoạn văn mẫu có nút copy cho user.</small>
          </div>
        </div>
        <div id="adminInstructionRows" class="admin-instruction-rows">${instructionRows}</div>
      </div>
      <div class="form-group"><label>Ghi ch&#250; (note)</label><textarea id="adminTaskNote">${escapeHtml(task.note||'')}</textarea></div>
    `;
    setTimeout(updateAdminTaskIconPreview, 0);
  } else if (opts.type === 'user') {
    title.textContent = opts.mode === 'edit' ? 'Sửa người dùng' : 'Thêm người dùng';
    let user = { username:'', name:'', phone:'', password:'' };
    if (opts.mode === 'edit') {
      apiRequest(`/api/users/${encodeURIComponent(opts.username)}`, { method: 'GET', headers: {} })
        .then(u => {
          user = u;
          body.innerHTML = `
            <div class="form-group"><label>Tên đăng nhập</label><input id="adminUserUsername" value="${escapeHtml(user.username)}" ${opts.mode==='edit'?'readonly':''}></div>
            <div class="form-group"><label>Họ và tên</label><input id="adminUserName" value="${escapeHtml(user.name || '')}"></div>
            <div class="form-group"><label>Số điện thoại</label><input id="adminUserPhone" value="${escapeHtml(user.phone || '')}"></div>
            <div class="form-group"><label>Mật khẩu mới (bỏ trống nếu không đổi)</label><input id="adminUserPassword" type="text" value="" autocomplete="new-password" placeholder="Nhập mật khẩu mới nếu cần reset"></div>
            <div class="form-group"><label>Đã khóa?</label><select id="adminUserBanned"><option value="0">Không</option><option value="1">Có</option></select></div>
          `;
          if (u && u.banned) document.getElementById('adminModalBody').querySelector('#adminUserBanned').value = '1';
        })
        .catch(error => { body.innerHTML = `<div style="color:var(--danger)">${error.message}</div>`; });
      showModalOverlay('adminModalOverlay');
      return;
    }
    // for create mode show password as text so admin can see what they type
    body.innerHTML = `
      <div class="form-group"><label>Tên đăng nhập</label><input id="adminUserUsername" value="${user.username}" ${opts.mode==='edit'?'readonly':''}></div>
      <div class="form-group"><label>Họ và tên</label><input id="adminUserName" value="${user.name}"></div>
      <div class="form-group"><label>Số điện thoại</label><input id="adminUserPhone" value="${user.phone}"></div>
      <div class="form-group"><label>Mật khẩu</label><input id="adminUserPassword" type="text" value="${user.password}"></div>
      <div class="form-group"><label>Đã khóa?</label><select id="adminUserBanned"><option value="0">Không</option><option value="1">Có</option></select></div>
    `;
  }
  showModalOverlay('adminModalOverlay');
}
function adminCloseModal(e) {
  if (e.target === document.getElementById('adminModalOverlay')) adminCloseModalDirect();
}
function adminCloseModalDirect() { hideModalOverlay('adminModalOverlay'); adminModalState = null; }
function adminSaveModal() {
  if (!adminModalState) return;
  const type = adminModalState.type;
  if (type === 'task') {
    const id = document.getElementById('adminTaskId').value.trim();
    const name = document.getElementById('adminTaskName').value.trim();
    const reward = parseInt(document.getElementById('adminTaskReward').value) || 0;
    const category = document.getElementById('adminTaskCategory').value || 'custom';
    const visual = getTaskVisualByCategory(category);
    const icon = visual.icon;
    const iconClass = visual.iconClass;
    const isBasic = document.getElementById('adminTaskIsBasic').value === '1';
    const maxSubmissionsPerUser = parseInt(document.getElementById('adminTaskMaxSubmissions').value) || 0;
    const desc = document.getElementById('adminTaskDesc').value || '';
    const instructionWarning = (document.getElementById('adminTaskInstructionWarning') && document.getElementById('adminTaskInstructionWarning').value) || '';
    if (!id || !name) return alert('ID và tên bắt buộc');
    const instructions = collectAdminInstructions();
    const note = (document.getElementById('adminTaskNote') && document.getElementById('adminTaskNote').value) || '';
    if (adminModalState.mode === 'create') {
      apiRequest('/api/tasks', {
        method: 'POST',
        headers: {},
        body: JSON.stringify({ id, name, icon, iconClass, category, reward, desc, instructionWarning, instructions, note, isBasic, maxSubmissionsPerUser }),
      }).then(() => loadTasksFromApi().then(() => { renderTaskCards(); showAdminTab('tasks'); adminCloseModalDirect(); showToast('success','Lưu nhiệm vụ','Đã cập nhật danh sách nhiệm vụ'); }))
        .catch(error => alert(getFriendlyErrorMessage(error)));
      return;
    } else {
      apiRequest(`/api/tasks/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: {},
        body: JSON.stringify({ id, name, icon, iconClass, category, reward, desc, instructionWarning, instructions, note, isBasic, maxSubmissionsPerUser }),
      }).then(() => loadTasksFromApi().then(() => { renderTaskCards(); showAdminTab('tasks'); adminCloseModalDirect(); showToast('success','Lưu nhiệm vụ','Đã cập nhật danh sách nhiệm vụ'); }))
        .catch(error => alert(getFriendlyErrorMessage(error)));
      return;
    }
  } else if (type === 'user') {
    const username = document.getElementById('adminUserUsername').value.trim();
    const name = document.getElementById('adminUserName').value.trim();
    const phone = document.getElementById('adminUserPhone').value.trim();
    const passwordInput = document.getElementById('adminUserPassword').value.trim();
    const password = adminModalState.mode === 'create' ? (passwordInput || '123456') : passwordInput;
    const banned = document.getElementById('adminUserBanned').value === '1';
    if (!username || !name) return alert('Vui lòng điền tên đăng nhập và họ tên');
    if (adminModalState.mode === 'create') {
      apiRequest('/api/users', {
        method: 'POST',
        headers: {},
        body: JSON.stringify({ username, password, name, phone, banned, role: 'user' }),
      }).then(() => { adminCloseModalDirect(); showAdminTab('users'); showToast('success','Lưu người dùng','Đã cập nhật danh sách người dùng'); })
        .catch(error => alert(getFriendlyErrorMessage(error)));
      return;
    } else {
      apiRequest(`/api/users/${encodeURIComponent(username)}`, {
        method: 'PUT',
        headers: {},
        body: JSON.stringify({ name, phone, banned, password: password || undefined }),
      }).then(() => { adminCloseModalDirect(); showAdminTab('users'); showToast('success','Lưu người dùng','Đã cập nhật danh sách người dùng'); })
        .catch(error => alert(getFriendlyErrorMessage(error)));
      return;
    }
  }
}

// ── Activity Log ──────────────────────────────────────
function renderActivityLog() {
  const body = document.getElementById('activityBody');
  const cnt  = document.getElementById('activityCount');
  if (!body || !cnt) return;

  const sortedSubmissions = [...state.tasks].sort((a, b) => getTimeValue(b.submittedAt) - getTimeValue(a.submittedAt));
  const total = sortedSubmissions.length;
  cnt.textContent = `${total} đơn`;

  if (!total) {
    body.innerHTML = `<div class="activity-empty"><div class="empty-icon">📭</div>Bạn chưa nộp đơn nào. Bắt đầu làm nhiệm vụ ngay!</div>`;
    return;
  }

  const visibleSubmissions = state.activityExpanded ? sortedSubmissions : sortedSubmissions.slice(0, 6);
  const rows = visibleSubmissions.map(sub => {
    const task = getTaskById(sub.taskId) || { icon: '📌', name: sub.taskId || 'Nhiệm vụ' };
    const st   = getStatusLabel(sub.status);
    const dateObj = new Date(sub.submittedAt || Date.now());
    const date = dateObj.toLocaleDateString('vi-VN', { day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit' });
    const reasonHtml = sub.status === 'rejected' && sub.rejectionReason
      ? `<div class="rejection-reason-inline">Lý do: ${escapeHtml(sub.rejectionReason)}</div>`
      : '';
    const rewardValue = Number(sub.paidAmount || sub.rewardAmount || task.reward || 0);
    return `<tr>
      <td><span style="font-size:18px;margin-right:6px">${task.icon}</span>${escapeHtml(task.name || 'Nhiệm vụ')}${reasonHtml}</td>
      <td style="color:var(--text-muted)">${date}</td>
      <td><span class="task-status ${st.cls}">${st.label}</span></td>
      <td style="color:var(--gold);font-weight:700;font-family:Arial,sans-serif">${sub.status==='approved' ? formatMoney(rewardValue) : '–'}</td>
    </tr>`;
  }).join('');

  const moreButton = total > 6
    ? `<div class="activity-more-row"><button type="button" onclick="toggleActivityLogMore()">${state.activityExpanded ? 'Thu gọn' : `Xem thêm ${total - 6} đơn`}</button></div>`
    : '';

  body.innerHTML = `<table class="activity-table">
    <thead><tr><th>Nhiệm Vụ</th><th>Ngày Nộp</th><th>Trạng Thái</th><th>Tiền Thưởng</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>${moreButton}`;
}

function toggleActivityLogMore() {
  state.activityExpanded = !state.activityExpanded;
  renderActivityLog();
}

// ── Profile ───────────────────────────────────────────
function renderProfile() {
  const u        = state.currentUser;
  const approved = state.tasks.filter(t => t.status === 'approved').length;
  const pending  = state.tasks.filter(t => t.status === 'pending').length;
  const rejected = state.tasks.filter(t => t.status === 'rejected').length;
  const rank     = getRankInfo(approved);

  // If admin, show admin-oriented profile
  if (isAdminUser()) {
    document.getElementById('profileAvatar').textContent = 'A';
    document.getElementById('profileName').textContent   = u.name || 'Quản Trị';
    document.getElementById('profilePhone').textContent  = u.username || '';
    document.getElementById('profileTotalIncome').textContent = 'Admin';
    document.getElementById('profileTasksDone').textContent   = TASK_LIST.length;
    document.getElementById('profileTasksApproved').textContent = state.tasks.filter(t => t.status==='pending').length;
    document.getElementById('profileTaskList').innerHTML = `
      <div style="padding:12px;display:flex;gap:8px">
        <button class="btn-secondary" onclick="showAdminTab('users')">Quản lý Người Dùng</button>
        <button class="btn-secondary" onclick="showAdminTab('tasks')">Quản lý Nhiệm Vụ</button>
        <button class="btn-secondary" onclick="showAdminTab('submissions')">Kiểm duyệt Đơn</button>
      </div>`;
    return;
  }

  // Avatar: first letter of name
  const initials = u.name ? u.name.charAt(0).toUpperCase() : 'U';
  document.getElementById('profileAvatar').textContent = initials;
  document.getElementById('profileName').textContent   = u.name || 'Người dùng';
  document.getElementById('profilePhone').textContent  = u.phone || 'Chưa cập nhật';
  document.getElementById('profileRankBadge').textContent = rank.label;
  document.getElementById('profileRankBadge').style.color = rank.color;

  document.getElementById('profileTotalIncome').textContent = formatMoney(state.balance);
  document.getElementById('profileTasksDone').textContent   = state.tasks.length;
  document.getElementById('profileTasksApproved').textContent = approved;

  // Bonus progress (per approved task)
  const bonusPct = Math.min((approved / MIN_TASKS) * 100, 100);
  document.getElementById('bonusProgressFill').style.width = bonusPct + '%';
  document.getElementById('bonusProgressText').textContent = `${approved}/${MIN_TASKS} nhiệm vụ`;
  document.getElementById('bonusProgressPct').textContent  = Math.floor(bonusPct) + '%';

  const bonusCard = document.querySelector('.bonus-card');
  const oldClaimBox = document.getElementById('profileMilestoneClaimBox');
  if (oldClaimBox) oldClaimBox.remove();
  const milestoneClaimed = Array.isArray(state.milestoneBonusesClaimed) && state.milestoneBonusesClaimed.includes(MILESTONE_TASK_COUNT);
  if (bonusCard) {
    const claimBox = document.createElement('div');
    claimBox.id = 'profileMilestoneClaimBox';
    claimBox.className = `profile-milestone-claim ${approved >= MILESTONE_TASK_COUNT && !milestoneClaimed ? 'ready' : milestoneClaimed ? 'claimed' : 'locked'}`;
    if (milestoneClaimed) {
      claimBox.innerHTML = `<span>Đã nhận thưởng mốc ${MILESTONE_TASK_COUNT} nhiệm vụ.</span>`;
    } else if (approved >= MILESTONE_TASK_COUNT) {
      claimBox.innerHTML = `<span>Bạn đã đủ điều kiện nhận ${formatMoney(MILESTONE_BONUS)}.</span><button class="btn-primary milestone-claim-btn" type="button" onclick="claimMilestoneBonus(this)">Nhận thưởng</button>`;
    } else {
      claimBox.innerHTML = `<span>Cần thêm ${Math.max(0, MILESTONE_TASK_COUNT - approved)} nhiệm vụ được duyệt để nhận thưởng.</span>`;
    }
    bonusCard.appendChild(claimBox);
  }

  // Task detail list
  const listEl = document.getElementById('profileTaskList');
  if (!state.tasks.length) {
    listEl.innerHTML = `<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:13px">Chưa có nhiệm vụ nào được nộp</div>`;
    return;
  }
  listEl.innerHTML = state.tasks.map(sub => {
    const task = getTaskById(sub.taskId) || { icon: '📌', name: sub.taskId || 'Nhiệm vụ' };
    const st   = getStatusLabel(sub.status);
    const reasonHtml = sub.status === 'rejected' && sub.rejectionReason
      ? `<div class="task-status-reason">Lý do từ chối: ${escapeHtml(sub.rejectionReason)}</div>`
      : '';
    const earnedAmount = Number(sub.paidAmount || sub.rewardAmount || 0);
    const rewardLabel = sub.status === 'approved' ? 'Đã nhận' : (sub.status === 'pending' ? 'Dự kiến nhận' : 'Tiền nhiệm vụ');
    return `<div class="task-status-row">
      <span class="task-status-name">${task.icon} ${escapeHtml(task.name)}<small class="task-status-reward">${rewardLabel}: ${formatMoney(earnedAmount)}</small>${reasonHtml}</span>
      <span class="task-status ${st.cls}" style="font-size:12px">${st.label}</span>
    </div>`;
  }).join('');
}

// ── Task Modal ────────────────────────────────────────
function openTaskModal(taskId) {
  state.currentTaskId = taskId;
  const task = getTaskById(taskId);
  if (!task) {
    showToast('error', 'Không mở được nhiệm vụ', 'Không tìm thấy nhiệm vụ này. Hãy tải lại trang hoặc liên hệ admin.');
    return;
  }
  if (task.isActive === false) {
    showPausedTaskPopup(task);
    return;
  }
  const access = getTaskAccessInfo(task);
  if (!access.canStart) {
    const message = access.lockedByCategory
      ? 'Bạn đã có đơn cùng nhóm nhiệm vụ này đang chờ duyệt hoặc đã hoàn thành.'
      : (access.status === 'approved' ? 'Nhiệm vụ này đã hoàn thành, bạn không thể nộp lại.' : 'Nhiệm vụ này đang chờ admin duyệt, vui lòng không nộp lại.');
    showToast('warning', 'Nhiệm vụ đang khóa', message);
    renderTaskCards();
    return;
  }
  const instructions = Array.isArray(task.instructions) && task.instructions.length ? task.instructions : [{ text: task.desc || 'Đọc kỹ yêu cầu nhiệm vụ và nộp ảnh minh chứng rõ ràng.' }];
  const instructionWarning = String(task.instructionWarning || task.warningText || task.ageWarning || '').trim();
  const ageWarningHtml = instructionWarning
    ? `<div class="instruction-age-warning">
        <span class="instruction-age-icon">!</span>
        <strong>${escapeHtml(instructionWarning)}</strong>
      </div>`
    : '';

  // Fill instruction step
  document.getElementById('modalTitle').textContent       = task.name;
  document.getElementById('instructionIcon').textContent  = task.icon;
  document.getElementById('instructionName').textContent  = task.name;
  document.getElementById('instructionReward').textContent = `💰 Thưởng: ${formatMoney(task.reward)}`;
  document.getElementById('proofTaskIcon').textContent    = task.icon;
  document.getElementById('proofTaskName').textContent    = task.name;
  document.getElementById('proofTaskReward').textContent  = `💰 Thưởng: ${formatMoney(task.reward)}`;

  // Render instruction steps
  const stepsHtml = instructions.map((rawStep, i) => {
    const s = normalizeInstructionStep(rawStep);
    const links = s.links.filter(item => isSafeExternalUrl(item.url));
    const images = s.images.filter(item => isSafeImageSource(item.url));
    const samples = s.samples.filter(item => item.text || item.title);
    const linkHtml = links.length
      ? `<div class="instruction-link-list">${links.map((item, idx) => `<a class="instruction-link-btn" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.label || `Mở link ${idx + 1}`)}</a>`).join('')}</div>`
      : '';
    const imageHtml = images.length
      ? `<div class="instruction-image-grid">${images.map((item, idx) => `<div class="instruction-image-wrap"><img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.alt || `Ảnh minh họa bước ${i+1}.${idx+1}`)}" loading="lazy"></div>`).join('')}</div>`
      : '';
    const tagHtml = (s.tagTitle || s.tagText)
      ? `<div class="instruction-step-tag">${s.tagTitle ? `<div class="instruction-step-tag-kicker">${escapeHtml(s.tagTitle)}</div>` : ''}${s.tagText ? `<div class="instruction-step-tag-text">${escapeHtml(s.tagText)}</div>` : ''}</div>`
      : '';
    const sampleHtml = samples.length
      ? `<div class="instruction-samples">${samples.map((sample, idx) => `<div class="instruction-sample-card"><div class="instruction-sample-head"><strong>${escapeHtml(sample.title || `Mẫu nội dung ${idx + 1}`)}</strong><button type="button" class="instruction-copy-btn" onclick="copyInstructionSample(this); return false;">Copy</button></div><div class="instruction-sample-text" data-sample-text>${escapeHtml(sample.text || '')}</div></div>`).join('')}</div>`
      : '';
    return `
      <div class="instruction-step">
        <div class="step-num">${i+1}</div>
        <div class="step-content">
          ${s.title ? `<div class="step-title">${escapeHtml(s.title)}</div>` : ''}
          <div class="step-text">${escapeHtml(s.text || 'Làm theo hướng dẫn của bước này.')}</div>
          ${tagHtml}
          ${linkHtml}
          ${imageHtml}
          ${sampleHtml}
        </div>
      </div>`;
  }).join('');
  document.getElementById('instructionStepsList').innerHTML = ageWarningHtml + stepsHtml;
  document.getElementById('instructionNote').textContent = task.note || 'Hãy chụp ảnh minh chứng rõ ràng theo từng bước trước khi nộp.';

  // Reset to step 1
  goToInstruction();

  // Pre-fill user info
  const u = state.currentUser;
  document.getElementById('proofName').value  = u.name  || '';
  document.getElementById('proofPhone').value = u.phone || '';
  document.getElementById('proofBirth').value = u.birth || '';

  // Clear uploads
  state.proofFiles = [];
  const proofPreview = document.getElementById('proofPreview'); if (proofPreview) proofPreview.innerHTML = '';
  const proofInput = document.getElementById('uploadProof'); if (proofInput) proofInput.value = '';
  document.getElementById('proofError').style.display = 'none';

  // Show modal
  showModalOverlay('taskModalOverlay');
}

function closeTaskModal(e) {
  if (e.target === document.getElementById('taskModalOverlay')) closeTaskModalDirect();
}
function closeTaskModalDirect() {
  hideModalOverlay('taskModalOverlay');
}

function goToProof() {
  document.getElementById('stepInstructions').style.display = 'none';
  document.getElementById('stepProof').style.display        = 'block';
  document.getElementById('stepDot1').classList.remove('active');
  document.getElementById('stepDot1').classList.add('done');
  document.getElementById('stepDot2').classList.add('active');
  document.getElementById('stepLabel').textContent = 'Bước 2: Nộp Bằng Chứng';
}
function goToInstruction() {
  document.getElementById('stepInstructions').style.display = 'block';
  document.getElementById('stepProof').style.display        = 'none';
  document.getElementById('stepDot1').classList.add('active');
  document.getElementById('stepDot1').classList.remove('done');
  document.getElementById('stepDot2').classList.remove('active');
  document.getElementById('stepLabel').textContent = 'Bước 1: Hướng Dẫn';
}
function goBackToInstruction() { goToInstruction(); }

// Upload handlers
function getProofFileKey(file) {
  return [file.name, file.size, file.lastModified, file.type].join('::');
}

function renderProofPreview() {
  const preview = document.getElementById('proofPreview');
  if (!preview) return;
  preview.innerHTML = '';
  const files = Array.isArray(state.proofFiles) ? state.proofFiles : [];
  files.forEach((f, idx) => {
    const container = document.createElement('div');
    container.className = 'upload-preview-container';

    const img = document.createElement('img');
    img.className = 'upload-preview-item';
    img.title = f.name;
    img.alt = `Ảnh minh chứng ${idx + 1}`;
    img.style.maxWidth = '120px';
    img.style.maxHeight = '90px';
    img.style.objectFit = 'cover';

    const reader = new FileReader();
    reader.onload = (e) => { img.src = e.target.result; };
    reader.onerror = () => { img.alt = 'Không xem trước được ảnh'; };
    reader.readAsDataURL(f);
    container.appendChild(img);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'upload-preview-delete';
    btn.innerHTML = '✕';
    btn.title = 'Xoá ảnh';
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      state.proofFiles.splice(idx, 1);
      const input = document.getElementById('uploadProof');
      if (input) input.value = '';
      renderProofPreview();
    });
    container.appendChild(btn);
    preview.appendChild(container);
  });
}

function handleProofUpload(input) {
  const errEl = document.getElementById('proofError');
  if (errEl) errEl.style.display = 'none';

  const incoming = Array.from(input?.files || []);
  if (!Array.isArray(state.proofFiles)) state.proofFiles = [];

  const MAX_FILES = MAX_IMAGES_PER_SUBMISSION;
  const maxUploadImageMb = Math.max(1, Math.round(MAX_UPLOAD_IMAGE_BYTES / 1024 / 1024));
  const allowed = /^image\/(png|jpe?g|webp)$/i;
  const currentKeys = new Set(state.proofFiles.map(getProofFileKey));

  for (const file of incoming) {
    if (!allowed.test(file.type) || file.size > MAX_UPLOAD_IMAGE_BYTES) {
      if (errEl) {
        errEl.textContent = `Chỉ hỗ trợ ảnh PNG, JPG/JPEG, WEBP và mỗi ảnh gốc nhỏ hơn ${maxUploadImageMb}MB.`;
        errEl.style.display = 'block';
      }
      continue;
    }
    const key = getProofFileKey(file);
    if (!currentKeys.has(key)) {
      state.proofFiles.push(file);
      currentKeys.add(key);
    }
  }

  if (state.proofFiles.length > MAX_FILES) {
    state.proofFiles = state.proofFiles.slice(0, MAX_FILES);
    if (errEl) {
      errEl.textContent = `Tối đa ${MAX_FILES} ảnh minh chứng cho mỗi đơn.`;
      errEl.style.display = 'block';
    }
  }

  if (input) input.value = '';
  renderProofPreview();
}

// Submit proof
function submitProof() {
  if (!getAuthToken()) {
    showToast('error', 'Chưa đăng nhập', 'Vui lòng đăng nhập để nộp bài');
    return;
  }
  const name  = document.getElementById('proofName').value.trim();
  const phone = document.getElementById('proofPhone').value.trim();
  const birth = document.getElementById('proofBirth').value.trim();
  const files = Array.isArray(state.proofFiles) ? state.proofFiles : [];
  const errEl = document.getElementById('proofError');
  errEl.style.display = 'none';

  if (!name || !phone || !birth) {
    errEl.textContent = 'Vui lòng điền đầy đủ thông tin cá nhân.';
    errEl.style.display = 'block'; return;
  }
  if (!files.length) {
    errEl.textContent = 'Vui lòng tải lên ít nhất 1 ảnh minh chứng.';
    errEl.style.display = 'block'; return;
  }
  if (files.length > MAX_IMAGES_PER_SUBMISSION) {
    errEl.textContent = `Tối đa ${MAX_IMAGES_PER_SUBMISSION} ảnh minh chứng cho mỗi đơn.`;
    errEl.style.display = 'block'; return;
  }
  const maxUploadImageMb = Math.max(1, Math.round(MAX_UPLOAD_IMAGE_BYTES / 1024 / 1024));
  const invalid = files.find(file => !/^image\/(png|jpe?g|webp)$/i.test(file.type) || file.size > MAX_UPLOAD_IMAGE_BYTES);
  if (invalid) {
    errEl.textContent = `Chỉ hỗ trợ ảnh PNG, JPG/JPEG, WEBP và mỗi ảnh nhỏ hơn ${maxUploadImageMb}MB.`;
    errEl.style.display = 'block'; return;
  }

  const btn = document.getElementById('btnConfirmProof');
  btn.innerHTML = '<span class="spinner"></span> Đang xử lý...';
  btn.disabled = true;

  const formData = new FormData();
  formData.append('taskId', state.currentTaskId);
  formData.append('name', name);
  formData.append('phone', phone);
  formData.append('birth', birth);
  files.forEach(file => formData.append('screenshots', file, file.name));

  apiRequest('/api/submissions', {
      method: 'POST',
      body: formData,
    })
    .then(async () => {
      await loadUserSnapshotFromApi();
      state.proofFiles = [];
      closeTaskModalDirect();
      btn.innerHTML = 'Xác Thực & Nộp';
      btn.disabled = false;
      renderTaskCards();
      renderActivityLog();
      updateStats();
      showToast('success', 'Đã gửi bằng chứng', 'Bằng chứng đã gửi tới Admin để duyệt.');
    }).catch(error => {
      btn.innerHTML = 'Xác Thực & Nộp';
      btn.disabled = false;
      console.error('Submit proof error:', error);
      errEl.textContent = getFriendlyErrorMessage(error, 'Không thể gửi bằng chứng');
      errEl.style.display = 'block';
    });
}

// Frontend never changes balances directly. Money is updated only by backend transactions.

// ── Withdraw Modal ────────────────────────────────────
function openWithdrawModal() {
  state.activeView = 'withdraw';
  updateBottomNavActive('withdraw');
  renderSidebar();
  document.getElementById('wdBalance').textContent   = formatMoney(state.balance);
  const formEl = document.getElementById('wdFormArea');
  const bankInput = document.getElementById('wdBank');
  const amountInput = document.getElementById('wdAmount');
  const amountText = document.getElementById('wdAmountText');
  formEl.style.display = 'block';
  if (bankInput) bankInput.value = '';
  if (amountInput) amountInput.value = '';
  if (amountText) amountText.value = '';
  document.querySelectorAll('#wdBankGrid .withdraw-chip, #wdAmountGrid .withdraw-chip').forEach(btn => {
    btn.disabled = false;
    btn.removeAttribute('aria-disabled');
  });
  document.querySelectorAll('.withdraw-chip.active').forEach(el => el.classList.remove('active'));
  document.getElementById('wdError').style.display = 'none';
  showModalOverlay('withdrawModalOverlay');
}
function closeWithdrawModal(e) {
  if (e.target === document.getElementById('withdrawModalOverlay')) closeWithdrawModalDirect();
}
function closeWithdrawModalDirect() {
  hideModalOverlay('withdrawModalOverlay');
  state.activeView = 'home';
  renderSidebar();
  const sidebarToggle = document.getElementById('sidebarToggle');
  if (sidebarToggle) sidebarToggle.style.display = '';
}
function chooseWithdrawBank(bank) {
  const bankInput = document.getElementById('wdBank');
  if (bankInput) bankInput.value = bank;
  document.querySelectorAll('#wdBankGrid .withdraw-chip').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.bank === bank);
  });
}
function chooseWithdrawAmount(amount) {
  const amountInput = document.getElementById('wdAmount');
  const amountText = document.getElementById('wdAmountText');
  if (amountInput) amountInput.value = amount;
  if (amountText) amountText.value = formatMoney(amount);
  document.querySelectorAll('#wdAmountGrid .withdraw-chip').forEach(btn => {
    btn.classList.toggle('active', parseInt(btn.dataset.amount, 10) === amount);
  });
}
function submitWithdraw() {
  const amount  = parseInt(document.getElementById('wdAmount').value) || 0;
  const bank    = document.getElementById('wdBank').value.trim();
  const account = document.getElementById('wdAccount').value.trim();
  const owner   = document.getElementById('wdOwner').value.trim();
  const errEl   = document.getElementById('wdError');
  errEl.style.display = 'none';
  errEl.textContent = '';
  errEl.innerHTML = '';

  const missingFields = [];
  if (!bank) missingFields.push('ngân hàng');
  if (!amount) missingFields.push('số tiền muốn rút');
  if (!account) missingFields.push('số tài khoản');
  if (!owner) missingFields.push('tên chủ tài khoản');

  // Luồng mới: bắt buộc nhập đủ textfield/chọn đủ thông tin trước,
  // sau đó mới kiểm tra và hiển thị điều kiện rút tiền.
  if (missingFields.length) {
    errEl.innerHTML = `❌ Vui lòng nhập đầy đủ thông tin rút tiền trước khi kiểm tra điều kiện: <strong>${missingFields.join(', ')}</strong>.`;
    errEl.style.display = 'block';
    return;
  }

  const approved = state.tasks.filter(t => t.status === 'approved').length;
  const taskOk = approved >= MIN_TASKS;
  const balanceOk = state.balance >= MIN_WITHDRAW;

  if (!balanceOk) {
    errEl.innerHTML = `❌ Số dư của bạn chưa đủ điều kiện rút tiền. Cần tối thiểu <strong>${formatMoney(MIN_WITHDRAW)}</strong>, hiện tại bạn có <strong>${formatMoney(state.balance)}</strong>.`;
    errEl.style.display = 'block';
    return;
  }

  if (amount < MIN_WITHDRAW) {
    errEl.innerHTML = `❌ Số tiền rút chưa hợp lệ. Vui lòng chọn mệnh giá từ <strong>${formatMoney(MIN_WITHDRAW)}</strong> trở lên.`;
    errEl.style.display = 'block';
    return;
  }

  if (amount > state.balance) {
    errEl.innerHTML = `❌ Số tiền rút vượt quá số dư khả dụng. Số dư hiện tại của bạn là <strong>${formatMoney(state.balance)}</strong>.`;
    errEl.style.display = 'block';
    return;
  }

  if (!taskOk) {
    errEl.innerHTML = `❌ Số dư đã đạt điều kiện rút tiền. Bạn cần hoàn thành đủ <strong>${MIN_TASKS}</strong> nhiệm vụ được duyệt. Hiện tại bạn có <strong>${approved}/${MIN_TASKS}</strong> nhiệm vụ.`;
    errEl.style.display = 'block';
    return;
  }
  const btn = document.getElementById('btnWithdraw');
  btn.innerHTML = '<span class="spinner"></span> Đang xử lý...';
  btn.disabled = true;

  if (!getAuthToken()) {
    errEl.textContent = 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    errEl.style.display = 'block';
    btn.innerHTML = '💸 Xác Nhận Rút Tiền';
    btn.disabled = false;
    return;
  }

  apiRequest('/api/withdrawals', {
    method: 'POST',
    body: JSON.stringify({ amount, bank, account, owner }),
  }).then(async () => {
    await loadUserSnapshotFromApi();
    closeWithdrawModalDirect();
    btn.innerHTML = '💸 Xác Nhận Rút Tiền';
    btn.disabled = false;
    updateStats();
    showToast('success', 'Yêu cầu rút tiền đã gửi!', `${formatMoney(amount)} đang chờ admin duyệt/chuyển khoản`);
  }).catch(error => {
    errEl.textContent = error.message || 'Không thể gửi yêu cầu rút tiền';
    errEl.style.display = 'block';
    btn.innerHTML = '💸 Xác Nhận Rút Tiền';
    btn.disabled = false;
  });
}

// ── FAQ ───────────────────────────────────────────────
// Support chat
function ensureSupportChatWidget() {
  if (!state.currentUser || isAdminUser()) {
    document.getElementById('supportChatWidget')?.remove();
    return;
  }
  let widget = document.getElementById('supportChatWidget');
  if (!widget) {
    widget = document.createElement('div');
    widget.id = 'supportChatWidget';
    widget.className = 'support-chat-widget';
    document.body.appendChild(widget);
  }
  renderSupportChatWidget();
}

function renderSupportChatWidget() {
  const widget = document.getElementById('supportChatWidget');
  if (!widget || !state.currentUser || isAdminUser()) return;
  const conversation = state.supportConversation;
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  const unread = Number(conversation?.userUnread || 0);
  const displayName = state.currentUser.name || state.currentUser.username || 'bạn';
  const messageHtml = messages.length
    ? messages.map(renderSupportMessage).join('')
    : `<div class="support-chat-empty">Xin chào ${escapeHtml(displayName)}, bạn có thắc mắc gì cần hỗ trợ không?</div>`;
  widget.classList.toggle('open', !!state.supportChatOpen);
  widget.innerHTML = `
    <button class="support-chat-fab" type="button" onclick="toggleSupportChat()" aria-label="Mở hỗ trợ">
      <i class="fa-solid fa-comments"></i>
      ${unread ? `<span>${unread > 9 ? '9+' : unread}</span>` : ''}
    </button>
    <section class="support-chat-panel" aria-label="Hỗ trợ">
      <div class="support-chat-head">
        <div>
          <strong>Hỗ trợ TASK EARN</strong>
          <small>Xin chào ${escapeHtml(displayName)}</small>
        </div>
        <button type="button" onclick="toggleSupportChat(false)" aria-label="Đóng"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div class="support-chat-greeting">Bạn có thắc mắc gì về nhiệm vụ, rút tiền hoặc tài khoản không?</div>
      <div class="support-chat-quick">
        <button type="button" onclick="sendSupportQuickMessage('Tôi cần hỗ trợ về nhiệm vụ.')">Nhiệm vụ</button>
        <button type="button" onclick="sendSupportQuickMessage('Tôi cần hỗ trợ về rút tiền.')">Rút tiền</button>
        <button type="button" onclick="sendSupportQuickMessage('Tôi muốn kết nối với hệ thống hỗ trợ.')">Kết nối hệ thống</button>
      </div>
      <div class="support-chat-messages" id="supportChatMessages">${messageHtml}</div>
      <div class="support-chat-compose">
        <input id="supportChatImage" type="file" accept="image/png,image/jpeg,image/webp" onchange="updateSupportChatImageLabel()" hidden>
        <button class="support-attach-btn" type="button" onclick="document.getElementById('supportChatImage')?.click()" aria-label="Chọn ảnh"><i class="fa-solid fa-image"></i></button>
        <textarea id="supportChatInput" rows="2" placeholder="Nhập câu hỏi của bạn..."></textarea>
        <button type="button" onclick="sendSupportMessage()" aria-label="Gửi"><i class="fa-solid fa-paper-plane"></i></button>
        <small id="supportChatImageLabel" class="support-chat-image-label"></small>
      </div>
    </section>
  `;
  setTimeout(scrollSupportChatToBottom, 0);
}

function renderSupportMessage(message, viewer = 'user') {
  const sender = String(message?.sender || '');
  const mine = viewer === 'admin' ? sender === 'admin' : sender === 'user';
  const label = sender === 'admin' ? 'Hỗ trợ' : (sender === 'system' ? 'Hệ thống' : 'Bạn');
  const time = message?.createdAt ? new Date(message.createdAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '';
  const text = String(message?.text || '').trim();
  const imageUrl = String(message?.imageUrl || '').trim();
  const imageHtml = imageUrl
    ? `<a class="support-message-image-link" href="${escapeHtml(imageUrl)}" target="_blank" rel="noopener noreferrer"><img class="support-message-image" src="${escapeHtml(imageUrl)}" alt="Ảnh chat"></a>`
    : '';
  return `
    <div class="support-message ${mine ? 'mine' : 'other'} ${sender === 'system' ? 'system' : ''}">
      <div class="support-message-bubble">${text ? `<div>${escapeHtml(text)}</div>` : ''}${imageHtml}</div>
      <small>${escapeHtml(label)}${time ? ` · ${escapeHtml(time)}` : ''}</small>
    </div>`;
}

function scrollSupportChatToBottom() {
  const box = document.getElementById('supportChatMessages');
  if (box) box.scrollTop = box.scrollHeight;
}

function getSupportImageValidationError(file) {
  if (!file) return '';
  if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || '')) {
    return 'Chỉ hỗ trợ ảnh PNG, JPG/JPEG hoặc WEBP.';
  }
  if (file.size > MAX_UPLOAD_IMAGE_BYTES) {
    const maxUploadImageMb = Math.max(1, Math.round(MAX_UPLOAD_IMAGE_BYTES / 1024 / 1024));
    return `Mỗi ảnh phải nhỏ hơn ${maxUploadImageMb}MB.`;
  }
  return '';
}

function updateSupportChatImageLabel() {
  const input = document.getElementById('supportChatImage');
  const label = document.getElementById('supportChatImageLabel');
  const file = input?.files?.[0];
  if (!label) return;
  if (!file) {
    label.textContent = '';
    label.classList.remove('error');
    return;
  }
  const error = getSupportImageValidationError(file);
  label.textContent = error || `Đã chọn ảnh: ${file.name}`;
  label.classList.toggle('error', !!error);
}

function updateAdminSupportImageLabel() {
  const input = document.getElementById('adminSupportImage');
  const label = document.getElementById('adminSupportImageLabel');
  const file = input?.files?.[0];
  if (!label) return;
  if (!file) {
    label.textContent = '';
    label.classList.remove('error');
    return;
  }
  const error = getSupportImageValidationError(file);
  label.textContent = error || `Đã chọn ảnh: ${file.name}`;
  label.classList.toggle('error', !!error);
}

function toggleSupportChat(force) {
  state.supportChatOpen = typeof force === 'boolean' ? force : !state.supportChatOpen;
  ensureSupportChatWidget();
  if (state.supportChatOpen) {
    refreshSupportChat(true).catch(error => showToast('error', 'Không tải được hỗ trợ', error.message));
    setTimeout(() => document.getElementById('supportChatInput')?.focus(), 120);
  }
}

async function refreshSupportChat(render = true) {
  if (!getAuthToken() || !state.currentUser || isAdminUser()) return;
  const previousUnread = Number(state.supportConversation?.userUnread || 0);
  const conversation = await apiRequest(`/api/support-chat/mine?markRead=${state.supportChatOpen ? 'true' : 'false'}`, { method: 'GET', headers: {} });
  state.supportConversation = conversation;
  if (render) ensureSupportChatWidget();
  const nextUnread = Number(conversation?.userUnread || 0);
  if (!state.supportChatOpen && nextUnread > previousUnread) {
    showToast('info', 'Có phản hồi hỗ trợ mới', 'Bấm nút chat ở góc phải để xem phản hồi.', 5000);
  }
}

async function sendSupportMessage() {
  const input = document.getElementById('supportChatInput');
  const imageInput = document.getElementById('supportChatImage');
  const imageFile = imageInput?.files?.[0] || null;
  const text = String(input?.value || '').trim();
  if (!text && !imageFile) return;
  const imageError = getSupportImageValidationError(imageFile);
  if (imageError) {
    showToast('error', 'Ảnh không hợp lệ', imageError);
    return;
  }
  if (input) input.value = '';
  if (imageInput) imageInput.value = '';
  updateSupportChatImageLabel();
  const formData = new FormData();
  formData.append('text', text);
  if (imageFile) formData.append('image', imageFile);
  try {
    const conversation = await apiRequest('/api/support-chat/mine/messages', {
      method: 'POST',
      body: formData
    });
    state.supportConversation = conversation;
    state.supportChatOpen = true;
    ensureSupportChatWidget();
  } catch (error) {
    showToast('error', 'Không gửi được tin nhắn', error.message);
    if (input) input.value = text;
  }
}

function sendSupportQuickMessage(text) {
  const input = document.getElementById('supportChatInput');
  if (input) input.value = text;
  sendSupportMessage();
}

function renderAdminSupportCard(row) {
  const active = String(row._id) === String(state.supportAdminActiveId);
  const unread = Number(row.adminUnread || 0);
  const last = row.lastMessageAt ? new Date(row.lastMessageAt).toLocaleString('vi-VN') : '';
  return `
    <button class="admin-support-card ${active ? 'active' : ''}" type="button" onclick="adminOpenSupportConversation('${escapeHtml(row._id)}')">
      <div>
        <strong>${escapeHtml(row.name || row.username)}</strong>
        <small>@${escapeHtml(row.username)} · ${escapeHtml(last)}</small>
      </div>
      ${unread ? `<span>${unread}</span>` : ''}
      <p>${escapeHtml(row.lastMessage || 'Chưa có tin nhắn')}</p>
    </button>`;
}

function renderAdminSupportConversation(conversation) {
  if (!conversation) {
    return '<div class="admin-support-empty">Chọn một cuộc trò chuyện để phản hồi user.</div>';
  }
  const messages = Array.isArray(conversation.messages) ? conversation.messages : [];
  return `
    <div class="admin-support-conversation-head">
      <div>
        <h3>${escapeHtml(conversation.name || conversation.username)}</h3>
        <p>@${escapeHtml(conversation.username)} · ${conversation.status === 'closed' ? 'Đã đóng' : 'Đang mở'}</p>
      </div>
      <button class="btn-secondary btn-mini" type="button" onclick="adminCloseSupportConversation('${escapeHtml(conversation._id)}')">Đóng hỗ trợ</button>
    </div>
    <div class="admin-support-messages" id="adminSupportMessages">
      ${messages.map(message => renderSupportMessage(message, 'admin')).join('') || '<div class="admin-support-empty">Chưa có tin nhắn.</div>'}
    </div>
    <div class="admin-support-compose">
      <input id="adminSupportImage" type="file" accept="image/png,image/jpeg,image/webp" onchange="updateAdminSupportImageLabel()" hidden>
      <button class="btn-secondary admin-support-attach" type="button" onclick="document.getElementById('adminSupportImage')?.click()"><i class="fa-solid fa-image"></i> Ảnh</button>
      <textarea id="adminSupportReply" rows="3" placeholder="Nhập phản hồi cho user..."></textarea>
      <button class="btn-confirm" type="button" onclick="adminSendSupportReply('${escapeHtml(conversation._id)}')">Gửi phản hồi</button>
      <small id="adminSupportImageLabel" class="support-chat-image-label"></small>
    </div>`;
}

async function adminLoadSupportConversations(render = true) {
  if (!isAdminUser()) return;
  const rows = await apiRequest('/api/support-chat', { method: 'GET', headers: {} });
  state.supportAdminList = Array.isArray(rows) ? rows : [];
  if (!state.supportAdminActiveId && state.supportAdminList.length) {
    state.supportAdminActiveId = state.supportAdminList[0]._id;
  }
  if (render) renderAdminSupportTab();
}

function renderAdminSupportTab(activeConversation) {
  const cont = document.getElementById('adminTabContent');
  if (!cont) return;
  const rows = state.supportAdminList || [];
  const active = activeConversation || rows.find(row => String(row._id) === String(state.supportAdminActiveId));
  cont.innerHTML = `
    <div class="admin-toolbar">
      <div>
        <h3>Hỗ trợ người dùng</h3>
        <p style="color:var(--text-muted);font-size:13px">Tin nhắn được lưu trong database. Bản này cập nhật bằng polling, chưa dùng realtime.</p>
      </div>
      <button class="btn-secondary" type="button" onclick="adminLoadSupportConversations(true)">Làm mới</button>
    </div>
    <div class="admin-support-layout">
      <aside class="admin-support-list">
        ${rows.length ? rows.map(renderAdminSupportCard).join('') : '<div class="admin-empty">Chưa có user cần hỗ trợ.</div>'}
      </aside>
      <section class="admin-support-detail">
        ${renderAdminSupportConversation(active)}
      </section>
    </div>`;
  setTimeout(() => {
    const box = document.getElementById('adminSupportMessages');
    if (box) box.scrollTop = box.scrollHeight;
  }, 0);
}

async function adminOpenSupportConversation(id) {
  state.supportAdminActiveId = id;
  renderAdminSupportTab();
  try {
    const conversation = await apiRequest(`/api/support-chat/${encodeURIComponent(id)}`, { method: 'GET', headers: {} });
    const idx = state.supportAdminList.findIndex(row => String(row._id) === String(id));
    if (idx >= 0) state.supportAdminList[idx] = conversation;
    renderAdminSupportTab(conversation);
  } catch (error) {
    showToast('error', 'Không mở được hỗ trợ', error.message);
  }
}

async function adminSendSupportReply(id) {
  const input = document.getElementById('adminSupportReply');
  const imageInput = document.getElementById('adminSupportImage');
  const imageFile = imageInput?.files?.[0] || null;
  const text = String(input?.value || '').trim();
  if (!text && !imageFile) return;
  const imageError = getSupportImageValidationError(imageFile);
  if (imageError) {
    showToast('error', 'Ảnh không hợp lệ', imageError);
    return;
  }
  if (input) input.value = '';
  if (imageInput) imageInput.value = '';
  updateAdminSupportImageLabel();
  const formData = new FormData();
  formData.append('text', text);
  if (imageFile) formData.append('image', imageFile);
  try {
    const conversation = await apiRequest(`/api/support-chat/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      body: formData
    });
    const idx = state.supportAdminList.findIndex(row => String(row._id) === String(id));
    if (idx >= 0) state.supportAdminList[idx] = conversation;
    renderAdminSupportTab(conversation);
    showToast('success', 'Đã gửi phản hồi', 'User sẽ thấy tin nhắn trong khung chat.');
  } catch (error) {
    showToast('error', 'Không gửi được phản hồi', error.message);
    if (input) input.value = text;
  }
}

async function adminCloseSupportConversation(id) {
  try {
    const conversation = await apiRequest(`/api/support-chat/${encodeURIComponent(id)}/close`, { method: 'PATCH', headers: {} });
    const idx = state.supportAdminList.findIndex(row => String(row._id) === String(id));
    if (idx >= 0) state.supportAdminList[idx] = conversation;
    renderAdminSupportTab(conversation);
    showToast('success', 'Đã đóng hỗ trợ', 'Cuộc trò chuyện đã được đánh dấu là đã xử lý.');
  } catch (error) {
    showToast('error', 'Không đóng được hỗ trợ', error.message);
  }
}

function toggleFaq(el) {
  const wasOpen = el.classList.contains('open');
  document.querySelectorAll('.faq-item.open').forEach(f => f.classList.remove('open'));
  if (!wasOpen) el.classList.add('open');
}

function toggleLandingFaq(el) {
  const wasOpen = el.classList.contains('open');
  document.querySelectorAll('.landing-faq-item.open').forEach(f => f.classList.remove('open'));
  if (!wasOpen) el.classList.add('open');
}

// ── Toast notifications ───────────────────────────────
function showToast(type, title, msg = '', duration = 4000) {
  const icons = {
    success: 'fa-solid fa-circle-check',
    error: 'fa-solid fa-circle-xmark',
    info: 'fa-solid fa-circle-info',
    warning: 'fa-solid fa-triangle-exclamation'
  };
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const safeTitle = escapeHtml(title || 'Thông báo');
  const safeMsg = msg == null ? '' : escapeHtml(String(msg));
  toast.innerHTML = `
    <div class="toast-icon"><i class="${icons[type] || 'fa-solid fa-circle-info'}"></i></div>
    <div class="toast-content">
      <div class="toast-title">${safeTitle}</div>
      ${safeMsg ? `<div class="toast-msg">${safeMsg}</div>` : ''}
    </div>`;
  container.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('removing');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// ── Number animation ──────────────────────────────────
function animateNumber(elId, target, formatter) {
  const el = document.getElementById(elId);
  if (!el) return;
  let start = 0;
  const duration = 800;
  const step = timestamp => {
    if (!start) start = timestamp;
    const progress = Math.min((timestamp - start) / duration, 1);
    const val = Math.floor(progress * target);
    el.textContent = formatter(val);
    el.classList.add('count-anim');
    if (progress < 1) requestAnimationFrame(step);
    else el.textContent = formatter(target);
  };
  requestAnimationFrame(step);
}

// ── Auto-restore session on page load ────────────────
window.addEventListener('DOMContentLoaded', () => {
  (async () => {
    await loadSystemConfig();
    const session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (session && session.token) {
      state.authToken = session.token;
      try {
        await bootstrapConnectedSession();
        initApp();
        return;
      } catch (error) {
        console.warn('Session restore failed:', error.message);
        clearSessionState();
      }
    }
    showScreen('introScreen');
  })();
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    refreshUserSnapshotWithNotifications().catch(err => console.log('Visibility refresh skipped:', err.message));
  }
});

window.addEventListener('focus', () => {
  refreshUserSnapshotWithNotifications().catch(err => console.log('Focus refresh skipped:', err.message));
});

// Save last user on login
const origInitApp = initApp;
window.initApp = function() {
  if (state.currentUser) localStorage.setItem('taskearn_last_user', state.currentUser.username);
  origInitApp();
};

if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', setupModalObserver); } else { setupModalObserver(); }
