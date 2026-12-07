import "./style.css";
import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import { auth, db, firebaseReady, firebaseSetupMessage, orgId, type Membership } from "./firebase";

const root = document.querySelector<HTMLDivElement>("#app")!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
type Group = { groupId:string; name:string; teacherUids:string[] };
type RequestRow = { requestId:string; proposedName:string; status:string; studentUid:string };
type Teacher = { uid:string; displayName:string; role:string };
const functions = firebaseReady ? getFunctions() : undefined;
const navTeacher = ["Обзор", "Группы", "Заявки", "Учащиеся", "Попытки", "Аналитика", "Импорт Excel", "Экзамены"];
let active = "Обзор";
let notice = "";

function renderSetup() {
  root.innerHTML = `<main class="setup"><div class="brand-mark">ДОУ</div><p class="eyebrow">ПЛАТФОРМА КОНТРОЛЯ ЗНАНИЙ · 2.0</p><h1>Подключите тестовую среду</h1><p class="muted">${esc(firebaseSetupMessage || "Firebase staging не настроен.")}</p><p class="notice">Production-конфигурация сюда не подключается. Создайте отдельный Firebase staging проект, задайте параметры локально в <code>.env.local</code> и примените правила из репозитория.</p><a href="./docs/TECHNICAL_SPEC_V2_RU.md">Техническое задание</a></main>`;
}
function renderLogin(error = "") {
  root.innerHTML = `<main class="login"><div class="brand-mark">ДОУ</div><p class="eyebrow">ПЛАТФОРМА КОНТРОЛЯ ЗНАНИЙ · 2.0</p><h1>Вход</h1><p class="muted">Войдите через учётную запись Firebase Authentication учебного пространства.</p><form id="login"><label>Email<input name="email" type="email" autocomplete="username" required /></label><label>Пароль<input name="password" type="password" autocomplete="current-password" required /></label><button>Войти</button><p class="error" role="alert">${esc(error)}</p></form><p class="hint">Роль и доступ проверяются по членству в пространстве. Регистрация учащихся подключается отдельно.</p></main>`;
  root.querySelector<HTMLFormElement>("#login")!.addEventListener("submit", async (event) => {
    event.preventDefault(); const form = new FormData(event.currentTarget as HTMLFormElement);
    const button = root.querySelector<HTMLButtonElement>("button")!; button.disabled = true; button.textContent = "Входим…";
    try { await signInWithEmailAndPassword(auth!, String(form.get("email")), String(form.get("password"))); }
    catch { renderLogin("Не удалось войти. Проверьте данные и доступ к staging."); }
  });
}
async function call<TIn extends object,TOut>(name:string,data:TIn):Promise<TOut>{
  const fn=httpsCallable<TIn,TOut>(functions!,name); return (await fn({...data,orgId} as TIn)).data;
}
function shell(user:User,member:Membership,body:string,navItems:string[]) {
  root.innerHTML = `<div class="layout"><aside class="sidebar"><a class="brand" href="#"><span class="brand-mark small">ДОУ</span><span>Контроль знаний<small>Версия 2.0</small></span></a><div class="nav-label">РАБОЧЕЕ ПРОСТРАНСТВО</div><nav>${navItems.map(n=>`<button class="nav-item ${active===n?"selected":""}" data-page="${esc(n)}">${esc(n)}</button>`).join("")}</nav><div class="profile"><div class="avatar">${esc((member.displayName||user.email||"П").slice(0,1).toUpperCase())}</div><div class="profile-text"><strong>${esc(member.displayName||user.email||"Пользователь")}</strong><small>${esc(member.role)}</small></div><button id="logout" class="logout" title="Выйти">↗</button></div></aside><main class="content"><header><div><p class="eyebrow">УЧЕБНОЕ ПРОСТРАНСТВО</p><h1>${esc(active)}</h1></div><span class="badge">Staging</span></header>${notice?`<div class="notice">${esc(notice)}</div>`:""}${body}<footer>Тестовая среда · ${esc(orgId)}</footer></main></div>`;
  root.querySelectorAll<HTMLButtonElement>("[data-page]").forEach(b=>b.addEventListener("click",()=>{active=b.dataset.page!;notice="";void renderDashboard(user,member);}));
  root.querySelector("#logout")!.addEventListener("click",()=>signOut(auth!));
}
function empty(title:string,desc:string){return `<section class="panel"><div class="empty"><div class="empty-icon">✧</div><strong>${esc(title)}</strong><span>${esc(desc)}</span></div></section>`;}

async function groupsPage(user:User,member:Membership) {
  const {groups}=await call<{},{groups:Group[]}>("listGroups",{});
  const isTeacher=["owner","admin","teacher"].includes(member.role);
  const form=isTeacher?`<form id="create-group" class="inline-form"><label>Новая группа<input name="name" maxlength="120" required placeholder="Например, Учебная группа 1" /></label><button>Создать группу</button></form>`:
  `<form id="request-group" class="inline-form"><label>Предложить группу<input name="proposedName" maxlength="120" required placeholder="Введите название" /></label><label>Преподаватель<select name="reviewerTeacherUid" required><option value="">Загрузка списка…</option></select></label><button>Отправить на согласование</button></form>`;
  const body=`<section class="panel"><div class="panel-head"><div><h2>${isTeacher?"Мои группы":"Доступные группы"}</h2><p class="muted">${isTeacher?"Группы, назначенные вашей роли.":"Выберите существующую либо отправьте предложение преподавателю."}</p></div></div>${form}<div class="group-list">${groups.length?groups.map(g=>`<article class="group-row"><span class="group-symbol">Г</span><div><strong>${esc(g.name)}</strong><small>Активная группа</small></div><span class="badge">${esc(g.groupId.slice(0,7))}</span></article>`).join(""):`<div class="empty"><strong>Активных групп пока нет</strong><span>Создайте группу или отправьте заявку преподавателю.</span></div>`}</div></section>`;
  shell(user,member,body,isTeacher?navTeacher:["Группы","Заявки"]);
  if(isTeacher) root.querySelector<HTMLFormElement>("#create-group")?.addEventListener("submit",async e=>{e.preventDefault();const name=String(new FormData(e.currentTarget as HTMLFormElement).get("name")||"");try{await call("createGroup",{name});notice="Группа создана.";void renderDashboard(user,member);}catch{notice="Не удалось создать группу. Возможно, такая уже есть.";void renderDashboard(user,member);}});
  else {
    try{const {teachers}=await call<{},{teachers:Teacher[]}>("listTeachers",{});const sel=root.querySelector<HTMLSelectElement>('[name="reviewerTeacherUid"]');if(sel)sel.innerHTML='<option value="">Выберите преподавателя</option>'+teachers.map(t=>`<option value="${esc(t.uid)}">${esc(t.displayName)} · ${esc(t.role)}</option>`).join("");}catch{}
    root.querySelector<HTMLFormElement>("#request-group")?.addEventListener("submit",async e=>{e.preventDefault();const fd=new FormData(e.currentTarget as HTMLFormElement);try{await call("submitGroupRequest",{proposedName:String(fd.get("proposedName")),reviewerTeacherUid:String(fd.get("reviewerTeacherUid"))});notice="Заявка отправлена выбранному преподавателю.";active="Заявки";void renderDashboard(user,member);}catch{notice="Не удалось отправить заявку. Проверьте название и выберите преподавателя.";void renderDashboard(user,member);}});
  }
}
async function requestsPage(user:User,member:Membership) {
  const {requests}=await call<{},{requests:RequestRow[]}>("listGroupRequests",{});
  const teacher=["owner","admin","teacher"].includes(member.role);
  const body=requests.length?`<section class="panel"><div class="request-list">${requests.map(r=>`<article class="request-row"><div><strong>${esc(r.proposedName)}</strong><small>${teacher?"Учащийся "+esc(r.studentUid.slice(0,8)):"Статус: "+esc(r.status)}</small></div>${teacher?`<div class="actions"><button data-action="approve" data-id="${esc(r.requestId)}">Одобрить</button><button class="secondary" data-action="reject" data-id="${esc(r.requestId)}">Отклонить</button></div>`:`<span class="badge">${esc(r.status==="pending"?"На рассмотрении":r.status==="approved"?"Одобрена":"Отклонена")}</span>`}</article>`).join("")}</div></section>`:empty(teacher?"Новых заявок нет":"Заявок пока нет",teacher?"Направленные вам предложения появятся здесь.":"Отправьте предложение на странице «Группы».");
  shell(user,member,body,teacher?navTeacher:["Группы","Заявки"]);
  root.querySelectorAll<HTMLButtonElement>("[data-action]").forEach(b=>b.addEventListener("click",async()=>{try{await call("decideGroupRequest",{requestId:b.dataset.id,action:b.dataset.action});notice=b.dataset.action==="approve"?"Заявка одобрена, учащийся добавлен в группу.":"Заявка отклонена.";void renderDashboard(user,member);}catch{notice="Не удалось обработать заявку.";void renderDashboard(user,member);}}));
}
async function renderDashboard(user:User,member:Membership) {
  const teacher=["owner","admin","teacher"].includes(member.role);
  if(!teacher&&member.role!=="student"){root.innerHTML=`<main class="login"><h1>Нет доступа</h1><p class="muted">Роль этой учётной записи не поддерживается.</p><button id="logout">Выйти</button></main>`;root.querySelector("#logout")!.addEventListener("click",()=>signOut(auth!));return;}
  if(active==="Группы"){try{await groupsPage(user,member);}catch{notice="Не удалось загрузить группы из staging.";shell(user,member,empty("Ошибка загрузки","Проверьте Cloud Functions и доступ к staging."),teacher?navTeacher:["Группы","Заявки"]);}return;}
  if(active==="Заявки"){try{await requestsPage(user,member);}catch{shell(user,member,empty("Ошибка загрузки","Проверьте Cloud Functions и доступ к staging."),teacher?navTeacher:["Группы","Заявки"]);}return;}
  const navItems=teacher?navTeacher:["Группы","Заявки"]; if(!navItems.includes(active))active=navItems[0];
  const body=active==="Обзор"?`<section class="welcome"><div><p class="eyebrow light">DOU-TEST · 2.0</p><h2>Добро пожаловать, ${esc((member.displayName||"пользователь").split(" ")[0])}</h2><p>${teacher?"Управляйте группами и заявками учащихся.":"Выберите группу или проверьте статус своей заявки."}</p></div><div class="welcome-icon">✦</div></section><section class="cards"><article class="metric"><span>Активные группы</span><strong>—</strong><small>Откройте раздел «Группы»</small></article><article class="metric"><span>Заявки</span><strong>—</strong><small>Статус обновляется при открытии раздела</small></article><article class="metric"><span>Попытки</span><strong>—</strong><small>Экзамены будут подключены следующим этапом</small></article></section>`:empty("Раздел "+active,"Этот этап ещё не реализован.");
  shell(user,member,body,navItems);
}
if(!firebaseReady||!auth||!db)renderSetup();
else onAuthStateChanged(auth,async user=>{if(!user){active="Обзор";renderLogin();return;}try{const snap=await getDoc(doc(db!,"orgs",orgId,"members",user.uid));if(!snap.exists()){await renderDashboard(user,{role:"student",status:"suspended"});return;}await renderDashboard(user,snap.data() as Membership);}catch{renderLogin("Не удалось проверить членство в учебном пространстве.");}});
