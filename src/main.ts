import "./style.css";
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { auth, db, firebaseReady, firebaseSetupMessage, orgId, type Membership } from "./firebase";

const root = document.querySelector<HTMLDivElement>("#app")!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const nav = ["Обзор", "Группы", "Заявки", "Учащиеся", "Попытки", "Аналитика", "Импорт Excel", "Экзамены"];
let active = "Обзор";

function renderSetup() {
  root.innerHTML = `<main class="setup"><div class="brand-mark">ДОУ</div><p class="eyebrow">ПЛАТФОРМА КОНТРОЛЯ ЗНАНИЙ · 2.0</p><h1>Подключите тестовую среду</h1><p class="muted">${esc(firebaseSetupMessage || "Firebase staging не настроен.")}</p><p class="notice">Production-конфигурация сюда не подключается. Создайте отдельный Firebase staging проект, задайте параметры локально в <code>.env.local</code> и примените закрытые правила доступа.</p><a href="./docs/TECHNICAL_SPEC_V2_RU.md">Техническое задание</a></main>`;
}

function renderLogin(error = "") {
  root.innerHTML = `<main class="login"><div class="brand-mark">ДОУ</div><p class="eyebrow">ПЛАТФОРМА КОНТРОЛЯ ЗНАНИЙ · 2.0</p><h1>Вход преподавателя</h1><p class="muted">Используйте учётную запись Firebase Authentication учебного пространства.</p><form id="login"><label>Email<input name="email" type="email" autocomplete="username" required /></label><label>Пароль<input name="password" type="password" autocomplete="current-password" required /></label><button>Войти</button><p class="error" role="alert">${esc(error)}</p></form><p class="hint">Учащиеся войдут в поток экзамена после настройки регистрации и групп.</p></main>`;
  root.querySelector<HTMLFormElement>("#login")!.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget as HTMLFormElement);
    const button = root.querySelector<HTMLButtonElement>("button")!;
    button.disabled = true; button.textContent = "Входим…";
    try { await signInWithEmailAndPassword(auth!, String(form.get("email")), String(form.get("password"))); }
    catch (e) { renderLogin(e instanceof Error ? "Не удалось войти. Проверьте данные и доступ к staging." : "Ошибка входа."); }
  });
}

async function renderDashboard(user: NonNullable<typeof auth>["currentUser"], membership: Membership | null) {
  if (!membership || membership.status !== "active" || !["owner", "admin", "teacher"].includes(membership.role)) {
    root.innerHTML = `<main class="login"><h1>Нет доступа к панели</h1><p class="muted">Для этой учётной записи не найдено активное членство преподавателя.</p><button id="logout">Выйти</button></main>`;
    root.querySelector("#logout")!.addEventListener("click", () => signOut(auth!)); return;
  }
  root.innerHTML = `<div class="layout"><aside class="sidebar"><a class="brand" href="#"><span class="brand-mark small">ДОУ</span><span>Контроль знаний<small>Версия 2.0</small></span></a><div class="nav-label">РАБОЧЕЕ ПРОСТРАНСТВО</div><nav>${nav.map((n) => `<button class="nav-item ${active===n?"selected":""}" data-page="${esc(n)}">${esc(n)}</button>`).join("")}</nav><div class="profile"><div class="avatar">${esc((membership.displayName || user.email || "П").slice(0,1).toUpperCase())}</div><div class="profile-text"><strong>${esc(membership.displayName || user.email || "Преподаватель")}</strong><small>${esc(membership.role)}</small></div><button id="logout" class="logout" title="Выйти">↗</button></div></aside><main class="content"><header><div><p class="eyebrow">УЧЕБНОЕ ПРОСТРАНСТВО</p><h1>${esc(active)}</h1></div><span class="badge">Staging</span></header><section class="welcome"><div><p class="eyebrow light">DOU-TEST · 2.0</p><h2>Добро пожаловать, ${esc((membership.displayName || "преподаватель").split(" ")[0])}</h2><p>Управляйте группами, экзаменами и результатами в одном месте.</p></div><div class="welcome-icon">✦</div></section><section class="cards"><article class="metric"><span>Учащиеся</span><strong>—</strong><small>Будет доступно после подключения данных</small></article><article class="metric"><span>Активные группы</span><strong>—</strong><small>Доступ только в назначенном scope</small></article><article class="metric"><span>Завершённые попытки</span><strong>—</strong><small>Analytics подключается следующим этапом</small></article></section><section class="panel"><div class="panel-head"><div><h2>${esc(active)}</h2><p class="muted">Основа интерфейса готова. Разделы включаются по мере реализации и проверки правил.</p></div></div><div class="empty"><div class="empty-icon">✧</div><strong>Раздел ${esc(active)} — следующий этап разработки</strong><span>Пока не подключён к данным. Подключение production Firebase отключено.</span></div></section><footer>Новая среда разработки · ${esc(orgId)}</footer></main></div>`;
  root.querySelectorAll<HTMLButtonElement>("[data-page]").forEach((button) => button.addEventListener("click", () => { active = button.dataset.page!; void renderDashboard(user, membership); }));
  root.querySelector("#logout")!.addEventListener("click", () => signOut(auth!));
}

if (!firebaseReady || !auth || !db) renderSetup();
else onAuthStateChanged(auth, async (user) => {
  if (!user) { renderLogin(); return; }
  try {
    const snap = await getDoc(doc(db!, "orgs", orgId, "members", user.uid));
    await renderDashboard(user, snap.exists() ? snap.data() as Membership : null);
  } catch { renderLogin("Не удалось проверить членство. Проверьте Firestore Rules и конфигурацию staging."); }
});
