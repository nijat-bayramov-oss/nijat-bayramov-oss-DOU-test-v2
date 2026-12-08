import "./style.css";
import * as XLSX from "xlsx";
import { onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendEmailVerification, signOut, type User } from "firebase/auth";
import { doc, getDoc } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";
import { auth, db, firebaseReady, firebaseSetupMessage, orgId, type Membership } from "./firebase";

const root = document.querySelector<HTMLDivElement>("#app")!;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
type Group = { groupId:string; name:string; teacherUids:string[]; joined?:boolean };
type RequestRow = { requestId:string; proposedName:string; status:string; studentUid:string };
type Teacher = { uid:string; displayName:string; role:string };
const functions = firebaseReady ? getFunctions() : undefined;
const navTeacher = ["Обзор", "Группы", "Заявки", "Учащиеся", "Попытки", "Аналитика", "Импорт Excel", "Экзамены"];
const navStudent = ["Группы","Заявки","Экзамены","Мои результаты"];
let active = "Обзор";
let notice = "";

function renderSetup() {
  root.innerHTML = `<main class="setup"><div class="brand-mark">ДОУ</div><p class="eyebrow">ПЛАТФОРМА КОНТРОЛЯ ЗНАНИЙ · 2.0</p><h1>Подключите тестовую среду</h1><p class="muted">${esc(firebaseSetupMessage || "Firebase staging не настроен.")}</p><p class="notice">Production-конфигурация сюда не подключается. Создайте отдельный Firebase staging проект, задайте параметры локально в <code>.env.local</code> и примените правила из репозитория.</p><a href="./docs/TECHNICAL_SPEC_V2_RU.md">Техническое задание</a></main>`;
}
function renderLogin(error = "") {
  root.innerHTML = `<main class="login"><div class="brand-mark">ДОУ</div><p class="eyebrow">ПЛАТФОРМА КОНТРОЛЯ ЗНАНИЙ · 2.0</p><h1>Вход</h1><p class="muted">Войдите через учётную запись Firebase Authentication учебного пространства.</p><form id="login"><label>ФИО (для регистрации)<input name="displayName" autocomplete="name" /></label><label>Email<input name="email" type="email" autocomplete="username" required /></label><label>Пароль<input name="password" type="password" autocomplete="current-password" minlength="8" required /></label><div class="login-actions"><button>Войти</button><button type="button" class="secondary" id="signup">Создать аккаунт учащегося</button></div><p class="error" role="alert">${esc(error)}</p></form><p class="hint">Для регистрации подтвердите email. Если самостоятельная регистрация закрыта, попросите преподавателя импортировать адрес.</p></main>`;
  root.querySelector<HTMLFormElement>("#login")!.addEventListener("submit", async (event) => {
    event.preventDefault(); const form = new FormData(event.currentTarget as HTMLFormElement);
    const button = root.querySelector<HTMLButtonElement>("button")!; button.disabled = true; button.textContent = "Входим…";
    try { await signInWithEmailAndPassword(auth!, String(form.get("email")), String(form.get("password"))); }
    catch { renderLogin("Не удалось войти. Проверьте данные и доступ к staging."); }
  });
  root.querySelector<HTMLButtonElement>("#signup")!.addEventListener("click",async()=>{
    const form=root.querySelector<HTMLFormElement>("#login")!;
    const data=new FormData(form);
    const name=String(data.get("displayName")||"").trim(),email=String(data.get("email")||"").trim(),password=String(data.get("password")||"");
    if(name.length<2||!email||password.length<8){renderLogin("Для регистрации заполните ФИО, email и пароль длиной не менее 8 символов.");return;}
    try{const credential=await createUserWithEmailAndPassword(auth!,email,password);await sendEmailVerification(credential.user);await signOut(auth!);renderLogin("Аккаунт создан. Подтвердите email по ссылке из письма, затем войдите.");}
    catch{renderLogin("Не удалось создать аккаунт. Проверьте email и доступность регистрации в Firebase.");}
  });
}
function renderStudentOnboarding(user:User){
  root.innerHTML=`<main class="login"><div class="brand-mark">ДОУ</div><p class="eyebrow">РЕГИСТРАЦИЯ УЧАЩЕГОСЯ</p><h1>Завершите регистрацию</h1><p class="muted">Email: ${esc(user.email??"")}. Подтверждение обязательно. Если вы уже есть в списке Excel, профиль будет связан автоматически.</p><form id="student-onboarding"><label>ФИО<input name="displayName" autocomplete="name" required minlength="2" /></label><button>Продолжить</button><p class="error" role="alert"></p></form><p class="hint">После регистрации выберите группу или отправьте преподавателю заявку на новую.</p></main>`;
  root.querySelector<HTMLFormElement>("#student-onboarding")!.addEventListener("submit",async e=>{e.preventDefault();const displayName=String(new FormData(e.currentTarget as HTMLFormElement).get("displayName")||"");const button=root.querySelector<HTMLButtonElement>("button")!;button.disabled=true;button.textContent="Проверяем…";try{await call("registerStudent",{displayName});const snap=await getDoc(doc(db!,"orgs",orgId,"members",user.uid));await renderDashboard(user,snap.data() as Membership);}catch{const msg=root.querySelector<HTMLElement>(".error")!;msg.textContent="Не удалось зарегистрироваться. Подтвердите email или попросите преподавателя импортировать ваш адрес.";button.disabled=false;button.textContent="Повторить";}});
}
async function call<TIn extends object,TOut>(name:string,data:TIn):Promise<TOut>{
  const fn=httpsCallable<TIn,TOut>(functions!,name); return (await fn({...data,orgId} as TIn)).data;
}
function shell(user:User,member:Membership,body:string,navItems:string[]) {
  const visibleNav=["owner","admin"].includes(member.role)?[...new Set([...navItems,"Доступы"])]:navItems;
  root.innerHTML = `<div class="layout"><aside class="sidebar"><a class="brand" href="#"><span class="brand-mark small">ДОУ</span><span>Контроль знаний<small>Версия 2.0</small></span></a><div class="nav-label">РАБОЧЕЕ ПРОСТРАНСТВО</div><nav>${visibleNav.map(n=>`<button class="nav-item ${active===n?"selected":""}" data-page="${esc(n)}">${esc(n)}</button>`).join("")}</nav><div class="profile"><div class="avatar">${esc((member.displayName||user.email||"П").slice(0,1).toUpperCase())}</div><div class="profile-text"><strong>${esc(member.displayName||user.email||"Пользователь")}</strong><small>${esc(member.role)}</small></div><button id="logout" class="logout" title="Выйти">↗</button></div></aside><main class="content"><header><div><p class="eyebrow">УЧЕБНОЕ ПРОСТРАНСТВО</p><h1>${esc(active)}</h1></div><span class="badge">Staging</span></header>${notice?`<div class="notice">${esc(notice)}</div>`:""}${body}<footer>Тестовая среда · ${esc(orgId)}</footer></main></div>`;
  root.querySelectorAll<HTMLButtonElement>("[data-page]").forEach(b=>b.addEventListener("click",()=>{active=b.dataset.page!;notice="";void renderDashboard(user,member);}));
  root.querySelector("#logout")!.addEventListener("click",()=>signOut(auth!));
}
function empty(title:string,desc:string){return `<section class="panel"><div class="empty"><div class="empty-icon">✧</div><strong>${esc(title)}</strong><span>${esc(desc)}</span></div></section>`;}

async function groupsPage(user:User,member:Membership) {
  const {groups}=await call<{},{groups:Group[]}>("listGroups",{});
  const isTeacher=["owner","admin","teacher"].includes(member.role);
  const canManage=["owner","admin"].includes(member.role);
  const teachers=canManage?(await call<{},{teachers:Teacher[]}>("listTeachers",{})).teachers:[];
  const form=isTeacher?`<form id="create-group" class="inline-form"><label>Новая группа<input name="name" maxlength="120" required placeholder="Например, Учебная группа 1" /></label><button>Создать группу</button></form>`:
  `<form id="request-group" class="inline-form"><label>Предложить группу<input name="proposedName" maxlength="120" required placeholder="Введите название" /></label><label>Преподаватель<select name="reviewerTeacherUid" required><option value="">Загрузка списка…</option></select></label><button>Отправить на согласование</button></form>`;
  const body=`<section class="panel"><div class="panel-head"><div><h2>${isTeacher?"Мои группы":"Доступные группы"}</h2><p class="muted">${isTeacher?"Группы, назначенные вашей роли.":"Выберите существующую либо отправьте предложение преподавателю."}</p></div></div>${form}<div class="group-list">${groups.length?groups.map(g=>`<article class="group-row"><span class="group-symbol">Г</span><div><strong>${esc(g.name)}</strong><small>Активная группа</small></div>${isTeacher?`<div class="actions"><span class="badge">${esc(g.groupId.slice(0,7))}</span><button type="button" class="secondary" data-archive-group="${esc(g.groupId)}">Архивировать</button></div>`:g.joined?`<span class="badge">Вы состоите</span>`:`<button type="button" data-join-group="${esc(g.groupId)}">Присоединиться</button>`}</article>`).join(""):`<div class="empty"><strong>Активных групп пока нет</strong><span>Создайте группу или отправьте заявку преподавателю.</span></div>`}</div></section>`;
  shell(user,member,body,isTeacher?navTeacher:navStudent);
  root.querySelectorAll<HTMLButtonElement>("[data-archive-group]").forEach(b=>b.addEventListener("click",async()=>{if(!window.confirm("Архивировать группу? История и результаты сохранятся, новые участники и попытки будут заблокированы."))return;try{await call("archiveGroup",{groupId:b.dataset.archiveGroup});notice="Группа архивирована, история сохранена.";void renderDashboard(user,member);}catch{notice="Не удалось архивировать группу.";void renderDashboard(user,member);}}));
  root.querySelectorAll<HTMLButtonElement>("[data-save-teachers]").forEach(b=>b.addEventListener("click",async()=>{const groupId=b.dataset.saveTeachers!;const select=root.querySelector<HTMLSelectElement>(`[data-teachers-for="${CSS.escape(groupId)}"]`)!;const teacherUids=[...select.selectedOptions].map(o=>o.value);try{await call("assignGroupTeachers",{groupId,teacherUids});notice="Состав преподавателей сохранён.";void renderDashboard(user,member);}catch{notice="Не удалось сохранить состав. Проверьте роли преподавателей.";void renderDashboard(user,member);}}));
  if(!isTeacher)root.querySelectorAll<HTMLButtonElement>("[data-join-group]").forEach(b=>b.addEventListener("click",async()=>{try{await call("joinGroup",{groupId:b.dataset.joinGroup});notice="Вы присоединились к группе.";void renderDashboard(user,member);}catch{notice="Не удалось выбрать группу.";void renderDashboard(user,member);}}));
  if(isTeacher) root.querySelector<HTMLFormElement>("#create-group")?.addEventListener("submit",async e=>{e.preventDefault();const name=String(new FormData(e.currentTarget as HTMLFormElement).get("name")||"");try{await call("createGroup",{name});notice="Группа создана.";void renderDashboard(user,member);}catch{notice="Не удалось создать группу. Возможно, такая уже есть.";void renderDashboard(user,member);}});
  else {
    try{const {teachers}=await call<{},{teachers:Teacher[]}>("listTeachers",{});const sel=root.querySelector<HTMLSelectElement>('[name="reviewerTeacherUid"]');if(sel)sel.innerHTML='<option value="">Выберите преподавателя</option>'+teachers.map(t=>`<option value="${esc(t.uid)}">${esc(t.displayName)} · ${esc(t.role)}</option>`).join("");}catch{}
    root.querySelector<HTMLFormElement>("#request-group")?.addEventListener("submit",async e=>{e.preventDefault();const fd=new FormData(e.currentTarget as HTMLFormElement);try{await call("submitGroupRequest",{proposedName:String(fd.get("proposedName")),reviewerTeacherUid:String(fd.get("reviewerTeacherUid"))});notice="Заявка отправлена выбранному преподавателю.";active="Заявки";void renderDashboard(user,member);}catch{notice="Не удалось отправить заявку. Проверьте название и выберите преподавателя.";void renderDashboard(user,member);}});
  }
}
async function examAuthoringPage(user:User,member:Membership) {
  const {groups}=await call<{},{groups:Group[]}>("listGroups",{});
  const {questions:bankQuestions}=await call<{},{questions:Array<{questionId:string;question:Record<string,unknown>}>}>("listQuestionBank",{});
  let questions:Array<Record<string,unknown>>=[];
  const body=`<section class="panel"><div class="panel-head"><div><h2>Новый экзамен</h2><p class="muted">Опубликованная версия вопросов сохраняется как неизменяемый снимок.</p></div></div><form id="exam-meta" class="author-form"><label>Название экзамена<input name="title" maxlength="160" required /></label><label>Группы<select name="groupIds" multiple required size="4">${groups.map(g=>`<option value="${esc(g.groupId)}">${esc(g.name)}</option>`).join("")}</select></label><div class="attempt-policy"><label>Максимум попыток<input name="maxAttempts" type="number" min="1" max="20" value="1" /></label><label>Время (минуты, 0 — без ограничения)<input name="durationMinutes" type="number" min="0" max="360" value="30" /></label><label>Какую попытку учитывать<select name="selection"><option value="best">Лучший балл</option><option value="latest">Последняя</option><option value="first">Первая</option><option value="teacher_selected">Выберет преподаватель</option></select></label></div></form></section>
  <section class="panel"><div class="panel-head"><div><h2>Банк вопросов</h2><p class="muted">Задания копируются в черновик, опубликованный экзамен хранит отдельный снимок.</p></div></div><div class="inline-form"><label>Добавить сохранённое задание<select id="bank-question"><option value="">Выберите задание</option>${bankQuestions.map(q=>`<option value="${esc(q.questionId)}">${esc(String(q.question.question??"Без названия").slice(0,90))}</option>`).join("")}</select></label><button id="use-bank-question" type="button">Добавить в экзамен</button></div></section>
  <section class="panel question-editor"><h2>Конструктор заданий</h2><form id="question-draft" class="author-form"><label>Тип задания<select name="type"><option value="single">Один вариант</option><option value="multiple">Несколько вариантов</option><option value="case">Ситуационная задача</option><option value="input">Точный ввод</option><option value="matching">Соответствие</option></select></label><label>Текст задания<textarea name="question" required rows="3"></textarea></label><label>Баллы<input name="points" type="number" min="1" max="100" value="1" required /></label><label data-author-options>Варианты ответа, по одному на строке<textarea name="options" rows="4" placeholder="Вариант 1&#10;Вариант 2&#10;Вариант 3"></textarea></label><label data-author-correct>Индексы правильных вариантов (с нуля)<input name="correct" placeholder="0 или 0,2" /></label><label data-author-values>Допустимые точные ответы, через ;<input name="correctValues" placeholder="значение 1; значение 2" /></label><label data-author-pairs>Пары в формате «слева -> справа», по одной на строке<textarea name="pairs" rows="4"></textarea></label><button>Добавить задание</button></form><div id="question-list" class="draft-question-list"></div><button id="publish-exam" class="publish-exam" disabled>Опубликовать экзамен</button></section>`;
  shell(user,member,body,navTeacher);
  const draft=root.querySelector<HTMLFormElement>("#question-draft")!;
  const type=draft.elements.namedItem("type") as HTMLSelectElement;
  const toggle=()=>{const v=type.value;root.querySelector<HTMLElement>("[data-author-options]")!.style.display=["single","multiple","case"].includes(v)?"grid":"none";root.querySelector<HTMLElement>("[data-author-correct]")!.style.display=["single","multiple","case"].includes(v)?"grid":"none";root.querySelector<HTMLElement>("[data-author-values]")!.style.display=v==="input"?"grid":"none";root.querySelector<HTMLElement>("[data-author-pairs]")!.style.display=v==="matching"?"grid":"none";};
  type.addEventListener("change",toggle);toggle();
  const list=root.querySelector<HTMLDivElement>("#question-list")!,publish=root.querySelector<HTMLButtonElement>("#publish-exam")!;
  const draw=()=>{list.innerHTML=questions.map((q,i)=>`<article class="draft-question"><div><b>${i+1}. ${esc(String(q.question))}</b><small>${esc(String(q.type))} · ${esc(String(q.points))} балл.</small></div><div class="actions"><button type="button" data-save-q="${i}">В банк</button><button type="button" class="secondary" data-remove-q="${i}">Удалить</button></div></article>`).join("");publish.disabled=questions.length===0;list.querySelectorAll<HTMLButtonElement>("[data-remove-q]").forEach(b=>b.addEventListener("click",()=>{questions.splice(Number(b.dataset.removeQ),1);draw();}));list.querySelectorAll<HTMLButtonElement>("[data-save-q]").forEach(b=>b.addEventListener("click",async()=>{try{const groupIds=[...root.querySelector<HTMLSelectElement>('[name="groupIds"]')!.selectedOptions].map(o=>o.value);await call("saveQuestionToBank",{question:questions[Number(b.dataset.saveQ)],groupIds});b.textContent="Сохранено";b.disabled=true;}catch{b.textContent="Повторить сохранение";}}));};
  root.querySelector<HTMLButtonElement>("#use-bank-question")!.addEventListener("click",()=>{const id=root.querySelector<HTMLSelectElement>("#bank-question")!.value;const row=bankQuestions.find(q=>q.questionId===id);if(!row){notice="Выберите задание из банка.";return;}questions.push({...row.question,id:crypto.randomUUID()});draw();notice="Задание добавлено в черновик.";});
  draft.addEventListener("submit",e=>{e.preventDefault();const fd=new FormData(draft),kind=String(fd.get("type")),prompt=String(fd.get("question")||"").trim(),points=Number(fd.get("points"))||1;let q:Record<string,unknown>={id:crypto.randomUUID(),type:kind,question:prompt,points};
    if(["single","multiple","case"].includes(kind)){const options=String(fd.get("options")||"").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);const correct=String(fd.get("correct")||"").split(",").map(x=>Number(x.trim())).filter(Number.isInteger);if(options.length<2||!correct.length||correct.some(x=>x<0||x>=options.length)||kind==="single"&&correct.length!==1){notice="Проверьте варианты и индексы правильных ответов.";void renderDashboard(user,member);return;}q={...q,options,correct:kind==="single"?correct[0]:correct};}
    if(kind==="input"){const values=String(fd.get("correctValues")||"").split(";").map(x=>x.trim()).filter(Boolean);if(!values.length){notice="Укажите хотя бы один точный ответ.";return;}q={...q,correctValues:values};}
    if(kind==="matching"){const pairs=String(fd.get("pairs")||"").split(/\r?\n/).map(line=>line.split("->").map(x=>x.trim())).filter(p=>p.length===2&&p[0]&&p[1]).map(p=>({left:p[0],right:p[1]}));if(pairs.length<2){notice="Для соответствия нужно минимум две пары со стрелкой ->.";return;}q={...q,pairs};}
    questions.push(q);notice="";draft.reset();(draft.elements.namedItem("points") as HTMLInputElement).value="1";toggle();draw();
  });
  publish.addEventListener("click",async()=>{
    const meta=new FormData(root.querySelector<HTMLFormElement>("#exam-meta")!);const title=String(meta.get("title")||"").trim();const groups=[...root.querySelector<HTMLSelectElement>('[name="groupIds"]')!.selectedOptions].map(o=>o.value);
    if(title.length<2||!groups.length){notice="Укажите название и выберите хотя бы одну группу.";return;}
    publish.disabled=true;publish.textContent="Публикуем…";
    try{const {examId}=await call<{title:string;groupIds:string[]},{examId:string}>("createExam",{title,groupIds:groups});await call("publishExam",{examId,questionSnapshot:questions,attemptPolicy:{maxAttempts:meta.get("maxAttempts")===""?null:Number(meta.get("maxAttempts")),durationMinutes:Number(meta.get("durationMinutes"))||0,selection:String(meta.get("selection"))}});notice="Экзамен опубликован для выбранных групп.";active="Экзамены";void renderDashboard(user,member);}
    catch{publish.disabled=false;publish.textContent="Повторить публикацию";notice="Не удалось опубликовать. Проверьте группы, вопросы и Cloud Functions.";}
  });
}
async function importPage(user:User,member:Membership) {
  const {groups}=await call<{},{groups:Group[]}>("listGroups",{});
  let headers:string[]=[],rows:unknown[][]=[],fileName="",importKeyPayload="",idempotencyKey="";
  const body=`<section class="panel"><h2>Импорт учащихся</h2><p class="muted">Загрузите XLSX/XLS до 10 МБ и сопоставьте столбцы. Принимается до 200 строк за один импорт. Пароли и файлы не отправляются; передаются только подтверждённые строки.</p><p class="notice">Для защиты от дублей в каждой строке укажите email или внешний ID. Совпадение только по ФИО не объединяется автоматически.</p><label class="file-drop">Выберите Excel-файл<input id="xlsx-file" type="file" accept=".xlsx,.xls" /></label><div id="import-mapping"></div></section>`;
  shell(user,member,body,navTeacher);
  const input=root.querySelector<HTMLInputElement>("#xlsx-file")!;
  input.addEventListener("change",async()=>{
    const file=input.files?.[0];if(!file)return;
    if(file.size>10*1024*1024){notice="Файл превышает ограничение 10 МБ.";void renderDashboard(user,member);return;}
    try{
      const book=XLSX.read(await file.arrayBuffer(),{type:"array",cellDates:false});
      const sheet=book.Sheets[book.SheetNames[0]];
      const matrix=XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,defval:"",raw:false});
      if(matrix.length<2){notice="В файле нет строк с данными.";void renderDashboard(user,member);return;}
      headers=(matrix[0]??[]).map((x,i)=>String(x||`Столбец ${i+1}`).trim());
      rows=matrix.slice(1).filter(row=>row.some(cell=>String(cell??"").trim()));
      fileName=file.name;importKeyPayload="";idempotencyKey="";
      if(rows.length>200){notice="В файле больше 200 строк. Разделите список на несколько файлов.";void renderDashboard(user,member);return;}
      showMapping();
    }catch{notice="Не удалось прочитать Excel. Сохраните файл как .xlsx и попробуйте снова.";void renderDashboard(user,member);}
  });
  function showMapping(){
    const target=root.querySelector<HTMLDivElement>("#import-mapping");if(!target)return;
    const choose=(field:string,label:string,required=false)=>`<label>${label}<select data-map="${field}" ${required?"required":""}><option value="">Не сопоставлять</option>${headers.map((h,i)=>`<option value="${i}" ${(/фио|имя|name|email|почт|внешн.*id|external|групп|group/i.test(h)&&((field==="displayName"&&/фио|имя|name/i.test(h))||(field==="email"&&/email|почт/i.test(h))||(field==="externalId"&&/внешн.*id|external/i.test(h))||(field==="groupName"&&/групп|group/i.test(h))))?"selected":"")}>${esc(h)}</option>`).join("")}</select></label>`;
    target.innerHTML=`<h3>Сопоставление столбцов</h3><div class="mapping-grid">${choose("displayName","ФИО учащегося",true)}${choose("email","Email")}${choose("externalId","Внешний ID")}${choose("groupName","Название группы")}</div><div class="preview-wrap"><h3>Предпросмотр · ${rows.length} строк</h3><div id="preview-table"></div><button id="confirm-import">Импортировать список</button></div>`;
    const renderPreview=()=>{
      const map=Object.fromEntries([...target.querySelectorAll<HTMLSelectElement>("[data-map]")].map(s=>[s.dataset.map!,s.value]));
      const sample=(rows as unknown[][]).slice(0,8);
      const data=sample.map(row=>({displayName:row[Number(map.displayName)]??"",email:map.email?row[Number(map.email)]??"":"",externalId:map.externalId?row[Number(map.externalId)]??"":"",groupName:map.groupName?row[Number(map.groupName)]??"":""}));
      const unknown=data.filter(d=>String(d.groupName).trim()&&!groups.some(g=>g.name.trim().toLocaleLowerCase("ru-RU")===String(d.groupName).trim().toLocaleLowerCase("ru-RU"))).length;
      target.querySelector("#preview-table")!.innerHTML=`<table><thead><tr><th>ФИО</th><th>Email</th><th>Внешний ID</th><th>Группа</th></tr></thead><tbody>${data.map(d=>`<tr><td>${esc(String(d.displayName))}</td><td>${esc(String(d.email))}</td><td>${esc(String(d.externalId))}</td><td>${esc(String(d.groupName))}</td></tr>`).join("")}</tbody></table>${unknown?`<p class="error">${unknown} из первых ${data.length} строк ссылаются на неизвестную группу. Проверьте написание; неизвестные названия не назначаются.</p>`:""}`;
    };
    target.querySelectorAll<HTMLSelectElement>("[data-map]").forEach(s=>s.addEventListener("change",renderPreview));renderPreview();
    target.querySelector("#confirm-import")!.addEventListener("click",async()=>{
      const mapping=Object.fromEntries([...target.querySelectorAll<HTMLSelectElement>("[data-map]")].map(s=>[s.dataset.map!,s.value]));
      if(!mapping.displayName){notice="Сопоставьте обязательную колонку ФИО.";showMapping();return;}
      const normalized=(v:unknown)=>String(v??"").trim().replace(/\s+/g," ").toLocaleLowerCase("ru-RU");
      const mapped=(rows as unknown[][]).map(row=>{
        const groupName=mapping.groupName?String(row[Number(mapping.groupName)]??"").trim():"";
        const group=groups.find(g=>normalized(g.name)===normalized(groupName));
        return {displayName:String(row[Number(mapping.displayName)]??"").trim(),
          email:mapping.email?String(row[Number(mapping.email)]??"").trim():"",
          externalId:mapping.externalId?String(row[Number(mapping.externalId)]??"").trim():"",
          groupId:group?.groupId??""};
      });
      const badGroup=mapped.find((x,i)=>mapping.groupName&&String((rows as unknown[][])[i][Number(mapping.groupName)]??"").trim()&&!x.groupId);
      if(badGroup){notice="Исправьте названия групп в файле или уберите сопоставление этой колонки.";showMapping();return;}
      const button=target.querySelector<HTMLButtonElement>("#confirm-import")!;const payloadKey=JSON.stringify({fileName,rows:mapped});if(payloadKey!==importKeyPayload){importKeyPayload=payloadKey;idempotencyKey=crypto.randomUUID();}button.disabled=true;button.textContent="Импортируем…";
      try{
        const result=await call<{rows:typeof mapped;filename:string;idempotencyKey:string},{created:number;updated:number;skipped:number;errors:number;rows:Array<{row:number;status:string;message?:string}>}>("importStudents",{rows:mapped,filename:fileName,idempotencyKey});
        target.innerHTML=`<div class="import-result"><h3>Импорт завершён</h3><div class="metric-grid">${[["Создано",result.created],["Обновлено",result.updated],["Пропущено",result.skipped],["Ошибки",result.errors]].map(([k,v])=>`<article class="metric"><span>${k}</span><strong>${v}</strong></article>`).join("")}</div><div class="analytics-table"><table><thead><tr><th>Строка</th><th>Статус</th><th>Комментарий</th></tr></thead><tbody>${result.rows.filter(x=>x.status==="error"||x.status==="skipped").map(x=>`<tr><td>${x.row}</td><td>${esc(x.status)}</td><td>${esc(x.message??"")}</td></tr>`).join("")}</tbody></table></div></div>`;
      }catch{button.disabled=false;button.textContent="Повторить импорт";notice="Импорт не завершён. Проверьте права, данные и доступность backend."; }
    });
  }
}
async function analyticsPage(user:User,member:Membership) {
  const [{exams},{groups}]=await Promise.all([
    call<{},{exams:Array<{examId:string;title:string;groupIds:string[]}>}>("listExams",{}),
    call<{},{groups:Group[]}>("listGroups",{})
  ]);
  const privileged=["owner","admin"].includes(member.role);
  const scopeOptions=["overall","group","student","question"];
  const labels:Record<string,string>={overall:"По всем группам",group:"По группе",student:"По учащемуся",question:"По вопросу"};
  const body=`<section class="panel analytics-filter"><div><h2>Фильтры</h2><p class="muted">Данные показываются по засчитываемым попыткам.</p></div><form id="analytics-form" class="filter-grid"><label>Экзамен<select name="examId" required><option value="">Выберите экзамен</option>${exams.map(e=>`<option value="${esc(e.examId)}">${esc(e.title)}</option>`).join("")}</select></label><label>Срез<select name="scope">${scopeOptions.map(s=>`<option value="${s}">${labels[s]}</option>`).join("")}</select></label><label data-group-label>Группа<select name="groupId"><option value="">Выберите группу</option>${groups.map(g=>`<option value="${esc(g.groupId)}">${esc(g.name)}</option>`).join("")}</select></label><label data-student-label>Учащийся<select name="studentUid" disabled><option value="">Сначала выберите группу</option></select></label><label data-question-label>Вопрос<select name="questionId"><option value="">Выберите вопрос</option></select></label><label>С даты<input name="dateStart" type="date" /></label><label>По дату<input name="dateEnd" type="date" /></label><button>Показать</button></form><div id="analytics-results"></div></section>`;
  shell(user,member,body,navTeacher);
  const form=root.querySelector<HTMLFormElement>("#analytics-form")!;
  const scope=form.elements.namedItem("scope") as HTMLSelectElement;
  const toggle=()=>{const v=scope.value;root.querySelector<HTMLElement>("[data-group-label]")!.style.display=v==="overall"?"none":"grid";root.querySelector<HTMLElement>("[data-student-label]")!.style.display=v==="student"?"grid":"none";root.querySelector<HTMLElement>("[data-question-label]")!.style.display=v==="question"?"grid":"none";};
  scope.addEventListener("change",toggle);toggle();
  const examSelect=form.elements.namedItem("examId") as HTMLSelectElement,questionSelect=form.elements.namedItem("questionId") as HTMLSelectElement;
  const groupSelect=form.elements.namedItem("groupId") as HTMLSelectElement,studentSelect=form.elements.namedItem("studentUid") as HTMLSelectElement;
  examSelect.addEventListener("change",async()=>{const exam=exams.find(x=>x.examId===examSelect.value);groupSelect.innerHTML='<option value="">Выберите группу</option>'+(exam?.groupIds??[]).filter(id=>groups.some(g=>g.groupId===id)).map(id=>{const group=groups.find(g=>g.groupId===id)!;return '<option value="'+esc(id)+'">'+esc(group.name)+'</option>';}).join("");studentSelect.innerHTML='<option value="">Сначала выберите группу</option>';studentSelect.disabled=true;questionSelect.innerHTML='<option value="">Загрузка вопросов…</option>';try{const result=await call<{examId:string},{questions:Array<{id:string;prompt:string;type:string}>}>("listExamQuestions",{examId:examSelect.value});questionSelect.innerHTML='<option value="">Выберите вопрос</option>'+result.questions.map(q=>`<option value="${esc(q.id)}">${esc(q.prompt.slice(0,90))} · ${esc(q.type)}</option>`).join("");}catch{questionSelect.innerHTML='<option value="">Не удалось загрузить вопросы</option>'; }});
  const loadAnalyticsStudents=async()=>{
    studentSelect.innerHTML='<option value="">Загрузка учащихся…</option>';studentSelect.disabled=true;
    if(!groupSelect.value){studentSelect.innerHTML='<option value="">Сначала выберите группу</option>';return;}
    try{const data=await call<{groupId:string},{students:Array<{studentUid:string;displayName:string}>}>("listStudents",{groupId:groupSelect.value});studentSelect.innerHTML='<option value="">Выберите учащегося</option>'+data.students.map(x=>'<option value="'+esc(x.studentUid)+'">'+esc(x.displayName)+'</option>').join("");studentSelect.disabled=false;}
    catch{studentSelect.innerHTML='<option value="">Не удалось загрузить список</option>';}
  };
  groupSelect.addEventListener("change",()=>{void loadAnalyticsStudents();});
    form.addEventListener("submit",async e=>{e.preventDefault();const fd=new FormData(form);const target=root.querySelector<HTMLDivElement>("#analytics-results")!;target.innerHTML='<p class="muted">Загружаем агрегаты…</p>';
    try{const data=await call<Record<string,string>,Record<string,unknown>>("getAnalytics",{scope:String(fd.get("scope")),examId:String(fd.get("examId")),groupId:String(fd.get("groupId")||""),studentUid:String(fd.get("studentUid")||""),questionId:String(fd.get("questionId")||""),dateStart:String(fd.get("dateStart")||""),dateEnd:String(fd.get("dateEnd")||"")});
      const metrics=[["Попытки",data.attempts],["Учащиеся",data.students],["Средний балл",data.averageScore],["Медиана",data.medianScore],["Прохождение",String(data.passRate??0)+"%"]];
      let extra="";
      if(Array.isArray(data.studentsList)){const rows=data.studentsList as Array<{studentUid:string;attempts:number;bestScore:number}>;extra=`<h3>По учащимся</h3><div class="analytics-bars">${rows.map(x=>`<div class="bar-row"><span>${esc(x.studentUid.slice(0,10))}</span><div><i style="width:${Math.max(3,Math.min(100,Number(x.bestScore)||0))}%"></i></div><b>${x.bestScore} · ${x.attempts} попыт.</b></div>`).join("")}</div>`;}
      if(Array.isArray(data.history)){extra=`<h3>История попыток</h3><div class="analytics-table"><table><thead><tr><th>№</th><th>Баллы</th><th>Учтена</th><th>Дата</th>${data.selection==="teacher_selected"?"<th>Действие</th>":""}</tr></thead><tbody>${(data.history as Array<{attemptId:string;attemptNo:number;score:number;maxScore:number;counted:boolean;submittedAt:string|null}>).map(x=>`<tr><td>${x.attemptNo}</td><td>${x.score}/${x.maxScore}</td><td>${x.counted?"Да":"Нет"}</td><td>${esc(x.submittedAt??"—")}</td>${data.selection==="teacher_selected"?`<td>${x.counted?"Учтена":`<button class="choose-counted" data-select-attempt="${esc(x.attemptId)}">Учитывать</button>`}</td>`:""}</tr>`).join("")}</tbody></table></div>`;}
      if(Array.isArray(data.responseDistribution)){extra=`<h3>Ответы на вопрос · верно ${data.correctRate}%</h3><div class="analytics-bars">${(data.responseDistribution as Array<{answer:unknown;count:number}>).map(x=>{const text=JSON.stringify(x.answer);return `<div class="bar-row"><span>${esc(text.length>32?text.slice(0,32)+"…":text)}</span><div><i style="width:${Math.max(3,Math.min(100,Number(x.count)*100/Math.max(1,Number(data.questionAttempts))))}%"></i></div><b>${x.count}</b></div>`;}).join("")}</div>`;}
      target.innerHTML=`<div class="metric-grid">${metrics.map(([k,v])=>`<article class="metric"><span>${esc(String(k))}</span><strong>${esc(String(v??"—"))}</strong></article>`).join("")}</div>${extra}${data.truncated?"<p class='notice'>Показана выборка до 1000 попыток; уточните период или экзамен.</p>":""}`;
      const exportButton=document.createElement("button");
      exportButton.type="button";exportButton.className="analytics-export";exportButton.textContent="Скачать XLSX";
      target.prepend(exportButton);
      exportButton.addEventListener("click",()=>{
        const workbook=XLSX.utils.book_new();
        const summaryRows:Array<Array<string|number|boolean>>=[["Показатель","Значение"],["Экзамен",String(data.title??"")],["Срез",String(data.scope??"")],["С даты",String((data.period as {from?:string|null})?.from??"—")],["По дату",String((data.period as {to?:string|null})?.to??"—")],...metrics.map(([key,value])=>[String(key),String(value??"—")])];
        if(data.truncated===true)summaryRows.push(["Примечание","Показаны не все попытки; уточните фильтр."]);
        XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet(summaryRows),"Сводка");
        if(Array.isArray(data.studentsList)){
          const rows=data.studentsList as Array<{studentUid:string;attempts:number;bestScore:number}>;
          XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([["UID учащегося","Попытки","Лучший балл"],...rows.map(x=>[x.studentUid,x.attempts,x.bestScore])]),"Учащиеся");
        }
        if(Array.isArray(data.history)){
          const rows=data.history as Array<{attemptNo:number;score:number;maxScore:number;counted:boolean;submittedAt:string|null}>;
          XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([["№ попытки","Баллы","Максимум","Учтена","Дата"],...rows.map(x=>[x.attemptNo,x.score,x.maxScore,x.counted?"Да":"Нет",x.submittedAt??""])]),"Попытки");
        }
        if(Array.isArray(data.responseDistribution)){
          const rows=data.responseDistribution as Array<{answer:unknown;count:number}>;
          XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([["Ответ","Количество"],...rows.map(x=>[JSON.stringify(x.answer),x.count])]),"Ответы");
        }
        XLSX.writeFile(workbook,"analytics-"+String(data.examId)+"-"+String(data.scope)+".xlsx");
      });
    }catch{target.innerHTML='<p class="error">Нет доступа к этому срезу или данные пока недоступны.</p>';}
  });
}
async function myResultsPage(user:User,member:Membership) {
  const {results,truncated}=await call<{},{results:Array<{attemptId:string;examId:string;examTitle:string;attemptNo:number;score:number;maxScore:number;counted:boolean;submittedAt:string|null}>;truncated:boolean}>("listMyResults",{});
  const rows=results.map(x=>"<tr><td>"+esc(x.examTitle)+"</td><td>"+x.attemptNo+"</td><td>"+x.score+" / "+x.maxScore+"</td><td>"+(x.counted?"Учитывается":"Не учитывается")+"</td><td>"+esc(x.submittedAt?new Date(x.submittedAt).toLocaleString("ru-RU"):"—")+"</td></tr>").join("");
  const body="<section class=\"panel\"><div class=\"panel-head\"><div><h2>Мои результаты</h2><p class=\"muted\">Сохраняются результаты всех завершённых попыток, включая закрытые экзамены.</p></div></div>"+(truncated?"<p class=\"notice\">Показаны 500 последних попыток.</p>":"")+(results.length?"<div class=\"analytics-table\"><table><thead><tr><th>Экзамен</th><th>Попытка</th><th>Баллы</th><th>Учитывается</th><th>Дата</th></tr></thead><tbody>"+rows+"</tbody></table></div>":"<div class=\"empty\"><strong>Результатов пока нет</strong><span>После завершения экзамена результат появится здесь.</span></div>")+"</section>";
  shell(user,member,body,navStudent);
}
async function examPage(user:User,member:Membership) {
  const [{exams},{groups}]=await Promise.all([
    call<{},{exams:Array<{examId:string;title:string;groupIds:string[];attemptPolicy:{maxAttempts:number|null;selection:string}}}>("listExams",{}),
    call<{},{groups:Group[]}>("listGroups",{})
  ]);
  const byId=new Map(groups.map(g=>[g.groupId,g]));
  const body=exams.length?`<div class="exam-list">${exams.map(exam=>{
    const available=exam.groupIds.map(id=>byId.get(id)).filter((g):g is Group=>Boolean(g));
    if(!available.length)return "";
    return `<article class="panel exam-card"><div><p class="eyebrow">ЭКЗАМЕН</p><h2>${esc(exam.title)}</h2><p class="muted">Попытки: ${exam.attemptPolicy.maxAttempts===null?"без ограничения":String(exam.attemptPolicy.maxAttempts)} · учитывается: ${esc(exam.attemptPolicy.selection)}</p></div><label>Группа<select data-group-for="${esc(exam.examId)}">${available.map(g=>`<option value="${esc(g.groupId)}">${esc(g.name)}</option>`).join("")}</select></label><button data-start-exam="${esc(exam.examId)}">Начать попытку</button></article>`;
  }).join("")}</div>`:empty("Доступных экзаменов пока нет","Когда преподаватель опубликует экзамен для вашей группы, он появится здесь.");
  shell(user,member,body,navStudent);
  root.querySelectorAll<HTMLButtonElement>("[data-start-exam]").forEach(button=>button.addEventListener("click",async()=>{
    const examId=button.dataset.startExam!,groupId=root.querySelector<HTMLSelectElement>(`[data-group-for="${CSS.escape(examId)}"]`)!.value;
    try{
      const started=await call<{examId:string;groupId:string;idempotencyKey:string},{attemptId:string;attemptNo:number;deadlineAt:string|null;questions:Array<{id:string;type:string;points:number;question:string;options?:string[];pairs?:Array<{left:string}>}>}>("startAttempt",{examId,groupId,idempotencyKey:crypto.randomUUID()});
      renderAttempt(user,member,examId,started);
    }catch{notice="Не удалось начать попытку. Возможно, лимит исчерпан или экзамен закрыт.";void renderDashboard(user,member);}
  }));
}
function renderAttempt(user:User,member:Membership,examId:string,started:{attemptId:string;attemptNo:number;deadlineAt:string|null;questions:Array<{id:string;type:string;points:number;question:string;options?:string[];pairs?:Array<{left:string}>}>}) {
  const questions=started.questions;
  const body=`<form id="attempt-form" class="attempt-form"><div class="panel attempt-heading"><div><p class="eyebrow">ПОПЫТКА №${started.attemptNo}</p><h2>Внимательно прочитайте задания</h2><p class="muted">Ответы автоматически сохраняются. После отправки изменить их нельзя.</p><p id="save-status" class="muted">Ответы ещё не менялись</p></div>${started.deadlineAt?`<div class="timer-box"><span>ОСТАЛОСЬ</span><strong id="timer-value">--:--</strong></div>`:""}</div>${questions.map((q,i)=>{
    let field="";
    if(q.type==="single"||q.type==="multiple"||q.type==="case")field=(q.options??[]).map((option,index)=>`<label class="answer"><input type="${q.type==="single"?"radio":"checkbox"}" name="q-${esc(q.id)}" value="${index}"/><span>${esc(option)}</span></label>`).join("");
    else if(q.type==="input")field=`<input name="q-${esc(q.id)}" type="text" required />`;
    else if(q.type==="matching")field=(q.pairs??[]).map((pair,index)=>`<label class="match-row"><span>${esc(pair.left)}</span><select name="q-${esc(q.id)}-${index}" required><option value="">Выберите соответствие</option>${(q.options??[]).map(x=>`<option value="${esc(x)}">${esc(x)}</option>`).join("")}</select></label>`).join("");
    return `<section class="panel question"><p class="eyebrow">ЗАДАНИЕ ${i+1} · ${q.points} Б.</p><h3>${esc(q.question)}</h3><div class="answer-list">${field}</div></section>`;
  }).join("")}<button class="submit-attempt">Завершить и отправить</button></form>`;
  shell(user,member,body,["Группы","Заявки","Экзамены"]);
  const form=root.querySelector<HTMLFormElement>("#attempt-form")!;
  const collectAnswers=()=>{const answers:Record<string,unknown>={};for(const q of questions){
    if(q.type==="multiple"||q.type==="case")answers[q.id]=[...form.querySelectorAll<HTMLInputElement>(`[name="q-${CSS.escape(q.id)}"]:checked`)].map(x=>Number(x.value));
    else if(q.type==="single"){const value=new FormData(form).get(`q-${q.id}`);if(value!==null)answers[q.id]=Number(value);}
    else if(q.type==="input")answers[q.id]=new FormData(form).get(`q-${q.id}`);
    else if(q.type==="matching"){const pairs:Record<string,string>={};(q.pairs??[]).forEach((_,i)=>pairs[String(i)]=String(new FormData(form).get(`q-${q.id}-${i}`)??""));answers[q.id]=pairs;}
  }return answers;};
  let saveTimer:number|undefined;let saveQueue=Promise.resolve();
  const saveStatus=root.querySelector<HTMLElement>("#save-status");
  form.addEventListener("change",()=>{if(saveTimer)window.clearTimeout(saveTimer);saveTimer=window.setTimeout(()=>{saveStatus!.textContent="Сохраняем…";saveQueue=call("saveAttemptProgress",{examId,attemptId:started.attemptId,answers:collectAnswers()}).then(()=>{saveStatus!.textContent="Сохранено";}).catch(()=>{saveStatus!.textContent="Нет связи: ответ может не сохраниться";});},500);});
  let timerId:number|undefined;
  const submitAttempt=async(timedOut=false)=>{
    const submit=form.querySelector<HTMLButtonElement>(".submit-attempt")!;if(submit.disabled)return;submit.disabled=true;submit.textContent="Проверяем…";if(timerId)window.clearInterval(timerId);
    if(saveTimer)window.clearTimeout(saveTimer);
    if(!timedOut){saveQueue=call("saveAttemptProgress",{examId,attemptId:started.attemptId,answers:collectAnswers()}).then(()=>undefined).catch(()=>undefined);await saveQueue;}
    try{const result=await call<{examId:string;attemptId:string;answers:Record<string,unknown>},{score:number;maxScore:number;counted:boolean;timedOut:boolean}>("submitAttempt",{examId,attemptId:started.attemptId,answers:collectAnswers()});notice=`${result.timedOut?"Время истекло. ":""}Попытка завершена: ${result.score} из ${result.maxScore} баллов. ${result.counted?"Она учитывается в результате.":"Политика выбора результата будет применена преподавателем."}`;active="Экзамены";void renderDashboard(user,member);}
    catch{submit.disabled=false;submit.textContent="Повторить отправку";notice="Не удалось отправить ответы. Проверьте соединение и повторите отправку.";}
  };
  form.addEventListener("submit",event=>{event.preventDefault();void submitAttempt(false);});
  if(started.deadlineAt){const deadline=Date.parse(started.deadlineAt),label=root.querySelector<HTMLElement>("#timer-value")!;const tick=()=>{const remaining=Math.max(0,deadline-Date.now());label.textContent=`${String(Math.floor(remaining/60000)).padStart(2,"0")}:${String(Math.floor(remaining%60000/1000)).padStart(2,"0")}`;if(remaining===0){form.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement|HTMLButtonElement>("input,select,textarea,button").forEach(el=>{if(el.type!=="submit")el.disabled=true;});void submitAttempt(true);}};tick();timerId=window.setInterval(tick,1000);}
}
async function accessPage(user:User,member:Membership) {
  const {members,truncated}=await call<{},{members:Array<{uid:string;displayName:string;role:string}>;truncated:boolean}>("listMembers",{});
  const owner=member.role==="owner";
  const options=(current:string,disabled:boolean)=>{
    const roles=owner?["owner","admin","teacher","student"]:["admin","teacher","student"];
    return "<select data-member-role "+(disabled?"disabled":"")+">"+roles.map(role=>"<option value=\""+role+"\""+(current===role?" selected":"")+">"+({owner:"Владелец",admin:"Администратор",teacher:"Преподаватель",student:"Учащийся"}[role])+"</option>").join("")+"</select>";
  };
  const rows=members.map(m=>{
    const immutable=m.role==="owner"||m.uid===user.uid||(member.role==="admin"&&m.role==="admin");
    return "<tr><td>"+esc(m.displayName)+"<small class=\"table-sub\">"+esc(m.uid)+"</small></td><td>"+options(m.role,immutable)+"</td><td><button data-set-role=\""+esc(m.uid)+"\" "+(immutable?"disabled":"")+">Сохранить роль</button></td></tr>";
  }).join("");
  const body="<section class=\"panel\"><div class=\"panel-head\"><div><h2>Участники и роли</h2><p class=\"muted\">Сначала пользователь регистрируется и подтверждает email; затем владелец или администратор назначает роль.</p></div></div>"+(truncated?"<p class=\"notice\">Показаны первые 500 участников.</p>":"")+"<div class=\"analytics-table\"><table><thead><tr><th>Участник</th><th>Роль</th><th>Действие</th></tr></thead><tbody>"+rows+"</tbody></table></div></section>";
  shell(user,member,body,navTeacher);
  root.querySelectorAll<HTMLButtonElement>("[data-set-role]").forEach(button=>button.addEventListener("click",async()=>{
    const targetUid=button.dataset.setRole!,select=button.parentElement?.parentElement?.querySelector<HTMLSelectElement>("[data-member-role]");
    if(!select)return;button.disabled=true;button.textContent="Сохраняем…";
    try{await call("setMemberRole",{targetUid,role:select.value});notice="Роль участника обновлена.";void renderDashboard(user,member);}
    catch{button.disabled=false;button.textContent="Повторить";notice="Не удалось изменить роль. Проверьте полномочия.";}
  }));
}
async function attemptsPage(user:User,member:Membership) {
  const [{exams},{groups}]=await Promise.all([
    call<{},{exams:Array<{examId:string;title:string;groupIds:string[]}>}>("listExams",{}),
    call<{},{groups:Group[]}>("listGroups",{})
  ]);
  const groupMap=new Map(groups.map(g=>[g.groupId,g]));
  let rows:Array<{attemptId:string;studentUid:string;studentName:string;groupId:string;attemptNo:number;status:string;score:number|null;maxScore:number|null;counted:boolean;startedAt:string|null;submittedAt:string|null}>=[];
  let truncated=false;
  const examOptions=exams.map(e=>"<option value=\""+esc(e.examId)+"\">"+esc(e.title)+"</option>").join("");
  const body="<section class=\"panel\"><div class=\"panel-head\"><div><h2>Журнал попыток</h2><p class=\"muted\">Показываются результаты и статусы без ответов на задания.</p></div></div><form id=\"attempt-filter\" class=\"filter-grid\"><label>Экзамен<select name=\"examId\" required><option value=\"\">Выберите экзамен</option>"+examOptions+"</select></label><label>Группа<select name=\"groupId\"><option value=\"\">Все доступные группы экзамена</option></select></label><button>Показать попытки</button></form><label class=\"roster-search\">Поиск учащегося<input id=\"attempt-search\" type=\"search\" placeholder=\"ФИО или UID\" /></label><div id=\"attempt-results\"><div class=\"empty\"><strong>Выберите экзамен</strong><span>Журнал загрузится после выбора фильтра.</span></div></div></section>";
  shell(user,member,body,navTeacher);
  const form=root.querySelector<HTMLFormElement>("#attempt-filter")!;
  const examSelect=form.elements.namedItem("examId") as HTMLSelectElement;
  const groupSelect=form.elements.namedItem("groupId") as HTMLSelectElement;
  const search=root.querySelector<HTMLInputElement>("#attempt-search")!;
  const target=root.querySelector<HTMLDivElement>("#attempt-results")!;
  examSelect.addEventListener("change",()=>{
    const exam=exams.find(x=>x.examId===examSelect.value);
    groupSelect.innerHTML="<option value=\"\">Все доступные группы экзамена</option>"+(exam?.groupIds??[]).filter(id=>groupMap.has(id)).map(id=>"<option value=\""+esc(id)+"\">"+esc(groupMap.get(id)!.name)+"</option>").join("");
  });
  const draw=()=>{
    const term=search.value.trim().toLocaleLowerCase("ru-RU");
    const filtered=rows.filter(x=>(x.studentName+" "+x.studentUid).toLocaleLowerCase("ru-RU").includes(term));
    const date=(value:string|null)=>value?new Date(value).toLocaleString("ru-RU"):"—";
    const table=filtered.map(x=>"<tr><td>"+esc(x.studentName)+"<small class=\"table-sub\">"+esc(x.studentUid.slice(0,10))+"</small></td><td>"+esc(groupMap.get(x.groupId)?.name??x.groupId)+"</td><td>"+x.attemptNo+"</td><td>"+(x.score===null?"—":x.score+" / "+x.maxScore)+"</td><td>"+(x.status==="in_progress"?"В процессе":"Завершена")+"</td><td>"+(x.counted?"Да":"Нет")+"</td><td>"+esc(date(x.startedAt))+"</td><td>"+esc(date(x.submittedAt))+"</td></tr>").join("");
    target.innerHTML=(truncated?"<p class=\"notice\">Показаны 500 последних попыток; есть более ранние записи.</p>":"")+(filtered.length?"<p class=\"muted\">Показано: "+filtered.length+" из "+rows.length+"</p><div class=\"analytics-table\"><table><thead><tr><th>Учащийся</th><th>Группа</th><th>Попытка</th><th>Баллы</th><th>Статус</th><th>Учтена</th><th>Начата</th><th>Завершена</th></tr></thead><tbody>"+table+"</tbody></table></div>":"<div class=\"empty\"><strong>Попыток не найдено</strong><span>В выбранном экзамене пока нет попыток.</span></div>");
  };
  search.addEventListener("input",draw);
  form.addEventListener("submit",async e=>{
    e.preventDefault();const examId=examSelect.value,groupId=groupSelect.value;
    target.innerHTML="<p class=\"muted\">Загружаем попытки…</p>";
    try{const data=await call<{examId:string;groupId:string},{attempts:typeof rows;truncated:boolean}>("listAttempts",{examId,groupId});rows=data.attempts;truncated=data.truncated;draw();}
    catch{target.innerHTML="<p class=\"error\">Не удалось загрузить журнал. Проверьте доступ к экзамену и группам.</p>";}
  });
}
async function studentsPage(user:User,member:Membership) {
  const {groups}=await call<{},{groups:Group[]}>("listGroups",{});
  let rows:Array<{studentUid:string;displayName:string;email:string;externalId:string;joinedAt:string|null}>=[];let truncated=false;
  const options=groups.map(g=>"<option value=\""+esc(g.groupId)+"\">"+esc(g.name)+"</option>").join("");
  const body="<section class=\"panel\"><div class=\"panel-head\"><div><h2>Список учащихся</h2><p class=\"muted\">Данные доступны только в пределах назначенных вам групп.</p></div></div><form id=\"student-filter\" class=\"filter-grid\"><label>Группа<select name=\"groupId\" required><option value=\"\">Выберите группу</option>"+options+"</select></label><button>Загрузить список</button></form><label class=\"roster-search\">Поиск<input id=\"student-search\" type=\"search\" placeholder=\"ФИО, email или внешний ID\" /></label><div id=\"roster-results\"><div class=\"empty\"><strong>Выберите группу</strong><span>Список учащихся загрузится после выбора группы.</span></div></div></section>";
  shell(user,member,body,navTeacher);
  const form=root.querySelector<HTMLFormElement>("#student-filter")!;
  const target=root.querySelector<HTMLDivElement>("#roster-results")!;
  const search=root.querySelector<HTMLInputElement>("#student-search")!;
  const draw=()=>{
    const term=search.value.trim().toLocaleLowerCase("ru-RU");
    const filtered=rows.filter(x=>(x.displayName+" "+x.email+" "+x.externalId).toLocaleLowerCase("ru-RU").includes(term));
    const table=filtered.map(x=>"<tr><td>"+esc(x.displayName)+"</td><td>"+esc(x.email||"—")+"</td><td>"+esc(x.externalId||"—")+"</td><td>"+esc(x.joinedAt?new Date(x.joinedAt).toLocaleDateString("ru-RU"):"—")+"</td><td><button type=\"button\" class=\"secondary\" data-remove-student=\""+esc(x.studentUid)+"\">Исключить</button></td></tr>").join("");
    target.innerHTML=(truncated?"<p class=\"notice\">В этой группе больше 500 учащихся; показаны первые 500.</p>":"")+(filtered.length?"<p class=\"muted\">Показано: "+filtered.length+" из "+rows.length+"</p><div class=\"analytics-table\"><table><thead><tr><th>Учащийся</th><th>Email</th><th>Внешний ID</th><th>В группе с</th><th>Действие</th></tr></thead><tbody>"+table+"</tbody></table></div>":"<div class=\"empty\"><strong>Ничего не найдено</strong><span>Измените запрос поиска или проверьте список группы.</span></div>");
    target.querySelectorAll<HTMLButtonElement>("[data-remove-student]").forEach(button=>button.addEventListener("click",async()=>{
      const groupId=String(new FormData(form).get("groupId")||""),studentUid=button.dataset.removeStudent!;
      if(!window.confirm("Исключить учащегося из группы? История его прошлых попыток сохранится."))return;
      button.disabled=true;button.textContent="Исключаем…";
      try{await call("removeStudentFromGroup",{groupId,studentUid});rows=rows.filter(x=>x.studentUid!==studentUid);draw();const message=document.createElement("p");message.className="notice";message.textContent="Учащийся исключён; история результатов сохранена.";target.prepend(message);}
      catch{button.disabled=false;button.textContent="Повторить";const message=document.createElement("p");message.className="error";message.textContent="Не удалось исключить учащегося.";target.prepend(message);}
    }));

  };
  search.addEventListener("input",draw);
  form.addEventListener("submit",async e=>{
    e.preventDefault();const groupId=String(new FormData(form).get("groupId")||"");
    target.innerHTML="<p class=\"muted\">Загружаем список…</p>";
    try{const data=await call<{groupId:string},{students:Array<{studentUid:string;displayName:string;email:string;externalId:string;joinedAt:string|null}>;truncated:boolean}>("listStudents",{groupId});rows=data.students;truncated=data.truncated;draw();}
    catch{target.innerHTML="<p class=\"error\">Не удалось загрузить список этой группы.</p>";}
  });
}
async function requestsPage(user:User,member:Membership) {
  const {requests}=await call<{},{requests:RequestRow[]}>("listGroupRequests",{});
  const teacher=["owner","admin","teacher"].includes(member.role);
  const body=requests.length?`<section class="panel"><div class="request-list">${requests.map(r=>`<article class="request-row"><div><strong>${esc(r.proposedName)}</strong><small>${teacher?"Учащийся "+esc(r.studentUid.slice(0,8)):"Статус: "+esc(r.status)}</small></div>${teacher?`<div class="actions"><button data-action="approve" data-id="${esc(r.requestId)}">Одобрить</button><button class="secondary" data-action="reject" data-id="${esc(r.requestId)}">Отклонить</button></div>`:`<span class="badge">${esc(r.status==="pending"?"На рассмотрении":r.status==="approved"?"Одобрена":"Отклонена")}</span>`}</article>`).join("")}</div></section>`:empty(teacher?"Новых заявок нет":"Заявок пока нет",teacher?"Направленные вам предложения появятся здесь.":"Отправьте предложение на странице «Группы».");
  shell(user,member,body,teacher?navTeacher:navStudent);
  root.querySelectorAll<HTMLButtonElement>("[data-action]").forEach(b=>b.addEventListener("click",async()=>{try{await call("decideGroupRequest",{requestId:b.dataset.id,action:b.dataset.action});notice=b.dataset.action==="approve"?"Заявка одобрена, учащийся добавлен в группу.":"Заявка отклонена.";void renderDashboard(user,member);}catch{notice="Не удалось обработать заявку.";void renderDashboard(user,member);}}));
}
async function renderDashboard(user:User,member:Membership) {
  const teacher=["owner","admin","teacher"].includes(member.role);
  if(!teacher&&member.role!=="student"){root.innerHTML=`<main class="login"><h1>Нет доступа</h1><p class="muted">Роль этой учётной записи не поддерживается.</p><button id="logout">Выйти</button></main>`;root.querySelector("#logout")!.addEventListener("click",()=>signOut(auth!));return;}
  if(active==="Группы"){try{await groupsPage(user,member);}catch{notice="Не удалось загрузить группы из staging.";shell(user,member,empty("Ошибка загрузки","Проверьте Cloud Functions и доступ к staging."),teacher?navTeacher:["Группы","Заявки"]);}return;}
  if(active==="Учащиеся"&&teacher){try{await studentsPage(user,member);}catch{shell(user,member,empty("Список недоступен","Проверьте доступ к группам и staging."),navTeacher);}return;}
  if(active==="Попытки"&&teacher){try{await attemptsPage(user,member);}catch{shell(user,member,empty("Журнал недоступен","Проверьте доступ к экзаменам и staging."),navTeacher);}return;}
  if(active==="Доступы"&&["owner","admin"].includes(member.role)){try{await accessPage(user,member);}catch{shell(user,member,empty("Управление недоступно","Нужны права владельца или администратора."),navTeacher);}return;}
  if(active==="Заявки"){try{await requestsPage(user,member);}catch{shell(user,member,empty("Ошибка загрузки","Проверьте Cloud Functions и доступ к staging."),teacher?navTeacher:navStudent);}return;}
  if(active==="Экзамены"&&teacher){try{await examAuthoringPage(user,member);}catch{shell(user,member,empty("Конструктор недоступен","Проверьте доступ к группам и staging."),navTeacher);}return;}
  if(active==="Импорт Excel"&&teacher){try{await importPage(user,member);}catch{shell(user,member,empty("Импорт недоступен","Проверьте доступ к группам и staging."),navTeacher);}return;}
  if(active==="Аналитика"&&teacher){try{await analyticsPage(user,member);}catch{shell(user,member,empty("Аналитика недоступна","Проверьте доступ к экзаменам и группам."),navTeacher);}return;}
  if(active==="Мои результаты"&&member.role==="student"){try{await myResultsPage(user,member);}catch{shell(user,member,empty("Результаты недоступны","Проверьте соединение и доступ к staging."),navStudent);}return;}
  if(active==="Экзамены"&&member.role==="student"){try{await examPage(user,member);}catch{shell(user,member,empty("Ошибка загрузки","Проверьте Cloud Functions и доступ к staging."),["Группы","Заявки","Экзамены"]);}return;}
  const navItems=teacher?navTeacher:navStudent; if(!navItems.includes(active))active=navItems[0];
  const body=active==="Обзор"?`<section class="welcome"><div><p class="eyebrow light">DOU-TEST · 2.0</p><h2>Добро пожаловать, ${esc((member.displayName||"пользователь").split(" ")[0])}</h2><p>${teacher?"Управляйте группами и заявками учащихся.":"Выберите группу или проверьте статус своей заявки."}</p></div><div class="welcome-icon">✦</div></section><section class="cards"><article class="metric"><span>Активные группы</span><strong>—</strong><small>Откройте раздел «Группы»</small></article><article class="metric"><span>Заявки</span><strong>—</strong><small>Статус обновляется при открытии раздела</small></article><article class="metric"><span>Попытки</span><strong>—</strong><small>Экзамены будут подключены следующим этапом</small></article></section>`:empty("Раздел "+active,"Этот этап ещё не реализован.");
  shell(user,member,body,navItems);
}
if(!firebaseReady||!auth||!db)renderSetup();
else onAuthStateChanged(auth,async user=>{if(!user){active="Обзор";renderLogin();return;}try{const snap=await getDoc(doc(db!,"orgs",orgId,"members",user.uid));if(!snap.exists()){renderStudentOnboarding(user);return;}await renderDashboard(user,snap.data() as Membership);}catch{renderLogin("Не удалось проверить членство в учебном пространстве.");}});
