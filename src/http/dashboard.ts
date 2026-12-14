// 面板：纯静态单页（零构建、零依赖），Worker 直接 serve。
// 手写轻量 tRPC 客户端（superjson 仅处理 Date），登录/注册/书签管理。
// 布局：桌面左侧导航（书签/设置/账户），移动端底部 Tab Bar；书签为默认主页。
// 设计：zinc 中性基底 + 单一暖橙 accent；SVG 图标（无 emoji）；移动端首屏优先。

import { DEFAULT_LOCALE, LOCALES } from "../i18n/index.js";
import { MAX_BROWSER_IMPORT_ITEMS, NETSCAPE_PARSER_JS } from "../import/netscape.js";
import { ZIP_READER_JS } from "../import/zip.js";

// Locales are embedded as a JS literal; "<" is escaped so a translation can never close the <script>.
const I18N_JSON = JSON.stringify(LOCALES).replace(/</g, "\\u003c");

const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0c0a09">
<title>KaraClone</title>
<style>
  :root {
    --bg:#f5f5f4; --bg-deep:#efece8; --surface:#ffffff; --surface-2:#fafaf9;
    --border:#e7e5e4; --border-strong:#d6d3d1;
    --text:#1c1917; --text-2:#57534e; --text-3:#a8a29e;
    --accent:#ea580c; --accent-strong:#c2410c; --accent-soft:#fff7ed; --accent-border:#fed7aa;
    --danger:#dc2626; --danger-soft:#fef2f2; --success:#15803d; --success-soft:#f0fdf4;
    --warn:#b45309; --warn-soft:#fffbeb;
    --radius-lg:18px; --radius:12px; --radius-sm:8px;
    --shadow-xs:0 1px 2px rgba(28,25,23,.04);
    --shadow-sm:0 1px 2px rgba(28,25,23,.04),0 4px 12px -4px rgba(28,25,23,.06);
    --shadow-md:0 2px 4px rgba(28,25,23,.04),0 12px 32px -12px rgba(28,25,23,.14);
    --nav-w:244px; --topbar-h:60px;
    --spring:cubic-bezier(.16,1,.3,1);
  }
  * { box-sizing:border-box; margin:0; padding:0; }
  html { scroll-behavior:smooth; }
  body {
    font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;
    background:var(--bg); color:var(--text); -webkit-font-smoothing:antialiased; line-height:1.55;
    min-height:100dvh;
  }
  .hidden { display:none !important; }
  .muted { color:var(--text-2); font-size:13px; }
  .mono { font-variant-numeric:tabular-nums; }

  /* ============ 图标 ============ */
  .ic { width:18px; height:18px; flex:none; }
  .ic-sm { width:15px; height:15px; flex:none; }
  .ic path, .ic circle, .ic rect, .ic line, .ic polyline, .ic-sm path, .ic-sm circle, .ic-sm line { stroke:currentColor; fill:none; stroke-width:1.5; stroke-linecap:round; stroke-linejoin:round; }

  /* ============ 认证页（分割屏） ============ */
  .auth-wrap { display:flex; min-height:100dvh; }
  .auth-aside {
    display:none;
    width:42%; min-width:380px;
    background:linear-gradient(160deg,#201a15 0%,#0c0a09 72%);
    color:#fafaf9;
    padding:56px 48px;
    flex-direction:column;
    justify-content:space-between;
    position:relative; overflow:hidden;
  }
  .auth-aside::after {
    content:""; position:absolute; inset:0; pointer-events:none;
    background:radial-gradient(720px 420px at 82% 12%, rgba(234,88,12,.22), transparent 62%),
               radial-gradient(560px 380px at 8% 92%, rgba(234,88,12,.10), transparent 60%);
  }
  .auth-aside .brand-lg { display:flex; align-items:center; gap:10px; font-size:19px; font-weight:650; letter-spacing:-.02em; position:relative; z-index:1; }
  .auth-aside .mark { width:32px; height:32px; border-radius:9px; background:var(--accent); display:flex; align-items:center; justify-content:center; color:#fff; box-shadow:0 0 0 1px rgba(255,255,255,.14) inset, 0 8px 24px -8px rgba(234,88,12,.55); }
  .auth-aside blockquote { position:relative; z-index:1; max-width:34ch; }
  .auth-aside blockquote p { font-size:26px; line-height:1.35; font-weight:600; letter-spacing:-.02em; text-wrap:balance; }
  .auth-aside blockquote footer { margin-top:18px; font-size:13px; color:rgba(250,250,249,.52); }
  .auth-main { flex:1; display:flex; align-items:center; justify-content:center; padding:40px 20px 64px; }
  @media (min-width:1024px) { .auth-aside { display:flex; } }
  .auth-box { width:100%; max-width:400px; }
  .auth-brand { display:flex; align-items:center; gap:9px; margin-bottom:28px; }
  .auth-brand .mark { width:28px; height:28px; border-radius:8px; background:var(--accent); display:flex; align-items:center; justify-content:center; color:#fff; }
  .auth-brand span { font-size:16px; font-weight:650; letter-spacing:-.02em; }
  .auth-box h2 { font-size:22px; font-weight:650; letter-spacing:-.02em; margin-bottom:4px; }
  .auth-box .sub { font-size:13px; color:var(--text-2); margin-bottom:22px; }
  .form-block { display:flex; flex-direction:column; gap:16px; }
  .field { display:flex; flex-direction:column; gap:5px; }
  .field > label { font-size:12px; font-weight:550; color:var(--text-2); letter-spacing:.01em; }
  .field > input {
    width:100%; padding:10px 13px; border:1px solid var(--border-strong); border-radius:10px;
    font-size:14px; background:var(--surface); color:var(--text); font-family:inherit;
    transition:border-color .15s var(--spring), box-shadow .15s var(--spring);
  }
  .field > input:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px rgba(234,88,12,.12); }
  .field > textarea {
    width:100%; padding:9px 13px; border:1px solid var(--border-strong); border-radius:10px;
    font-size:14px; background:var(--surface); color:var(--text); font-family:inherit; resize:vertical; min-height:52px;
    transition:border-color .15s var(--spring), box-shadow .15s var(--spring);
  }
  .field > textarea:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px rgba(234,88,12,.12); }
  .btn {
    display:inline-flex; align-items:center; justify-content:center; gap:7px;
    padding:10px 16px; border:none; border-radius:10px; font-size:14px; font-weight:550;
    cursor:pointer; background:var(--accent); color:#fff; font-family:inherit;
    transition:background .15s var(--spring), transform .1s var(--spring), opacity .15s, box-shadow .15s;
  }
  .btn:hover { background:var(--accent-strong); }
  .btn:active { transform:scale(.98); }
  .btn:disabled { opacity:.55; cursor:not-allowed; }
  .btn.block { width:100%; }
  .btn.ghost { background:transparent; color:var(--text-2); }
  .btn.ghost:hover { background:var(--surface-2); color:var(--text); }
  .btn.secondary { background:var(--surface); color:var(--text); border:1px solid var(--border-strong); }
  .btn.secondary:hover { background:var(--surface-2); border-color:var(--text-3); }
  .btn.danger-ghost { background:transparent; color:var(--danger); border:1px solid rgba(220,38,38,.35); }
  .btn.danger-ghost:hover { background:var(--danger-soft); }
  .btn.sm { padding:5px 11px; font-size:12.5px; border-radius:8px; }
  .error { color:var(--danger); font-size:13px; min-height:16px; }
  .ok { color:var(--success); font-size:13px; min-height:16px; }
  .error:not(:empty):before { content:""; }
  .hint { font-size:12px; color:var(--text-3); }
  .auth-foot { margin-top:6px; font-size:13px; color:var(--text-3); text-align:center; }
  .auth-foot a { color:var(--accent-strong); cursor:pointer; text-decoration:none; }
  .auth-foot a:hover { text-decoration:underline; }

  /* ============ 主应用骨架 ============ */
  .app { display:flex; min-height:100dvh; }

  /* 桌面侧栏 */
  .sidebar {
    display:none;
    position:fixed; top:0; bottom:0; left:0; width:var(--nav-w);
    flex-direction:column;
    background:var(--surface); border-right:1px solid var(--border);
    padding:22px 14px 16px; z-index:30;
  }
  .sidebar .brand { display:flex; align-items:center; gap:9px; padding:2px 10px 20px; }
  .sidebar .brand .mark { width:30px; height:30px; border-radius:9px; background:var(--accent); display:flex; align-items:center; justify-content:center; color:#fff; box-shadow:0 6px 18px -6px rgba(234,88,12,.5); }
  .sidebar .brand .bn { font-size:16px; font-weight:650; letter-spacing:-.02em; }
  .nav-group { display:flex; flex-direction:column; gap:2px; }
  .nav-group-label { font-size:11px; font-weight:600; color:var(--text-3); letter-spacing:.06em; text-transform:uppercase; padding:14px 12px 6px; }
  .nav-item {
    display:flex; align-items:center; gap:10px; width:100%;
    padding:9px 12px; border:none; border-radius:10px; background:transparent;
    font-size:14px; font-weight:500; color:var(--text-2); cursor:pointer; font-family:inherit;
    transition:background .15s var(--spring), color .15s;
  }
  .nav-item:hover { background:var(--bg); color:var(--text); }
  .nav-item.active { background:var(--accent-soft); color:var(--accent-strong); font-weight:600; }
  .nav-item .nav-badge { margin-left:auto; font-size:11px; font-weight:600; color:var(--text-3); background:var(--bg); border-radius:999px; padding:1px 8px; }
  .sidebar-foot { margin-top:auto; padding-top:16px; border-top:1px solid var(--border); }
  .user-row { display:flex; align-items:center; gap:10px; padding:8px 12px 4px; }
  .avatar {
    width:34px; height:34px; border-radius:10px; flex:none;
    background:linear-gradient(150deg,var(--accent-soft),var(--accent-border));
    color:var(--accent-strong); display:flex; align-items:center; justify-content:center;
    font-size:14px; font-weight:650; position:relative;
  }
  .avatar .dot { position:absolute; right:-1px; bottom:-1px; width:9px; height:9px; border-radius:50%; background:var(--success); border:2px solid var(--surface); animation:pulse 2.4s var(--spring) infinite; }
  @keyframes pulse { 0%,100% { opacity:1; } 50% { opacity:.45; } }
  .user-row .u-name { font-size:13px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .user-row .u-mail { font-size:11.5px; color:var(--text-3); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .user-row { cursor:pointer; border-radius:10px; transition:background .15s var(--spring); }
  .user-row:hover { background:var(--bg); }
  .ver { padding:10px 12px 2px; font-size:11px; color:var(--text-3); font-variant-numeric:tabular-nums; letter-spacing:.02em; }

  /* 内容区 */
  .main { flex:1; min-width:0; margin-left:0; display:flex; flex-direction:column; }
  .topbar {
    display:none; align-items:center; justify-content:space-between;
    height:var(--topbar-h); padding:0 24px;
    position:sticky; top:0; z-index:20;
    background:rgba(245,245,244,.82); backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px);
    border-bottom:1px solid var(--border);
  }
  .topbar .page-title { font-size:15px; font-weight:600; letter-spacing:-.01em; }
  .content { width:100%; max-width:860px; padding:26px 18px 96px; }
  @media (min-width:768px) {
    .sidebar { display:flex; }
    .topbar { display:flex; }
    .main { margin-left:var(--nav-w); }
    .content { padding:32px 40px 64px; }
  }

  /* ============ 书签视图 ============ */
  .section-head { display:flex; align-items:baseline; justify-content:space-between; margin-bottom:16px; }
  .section-head h2 { font-size:17px; font-weight:650; letter-spacing:-.02em; }
  .section-head .count-lbl { font-size:12.5px; color:var(--text-3); }

  .quick-save {
    background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-lg);
    padding:20px; margin-bottom:26px; box-shadow:var(--shadow-xs);
  }
  .quick-save .qs-head { display:flex; align-items:center; gap:8px; margin-bottom:14px; }
  .quick-save .qs-head .ic { color:var(--accent); }
  .quick-save .qs-head h3 { font-size:14px; font-weight:600; letter-spacing:-.01em; }
  .qs-form { display:flex; flex-direction:column; gap:12px; }
  .qs-row { display:grid; grid-template-columns:1fr; gap:12px; }
  @media (min-width:560px) { .qs-row { grid-template-columns:2fr 1fr; } }
  .qs-row .field > input { padding:10px 13px; border-radius:10px; }
  .qs-submit-row { display:flex; align-items:center; gap:12px; }
  .qs-submit-row .error { margin:0; }

  .bookmark-card {
    background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-lg);
    padding:16px 18px; margin-bottom:12px; box-shadow:var(--shadow-xs);
    transition:border-color .2s var(--spring), box-shadow .2s var(--spring);
  }
  .bookmark-card:hover { border-color:var(--border-strong); box-shadow:var(--shadow-sm); }
  .bm-top { display:flex; align-items:flex-start; gap:12px; }
  .bm-favicon {
    width:34px; height:34px; border-radius:9px; flex:none; margin-top:1px;
    background:var(--surface-2); border:1px solid var(--border);
    display:flex; align-items:center; justify-content:center; overflow:hidden;
  }
  .bm-favicon img { width:18px; height:18px; border-radius:4px; }
  .bm-favicon .ic { width:15px; height:15px; color:var(--text-3); }
  .bm-main { flex:1; min-width:0; }
  .bm-title-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; }
  .bm-title { font-size:15px; font-weight:600; letter-spacing:-.01em; cursor:pointer; min-width:0; overflow-wrap:anywhere; }
  .bm-title:hover { color:var(--accent-strong); }
  .bm-url { font-size:12px; color:var(--text-3); word-break:break-all; margin-top:3px; }
  .bm-url a { color:inherit; text-decoration:none; }
  .bm-url a:hover { color:var(--accent-strong); text-decoration:underline; }
  .bm-meta { display:flex; align-items:center; gap:7px; margin-top:8px; flex-wrap:wrap; }
  .bm-date { font-size:12px; color:var(--text-3); font-variant-numeric:tabular-nums; }
  .bm-meta .sep { width:3px; height:3px; border-radius:50%; background:var(--border-strong); }
  .chip {
    display:inline-flex; align-items:center; gap:4px; background:var(--accent-soft);
    color:var(--accent-strong); border:1px solid transparent; border-radius:999px;
    padding:2px 9px; font-size:12px; font-weight:500;
  }
  .chip[data-act="edit-tags"] { cursor:pointer; }
  .chip[data-act="edit-tags"]:hover { border-color:var(--accent); }
  .chip[data-act="edit-tags"] .ic-edit { width:10px; height:10px; opacity:.5; }
  .chip[data-act="edit-tags"]:hover .ic-edit { opacity:.9; }
  .chip-x { background:none; border:none; color:inherit; opacity:.55; cursor:pointer; padding:0 0 0 2px; font-size:13px; line-height:1; }
  .chip-x:hover { opacity:1; }
  .tag-editor { margin-top:8px; background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:10px; display:flex; flex-direction:column; gap:8px; }
  .te-current { display:flex; flex-wrap:wrap; gap:5px; align-items:center; }
  .te-input-row { display:flex; gap:6px; }
  .te-input { flex:1; padding:6px 10px; border:1px solid var(--border-strong); border-radius:8px; font-size:13px; background:var(--bg); color:var(--text); font-family:inherit; }
  .te-input:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px rgba(234,88,12,.12); }
  .te-all { display:flex; flex-wrap:wrap; gap:5px; max-height:120px; overflow-y:auto; }
  .tag-opt { border:1px solid var(--border); background:transparent; color:var(--text-2); border-radius:999px; padding:2px 9px; font-size:12px; cursor:pointer; font-family:inherit; }
  .tag-opt:hover { border-color:var(--accent-border); color:var(--accent-strong); }
  .tag-opt.on { background:var(--accent-soft); border-color:var(--accent); color:var(--accent-strong); font-weight:500; }
  .status-badge { display:inline-flex; align-items:center; gap:5px; border-radius:999px; padding:2px 9px; font-size:11px; font-weight:550; }
  .status-badge .dot { width:5px; height:5px; border-radius:50%; background:currentColor; }
  .status-badge.pending { background:var(--warn-soft); color:var(--warn); }
  .status-badge.pending .dot { animation:pulse 1.6s var(--spring) infinite; }
  .status-badge.success { background:var(--success-soft); color:var(--success); }
  .status-badge.failure { background:var(--danger-soft); color:var(--danger); }
  .bm-actions { display:flex; gap:2px; flex:none; }
  .bm-actions .ic-btn {
    width:30px; height:30px; display:flex; align-items:center; justify-content:center;
    border:none; border-radius:8px; background:transparent; color:var(--text-3); cursor:pointer;
    transition:background .15s, color .15s, transform .1s var(--spring);
  }
  .bm-actions .ic-btn:hover { background:var(--bg); color:var(--text); }
  .bm-actions .ic-btn:active { transform:scale(.92); }
  .bm-actions .ic-btn.fav.on { color:var(--accent); }
  .bm-actions .ic-btn.fav.on:hover { background:var(--accent-soft); }
  .bm-actions .ic-btn.del:hover { background:var(--danger-soft); color:var(--danger); }
  @media (min-width:768px) { .bm-actions { opacity:0; transition:opacity .18s; } .bookmark-card:hover .bm-actions { opacity:1; } }

  .bm-detail {
    margin-top:14px; padding:16px; border-radius:12px;
    background:var(--surface-2); border:1px solid var(--border);
    display:flex; flex-direction:column; gap:12px;
    animation:rise .22s var(--spring);
  }
  @keyframes rise { from { opacity:0; transform:translateY(-4px); } to { opacity:1; transform:none; } }
  .bm-detail .d-item h4 { font-size:11px; font-weight:600; color:var(--text-3); letter-spacing:.05em; text-transform:uppercase; margin-bottom:5px; }
  .bm-detail .d-item .txt { font-size:13.5px; color:var(--text-2); white-space:pre-wrap; word-break:break-word; line-height:1.65; }
  .bm-detail .d-actions { display:flex; gap:8px; flex-wrap:wrap; }
  .confirm-bar { display:flex; align-items:center; gap:8px; background:var(--danger-soft); border:1px solid rgba(220,38,38,.3); border-radius:10px; padding:8px 12px; font-size:13px; color:var(--danger); margin-top:10px; animation:rise .2s var(--spring); }

  /* 工具栏 */
  .toolbar { display:flex; gap:10px; margin-bottom:14px; flex-wrap:wrap; align-items:center; }
  .search-box { position:relative; flex:1; min-width:180px; display:flex; align-items:center; }
  .search-box .ic { position:absolute; left:11px; color:var(--text-3); }
  .search-box input {
    width:100%; padding:9px 12px 9px 36px; border:1px solid var(--border-strong); border-radius:10px;
    font-size:14px; background:var(--surface); color:var(--text); font-family:inherit;
    transition:border-color .15s var(--spring), box-shadow .15s var(--spring);
  }
  .search-box input:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px rgba(234,88,12,.12); }
  .filter-group { display:flex; gap:2px; background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:3px; }
  .sort-group { display:flex; gap:2px; background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:3px; }
  .sort-btn { border:none; background:transparent; color:var(--text-3); font-size:12.5px; padding:5px 10px; border-radius:7px; cursor:pointer; font-family:inherit; transition:background .15s, color .15s; }
  .sort-btn:hover { color:var(--text); }
  .sort-btn.active { background:var(--accent-soft); color:var(--accent-strong); font-weight:600; }
  .filter-btn {
    padding:5px 12px; font-size:12.5px; border:none; border-radius:8px; cursor:pointer;
    background:transparent; color:var(--text-3); font-weight:500; font-family:inherit;
    transition:background .15s, color .15s;
  }
  .filter-btn:hover { color:var(--text); }
  .filter-btn.active { background:var(--accent-soft); color:var(--accent-strong); font-weight:600; }
  .tag-filter { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:16px; }
  .tag-chip {
    display:inline-flex; align-items:center; gap:5px; background:var(--surface);
    border:1px solid var(--border); border-radius:999px; padding:3px 11px; font-size:12px;
    color:var(--text-2); cursor:pointer; font-family:inherit;
    transition:border-color .15s, color .15s, background .15s;
  }
  .tag-chip:hover { border-color:var(--accent-border); color:var(--accent-strong); }
  .tag-chip.active { background:var(--accent-soft); border-color:var(--accent); color:var(--accent-strong); font-weight:550; }
  .tag-chip .cnt { font-size:10.5px; color:var(--text-3); font-variant-numeric:tabular-nums; }
  .tag-chip.active .cnt { color:var(--accent-strong); opacity:.7; }

  /* 分页 / 空态 / 骨架 */
  .pagination { display:flex; align-items:center; justify-content:center; gap:12px; margin-top:18px; }
  .page-info { font-size:12.5px; color:var(--text-3); font-variant-numeric:tabular-nums; }
  .empty {
    color:var(--text-3); text-align:center; padding:52px 20px; font-size:14px;
    background:var(--surface); border:1px dashed var(--border-strong); border-radius:var(--radius-lg);
  }
  .empty .empty-ic { width:40px; height:40px; margin:0 auto 12px; color:var(--text-3); opacity:.55; }
  .empty .empty-t { font-weight:550; color:var(--text-2); margin-bottom:4px; }
  .skeleton { border-radius:10px; background:linear-gradient(90deg,var(--bg) 25%,var(--bg-deep) 50%,var(--bg) 75%); background-size:200% 100%; animation:shimmer 1.5s infinite; }
  @keyframes shimmer { 0% { background-position:200% 0; } 100% { background-position:-200% 0; } }
  .skeleton-card { height:88px; margin-bottom:12px; border-radius:var(--radius-lg); }
  .load-fail { text-align:center; padding:36px 16px; color:var(--danger); font-size:14px; background:var(--surface); border:1px dashed var(--border-strong); border-radius:var(--radius-lg); }

  /* ============ 设置视图 ============ */
  .settings-grid { display:grid; gap:22px; grid-template-columns:1fr; }
  @media (min-width:900px) { .settings-grid { grid-template-columns:5fr 7fr; align-items:start; } }
  /* 标签管理 */
  .tm-bar { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-bottom:14px; }
  .tm-bar input { flex:1; min-width:160px; padding:8px 12px; border:1px solid var(--border-strong); border-radius:10px;
    font-size:13.5px; background:var(--surface); color:var(--text); font-family:inherit; }
  .tm-bar input:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px rgba(234,88,12,.12); }
  .tm-merge { display:flex; gap:8px; flex-wrap:wrap; align-items:center; padding:10px 12px; margin-bottom:12px;
    border:1px solid var(--accent); border-radius:10px; background:var(--accent-soft); font-size:13px; }
  .tm-merge select { width:auto; min-width:160px; padding:6px 30px 6px 10px; font-size:13px; }
  .tm-list { border:1px solid var(--border); border-radius:var(--radius-lg); background:var(--surface); overflow:hidden; }
  .tm-row { display:flex; align-items:center; gap:10px; padding:10px 14px; border-top:1px solid var(--border); }
  .tm-row:first-child { border-top:none; }
  .tm-row input[type=checkbox] { width:16px; height:16px; accent-color:var(--accent); flex:none; }
  .tm-name { font-size:14px; font-weight:550; color:var(--text); min-width:0; overflow-wrap:anywhere; }
  .tm-name input { width:100%; padding:5px 9px; border:1px solid var(--accent); border-radius:8px; font-size:13.5px; font-family:inherit; }
  .tm-meta { font-size:12px; color:var(--text-3); white-space:nowrap; }
  .tm-main { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; }
  .tm-acts { display:flex; gap:6px; flex:none; }
  @media (max-width:640px) { .tm-row { flex-wrap:wrap; } .tm-acts { width:100%; justify-content:flex-end; } }
  .panel {
    background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-lg);
    padding:20px; box-shadow:var(--shadow-xs);
  }
  .panel > h3 { font-size:14px; font-weight:600; letter-spacing:-.01em; margin-bottom:6px; }
  .panel > .p-desc { font-size:12.5px; color:var(--text-3); margin-bottom:16px; }
  .panel .field { margin-bottom:12px; }
  .panel .field > input { padding:9px 12px; border-radius:10px; }
  .mtn-grid { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; }
  @media (max-width:640px) { .mtn-grid { grid-template-columns:1fr; } }
  .job-list { display:flex; flex-direction:column; }
  .job {
    display:flex; align-items:center; gap:12px; padding:12px 0;
    border-bottom:1px solid var(--border);
  }
  .job:last-child { border-bottom:none; padding-bottom:0; }
  .job .j-state { width:34px; height:34px; border-radius:9px; flex:none; display:flex; align-items:center; justify-content:center; }
  .job .j-state.ok { background:var(--success-soft); color:var(--success); }
  .job .j-state.fail { background:var(--danger-soft); color:var(--danger); }
  .job .j-state.run { background:var(--accent-soft); color:var(--accent-strong); }
  .job .j-state.run .ic { animation:spin 2.4s linear infinite; }
  @keyframes spin { to { transform:rotate(360deg); } }
  .job .j-body { flex:1; min-width:0; }
  .job .j-src { font-size:13px; font-weight:550; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .job .j-desc { font-size:12px; color:var(--text-3); margin-top:2px; }
  .job .j-actions { display:flex; gap:6px; flex:none; }

  .provider-item { border:1px solid var(--border); border-radius:14px; padding:16px; margin-bottom:12px; background:var(--surface); }
  .provider-item.open { border-color:var(--accent-border); }
  .provider-item .p-head { display:flex; align-items:center; gap:12px; }
  .provider-item .p-icon { width:36px; height:36px; border-radius:10px; flex:none; display:flex; align-items:center; justify-content:center; background:var(--surface-2); border:1px solid var(--border); color:var(--text-2); }
  .provider-item .p-name { font-size:14px; font-weight:600; }
  .provider-item .p-desc { font-size:12px; color:var(--text-3); margin-top:1px; }
  .provider-item .p-badge { margin-left:auto; font-size:11.5px; font-weight:550; padding:2px 9px; border-radius:999px; }
  .provider-item .p-badge.ok { background:var(--success-soft); color:var(--success); }
  .provider-item .p-badge.no { background:var(--bg); color:var(--text-3); }
  .provider-item .edit-form { display:none; margin-top:14px; padding-top:14px; border-top:1px solid var(--border); }
  .provider-item.open .edit-form { display:block; animation:rise .2s var(--spring); }
  .edit-form .e-row { display:grid; grid-template-columns:1fr; gap:12px; }
  @media (min-width:560px) { .edit-form .e-row { grid-template-columns:1fr 1fr; } }
  .edit-form .e-line { display:flex; gap:8px; align-items:center; margin-top:12px; flex-wrap:wrap; }
  .edit-form .e-line select { flex:1; min-width:150px; }
  select {
    appearance:none; -webkit-appearance:none;
    width:100%; padding:9px 32px 9px 12px;
    border:1px solid var(--border-strong); border-radius:10px; font-size:13.5px;
    background:var(--surface) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='%23a8a29e' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E") no-repeat right 10px center;
    color:var(--text); font-family:inherit; cursor:pointer;
    transition:border-color .15s var(--spring), box-shadow .15s var(--spring);
  }
  select:focus { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px rgba(234,88,12,.12); }
  select:disabled { opacity:.55; cursor:not-allowed; }
  .fixed-model { display:flex; align-items:center; gap:8px; padding:9px 12px; border:1px solid var(--border); border-radius:10px;
    background:var(--bg); font-size:13.5px; color:var(--text); }
  .fixed-model .fm-tag { margin-left:auto; font-size:11.5px; font-weight:550; padding:2px 9px; border-radius:999px; background:var(--surface); color:var(--text-3); border:1px solid var(--border); }
  .fixed-model code { font-size:12.5px; color:var(--text-2); }
  .e-status { font-size:12px; color:var(--text-3); }
  .e-status.ok { color:var(--success); }
  .e-status.no { color:var(--danger); }
  .edit-form .err { font-size:12.5px; }

  /* ============ 账户视图 ============ */
  .account-grid { display:grid; gap:22px; grid-template-columns:1fr; }
  @media (min-width:900px) { .account-grid { grid-template-columns:6fr 6fr; align-items:start; } }
  .profile-hero {
    display:flex; align-items:center; gap:16px; padding:24px;
    background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-lg);
    margin-bottom:22px; box-shadow:var(--shadow-xs);
  }
  .profile-hero .avatar-lg {
    width:56px; height:56px; border-radius:16px; flex:none;
    background:linear-gradient(150deg,var(--accent-soft),var(--accent-border));
    color:var(--accent-strong); display:flex; align-items:center; justify-content:center;
    font-size:22px; font-weight:700;
  }
  .profile-hero .ph-name { font-size:18px; font-weight:650; letter-spacing:-.02em; }
  .profile-hero .ph-mail { font-size:13px; color:var(--text-3); margin-top:2px; word-break:break-all; }
  .profile-hero .ph-tag { margin-left:auto; }
  .kv-row { display:flex; align-items:center; justify-content:space-between; padding:13px 0; border-bottom:1px solid var(--border); }
  .kv-row:last-child { border-bottom:none; }
  .kv-row .k { font-size:13.5px; color:var(--text-2); }
  .kv-row .v { font-size:13.5px; font-weight:550; display:flex; align-items:center; gap:7px; }
  .pill { display:inline-flex; align-items:center; gap:6px; font-size:11.5px; font-weight:550; padding:2px 10px; border-radius:999px; }
  .pill.on { background:var(--success-soft); color:var(--success); }
  .pill.off { background:var(--bg); color:var(--text-3); }

  /* ============ 移动端底部导航 ============ */
  .tabbar {
    position:fixed; bottom:0; left:0; right:0; z-index:40;
    display:flex; justify-content:space-around; align-items:stretch;
    background:rgba(250,250,249,.92); backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px);
    border-top:1px solid var(--border);
    padding:4px 6px calc(6px + env(safe-area-inset-bottom));
  }
  .tabbar .tb-item {
    flex:1; display:flex; flex-direction:column; align-items:center; gap:3px;
    padding:7px 4px 5px; border:none; background:transparent; cursor:pointer;
    font-size:10.5px; font-weight:550; color:var(--text-3); font-family:inherit;
    border-radius:10px; transition:color .15s, background .15s;
  }
  .tabbar .tb-item .ic { width:21px; height:21px; transition:transform .25s var(--spring); }
  .tabbar .tb-item.active { color:var(--accent-strong); }
  .tabbar .tb-item:active { background:var(--bg); }
  .tabbar .tb-item.active .ic { transform:translateY(-1px); }
  @media (min-width:768px) { .tabbar { display:none; } }

  /* ============ Toast ============ */
  .toast {
    position:fixed; bottom:calc(84px + env(safe-area-inset-bottom)); left:50%; transform:translateX(-50%) translateY(8px);
    background:#1c1917; color:#fafaf9; padding:10px 18px; border-radius:11px; font-size:13px;
    box-shadow:var(--shadow-md); opacity:0; pointer-events:none; z-index:100;
    transition:opacity .22s var(--spring), transform .22s var(--spring);
  }
  .toast.show { opacity:1; transform:translateX(-50%) translateY(0); }
  .toast.error { background:var(--danger); }
  @media (min-width:768px) { .toast { bottom:28px; } }

  .lang-switch { display:flex; justify-content:center; margin-top:18px; }
  select.lang-select { width:auto; padding:5px 30px 5px 10px; font-size:12.5px; }

  @media (prefers-reduced-motion:reduce) {
    *, *::before, *::after { animation-duration:.01ms !important; transition-duration:.01ms !important; }
  }
</style>
</head>
<body>

<!-- 认证页 -->
<div id="auth-view" class="auth-wrap hidden">
  <aside class="auth-aside">
    <div class="brand-lg">
      <span class="mark">
        <svg class="ic" viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/><circle cx="12" cy="12" r="3.2"/></svg>
      </span>
      <span>KaraClone</span>
    </div>
    <blockquote>
      <p data-i18n="auth.tagline"></p>
      <footer data-i18n="auth.footer"></footer>
    </blockquote>
    <div style="font-size:12px;color:rgba(250,250,249,.4);position:relative;z-index:1">KaraClone · Phase 0</div>
  </aside>
  <main class="auth-main">
    <div class="auth-box">
      <div class="auth-brand">
        <span class="mark">
          <svg class="ic" viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/><circle cx="12" cy="12" r="3.2"/></svg>
        </span>
        <span>KaraClone</span>
      </div>
      <div id="auth-login-view">
        <h2 data-i18n="auth.login.title"></h2>
        <p class="sub" data-i18n="auth.login.sub"></p>
        <form id="login-form" class="form-block">
          <div class="field">
            <label for="login-email" data-i18n="auth.email"></label>
            <input id="login-email" type="email" autocomplete="email" required>
          </div>
          <div class="field">
            <label for="login-password" data-i18n="auth.password"></label>
            <input id="login-password" type="password" autocomplete="current-password" required>
          </div>
          <button type="submit" id="login-submit" class="btn block" data-i18n="auth.login.submit"></button>
          <div class="error" id="login-error"></div>
        </form>
        <p class="auth-foot"><span data-i18n="auth.login.noAccount"></span><a id="to-signup" data-i18n="auth.login.toSignup"></a></p>
      </div>
      <div id="auth-signup-view" class="hidden">
        <h2 data-i18n="auth.signup.title"></h2>
        <p class="sub" data-i18n="auth.signup.sub"></p>
        <form id="signup-form" class="form-block">
          <div class="field">
            <label for="signup-name" data-i18n="auth.signup.name"></label>
            <input id="signup-name" type="text" required>
          </div>
          <div class="field">
            <label for="signup-email" data-i18n="auth.email"></label>
            <input id="signup-email" type="email" autocomplete="email" required>
          </div>
          <div class="field">
            <label for="signup-password" data-i18n="auth.signup.password"></label>
            <input id="signup-password" type="password" autocomplete="new-password" required>
          </div>
          <div class="field">
            <label for="signup-confirm" data-i18n="auth.signup.confirm"></label>
            <input id="signup-confirm" type="password" autocomplete="new-password" required>
          </div>
          <button type="submit" id="signup-submit" class="btn block" data-i18n="auth.signup.submit"></button>
          <div class="error" id="signup-error"></div>
        </form>
        <p class="auth-foot"><span data-i18n="auth.signup.haveAccount"></span><a id="to-login" data-i18n="auth.signup.toLogin"></a></p>
      </div>
      <div class="lang-switch"><select class="lang-select" aria-label="Language"></select></div>
    </div>
  </main>
</div>

<!-- 主应用 -->
<div id="app-view" class="app hidden">
  <!-- 桌面侧栏 -->
  <aside class="sidebar">
    <div class="brand">
      <span class="mark">
        <svg class="ic" viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/><circle cx="12" cy="12" r="3.2"/></svg>
      </span>
      <span class="bn">KaraClone</span>
    </div>
    <nav class="nav-group">
      <div class="nav-group-label" data-i18n="nav.library"></div>
      <button class="nav-item active" data-nav="bookmarks">
        <svg class="ic" viewBox="0 0 24 24"><path d="M6 3.5h12A1.5 1.5 0 0 1 19.5 5v16l-4.2-2.6L12 20l-3.3-1.6L4.5 21V5A1.5 1.5 0 0 1 6 3.5Z"/></svg>
        <span data-i18n="nav.bookmarks"></span>
        <span class="nav-badge" id="nav-bm-count"></span>
      </button>
      <button class="nav-item" data-nav="tags">
        <svg class="ic" viewBox="0 0 24 24"><path d="M3.5 12.6V4.9a1.4 1.4 0 0 1 1.4-1.4h7.7l8 8a1.4 1.4 0 0 1 0 2l-7.7 7.7a1.4 1.4 0 0 1-2 0l-7.4-7.4Z"/><circle cx="8.2" cy="8.2" r="1.5"/></svg>
        <span data-i18n="nav.tags"></span>
      </button>
      <button class="nav-item" data-nav="settings">
        <svg class="ic" viewBox="0 0 24 24"><path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z"/><path d="M19.2 14.5a1.6 1.6 0 0 0 .32 1.77l.06.06a1.9 1.9 0 1 1-2.68 2.68l-.06-.06a1.6 1.6 0 0 0-1.77-.32 1.6 1.6 0 0 0-.97 1.46V20.4a1.9 1.9 0 1 1-3.79 0v-.08a1.6 1.6 0 0 0-1.05-1.46 1.6 1.6 0 0 0-1.77.32l-.06.06a1.9 1.9 0 1 1-2.68-2.68l.06-.06a1.6 1.6 0 0 0 .32-1.77 1.6 1.6 0 0 0-1.46-.97H3.6a1.9 1.9 0 1 1 0-3.79h.08a1.6 1.6 0 0 0 1.46-1.05 1.6 1.6 0 0 0-.32-1.77l-.06-.06a1.9 1.9 0 1 1 2.68-2.68l.06.06a1.6 1.6 0 0 0 1.77.32h.08a1.6 1.6 0 0 0 .97-1.46V3.6a1.9 1.9 0 1 1 3.79 0v.08a1.6 1.6 0 0 0 .97 1.46 1.6 1.6 0 0 0 1.77-.32l.06-.06a1.9 1.9 0 1 1 2.68 2.68l-.06.06a1.6 1.6 0 0 0-.32 1.77v.08a1.6 1.6 0 0 0 1.46.97h.08a1.9 1.9 0 1 1 0 3.79h-.08a1.6 1.6 0 0 0-1.46.97Z"/></svg>
        <span data-i18n="nav.settings"></span>
      </button>
    </nav>
    <nav class="nav-group">
      <div class="nav-group-label" data-i18n="nav.accountGroup"></div>
      <button class="nav-item" data-nav="account">
        <svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="8.4" r="3.6"/><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0"/></svg>
        <span data-i18n="nav.account"></span>
      </button>
    </nav>
    <div class="sidebar-foot">
      <div class="user-row" id="user-row" role="button" data-i18n-title="nav.account">
        <div class="avatar" id="user-avatar"><span class="dot"></span></div>
        <div style="min-width:0">
          <div class="u-name" id="user-name"></div>
          <div class="u-mail" id="user-mail"></div>
        </div>
      </div>
      <div class="ver" id="app-version">v0.2.0</div>
    </div>
  </aside>

  <!-- 内容 -->
  <div class="main">
    <div class="topbar">
      <div class="page-title" id="page-title"></div>
      <button id="logout-btn" class="btn ghost sm" data-i18n="common.logout"></button>
    </div>
    <div class="content">

      <!-- 书签视图（主页） -->
      <section id="bookmarks-view">
        <div class="section-head">
          <h2 data-i18n="nav.bookmarks"></h2>
          <span class="count-lbl" id="bm-count-lbl"></span>
        </div>
        <div class="quick-save">
          <div class="qs-head">
            <svg class="ic" viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            <h3 data-i18n="bm.save.heading"></h3>
          </div>
          <form id="save-form" class="qs-form">
            <div class="qs-row">
              <div class="field">
                <label for="save-url">URL</label>
                <input id="save-url" type="url" placeholder="https://example.com" required>
              </div>
              <div class="field">
                <label for="save-title" data-i18n="bm.save.titleLabel"></label>
                <input id="save-title" type="text" data-i18n-placeholder="bm.save.titlePlaceholder">
              </div>
            </div>
            <div class="field">
              <label for="save-note" data-i18n="bm.save.noteLabel"></label>
              <textarea id="save-note" rows="2" data-i18n-placeholder="bm.save.notePlaceholder"></textarea>
            </div>
            <div class="qs-submit-row">
              <button type="submit" id="save-submit" class="btn" data-i18n="common.save"></button>
              <div class="error" id="save-error"></div>
            </div>
          </form>
        </div>
        <div class="toolbar">
          <div class="search-box">
            <svg class="ic" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><line x1="16" y1="16" x2="20.5" y2="20.5"/></svg>
            <input id="search-input" type="text" data-i18n-placeholder="bm.search.placeholder">
          </div>
          <div class="filter-group" id="filter-group">
            <button class="filter-btn active" data-filter="all" data-i18n="bm.filter.all"></button>
            <button class="filter-btn" data-filter="fav" data-i18n="bm.filter.fav"></button>
            <button class="filter-btn" data-filter="archived" data-i18n="bm.filter.archived"></button>
          </div>
          <div class="sort-group" id="sort-group">
            <button class="sort-btn active" data-sort="desc" data-i18n="bm.sort.newest"></button>
            <button class="sort-btn" data-sort="asc" data-i18n="bm.sort.oldest"></button>
          </div>
        </div>
        <div class="tag-filter" id="tag-filter"></div>
        <div id="bookmark-list"></div>
        <div class="pagination hidden" id="pagination">
          <button class="btn secondary sm" id="prev-page" data-i18n="bm.page.prev"></button>
          <span class="page-info" id="page-info"></span>
          <button class="btn secondary sm" id="next-page" data-i18n="bm.page.next"></button>
        </div>
      </section>

      <!-- 设置视图 -->
      <section id="settings-view" class="hidden">
        <div class="section-head">
          <h2 data-i18n="nav.settings"></h2>
          <span class="count-lbl" data-i18n="settings.sub"></span>
        </div>
        <div class="settings-grid">
          <div class="panel">
            <h3 data-i18n="import.title"></h3>
            <p class="p-desc" data-i18n="import.desc"></p>
            <form id="import-form">
              <div class="field">
                <label for="import-url" data-i18n="import.sourceUrl"></label>
                <input id="import-url" type="url" placeholder="https://karakeep.example.com" required>
              </div>
              <div class="field">
                <label for="import-email" data-i18n="auth.email"></label>
                <input id="import-email" type="email" autocomplete="off" required>
              </div>
              <div class="field">
                <label for="import-password" data-i18n="auth.password"></label>
                <input id="import-password" type="password" autocomplete="off" required>
              </div>
              <button type="submit" id="import-submit" class="btn block" data-i18n="import.submit"></button>
              <div class="error" id="import-error" style="margin-top:8px"></div>
            </form>
            <h3 style="font-size:13px;margin:22px 0 6px" data-i18n="bimport.title"></h3>
            <p class="p-desc" style="margin-bottom:10px" data-i18n="bimport.desc"></p>
            <div class="field">
              <input id="bimport-file" type="file" accept=".html,.htm,.zip,text/html,application/zip" data-i18n-title="bimport.choose">
            </div>
            <div class="muted" id="bimport-preview" style="font-size:12.5px;margin-bottom:10px"></div>
            <button type="button" id="bimport-submit" class="btn block" data-i18n="bimport.submit" disabled></button>
            <div class="error" id="bimport-error" style="margin-top:8px"></div>
            <h3 style="font-size:13px;margin:20px 0 10px" data-i18n="mtn.title"></h3>
            <p class="p-desc" style="margin-bottom:10px" data-i18n="mtn.desc"></p>
            <div class="mtn-grid">
              <button type="button" class="btn secondary" data-mtn="import" data-i18n="mtn.import"></button>
              <button type="button" class="btn secondary" data-mtn="retag" data-i18n="mtn.retag"></button>
              <button type="button" class="btn secondary" data-mtn="translate" data-i18n="mtn.translate"></button>
              <button type="button" class="btn secondary" data-mtn="regenerate" data-i18n="mtn.regenerate"></button>
              <button type="button" class="btn secondary" data-mtn="previews" data-i18n="mtn.previews"></button>
              <button type="button" class="btn secondary hidden" data-mtn="embed" data-i18n="mtn.embed" id="mtn-embed"></button>
            </div>
            <h3 style="font-size:13px;margin:20px 0 10px" data-i18n="jobs.title"></h3>
            <div class="job-list" id="import-jobs"></div>
          </div>
          <div>
            <div class="panel" style="margin-bottom:20px">
              <h3 data-i18n="ai.title"></h3>
              <p class="p-desc" data-i18n="ai.desc"></p>
              <div id="provider-list"></div>
            </div>
            <div class="panel">
              <h3 data-i18n="models.title"></h3>
              <p class="p-desc" data-i18n="models.desc"></p>
              <div class="field">
                <label for="chat-model-select" data-i18n="models.chatLabel"></label>
                <select id="chat-model-select"><option value="" data-i18n="models.chatPlaceholder"></option></select>
              </div>
              <!-- Embedding model is fixed for now (Workers AI bge-m3, src/search/semantic.ts); choosing one is a future feature. -->
              <div class="field">
                <label data-i18n="models.embedLabel"></label>
                <div class="fixed-model" id="embed-model-display"></div>
                <div class="muted" id="embed-model-note" style="margin-top:6px;font-size:12.5px"></div>
              </div>
              <button type="button" id="save-selection" class="btn block" data-i18n="models.save"></button>
              <div class="error" id="llm-error" style="margin-top:8px"></div>
              <div class="muted" id="llm-status" style="margin-top:6px"></div>
            </div>
          </div>
        </div>
      </section>

      <!-- 标签管理视图 -->
      <section id="tags-view" class="hidden">
        <div class="section-head">
          <h2 data-i18n="nav.tags"></h2>
          <span class="count-lbl" id="tm-count"></span>
        </div>
        <div class="tm-bar">
          <input id="tm-search" type="search" data-i18n-placeholder="tagm.searchPlaceholder">
          <button type="button" class="btn secondary sm" id="tm-delete-unused" data-i18n="tagm.deleteUnused"></button>
        </div>
        <form class="tm-bar" id="tm-create-form">
          <input id="tm-new-name" maxlength="100" data-i18n-placeholder="tagm.newPlaceholder">
          <button type="submit" class="btn sm" data-i18n="tagm.create"></button>
        </form>
        <div class="tm-merge hidden" id="tm-merge-bar"></div>
        <div id="tm-list"></div>
      </section>

      <!-- 账户视图 -->
      <section id="account-view" class="hidden">
        <div class="section-head">
          <h2 data-i18n="nav.account"></h2>
          <span class="count-lbl" data-i18n="account.sub"></span>
        </div>
        <div class="profile-hero" id="profile-hero"></div>
        <div class="account-grid">
          <div class="panel">
            <h3 data-i18n="account.profile"></h3>
            <p class="p-desc" data-i18n="account.profileDesc"></p>
            <div class="kv-row"><span class="k" data-i18n="account.name"></span><span class="v" id="acc-name"></span></div>
            <div class="kv-row"><span class="k" data-i18n="account.email"></span><span class="v" id="acc-email"></span></div>
            <div class="kv-row"><span class="k" data-i18n="account.id"></span><span class="v mono" id="acc-id" style="font-size:12px;color:var(--text-3)"></span></div>
          </div>
          <div class="panel">
            <h3 data-i18n="account.prefs"></h3>
            <p class="p-desc" data-i18n="account.prefsDesc"></p>
            <div class="kv-row"><span class="k" data-i18n="account.clickAction"></span><span class="v" id="acc-click"></span></div>
            <div class="kv-row"><span class="k" data-i18n="account.archiveDisplay"></span><span class="v" id="acc-archive"></span></div>
            <div class="kv-row"><span class="k" data-i18n="account.timezone"></span><span class="v"><select class="lang-select" id="acc-tz" data-i18n-title="account.timezone" style="max-width:260px"></select></span></div>
            <div class="kv-row"><span class="k" data-i18n="lang.label"></span><span class="v"><select class="lang-select" aria-label="Language"></select></span></div>
            <div class="kv-row"><span class="k" data-i18n="account.backup"></span><span class="v"><span class="pill off" id="acc-backup" data-i18n="account.backupOff"></span></span></div>
          </div>
          <div class="panel" style="margin-top:22px;border-color:rgba(220,38,38,.25)">
            <h3 data-i18n="account.session"></h3>
            <p class="p-desc" data-i18n="account.sessionDesc"></p>
            <button type="button" id="logout-btn-acc" class="btn danger-ghost" data-i18n="common.logout"></button>
          </div>
        </div>
      </section>

    </div>
  </div>
</div>

<!-- 移动端底部导航 -->
<nav class="tabbar hidden" id="tabbar">
  <button class="tb-item active" data-nav="bookmarks">
    <svg class="ic" viewBox="0 0 24 24"><path d="M6 3.5h12A1.5 1.5 0 0 1 19.5 5v16l-4.2-2.6L12 20l-3.3-1.6L4.5 21V5A1.5 1.5 0 0 1 6 3.5Z"/></svg>
    <span data-i18n="nav.bookmarks"></span>
  </button>
  <button class="tb-item" data-nav="tags">
    <svg class="ic" viewBox="0 0 24 24"><path d="M3.5 12.6V4.9a1.4 1.4 0 0 1 1.4-1.4h7.7l8 8a1.4 1.4 0 0 1 0 2l-7.7 7.7a1.4 1.4 0 0 1-2 0l-7.4-7.4Z"/><circle cx="8.2" cy="8.2" r="1.5"/></svg>
    <span data-i18n="nav.tags"></span>
  </button>
  <button class="tb-item" data-nav="settings">
    <svg class="ic" viewBox="0 0 24 24"><path d="M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.05.05a2 2 0 1 1-2.83 2.83l-.05-.05a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.05.05a2 2 0 1 1-2.83-2.83l.05-.05a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1.03H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.87l-.05-.05a2 2 0 1 1 2.83-2.83l.05.05a1.7 1.7 0 0 0 1.87.34h.08a1.7 1.7 0 0 0 1.03-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.55 1.7 1.7 0 0 0 1.87-.34l.05-.05a2 2 0 1 1 2.83 2.83l-.05.05a1.7 1.7 0 0 0-.34 1.87v.08a1.7 1.7 0 0 0 1.55 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1.03Z"/></svg>
    <span data-i18n="nav.settings"></span>
  </button>
  <button class="tb-item" data-nav="account">
    <svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="8.4" r="3.6"/><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0"/></svg>
    <span data-i18n="nav.me"></span>
  </button>
</nav>

<div class="toast" id="toast"></div>

<script>
(function () {
  var base = location.origin;
  var apiKey = localStorage.getItem("karaclone_api_key") || "";
  var user = null;

  // ---- i18n ----
  // Locale JSON comes from src/i18n/*.json. Choice: saved > browser languages > default.
  var I18N = ${I18N_JSON};
  var DEFAULT_LANG = ${JSON.stringify(DEFAULT_LOCALE)};
  var lang = pickLang();
  function pickLang() {
    var saved = localStorage.getItem("karaclone_lang");
    if (saved && I18N[saved]) return saved;
    var codes = Object.keys(I18N);
    var prefs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ""];
    for (var i = 0; i < prefs.length; i++) {
      var p = String(prefs[i] || "");
      if (I18N[p]) return p;
      var primary = p.split("-")[0].toLowerCase();
      for (var j = 0; j < codes.length; j++) {
        if (codes[j].split("-")[0].toLowerCase() === primary) return codes[j];
      }
    }
    return DEFAULT_LANG;
  }
  // tr(key, { name: value }) replaces {name} placeholders; missing keys fall back to the default locale, then the key.
  function tr(key, vars) {
    var s = (I18N[lang] || {})[key];
    if (s == null) s = I18N[DEFAULT_LANG][key];
    if (s == null) s = key;
    if (vars) {
      Object.keys(vars).forEach(function (k) { s = s.split("{" + k + "}").join(String(vars[k])); });
    }
    return s;
  }
  function applyI18n() {
    document.documentElement.lang = lang;
    document.title = tr("app.title");
    document.querySelectorAll("[data-i18n]").forEach(function (el) { el.textContent = tr(el.getAttribute("data-i18n")); });
    document.querySelectorAll("[data-i18n-placeholder]").forEach(function (el) { el.setAttribute("placeholder", tr(el.getAttribute("data-i18n-placeholder"))); });
    document.querySelectorAll("[data-i18n-title]").forEach(function (el) { el.setAttribute("title", tr(el.getAttribute("data-i18n-title"))); });
    document.querySelectorAll(".lang-select").forEach(function (sel) {
      if (!sel.options.length) {
        Object.keys(I18N).forEach(function (code) {
          var o = document.createElement("option");
          o.value = code;
          o.textContent = I18N[code]["lang.name"] || code;
          sel.appendChild(o);
        });
      }
      sel.value = lang;
    });
  }
  function setLang(code) {
    if (!I18N[code] || code === lang) return;
    lang = code;
    localStorage.setItem("karaclone_lang", code);
    applyI18n();
    if (document.getElementById("app-view").classList.contains("hidden")) return;
    // Re-render the JS-built parts of the current view in the new language.
    document.getElementById("page-title").textContent = tr(VIEW_TITLES[currentView] || "nav.bookmarks");
    renderImportJobs();
    if (currentView === "bookmarks") loadBookmarks(true);
    else if (currentView === "settings") loadLlmConfig();
    else if (currentView === "account") loadAccount();
  }
  document.addEventListener("change", function (e) {
    if (e.target && e.target.classList && e.target.classList.contains("lang-select")) setLang(e.target.value);
  });
  applyI18n();

  // ---- superjson（仅 Date）----
  function deserializeSuperjson(payload) {
    if (!payload || typeof payload !== "object" || !("json" in payload)) return payload;
    var json = payload.json, meta = payload.meta;
    if (!meta || !meta.values) return json;
    var values = meta.values;
    if (Array.isArray(values)) {
      var i = 0;
      function walkArr(v) {
        if (values[i] === "Date") { i++; return new Date(v); }
        if (Array.isArray(v)) return v.map(walkArr);
        if (v && typeof v === "object") {
          var o = {};
          Object.keys(v).forEach(function (k) { o[k] = walkArr(v[k]); });
          return o;
        }
        return v;
      }
      return walkArr(json);
    }
    // 对象形式：路径 → 类型数组（如 {"bookmarks.0.createdAt": ["Date"]}）
    function getPath(obj, path) {
      var cur = obj;
      var parts = path.split(".");
      for (var i = 0; i < parts.length; i++) {
        if (cur == null) return undefined;
        cur = cur[parts[i]];
      }
      return cur;
    }
    function setPath(obj, path, val) {
      var cur = obj;
      var parts = path.split(".");
      for (var i = 0; i < parts.length - 1; i++) {
        if (cur[parts[i]] == null) cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = val;
    }
    Object.keys(values).forEach(function (path) {
      var types = values[path];
      var val = getPath(json, path);
      if (val === undefined) return;
      if (types.indexOf("Date") !== -1) setPath(json, path, new Date(val));
    });
    return json;
  }

  // ---- superjson 序列化（仅 Date，对象形式 meta）----
  function serializeSuperjson(input) {
    var values = {};
    function walk(v, path) {
      if (v instanceof Date) { values[path] = ["Date"]; return v.toISOString(); }
      if (Array.isArray(v)) return v.map(function (x, i) { return walk(x, path + "." + i); });
      if (v && typeof v === "object") {
        var o = {};
        Object.keys(v).forEach(function (k) { o[k] = walk(v[k], path ? path + "." + k : k); });
        return o;
      }
      return v;
    }
    var json = walk(input, "");
    var keys = Object.keys(values);
    return keys.length ? { json: json, meta: { values: values } } : { json: json };
  }

  // ---- tRPC 客户端 ----
  async function trpc(path, input, method) {
    // Accept-Language tells the server which language to answer in (messages, errors).
    var headers = { "Content-Type": "application/json", "Accept-Language": lang };
    if (apiKey) headers["Authorization"] = "Bearer " + apiKey;
    var url = base + "/api/trpc/" + path + "?batch=1";
    var body;
    if (method === "GET") {
      url += "&input=" + encodeURIComponent(JSON.stringify({ "0": serializeSuperjson(input || {}) }));
    } else {
      body = JSON.stringify({ "0": serializeSuperjson(input || {}) });
    }
    var res = await fetch(url, { method: method || "POST", headers: headers, body: body });
    var data = await res.json();
    var item = data[0];
    if (item.error) {
      var msg = (item.error.json && item.error.json.message) || item.error.message || tr("common.requestFailed");
      var err = new Error(msg);
      err.code = item.error.json && item.error.json.data && item.error.json.data.code;
      throw err;
    }
    return deserializeSuperjson(item.result.data);
  }

  // ---- 工具 ----
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  // The user's time zone (users.settings.timezone); null until loaded → the device's zone.
  var userTz = null;
  // users.settings.archiveDisplayBehaviour ("show" | "hide").
  var archiveBehaviour = "show";
  function deviceTz() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (e) { return "UTC"; }
  }
  function tzOffset(tz) {
    try {
      var parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(new Date());
      for (var i = 0; i < parts.length; i++) if (parts[i].type === "timeZoneName") return parts[i].value.replace("GMT", "UTC");
    } catch (e) { /* 旧浏览器 */ }
    return "";
  }
  function tzLabel(tz) {
    var off = tzOffset(tz);
    return tz.replace(/_/g, " ") + (off && off !== tz ? " (" + (off === "UTC" ? "UTC+0" : off) + ")" : "");
  }
  function fillTzSelect(current) {
    var sel = document.getElementById("acc-tz");
    var zones = [];
    try { zones = Intl.supportedValuesOf("timeZone").slice(); } catch (e) { /* 旧浏览器：只列当前和本机 */ }
    if (zones.indexOf("UTC") === -1) zones.unshift("UTC");
    var dev = deviceTz();
    [current, dev].forEach(function (z) { if (z && zones.indexOf(z) === -1) zones.push(z); });
    zones.sort();
    var html = '<option value="' + esc(dev) + '">' + esc(tr("account.tzDevice", { tz: tzLabel(dev) })) + "</option>";
    for (var i = 0; i < zones.length; i++) {
      html += '<option value="' + esc(zones[i]) + '"' + (zones[i] === current ? " selected" : "") + ">" + esc(tzLabel(zones[i])) + "</option>";
    }
    sel.innerHTML = html;
    if (current === dev) sel.selectedIndex = 0;
  }
  function fmtDate(d) {
    if (!d) return "";
    var dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return "";
    var now = new Date();
    var diff = now - dt;
    if (diff < 60 * 1000) return tr("time.justNow");
    if (diff < 3600 * 1000) return tr("time.minutesAgo", { n: Math.floor(diff / 60000) });
    if (diff < 24 * 3600 * 1000) return tr("time.hoursAgo", { n: Math.floor(diff / 3600000) });
    if (diff < 7 * 24 * 3600 * 1000) return tr("time.daysAgo", { n: Math.floor(diff / 86400000) });
    var opts = { year: "numeric", month: "short", day: "numeric" };
    if (userTz) opts.timeZone = userTz;
    try { return dt.toLocaleDateString(lang, opts); }
    catch (e) { return dt.toLocaleDateString(lang, { year: "numeric", month: "short", day: "numeric" }); }
  }
  function faviconUrl(url) {
    try { return "https://www.google.com/s2/favicons?domain=" + encodeURIComponent(new URL(url).hostname) + "&sz=32"; }
    catch (e) { return ""; }
  }
  var toastTimer = null;
  function toast(msg, isError) {
    var el = document.getElementById("toast");
    el.textContent = msg;
    el.className = "toast show" + (isError ? " error" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = "toast"; }, 2600);
  }

  // ---- 视图切换（三视图 + 侧栏/底部导航同步） ----
  var VIEW_TITLES = { bookmarks: "nav.bookmarks", tags: "nav.tags", settings: "nav.settings", account: "nav.account" };
  var currentView = "bookmarks";
  function switchView(name) {
    ["bookmarks", "tags", "settings", "account"].forEach(function (v) {
      document.getElementById(v + "-view").classList.toggle("hidden", v !== name);
    });
    document.querySelectorAll("[data-nav]").forEach(function (el) {
      el.classList.toggle("active", el.dataset.nav === name);
    });
    currentView = name;
    document.getElementById("page-title").textContent = tr(VIEW_TITLES[name] || "nav.bookmarks");
    if (name === "bookmarks") { startAutoRefresh(); }
    else { stopAutoRefresh(); }
    if (name === "settings") { loadLlmConfig(); loadImportJobs(); startImportPolling(); }
    else if (name === "account") { loadAccount(); }
    else if (name === "tags") { loadTagManager(); }
  }
  document.querySelectorAll("[data-nav]").forEach(function (el) {
    el.addEventListener("click", function () { switchView(el.dataset.nav); });
  });

  // ---- 认证可见性 ----
  function showAuth() {
    document.getElementById("auth-view").classList.remove("hidden");
    document.getElementById("app-view").classList.add("hidden");
    document.getElementById("tabbar").classList.add("hidden");
  }
  function showApp() {
    document.getElementById("auth-view").classList.add("hidden");
    document.getElementById("app-view").classList.remove("hidden");
    document.getElementById("tabbar").classList.remove("hidden");
  }

  // ---- 登录 / 注册切换 ----
  function authSwitch(toLogin) {
    document.getElementById("auth-login-view").classList.toggle("hidden", !toLogin);
    document.getElementById("auth-signup-view").classList.toggle("hidden", toLogin);
  }
  document.getElementById("to-signup").addEventListener("click", function () { authSwitch(false); });
  document.getElementById("to-login").addEventListener("click", function () { authSwitch(true); });

  document.getElementById("login-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    var errEl = document.getElementById("login-error");
    var btn = document.getElementById("login-submit");
    errEl.textContent = "";
    btn.disabled = true;
    btn.textContent = tr("auth.login.submitting");
    try {
      var email = document.getElementById("login-email").value.trim();
      var password = document.getElementById("login-password").value;
      var result = await trpc("apiKeys.exchange", {
        keyName: "Dashboard: (" + Math.random().toString(36).slice(2, 8) + ")",
        email: email,
        password: password
      });
      apiKey = result.key;
      localStorage.setItem("karaclone_api_key", apiKey);
      await loadApp();
    } catch (err) {
      errEl.textContent = err.message || tr("auth.login.failed");
    } finally {
      btn.disabled = false;
      btn.textContent = tr("auth.login.submit");
    }
  });

  document.getElementById("signup-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    var errEl = document.getElementById("signup-error");
    var btn = document.getElementById("signup-submit");
    errEl.textContent = "";
    var password = document.getElementById("signup-password").value;
    var confirm = document.getElementById("signup-confirm").value;
    if (password !== confirm) { errEl.textContent = tr("auth.signup.mismatch"); return; }
    btn.disabled = true;
    btn.textContent = tr("auth.signup.submitting");
    try {
      await trpc("users.create", {
        name: document.getElementById("signup-name").value.trim(),
        email: document.getElementById("signup-email").value.trim(),
        password: password,
        confirmPassword: confirm
      });
      authSwitch(true);
      document.getElementById("login-email").value = document.getElementById("signup-email").value.trim();
      document.getElementById("login-password").value = "";
      var okEl = document.getElementById("login-error");
      okEl.textContent = tr("auth.signup.success");
      okEl.style.color = "var(--success)";
    } catch (err) {
      errEl.textContent = err.message || tr("auth.signup.failed");
    } finally {
      btn.disabled = false;
      btn.textContent = tr("auth.signup.submit");
    }
  });

  document.getElementById("user-row").addEventListener("click", function () { switchView("account"); });

  document.querySelectorAll("#logout-btn, #logout-btn-acc").forEach(function (el) {
    if (!el) return;
    el.addEventListener("click", function () {
      apiKey = "";
      localStorage.removeItem("karaclone_api_key");
      showAuth();
      toast(tr("auth.loggedOut"));
    });
  });

  // ---- 书签状态 ----
  var state = {
    filter: "all",          // all | fav | archived
    sortOrder: "desc",      // desc 最新 | asc 最旧
    tagId: null,
    search: "",
    cursor: null,           // 当前页游标（下一页起点）
    nextCursor: null,       // 服务端返回的下一页游标
    prevCursors: [],        // 历史游标栈（上一页）
    hasMore: false,
    expandedId: null,
    confirmDeleteId: null,
    tagEditId: null,
    bmCache: {},
    allTags: null,
    refreshTimer: null
  };

  // ---- 书签列表 ----
  function buildQuery() {
    var q = { limit: 20, includeContent: false, sortOrder: state.sortOrder };
    if (state.filter === "fav") q.favourited = true;
    if (state.filter === "archived") q.archived = true;
    // Like the app: the main list hides archived; a tag's list shows them unless the
    // user's archiveDisplayBehaviour is "hide".
    else if (!state.tagId || archiveBehaviour === "hide") q.archived = false;
    if (state.tagId) q.tagId = state.tagId;
    if (state.cursor) q.cursor = state.cursor;
    return q;
  }

  function renderSkeleton() {
    var html = "";
    for (var i = 0; i < 4; i++) html += '<div class="skeleton skeleton-card"></div>';
    document.getElementById("bookmark-list").innerHTML = html;
  }

  function statusBadgeHtml(bm) {
    if (bm.taggingStatus === "pending") return '<span class="status-badge pending"><span class="dot"></span>' + tr("bm.status.pending") + '</span>';
    if (bm.taggingStatus === "failure") return '<span class="status-badge failure"><span class="dot"></span>' + tr("bm.status.failure") + '</span>';
    if (bm.taggingStatus === "success") return '<span class="status-badge success"><span class="dot"></span>' + tr("bm.status.success") + '</span>';
    return "";
  }

  function renderEmpty() {
    var listEl = document.getElementById("bookmark-list");
    var msgs = {
      all: [tr("bm.empty.all.title"), tr("bm.empty.all.desc")],
      fav: [tr("bm.empty.fav.title"), tr("bm.empty.fav.desc")],
      archived: [tr("bm.empty.archived.title"), tr("bm.empty.archived.desc")]
    };
    var m = msgs[state.filter] || msgs.all;
    listEl.innerHTML =
      '<div class="empty">' +
        '<svg class="ic empty-ic" viewBox="0 0 24 24"><path d="M20 8.5 12 2 4 8.5v13h16v-13ZM8.8 14.4l2.1 2.1 4.2-4.3"/></svg>' +
        '<div class="empty-t">' + m[0] + "</div>" +
        "<div>" + m[1] + "</div>" +
      "</div>";
  }

  function cardHtml(bm) {
      var content = bm.content || {};
      var url = content.url || bm.url || "";
      var title = bm.title || content.title || url || tr("bm.untitled");
      var favicon = url ? faviconUrl(url) : "";
      var tags = (bm.tags || []).map(function (t) {
        return '<span class="chip" data-act="edit-tags" data-id="' + bm.id + '" title="' + esc(tr("bm.tags.edit")) + '">' + esc(t.name) + '<svg class="ic-edit" viewBox="0 0 24 24"><path d="M4 20l4.5-1 10-10-3.5-3.5-10 10L4 20Z"/><path d="M13.5 6.5l3.5 3.5"/></svg></span>';
      }).join("");
      var tagEditBtn = '<button class="chip" data-act="edit-tags" data-id="' + bm.id + '" title="' + esc(tr("bm.tags.edit")) + '" style="border-style:dashed;opacity:.75">' + esc(tr("bm.tags.addChip")) + '</button>';
      var tagEditorHtml = state.tagEditId === bm.id
        ? '<div class="tag-editor" data-tag-editor="' + bm.id + '">' +
            '<div class="te-current">' + (bm.tags || []).map(function (t) {
              return '<span class="chip">' + esc(t.name) + '<button class="chip-x" data-act="tag-remove" data-id="' + bm.id + '" data-tag="' + t.id + '" title="' + esc(tr("bm.tags.remove")) + '">×</button></span>';
            }).join("") + "</div>" +
            '<div class="te-input-row">' +
              '<input class="te-input" data-tag-input="' + bm.id + '" placeholder="' + esc(tr("bm.tags.inputPlaceholder")) + '" maxlength="60">' +
              '<button class="btn sm" data-act="tag-add" data-id="' + bm.id + '">' + esc(tr("common.add")) + '</button>' +
            "</div>" +
            '<div class="te-all" data-tag-all="' + bm.id + '"></div>' +
          "</div>"
        : "";
      var expanded = state.expandedId === bm.id;
      var favOn = bm.favourited ? " on" : "";
      var note = bm.note ? '<div class="d-item"><h4>' + esc(tr("bm.note")) + '</h4><p class="txt">' + esc(bm.note) + "</p></div>" : "";
      var summary = bm.summary ? '<div class="d-item"><h4>' + esc(tr("bm.summary")) + '</h4><p class="txt">' + esc(bm.summary) + "</p></div>" : "";
      var detailHtml = expanded
        ? '<div class="bm-detail">' + note + summary +
          '<div class="d-actions">' +
            (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener"><button class="btn secondary sm">' + esc(tr("bm.openOriginal")) + '</button></a>' : "") +
            '<a href="' + base + '/dashboard/preview/' + bm.id + '?lang=' + encodeURIComponent(lang) + '" target="_blank" rel="noopener"><button class="btn secondary sm">' + esc(tr("bm.readerView")) + '</button></a>' +
          "</div></div>"
        : "";
      var confirmHtml = state.confirmDeleteId === bm.id
        ? '<div class="confirm-bar">' + esc(tr("bm.delete.confirm")) + '<button class="btn sm" style="background:var(--danger);color:#fff" data-act="confirm-del" data-id="' + bm.id + '">' + esc(tr("common.delete")) + '</button><button class="btn ghost sm" data-act="cancel-del">' + esc(tr("common.cancel")) + '</button></div>'
        : "";
      return (
        '<div class="bm-top">' +
          '<div class="bm-favicon">' +
            (favicon ? '<img src="' + esc(favicon) + '" alt="" loading="lazy">' : '<svg class="ic" viewBox="0 0 24 24"><path d="M8 4l8-1v14l-8 1V4Z"/><path d="M14 20l-8 1"/></svg>') +
          "</div>" +
          '<div class="bm-main">' +
            '<div class="bm-title-row">' +
              '<span class="bm-title" data-act="toggle-detail" data-id="' + bm.id + '">' + esc(title) + "</span>" +
              statusBadgeHtml(bm) +
            "</div>" +
            (url ? '<div class="bm-url"><a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(url) + "</a></div>" : "") +
            '<div class="bm-meta">' +
              '<span class="bm-date">' + fmtDate(bm.createdAt) + "</span>" +
              (tags ? '<span class="sep"></span>' + tags : "") +
              (tags ? '<span class="sep"></span>' : "") + tagEditBtn +
            "</div>" +
            tagEditorHtml +
            detailHtml +
            confirmHtml +
          "</div>" +
          '<div class="bm-actions">' +
            '<button class="ic-btn fav' + favOn + '" data-act="toggle-fav" data-id="' + bm.id + '" title="' + esc(bm.favourited ? tr("bm.fav.remove") : tr("bm.fav.add")) + '">' +
              '<svg class="ic-sm" viewBox="0 0 24 24" style="' + (bm.favourited ? "fill:var(--accent)" : "") + '"><path d="M12 3.6 14.6 8l5.4.8-3.9 3.8.9 5.4-4.9-2.6-4.9 2.6.9-5.4L4 8.8 9.4 8 12 3.6Z"/></svg>' +
            "</button>" +
            '<button class="ic-btn arch' + (bm.archived ? " on" : "") + '" data-act="toggle-arch" data-id="' + bm.id + '" title="' + esc(bm.archived ? tr("bm.arch.remove") : tr("bm.arch.add")) + '" style="' + (bm.archived ? "color:var(--accent)" : "") + '">' +
              '<svg class="ic-sm" viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="6" x2="4" y2="4h16v2"/><rect x="4" y="6" width="16" height="14" rx="1.5"/><line x1="9" y1="11" x2="15" y2="11"/></svg>' +
            "</button>" +
            '<button class="ic-btn del" data-act="ask-del" data-id="' + bm.id + '" title="' + esc(tr("common.delete")) + '">' +
              '<svg class="ic-sm" viewBox="0 0 24 24"><line x1="5" y1="5" x2="19" y2="19"/><line x1="19" y1="5" x2="5" y2="19"/></svg>' +
            "</button>" +
          "</div>" +
        "</div>");
  }

  function renderBookmarks(bookmarks) {
    var listEl = document.getElementById("bookmark-list");
    if (!bookmarks.length) { renderEmpty(); return; }
    listEl.innerHTML = "";
    bookmarks.forEach(function (bm) {
      state.bmCache[bm.id] = bm;
      var div = document.createElement("div");
      div.className = "bookmark-card";
      div.setAttribute("data-bm-id", bm.id);
      div.innerHTML = cardHtml(bm);
      listEl.appendChild(div);
    });
  }

  // 局部更新单张卡片（不整列表刷新）
  function patchBookmarkCard(id, patch) {
    var bm = state.bmCache[id];
    var div = document.querySelector('#bookmark-list [data-bm-id="' + id + '"]');
    if (!bm || !div) return false;
    if (patch) Object.assign(bm, patch);
    div.innerHTML = cardHtml(bm);
    return true;
  }

  function removeBookmarkCard(id) {
    var div = document.querySelector('#bookmark-list [data-bm-id="' + id + '"]');
    if (div) div.remove();
    delete state.bmCache[id];
    if (!document.querySelector("#bookmark-list .bookmark-card")) renderEmpty();
  }

  function applyTagChange(bm, attached, detached) {
    bm.tags = bm.tags || [];
    detached.forEach(function (tid) {
      bm.tags = bm.tags.filter(function (t) { return t.id !== tid; });
    });
    attached.forEach(function (t) {
      if (!bm.tags.some(function (x) { return x.id === t.id; })) bm.tags.push(t);
    });
  }

  async function addTagToBookmark(id, name) {
    name = String(name || "").trim().replace(/^#+/, "");
    if (!name) return;
    try {
      var res = await trpc("bookmarks.updateTags", { bookmarkId: id, attach: [{ tagName: name }], detach: [] });
      var bm = state.bmCache[id];
      if (bm) {
        applyTagChange(bm, [{ id: res.attached[0], name: name }], []);
        patchBookmarkCard(id);
      }
      loadTagFilter();
    } catch (err) { toast(err.message || tr("bm.toast.tagAddFailed"), true); }
  }

  async function loadTagCandidates(id) {
    try {
      var data = await trpc("tags.list", { limit: 100, sortBy: "name" }, "GET");
      state.allTags = data.tags;
      var el = document.querySelector('[data-tag-all="' + id + '"]');
      if (!el) return;
      var bm = state.bmCache[id];
      var have = new Set((bm && bm.tags || []).map(function (t) { return t.id; }));
      el.innerHTML = state.allTags.map(function (t) {
        return '<button class="tag-opt' + (have.has(t.id) ? " on" : "") + '" data-act="tag-opt-toggle" data-id="' + id + '" data-tag="' + t.id + '">' + esc(t.name) + "</button>";
      }).join("");
    } catch (e) { /* 候选加载失败不阻塞 */ }
  }

  async function loadBookmarks(keepCursor) {
    if (isSemanticSearching()) return runSemanticSearch();
    semanticSeq++; // drop any in-flight search results
    setCountLabel("");
    if (!keepCursor) {
      state.cursor = null;
      state.nextCursor = null;
      state.prevCursors = [];
    }
    renderSkeleton();
    try {
      var data = await trpc("bookmarks.getBookmarks", buildQuery(), "GET");
      state.hasMore = !!data.nextCursor;
      state.nextCursor = data.nextCursor || null;
      renderBookmarks(data.bookmarks || []);
      updatePagination();
    } catch (err) {
      document.getElementById("bookmark-list").innerHTML =
        '<div class="load-fail">' + esc(tr("bm.loadFailed", { error: err.message || tr("common.unknownError") })) + "</div>";
    }
  }

  function updatePagination() {
    var el = document.getElementById("pagination");
    if (!state.hasMore && !state.prevCursors.length) {
      el.classList.add("hidden");
      return;
    }
    el.classList.remove("hidden");
    document.getElementById("page-info").textContent =
      tr("bm.page.info", { n: state.prevCursors.length + 1 });
    document.getElementById("prev-page").disabled = state.prevCursors.length === 0;
    document.getElementById("next-page").disabled = !state.hasMore;
  }

  document.getElementById("prev-page").addEventListener("click", function () {
    if (!state.prevCursors.length) return;
    state.cursor = state.prevCursors.pop();
    loadBookmarks(true);
  });
  document.getElementById("next-page").addEventListener("click", function () {
    if (!state.hasMore) return;
    state.prevCursors.push(state.cursor);
    state.cursor = state.nextCursor;
    loadBookmarks(true);
  });

  // ---- 筛选 ----
  document.getElementById("filter-group").addEventListener("click", function (e) {
    var btn = e.target.closest(".filter-btn");
    if (!btn) return;
    document.querySelectorAll(".filter-btn").forEach(function (b) { b.classList.remove("active"); });
    btn.classList.add("active");
    state.filter = btn.dataset.filter;
    state.tagId = null;
    document.querySelectorAll(".tag-chip").forEach(function (c) { c.classList.remove("active"); });
    loadBookmarks(false);
  });

  // ---- 排序 ----
  document.getElementById("sort-group").addEventListener("click", function (e) {
    var btn = e.target.closest(".sort-btn");
    if (!btn) return;
    document.querySelectorAll(".sort-btn").forEach(function (b) { b.classList.remove("active"); });
    btn.classList.add("active");
    state.sortOrder = btn.dataset.sort;
    loadBookmarks(false);
  });

  var searchDebounce = null;
  document.getElementById("search-input").addEventListener("input", function (e) {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(function () {
      state.search = e.target.value.trim();
      loadBookmarks(false);
    }, 350);
  });

  // ---- 语义搜索（服务端有 Vectorize 索引时启用）----
  // 有搜索词时 loadBookmarks() 改走 runSemanticSearch()：结果按相关度排序、无分页，
  // 筛选/排序/标签不作用于结果；清空搜索框回到普通列表。
  var semantic = { available: false };
  var semanticSeq = 0;
  async function loadSemanticStatus() {
    try { semantic = await trpc("semanticSearch.status", {}, "GET"); }
    catch (e) { semantic = { available: false }; }
    var input = document.getElementById("search-input");
    input.setAttribute("data-i18n-placeholder", semantic.available ? "bm.search.semanticPlaceholder" : "bm.search.placeholder");
    input.setAttribute("placeholder", tr(input.getAttribute("data-i18n-placeholder")));
    document.getElementById("mtn-embed").classList.toggle("hidden", !semantic.available);
  }
  function isSemanticSearching() { return !!(state.search && semantic.available); }
  function setCountLabel(text) { document.getElementById("bm-count-lbl").textContent = text; }
  async function runSemanticSearch() {
    var mine = ++semanticSeq;
    var q = state.search;
    renderSkeleton();
    document.getElementById("pagination").classList.add("hidden");
    try {
      var data = await trpc("semanticSearch.query", { text: q, limit: 20 }, "GET");
      if (mine !== semanticSeq) return; // a newer search started meanwhile
      var list = (data.results || []).map(function (r) { return r.bookmark; });
      setCountLabel(tr("bm.search.results", { n: list.length }));
      if (!list.length) {
        document.getElementById("bookmark-list").innerHTML =
          '<div class="empty"><div class="empty-t">' + esc(tr("bm.search.noResults")) + "</div>" +
          "<div>" + esc(tr("bm.search.noResultsDesc")) + "</div></div>";
        return;
      }
      renderBookmarks(list);
    } catch (err) {
      if (mine !== semanticSeq) return;
      setCountLabel("");
      document.getElementById("bookmark-list").innerHTML =
        '<div class="load-fail">' + esc(tr("bm.loadFailed", { error: err.message || tr("common.unknownError") })) + "</div>";
    }
  }

  // ---- 标签筛选 ----
  async function loadTagFilter() {
    try {
      var data = await trpc("tags.list", { limit: 30, sortBy: "usage" }, "GET");
      var el = document.getElementById("tag-filter");
      if (!data.tags.length) { el.innerHTML = ""; return; }
      el.innerHTML = data.tags.map(function (t) {
        return '<button class="tag-chip" data-tag="' + t.id + '">' + esc(t.name) + ' <span class="cnt">' + t.numBookmarks + "</span></button>";
      }).join("");
      el.querySelectorAll(".tag-chip").forEach(function (chip) {
        chip.addEventListener("click", function () {
          var active = chip.classList.contains("active");
          document.querySelectorAll(".tag-chip").forEach(function (c) { c.classList.remove("active"); });
          if (active) {
            state.tagId = null;
          } else {
            chip.classList.add("active");
            state.tagId = chip.dataset.tag;
          }
          loadBookmarks(false);
        });
      });
    } catch (e) { /* 标签加载失败不阻塞 */ }
  }

  // ---- 标签管理（tags.list/create/update/delete/deleteUnused/merge）----
  var tm = { tags: [], selected: {}, editing: null };
  async function loadTagManager() {
    var listEl = document.getElementById("tm-list");
    try {
      var all = [];
      var cursor = { page: 0 };
      for (var i = 0; i < 20 && cursor; i++) { // up to 2,000 tags
        var data = await trpc("tags.list", { sortBy: "name", limit: 100, cursor: cursor }, "GET");
        all = all.concat(data.tags);
        cursor = data.nextCursor;
      }
      tm.tags = all;
      Object.keys(tm.selected).forEach(function (id) {
        if (!all.some(function (t) { return t.id === id; })) delete tm.selected[id];
      });
      renderTagManager();
    } catch (err) {
      listEl.innerHTML = '<div class="load-fail">' + esc(tr("tagm.loadFailed", { error: err.message || tr("common.unknownError") })) + "</div>";
    }
  }
  function renderTagManager() {
    var q = document.getElementById("tm-search").value.trim().toLowerCase();
    var shown = tm.tags.filter(function (t) { return !q || t.name.toLowerCase().indexOf(q) !== -1; });
    var unused = tm.tags.filter(function (t) { return t.numBookmarks === 0; }).length;
    document.getElementById("tm-count").textContent = tr("tagm.count", { n: tm.tags.length });
    var du = document.getElementById("tm-delete-unused");
    du.textContent = tr("tagm.deleteUnusedN", { n: unused });
    du.disabled = unused === 0;
    var listEl = document.getElementById("tm-list");
    if (!tm.tags.length) {
      listEl.innerHTML = '<div class="empty"><div class="empty-t">' + esc(tr("tagm.empty")) + "</div><div>" + esc(tr("tagm.emptyDesc")) + "</div></div>";
    } else if (!shown.length) {
      listEl.innerHTML = '<div class="empty"><div class="empty-t">' + esc(tr("tagm.noMatch")) + "</div></div>";
    } else {
      listEl.innerHTML = '<div class="tm-list">' + shown.map(function (t) {
        var by = t.numBookmarksByAttachedType || {};
        var meta = tr("tagm.usage", { n: t.numBookmarks, ai: by.ai || 0, human: by.human || 0 });
        var name = tm.editing === t.id
          ? '<input data-tm-rename="' + t.id + '" value="' + esc(t.name) + '" maxlength="100">'
          : esc(t.name);
        return '<div class="tm-row" data-id="' + t.id + '">' +
          '<input type="checkbox" data-tm-select="' + t.id + '"' + (tm.selected[t.id] ? " checked" : "") + ' aria-label="' + esc(tr("tagm.select")) + '">' +
          '<div class="tm-main"><div class="tm-name">' + name + '</div><div class="tm-meta">' + esc(meta) + "</div></div>" +
          '<div class="tm-acts">' +
            (t.numBookmarks > 0 ? '<button type="button" class="btn ghost sm" data-tm-act="view" data-id="' + t.id + '">' + esc(tr("tagm.view")) + "</button>" : "") +
            (tm.editing === t.id
              ? '<button type="button" class="btn sm" data-tm-act="save" data-id="' + t.id + '">' + esc(tr("common.save")) + "</button>" +
                '<button type="button" class="btn ghost sm" data-tm-act="cancel" data-id="' + t.id + '">' + esc(tr("common.cancel")) + "</button>"
              : '<button type="button" class="btn secondary sm" data-tm-act="rename" data-id="' + t.id + '">' + esc(tr("tagm.rename")) + "</button>") +
            '<button type="button" class="btn danger-ghost sm" data-tm-act="delete" data-id="' + t.id + '">' + esc(tr("common.delete")) + "</button>" +
          "</div></div>";
      }).join("") + "</div>";
      var input = listEl.querySelector("[data-tm-rename]");
      if (input) { input.focus(); input.select(); }
    }
    renderMergeBar();
  }
  function renderMergeBar() {
    var bar = document.getElementById("tm-merge-bar");
    var ids = Object.keys(tm.selected);
    if (ids.length < 2) { bar.classList.add("hidden"); bar.innerHTML = ""; return; }
    var picked = tm.tags.filter(function (t) { return tm.selected[t.id]; });
    picked.sort(function (a, b) { return b.numBookmarks - a.numBookmarks; });
    bar.innerHTML = "<span>" + esc(tr("tagm.mergeInto", { n: picked.length })) + "</span>" +
      '<select id="tm-merge-target">' + picked.map(function (t) {
        return '<option value="' + t.id + '">' + esc(t.name) + "</option>";
      }).join("") + "</select>" +
      '<button type="button" class="btn sm" id="tm-merge-go">' + esc(tr("tagm.merge")) + "</button>" +
      '<button type="button" class="btn ghost sm" id="tm-merge-clear">' + esc(tr("common.cancel")) + "</button>";
    bar.classList.remove("hidden");
  }
  function tagById(id) { return tm.tags.filter(function (t) { return t.id === id; })[0]; }
  async function tagMutation(fn, okMsg) {
    try {
      await fn();
      if (okMsg) toast(okMsg);
      await loadTagManager();
      loadTagFilter();
    } catch (err) {
      toast(err.message || tr("common.unknownError"), true);
    }
  }
  async function saveRename(id) {
    var input = document.querySelector('[data-tm-rename="' + id + '"]');
    var t = tagById(id);
    if (!input || !t) return;
    var name = input.value.trim();
    if (!name || name === t.name) { tm.editing = null; renderTagManager(); return; }
    tm.editing = null;
    await tagMutation(function () { return trpc("tags.update", { tagId: id, name: name }); }, tr("tagm.renamed", { name: name }));
  }
  document.getElementById("tm-search").addEventListener("input", renderTagManager);
  document.getElementById("tm-create-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    var input = document.getElementById("tm-new-name");
    var name = input.value.trim();
    if (!name) return;
    await tagMutation(async function () {
      await trpc("tags.create", { name: name });
      input.value = "";
    }, tr("tagm.created", { name: name }));
  });
  document.getElementById("tm-delete-unused").addEventListener("click", async function () {
    if (!confirm(tr("tagm.deleteUnusedConfirm"))) return;
    await tagMutation(async function () {
      var res = await trpc("tags.deleteUnused", {});
      toast(tr("tagm.deletedUnused", { n: res.deletedTags }));
    });
  });
  document.getElementById("tm-list").addEventListener("change", function (e) {
    var id = e.target.getAttribute("data-tm-select");
    if (!id) return;
    if (e.target.checked) tm.selected[id] = true; else delete tm.selected[id];
    renderMergeBar();
  });
  document.getElementById("tm-list").addEventListener("keydown", function (e) {
    var id = e.target.getAttribute("data-tm-rename");
    if (!id) return;
    if (e.key === "Enter") { e.preventDefault(); saveRename(id); }
    if (e.key === "Escape") { tm.editing = null; renderTagManager(); }
  });
  document.getElementById("tm-list").addEventListener("click", async function (e) {
    var btn = e.target.closest("[data-tm-act]");
    if (!btn) return;
    var id = btn.dataset.id;
    var act = btn.getAttribute("data-tm-act");
    var t = tagById(id);
    if (act === "rename") { tm.editing = id; renderTagManager(); }
    else if (act === "cancel") { tm.editing = null; renderTagManager(); }
    else if (act === "save") { await saveRename(id); }
    else if (act === "delete" && t) {
      if (!confirm(tr("tagm.deleteConfirm", { name: t.name, n: t.numBookmarks }))) return;
      delete tm.selected[id];
      await tagMutation(function () { return trpc("tags.delete", { tagId: id }); }, tr("tagm.deleted", { name: t.name }));
    } else if (act === "view") {
      state.tagId = id;
      switchView("bookmarks");
      await loadBookmarks(false);
      await loadTagFilter();
      var chip = document.querySelector('.tag-chip[data-tag="' + id + '"]');
      if (chip) chip.classList.add("active");
    }
  });
  document.getElementById("tm-merge-bar").addEventListener("click", async function (e) {
    if (e.target.id === "tm-merge-clear") { tm.selected = {}; renderTagManager(); return; }
    if (e.target.id !== "tm-merge-go") return;
    var into = document.getElementById("tm-merge-target").value;
    var target = tagById(into);
    var from = Object.keys(tm.selected).filter(function (id) { return id !== into; });
    if (!target || !from.length) return;
    if (!confirm(tr("tagm.mergeConfirm", { n: from.length, name: target.name }))) return;
    await tagMutation(async function () {
      await trpc("tags.merge", { intoTagId: into, fromTagIds: from });
      tm.selected = {};
    }, tr("tagm.merged", { n: from.length, name: target.name }));
  });

  // ---- 书签操作 ----
  document.getElementById("bookmark-list").addEventListener("click", async function (e) {
    var btn = e.target.closest("[data-act]");
    if (!btn) return;
    var act = btn.dataset.act;
    var id = btn.dataset.id;

    if (act === "toggle-detail") {
      state.expandedId = state.expandedId === id ? null : id;
      state.confirmDeleteId = null;
      state.tagEditId = null;
      patchBookmarkCard(id);
      return;
    }
    if (act === "ask-del") {
      state.confirmDeleteId = id;
      state.tagEditId = null;
      patchBookmarkCard(id);
      return;
    }
    if (act === "cancel-del") {
      state.confirmDeleteId = null;
      patchBookmarkCard(id);
      return;
    }
    if (act === "confirm-del") {
      try {
        await trpc("bookmarks.deleteBookmark", { bookmarkId: id });
        state.confirmDeleteId = null;
        toast(tr("bm.toast.deleted"));
        removeBookmarkCard(id);
        loadTagFilter();
      } catch (err) {
        toast(err.message || tr("bm.toast.deleteFailed"), true);
      }
      return;
    }
    if (act === "toggle-fav") {
      try {
        var nowFav = btn.classList.contains("on");
        await trpc("bookmarks.updateBookmark", { bookmarkId: id, favourited: !nowFav });
        toast(nowFav ? tr("bm.toast.favRemoved") : tr("bm.toast.favAdded"));
        patchBookmarkCard(id, { favourited: !nowFav });
      } catch (err) { toast(err.message || tr("common.actionFailed"), true); }
      return;
    }
    if (act === "toggle-arch") {
      try {
        var nowArch = btn.classList.contains("on");
        await trpc("bookmarks.updateBookmark", { bookmarkId: id, archived: !nowArch });
        toast(nowArch ? tr("bm.toast.archRemoved") : tr("bm.toast.archAdded"));
        if (state.filter === "archived") {
          removeBookmarkCard(id);
        } else {
          patchBookmarkCard(id, { archived: !nowArch });
        }
      } catch (err) { toast(err.message || tr("common.actionFailed"), true); }
      return;
    }
    if (act === "edit-tags") {
      state.tagEditId = state.tagEditId === id ? null : id;
      state.confirmDeleteId = null;
      patchBookmarkCard(id);
      if (state.tagEditId === id) loadTagCandidates(id);
      return;
    }
    if (act === "tag-remove") {
      var tid = btn.dataset.tag;
      try {
        await trpc("bookmarks.updateTags", { bookmarkId: id, attach: [], detach: [{ tagId: tid }] });
        var bm = state.bmCache[id];
        if (bm) {
          applyTagChange(bm, [], [tid]);
          patchBookmarkCard(id);
          loadTagCandidates(id);
        }
        loadTagFilter();
      } catch (err) { toast(err.message || tr("bm.toast.tagRemoveFailed"), true); }
      return;
    }
    if (act === "tag-add") {
      var input = document.querySelector('[data-tag-input="' + id + '"]');
      if (!input) return;
      await addTagToBookmark(id, input.value);
      input.value = "";
      loadTagCandidates(id);
      return;
    }
    if (act === "tag-opt-toggle") {
      var optTid = btn.dataset.tag;
      var optBm = state.bmCache[id];
      var optOn = optBm && optBm.tags.some(function (t) { return t.id === optTid; });
      try {
        var optRes = await trpc("bookmarks.updateTags", {
          bookmarkId: id,
          attach: optOn ? [] : [{ tagId: optTid }],
          detach: optOn ? [{ tagId: optTid }] : []
        });
        if (optBm) {
          if (optOn) {
            applyTagChange(optBm, [], [optTid]);
          } else {
            var optTag = (state.allTags || []).filter(function (t) { return t.id === optTid; })[0];
            applyTagChange(optBm, [{ id: optTid, name: optTag ? optTag.name : "" }], []);
          }
          patchBookmarkCard(id);
          loadTagCandidates(id);
        }
        loadTagFilter();
      } catch (err) { toast(err.message || tr("common.actionFailed"), true); }
      return;
    }
  });

  // 标签编辑器：回车添加
  document.getElementById("bookmark-list").addEventListener("keydown", function (e) {
    if (e.key !== "Enter") return;
    var input = e.target.closest("[data-tag-input]");
    if (!input) return;
    e.preventDefault();
    var id = input.getAttribute("data-tag-input");
    addTagToBookmark(id, input.value).then(function () {
      input.value = "";
      loadTagCandidates(id);
    });
  });

  // ---- 保存书签 ----
  document.getElementById("save-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    var errEl = document.getElementById("save-error");
    var btn = document.getElementById("save-submit");
    errEl.textContent = "";
    btn.disabled = true;
    btn.textContent = tr("common.saving");
    try {
      var payload = {
        type: "link",
        url: document.getElementById("save-url").value.trim(),
        title: document.getElementById("save-title").value.trim() || null,
        source: "web"
      };
      var note = document.getElementById("save-note").value.trim();
      if (note) payload.note = note;
      var result = await trpc("bookmarks.createBookmark", payload);
      document.getElementById("save-url").value = "";
      document.getElementById("save-title").value = "";
      document.getElementById("save-note").value = "";
      toast(result.alreadyExists ? tr("bm.toast.exists") : tr("bm.toast.saved"));
      state.filter = "all";
      document.querySelectorAll(".filter-btn").forEach(function (b) {
        b.classList.toggle("active", b.dataset.filter === "all");
      });
      state.tagId = null;
      document.querySelectorAll(".tag-chip").forEach(function (c) { c.classList.remove("active"); });
      await loadBookmarks(false);
      await loadTagFilter();
      // 轮询等待标签生成（最多 60s，每 3s 一次）
      var attempts = 0;
      var timer = setInterval(async function () {
        attempts++;
        try {
          var data = await trpc("bookmarks.getBookmarks", { limit: 20, includeContent: false, archived: false }, "GET");
          var pending = (data.bookmarks || []).some(function (b) { return b.taggingStatus === "pending"; });
          if (!pending || attempts >= 20) {
            clearInterval(timer);
            await loadBookmarks(true);
            await loadTagFilter();
          }
        } catch (err) {
          clearInterval(timer);
        }
      }, 3000);
    } catch (err) {
      errEl.textContent = err.message || tr("common.saveFailed");
    } finally {
      btn.disabled = false;
      btn.textContent = tr("common.save");
    }
  });

  // ---- 自动刷新 ----
  function startAutoRefresh() {
    stopAutoRefresh();
    state.refreshTimer = setInterval(async function () {
      if (document.getElementById("bookmarks-view").classList.contains("hidden")) return;
      if (isSemanticSearching()) return; // keep search results on screen
      try {
        var data = await trpc("bookmarks.getBookmarks", buildQuery(), "GET");
        state.hasMore = !!data.nextCursor;
        renderBookmarks(data.bookmarks || []);
        updatePagination();
      } catch (e) { /* 静默失败，下次重试 */ }
    }, 15000);
  }
  function stopAutoRefresh() {
    if (state.refreshTimer) { clearInterval(state.refreshTimer); state.refreshTimer = null; }
  }

  // ---- 数据导入（后台任务）----
  var importJobs = [];
  var importPollTimer = null;

  var KIND_KEYS = { import: "job.kind.import", fix: "job.kind.fix", retag: "job.kind.retag", translate: "job.kind.translate", embed: "job.kind.embed", regenerate: "job.kind.regenerate", browser: "job.kind.browser", previews: "job.kind.previews" };
  function kindName(kind) { return tr(KIND_KEYS[kind] || "job.kind.unknown"); }
  function fmtJobStatus(job) {
    if (job.status === "pending") return tr("job.status.pending");
    if (job.status === "running") return tr("job.status.running", { kind: kindName(job.kind), done: job.imported + job.skipped + job.failed, total: job.total });
    if (job.status === "success") return tr("job.status.success", { kind: kindName(job.kind) });
    return tr("job.status.failed");
  }

  function jobIconHtml(kind, status) {
    var icon = kind === "fix"
      ? '<path d="M12 4v10m0 0-4-4m4 4 4-4"/><path d="M5 19h14"/>'
      : kind === "retag"
        ? '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="9" cy="17" r="2"/>'
        : kind === "translate"
          ? '<path d="M4 5h10M9 3v2M6.5 5c0 4 3 7 7 8M13 13l-2 2M11 15l-3 3M8 12c-1.5-1-3-3-3.5-5"/>'
        : kind === "previews"
          ? '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m20.5 16-4.5-4.5L7 19"/>'
        : kind === "browser"
          ? '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9h17M7 6.8h.01M9.5 6.8h.01M12 12v5m0 0 2.2-2.2M12 17l-2.2-2.2"/>'
        : kind === "regenerate"
          ? '<path d="M20 7h-9M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>'
        : kind === "embed"
          ? '<circle cx="11" cy="11" r="6.5"/><line x1="16" y1="16" x2="20.5" y2="20.5"/><path d="M11 8v6M8 11h6"/>'
          : '<path d="M12 5v14m0 0 5-5m-5 5-5-5"/><line x1="4" y1="4" x2="4" y2="8"/><line x1="4" y1="4" x2="8" y2="4"/>';
    if (status === "success") icon = '<path d="M5 12.5 10 17.5 19.5 7"/>';
    if (status === "failed") icon = '<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>';
    return '<svg class="ic" viewBox="0 0 24 24">' + icon + "</svg>";
  }

  function renderImportJobs() {
    var el = document.getElementById("import-jobs");
    if (!importJobs.length) {
      el.innerHTML = '<div class="empty" style="padding:26px 14px;font-size:13px;border-style:solid">' + esc(tr("jobs.empty")) + '</div>';
      return;
    }
    var html = "";
    for (var i = 0; i < importJobs.length; i++) {
      var j = importJobs[i];
      var stateCls = j.status === "success" ? "ok" : j.status === "failed" ? "fail" : "run";
      var failSuffix = j.failed > 0 ? tr("job.detail.failedSuffix", { n: j.failed }) : "";
      var detail = j.status === "success"
        ? (j.kind === "retag" ? tr("job.detail.retag", { n: j.imported }) : j.kind === "embed" ? tr("job.detail.embed", { n: j.imported }) : j.kind === "regenerate" ? tr("job.detail.regenerate", { n: j.imported }) + failSuffix : j.kind === "browser" ? tr("job.detail.browser", { imported: j.imported, skipped: j.skipped }) + failSuffix : j.kind === "previews" ? tr("job.detail.previews", { n: j.imported }) + failSuffix : j.kind === "translate" ? tr("job.detail.translate", { n: j.skipped }) + failSuffix : tr("job.detail.import", { imported: j.imported, skipped: j.skipped }) + failSuffix)
        : j.status === "failed"
          ? (j.error || tr("job.detail.failed"))
          : tr("job.detail.progress", { done: j.imported + j.skipped + j.failed, total: j.total });
      html +=
        '<div class="job" data-id="' + j.id + '">' +
          '<div class="j-state ' + stateCls + '">' + jobIconHtml(j.kind, j.status) + "</div>" +
          '<div class="j-body">' +
            '<div class="j-src" title="' + esc(j.sourceUrl) + '">' + kindName(j.kind) + (j.sourceUrl ? " · " + esc(j.sourceUrl) : "") + "</div>" +
            '<div class="j-desc">' + fmtJobStatus(j) + " · " + esc(detail) + "</div>" +
          "</div>" +
          '<div class="j-actions">' +
            (j.status === "failed" ? '<button type="button" class="btn secondary sm" data-act="retry">' + esc(tr("job.retry")) + '</button>' : "") +
            (j.status === "success" && j.kind === "import" ? '<button type="button" class="btn secondary sm" data-act="fix">' + esc(tr("job.fix")) + '</button>' : "") +
            (j.kind === "browser" && j.status !== "running" ? '<button type="button" class="btn ghost sm" data-act="remove">' + esc(tr("job.remove")) + '</button>' : "") +
          "</div>" +
        "</div>";
    }
    el.innerHTML = html;
  }

  async function loadImportJobs() {
    try {
      importJobs = await trpc("imports.listImportJobs", {}, "GET");
      renderImportJobs();
    } catch (e) { /* 静默 */ }
  }

  function startImportPolling() {
    if (importPollTimer) return;
    importPollTimer = setInterval(function () {
      loadImportJobs();
    }, 4000);
  }
  function stopImportPolling() {
    if (importPollTimer) { clearInterval(importPollTimer); importPollTimer = null; }
  }
  document.addEventListener("beforeunload", function () { stopImportPolling(); stopAutoRefresh(); });

  document.getElementById("import-form").addEventListener("submit", async function (e) {
    e.preventDefault();
    var errEl = document.getElementById("import-error");
    var btn = document.getElementById("import-submit");
    errEl.textContent = "";
    btn.disabled = true;
    btn.textContent = tr("import.submitting");
    try {
      var payload = {
        sourceUrl: document.getElementById("import-url").value.trim(),
        email: document.getElementById("import-email").value.trim(),
        password: document.getElementById("import-password").value
      };
      var job = await trpc("imports.startImportJob", payload);
      toast(tr("import.created"));
      document.getElementById("import-password").value = "";
      await loadImportJobs();
      startImportPolling();
    } catch (err) {
      errEl.textContent = err.message || tr("import.createFailed");
    } finally {
      btn.disabled = false;
      btn.textContent = tr("import.submit");
    }
  });

  document.querySelectorAll("[data-mtn]").forEach(function (btn) {
    btn.addEventListener("click", async function () {
      var kind = btn.getAttribute("data-mtn");
      var label = kindName(kind);
      if (kind === "regenerate" && !confirm(tr("mtn.regenerateConfirm"))) return;
      btn.disabled = true;
      btn.textContent = tr("mtn.creating");
      try {
        if (kind === "import") {
          document.getElementById("import-url").focus();
          toast(tr("mtn.fillSource"));
        } else {
          await trpc("imports.startMaintenanceJob", { kind: kind });
          toast(tr("mtn.created", { label: label }));
          await loadImportJobs();
          startImportPolling();
        }
      } catch (err) {
        toast(err.message || tr("mtn.createFailed", { label: label }));
      } finally {
        btn.disabled = false;
        btn.textContent = tr(btn.getAttribute("data-i18n"));
      }
    });
  });

  document.getElementById("import-jobs").addEventListener("click", async function (e) {
    var btn = e.target.closest("button[data-act='retry'], button[data-act='fix'], button[data-act='remove']");
    if (!btn) return;
    if (btn.disabled) return;
    var jobEl = btn.closest(".job");
    if (!jobEl) return;
    var jobId = jobEl.getAttribute("data-id");
    if (btn.getAttribute("data-act") === "remove") {
      if (!confirm(tr("job.removeConfirm"))) return;
      try {
        await trpc("imports.deleteImportJob", { jobId: jobId });
        await loadImportJobs();
      } catch (err) {
        toast(err.message || tr("common.unknownError"), true);
      }
      return;
    }
    var isFix = btn.getAttribute("data-act") === "fix";
    btn.disabled = true;
    btn.textContent = isFix ? tr("job.fixing") : tr("job.retrying");
    try {
      if (isFix) {
        await trpc("imports.fixImportedData", { jobId: jobId });
        toast(tr("job.fixCreated"));
      } else {
        await trpc("imports.retryImportJob", { jobId: jobId });
        toast(tr("job.requeued"));
      }
      await loadImportJobs();
      startImportPolling();
    } catch (err) {
      btn.disabled = false;
      btn.textContent = isFix ? tr("job.fix") : tr("job.retry");
      var errEl = document.getElementById("import-error");
      errEl.textContent = err.message || (isFix ? tr("job.fixFailed") : tr("job.retryFailed"));
    }
  });

  // ---- 浏览器书签导入（Netscape 书签文件；在浏览器内解析，分块上传）----
  ${NETSCAPE_PARSER_JS}
  ${ZIP_READER_JS}
  var BIMPORT_MAX = ${MAX_BROWSER_IMPORT_ITEMS};
  var BIMPORT_CHUNK = 200;
  var bimport = null; // { fileName, items, folderCount, skipped }
  document.getElementById("bimport-file").addEventListener("change", function (e) {
    var file = e.target.files && e.target.files[0];
    var preview = document.getElementById("bimport-preview");
    var submit = document.getElementById("bimport-submit");
    document.getElementById("bimport-error").textContent = "";
    bimport = null;
    submit.disabled = true;
    preview.textContent = "";
    if (!file) return;
    var errBox = document.getElementById("bimport-error");
    function showParsed(html, fileName) {
      var parsed;
      try { parsed = parseNetscapeBookmarks(html); }
      catch (err) { parsed = { items: [], folderCount: 0, skipped: { nonWeb: 0, duplicates: 0 } }; }
      if (!parsed.items.length) {
        document.getElementById("bimport-error").textContent = tr("bimport.noneFound");
        return;
      }
      var lines = [tr("bimport.found", { n: parsed.items.length, folders: parsed.folderCount })];
      if (parsed.skipped.nonWeb) lines.push(tr("bimport.skippedNonWeb", { n: parsed.skipped.nonWeb }));
      if (parsed.skipped.duplicates) lines.push(tr("bimport.skippedDup", { n: parsed.skipped.duplicates }));
      if (parsed.items.length > BIMPORT_MAX) {
        lines.push(tr("bimport.capped", { max: BIMPORT_MAX }));
        parsed.items = parsed.items.slice(0, BIMPORT_MAX);
      }
      preview.textContent = lines.join(" · ");
      bimport = { fileName: fileName, items: parsed.items };
      submit.disabled = false;
    }
    var reader = new FileReader();
    reader.onerror = function () { errBox.textContent = tr("bimport.readFailed"); };
    // A zip (Safari's "Export Browsing Data") is opened here; only its bookmarks HTML is read.
    if (/[.]zip$/i.test(file.name || "") || file.type === "application/zip") {
      reader.onload = function () {
        readBookmarksFromZip(reader.result).then(function (r) {
          var inner = r.name.split("/").pop();
          showParsed(r.html, (file.name || "bookmarks.zip") + " › " + inner);
        }, function (err) {
          var code = err && err.message;
          errBox.textContent = code === "nohtml" ? tr("bimport.zip.nohtml")
            : code === "toolarge" ? tr("bimport.zip.toolarge")
            : code === "unsupported" ? tr("bimport.zip.unsupported")
            : tr("bimport.readFailed");
        });
      };
      reader.readAsArrayBuffer(file);
    } else {
      reader.onload = function () { showParsed(String(reader.result || ""), file.name || "bookmarks.html"); };
      reader.readAsText(file);
    }
  });
  document.getElementById("bimport-submit").addEventListener("click", async function () {
    if (!bimport) return;
    var btn = this;
    var errEl = document.getElementById("bimport-error");
    var preview = document.getElementById("bimport-preview");
    var items = bimport.items;
    errEl.textContent = "";
    btn.disabled = true;
    try {
      var created = await trpc("imports.createBrowserImport", { fileName: bimport.fileName.slice(0, 200), total: items.length });
      for (var i = 0; i < items.length; i += BIMPORT_CHUNK) {
        btn.textContent = tr("bimport.uploading", { done: i, total: items.length });
        await trpc("imports.addBrowserImportItems", { jobId: created.jobId, offset: i, items: items.slice(i, i + BIMPORT_CHUNK) });
      }
      await trpc("imports.startBrowserImport", { jobId: created.jobId });
      toast(tr("bimport.started", { n: items.length }));
      bimport = null;
      preview.textContent = "";
      document.getElementById("bimport-file").value = "";
      await loadImportJobs();
      startImportPolling();
    } catch (err) {
      errEl.textContent = err.message || tr("bimport.failed");
      btn.disabled = false;
    } finally {
      btn.textContent = tr("bimport.submit");
    }
  });

  // ---- AI 提供商 ----
  // Keep in sync with REMOTE_PROVIDERS in src/ai/providers.ts. defaultUrl is only the
  // input placeholder; the server applies the real default (ollama has none: URL required).
  var PROVIDER_META = {
    "workers-ai": { name: "Workers AI", defaultUrl: "", keyPlaceholder: "sk-..." },
    "openrouter": { name: "OpenRouter", defaultUrl: "https://openrouter.ai/api/v1", keyPlaceholder: "sk-or-..." },
    "ollama-cloud": { name: "Ollama Cloud", defaultUrl: "https://ollama.com", keyPlaceholder: "sk-..." },
    "groq": { name: "Groq", defaultUrl: "https://api.groq.com/openai/v1", keyPlaceholder: "gsk_..." },
    "ollama": { nameKey: "ai.name.ollama", defaultUrl: "https://ollama.example.com", keyPlaceholder: "", keyOptional: true }
  };
  function providerName(p) {
    var meta = PROVIDER_META[p];
    if (!meta) return p;
    return meta.nameKey ? tr(meta.nameKey) : meta.name;
  }
  var providerModels = {};
  var selection = null;

  function providerIcon(p) {
    if (p === "workers-ai") return '<path d="M12 2 4 7v10l8 5 8-5V7l-8-5Z"/><path d="M12 22V12"/><path d="m4 7 8 5 8-5"/>';
    if (p === "groq") return '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>';
    if (p === "ollama") return '<rect x="4" y="4" width="16" height="7" rx="1.5"/><rect x="4" y="13" width="16" height="7" rx="1.5"/><path d="M8 7.5h.01M8 16.5h.01"/>';
    if (p === "openrouter") return '<circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M19.1 4.9l-2.8 2.8M7.7 16.3l-2.8 2.8"/>';
    return '<path d="M4 17V7a1 1 0 0 1 1.5-.9l12 6a1 1 0 0 1 0 1.8l-12 6A1 1 0 0 1 4 17Z"/>';
  }

  function renderProviderList(providers) {
    var list = document.getElementById("provider-list");
    var html = "";
    Object.keys(PROVIDER_META).forEach(function (p) {
      var meta = PROVIDER_META[p];
      var cfg = providers.find(function (x) { return x.provider === p; });
      var badge = cfg
        ? '<span class="p-badge ok">' + esc(tr("ai.configured") + (cfg.apiKeyConfigured ? tr("ai.keyStored") : "")) + "</span>"
        : '<span class="p-badge no">' + esc(tr("ai.notConfigured")) + "</span>";
      html +=
        '<div class="provider-item" data-provider="' + p + '">' +
          '<div class="p-head">' +
            '<div class="p-icon"><svg class="ic" viewBox="0 0 24 24">' + providerIcon(p) + "</svg></div>" +
            '<div><div class="p-name">' + esc(providerName(p)) + "</div><div class='p-desc'>" + esc(tr("ai.provider." + p)) + "</div></div>" +
            badge +
            '<button type="button" class="btn secondary sm" data-act="edit">' + esc(cfg ? tr("common.edit") : tr("ai.configure")) + "</button>" +
          "</div>" +
          '<div class="edit-form">' +
            '<div class="e-row">' +
              '<div class="field"><label>Base URL</label><input type="url" data-f="url" placeholder="' + meta.defaultUrl + '"></div>' +
              '<div class="field"><label>' + esc(tr(meta.keyOptional ? "ai.apiKeyOptionalLabel" : "ai.apiKeyLabel")) + '</label><input type="password" data-f="key" autocomplete="off" placeholder="' + meta.keyPlaceholder + '"></div>' +
            "</div>" +
            '<div class="e-line">' +
              '<button type="button" class="btn secondary sm" data-act="fetch">' + esc(tr("ai.fetchModels")) + '</button>' +
              '<span class="e-status fetch-status"></span>' +
            "</div>" +
            '<div class="e-line">' +
              '<select data-f="chat"><option value="">' + esc(tr("ai.chatModel")) + '</option></select>' +
            "</div>" +
            '<div class="e-line">' +
              '<button type="button" class="btn sm" data-act="save">' + esc(tr("common.save")) + '</button>' +
              '<span class="e-status save-status"></span>' +
              '<button type="button" class="btn secondary sm" data-act="test">' + esc(tr("ai.testConnection")) + '</button>' +
              '<span class="e-status test-status"></span>' +
            "</div>" +
            '<div class="err" style="margin-top:8px"></div>' +
          "</div>" +
        "</div>";
    });
    list.innerHTML = html;
    list.querySelectorAll(".provider-item").forEach(function (card) {
      var p = card.dataset.provider;
      var cfg = providers.find(function (x) { return x.provider === p; });
      if (cfg && cfg.baseUrl) card.querySelector('[data-f="url"]').value = cfg.baseUrl;
      card.querySelector('[data-act="edit"]').addEventListener("click", function () {
        card.classList.toggle("open");
      });
      card.querySelector('[data-act="fetch"]').addEventListener("click", function () { fetchModels(card, p); });
      card.querySelector('[data-act="save"]').addEventListener("click", function () { saveProvider(card, p); });
      card.querySelector('[data-act="test"]').addEventListener("click", function () { testProvider(card, p); });
    });
  }

  async function testProvider(card, provider) {
    var errEl = card.querySelector(".err");
    var statusEl = card.querySelector(".test-status");
    errEl.textContent = "";
    statusEl.textContent = tr("ai.testing");
    statusEl.className = "e-status test-status";
    try {
      var data = await trpc("llm.testProvider", { provider: provider });
      statusEl.textContent = data.message + (data.latencyMs != null ? tr("ai.latency", { ms: data.latencyMs }) : "");
      statusEl.className = "e-status test-status " + (data.ok ? "ok" : "no");
    } catch (err) {
      statusEl.textContent = err.message || tr("ai.testFailed");
      statusEl.className = "e-status test-status no";
    }
  }

  async function fetchModels(card, provider) {
    var errEl = card.querySelector(".err");
    var statusEl = card.querySelector(".fetch-status");
    errEl.textContent = "";
    statusEl.textContent = tr("ai.fetching");
    try {
      var url = card.querySelector('[data-f="url"]').value.trim() || undefined;
      var key = card.querySelector('[data-f="key"]').value;
      var payload = { provider: provider };
      if (url) payload.baseUrl = url;
      if (key) payload.apiKey = key;
      await trpc("llm.setProviderConfig", payload);
      card.querySelector('[data-f="key"]').value = "";
      var data = await trpc("llm.listModels", { provider: provider }, "GET");
      providerModels[provider] = {
        chat: data.models.filter(function (m) { return m.kind === "chat"; }),
        embedding: data.models.filter(function (m) { return m.kind === "embedding"; })
      };
      fillCardModels(card, provider);
      statusEl.textContent = tr("ai.fetchResult", { chat: providerModels[provider].chat.length });
    } catch (err) {
      errEl.textContent = err.message || tr("ai.fetchFailed");
      statusEl.textContent = "";
    }
  }

  function fillCardModels(card, provider) {
    var m = providerModels[provider];
    if (!m) return;
    var chatSel = card.querySelector('[data-f="chat"]');
    chatSel.innerHTML = "";
    if (m.chat.length) {
      m.chat.forEach(function (x) {
        var o = document.createElement("option");
        o.value = x.id;
        o.textContent = x.name;
        chatSel.appendChild(o);
      });
    } else {
      var none = document.createElement("option");
      none.value = "";
      none.textContent = tr("ai.noChatModels");
      chatSel.appendChild(none);
    }
  }

  async function saveProvider(card, provider) {
    var errEl = card.querySelector(".err");
    var statusEl = card.querySelector(".save-status");
    errEl.textContent = "";
    try {
      var url = card.querySelector('[data-f="url"]').value.trim() || undefined;
      var key = card.querySelector('[data-f="key"]').value;
      var payload = { provider: provider };
      if (url) payload.baseUrl = url;
      if (key) payload.apiKey = key;
      await trpc("llm.setProviderConfig", payload);
      card.querySelector('[data-f="key"]').value = "";
      statusEl.textContent = tr("common.saved");
      statusEl.className = "e-status save-status ok";
      loadLlmConfig();
    } catch (err) {
      errEl.textContent = err.message || tr("common.saveFailed");
    }
  }

  function fillSelectionSelects(sel) {
    var chatSel = document.getElementById("chat-model-select");
    chatSel.innerHTML = "";
    var chatOpts = [];
    Object.keys(providerModels).forEach(function (p) {
      providerModels[p].chat.forEach(function (x) {
        chatOpts.push({ provider: p, id: x.id, name: x.name });
      });
    });
    if (chatOpts.length) {
      chatOpts.forEach(function (x) {
        var o = document.createElement("option");
        o.value = x.provider + "::" + x.id;
        o.textContent = "[" + providerName(x.provider) + "] " + x.name;
        chatSel.appendChild(o);
      });
      var cur = sel.chatProvider + "::" + sel.chatModel;
      if (chatOpts.some(function (x) { return x.provider + "::" + x.id === cur; })) {
        chatSel.value = cur;
      }
    } else {
      var none = document.createElement("option");
      none.value = "";
      none.textContent = tr("models.chatNone");
      chatSel.appendChild(none);
    }
  }

  // Embedding model: fixed to Workers AI for now, shown read-only with the index status.
  async function renderEmbeddingModel() {
    await loadSemanticStatus();
    var box = document.getElementById("embed-model-display");
    var note = document.getElementById("embed-model-note");
    if (semantic.available) {
      box.innerHTML = esc(providerName("workers-ai")) + " · <code>" + esc(semantic.model) + "</code>" +
        '<span class="fm-tag">' + esc(tr("models.embedFixed")) + "</span>";
      note.textContent = tr("models.embedNote", { indexed: semantic.indexed, total: semantic.total });
    } else {
      box.innerHTML = '<span style="color:var(--text-3)">' + esc(tr("models.embedUnavailable")) + "</span>";
      note.textContent = "";
    }
  }

  document.getElementById("save-selection").addEventListener("click", async function () {
    var errEl = document.getElementById("llm-error");
    var statusEl = document.getElementById("llm-status");
    errEl.textContent = "";
    try {
      var chatSel = document.getElementById("chat-model-select");
      if (!chatSel.value) throw new Error(tr("models.chooseChat"));
      var chatParts = chatSel.value.split("::");
      var payload = {
        chatProvider: chatParts[0],
        chatModel: chatParts[1]
      };
      await trpc("llm.setSelection", payload);
      statusEl.textContent = tr("models.saved");
      toast(tr("models.saved"));
    } catch (err) {
      errEl.textContent = err.message || tr("common.saveFailed");
    }
  });

  async function loadLlmConfig() {
    var errEl = document.getElementById("llm-error");
    try {
      renderEmbeddingModel();
      var cfg = await trpc("llm.getConfigs", {}, "GET");
      selection = cfg.selection;
      renderProviderList(cfg.providers);
      var configured = cfg.providers.filter(function (p) { return p.ready; });
      for (var i = 0; i < configured.length; i++) {
        var p = configured[i].provider;
        try {
          var data = await trpc("llm.listModels", { provider: p }, "GET");
          providerModels[p] = {
            chat: data.models.filter(function (m) { return m.kind === "chat"; }),
            embedding: data.models.filter(function (m) { return m.kind === "embedding"; })
          };
        } catch (e) { /* 拉取失败不阻塞 */ }
      }
      fillSelectionSelects(selection);
    } catch (err) {
      errEl.textContent = err.message || tr("models.loadFailed");
    }
  }

  // ---- 账户视图 ----
  var SETTING_LABELS = {
    bookmarkClickAction: { open_original_link: "setting.click.open_original_link", open_reader_view: "setting.click.open_reader_view" },
    archiveDisplayBehaviour: { show: "setting.archive.show", hide: "setting.archive.hide" }
  };
  function niceValue(key, v) {
    var map = SETTING_LABELS[key];
    return map && map[v] ? tr(map[v]) : (v == null || v === "" ? "—" : String(v));
  }
  async function loadAccount() {
    try {
      if (!user) { user = await trpc("users.whoami", {}, "GET"); }
      var name = user.name || "";
      document.getElementById("user-avatar").textContent = (name || user.email || "?").charAt(0).toUpperCase();
      document.getElementById("user-name").textContent = name || (user.email || "").split("@")[0] || tr("account.user");
      document.getElementById("user-mail").textContent = user.email || "";
      document.getElementById("nav-bm-count").textContent = "";

      var init = (user.name || user.email || "U").charAt(0).toUpperCase();
      var hero = document.getElementById("profile-hero");
      hero.innerHTML =
        '<div class="avatar-lg">' + esc(init) + "</div>" +
        '<div style="min-width:0"><div class="ph-name">' + esc(name || tr("account.unnamed")) + "</div>" +
        '<div class="ph-mail">' + esc(user.email || "") + "</div></div>" +
        '<span class="ph-tag pill on">' + esc(tr("account.localAccount")) + "</span>";
      document.getElementById("acc-name").textContent = name || tr("account.unnamed");
      document.getElementById("acc-email").textContent = user.email || "—";
      document.getElementById("acc-id").textContent = user.id || "—";
      document.getElementById("acc-click").textContent = "";
      document.getElementById("acc-archive").textContent = "";
      try {
        var s = await trpc("users.settings", {}, "GET");
        userTz = s.timezone || null;
        archiveBehaviour = s.archiveDisplayBehaviour || "show";
        fillTzSelect(s.timezone || deviceTz());
        document.getElementById("acc-click").textContent = niceValue("bookmarkClickAction", s.bookmarkClickAction);
        document.getElementById("acc-archive").textContent = niceValue("archiveDisplayBehaviour", s.archiveDisplayBehaviour);
        var backup = document.getElementById("acc-backup");
        if (s.backupsEnabled) { backup.className = "pill on"; backup.textContent = tr("account.backupOn"); }
        else { backup.className = "pill off"; backup.textContent = tr("account.backupOff"); }
      } catch (e) { /* 设置不可用不阻塞 */ }
    } catch (err) {
      /* 加载失败静默，下次进入重试 */
    }
  }

  document.getElementById("acc-tz").addEventListener("change", async function () {
    var sel = this;
    var tz = sel.value;
    var prev = userTz;
    sel.disabled = true;
    try {
      await trpc("users.updateSettings", { timezone: tz });
      userTz = tz;
      toast(tr("account.tzSaved", { tz: tzLabel(tz) }));
      loadBookmarks(false); // dates are rendered in the new zone
    } catch (err) {
      toast(err.message || tr("common.unknownError"), true);
      fillTzSelect(prev || deviceTz());
    } finally {
      sel.disabled = false;
    }
  });

  // ---- 启动 ----
  async function loadApp() {
    try {
      user = await trpc("users.whoami", {}, "GET");
      var name = user.name || "";
      document.getElementById("user-avatar").textContent = (name || user.email || "?").charAt(0).toUpperCase();
      document.getElementById("user-name").textContent = name || (user.email || "").split("@")[0] || tr("account.user");
      document.getElementById("user-mail").textContent = user.email || "";
      document.getElementById("nav-bm-count").textContent = "";
      try {
        var st = await trpc("users.settings", {}, "GET");
        userTz = st.timezone || null;
      } catch (e) { /* 时区不可用：用本机时区 */ }
      showApp();
      await loadSemanticStatus();
      switchView("bookmarks");
      await loadBookmarks(false);
      await loadTagFilter();
      startAutoRefresh();
    } catch (err) {
      apiKey = "";
      localStorage.removeItem("karaclone_api_key");
      showAuth();
    }
  }

  if (apiKey) {
    loadApp();
  } else {
    showAuth();
  }
})();
</script>
</body>
</html>
`;

export async function handleDashboard(_env: Env): Promise<Response> {
  return new Response(DASHBOARD_HTML, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
