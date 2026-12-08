import { initializeApp } from "firebase-admin/app";
import { FieldValue, Timestamp, getFirestore } from "firebase-admin/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";

initializeApp();
const db = getFirestore();
const clean = (value: unknown, max = 120) => typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";
const normalized = (value: string) => value.normalize("NFKC").toLocaleLowerCase("ru-RU").trim().replace(/\s+/g, " ");

async function requireMember(orgId: string, uid?: string) {
  if (!uid) throw new HttpsError("unauthenticated", "Требуется вход.");
  const snap = await db.doc(`orgs/${orgId}/members/${uid}`).get();
  if (!snap.exists || snap.data()?.status !== "active") throw new HttpsError("permission-denied", "Нет активного членства.");
  return snap.data()!;
}
async function requireTeacher(orgId: string, uid?: string) {
  const member = await requireMember(orgId, uid);
  if (!["owner", "admin", "teacher"].includes(String(member.role))) throw new HttpsError("permission-denied", "Недостаточно прав.");
  return member;
}
async function requireGroupScope(orgId: string, groupId: string, uid: string, role: string) {
  const ref = db.doc(`orgs/${orgId}/groups/${groupId}`);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Группа не найдена.");
  const group = snap.data()!;
  if (["owner", "admin"].includes(role)) return { ref, group };
  if (role !== "teacher" || (group.teacherUids as string[] | undefined)?.includes(uid) !== true)
    throw new HttpsError("permission-denied", "Группа не назначена преподавателю.");
  return { ref, group };
}
function inputOrg(data: unknown): string {
  const org = clean((data as { orgId?: unknown })?.orgId, 80);
  if (!/^[A-Za-z0-9_-]+$/.test(org)) throw new HttpsError("invalid-argument", "Некорректное учебное пространство.");
  return org;
}

export const createGroup = onCall(async (request) => {
  const orgId = inputOrg(request.data);
  const member = await requireTeacher(orgId, request.auth?.uid);
  const name = clean(request.data?.name);
  if (name.length < 2) throw new HttpsError("invalid-argument", "Название группы должно содержать не менее 2 символов.");
  const normalizedName = normalized(name);
  const existing = await db.collection(`orgs/${orgId}/groups`).where("normalizedName", "==", normalizedName).limit(1).get();
  if (!existing.empty) throw new HttpsError("already-exists", "Группа с таким названием уже существует.");
  const ref = db.collection(`orgs/${orgId}/groups`).doc(hashKey("group:"+normalizedName).slice(0,40));
  const uid = request.auth!.uid;
  try {
    await ref.create({
      name, normalizedName, status: "active", ownerTeacherUid: uid, teacherUids: [uid],
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
    });
  } catch (error) {
    const code=(error as {code?:unknown})?.code;
    if(code==="already-exists"||code===6)throw new HttpsError("already-exists","Группа с таким названием уже существует.");
    throw error;
  }
  await db.collection(`orgs/${orgId}/audit`).add({
    actorUid: uid, action: "group.created", entityType: "group", entityId: ref.id,
    timestamp: FieldValue.serverTimestamp()
  });
  return { groupId: ref.id, name, role: member.role };
});

export const archiveGroup = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireTeacher(orgId,uid);
  const groupId=clean(request.data?.groupId,120);
  if(!groupId)throw new HttpsError("invalid-argument","Выберите группу.");
  const scoped=await requireGroupScope(orgId,groupId,uid!,String(member.role));
  const auditRef=db.collection("orgs/"+orgId+"/audit").doc();
  const result=await db.runTransaction(async tx=>{
    const fresh=await tx.get(scoped.ref);
    if(!fresh.exists)throw new HttpsError("not-found","Группа не найдена.");
    const data=fresh.data()!;
    if(member.role==="teacher"&&!(data.teacherUids as string[]|undefined)?.includes(uid!))
      throw new HttpsError("permission-denied","Группа больше не назначена преподавателю.");
    if(data.status==="archived")return {archived:true};
    tx.update(scoped.ref,{status:"archived",archivedAt:FieldValue.serverTimestamp(),archivedBy:uid,updatedAt:FieldValue.serverTimestamp()});
    tx.create(auditRef,{actorUid:uid,action:"group.archived",entityType:"group",entityId:groupId,timestamp:FieldValue.serverTimestamp()});
    return {archived:true};
  });
  return {groupId,...result};
});

export const submitGroupRequest = onCall(async (request) => {
  const orgId = inputOrg(request.data);
  const uid = request.auth?.uid;
  const student = await requireMember(orgId, uid);
  if (student.role !== "student") throw new HttpsError("permission-denied", "Заявку может отправить учащийся.");
  const reviewerTeacherUid = clean(request.data?.reviewerTeacherUid, 128);
  const reviewer = await requireMember(orgId, reviewerTeacherUid);
  if (reviewer.role !== "teacher" && reviewer.role !== "admin" && reviewer.role !== "owner")
    throw new HttpsError("invalid-argument", "Выберите преподавателя для рассмотрения заявки.");
  const proposedName = clean(request.data?.proposedName);
  if (proposedName.length < 2) throw new HttpsError("invalid-argument", "Введите название группы.");
  const normalizedName = normalized(proposedName);
  const duplicate = await db.collection(`orgs/${orgId}/groups`).where("normalizedName", "==", normalizedName).limit(1).get();
  if (!duplicate.empty) throw new HttpsError("already-exists", "Такая группа уже есть. Обновите список и выберите её.");
  const pending = await db.collection(`orgs/${orgId}/groupRequests`).where("studentUid", "==", uid).where("status", "==", "pending").limit(10).get();
  if (pending.docs.some((d) => d.data().normalizedName === normalizedName))
    throw new HttpsError("already-exists", "Заявка на эту группу уже отправлена.");
  const ref = db.collection(`orgs/${orgId}/groupRequests`).doc();
  await ref.create({
    studentUid: uid, reviewerTeacherUid, proposedName, normalizedName, status: "pending",
    createdAt: FieldValue.serverTimestamp()
  });
  return { requestId: ref.id, status: "pending" };
});

export const decideGroupRequest = onCall(async (request) => {
  const orgId = inputOrg(request.data);
  const member = await requireTeacher(orgId, request.auth?.uid);
  const requestId = clean(request.data?.requestId, 100);
  const action = request.data?.action;
  const groupId = clean(request.data?.groupId, 100);
  const note = clean(request.data?.note, 300);
  if (!requestId || !["approve", "reject"].includes(action)) throw new HttpsError("invalid-argument", "Некорректное решение.");
  const reqRef = db.doc(`orgs/${orgId}/groupRequests/${requestId}`);
  const reqSnap = await reqRef.get();
  if (!reqSnap.exists || reqSnap.data()?.status !== "pending") throw new HttpsError("failed-precondition", "Заявка уже обработана или не найдена.");
  const reqData = reqSnap.data()!;
  if (member.role === "teacher" && reqData.reviewerTeacherUid !== request.auth!.uid)
    throw new HttpsError("permission-denied", "Заявка направлена другому преподавателю.");
  let targetRef;
  let newGroupData: Record<string, unknown> | undefined;
  if (action === "approve") {
    if (groupId) {
      const scoped = await requireGroupScope(orgId, groupId, request.auth!.uid, String(member.role));
      targetRef = scoped.ref;
      if (scoped.group.status !== "active") throw new HttpsError("failed-precondition", "Группа архивирована.");
    } else {
      const name = reqData.proposedName as string;
      const normalizedName=String(reqData.normalizedName??normalized(name));
      targetRef = db.collection(`orgs/${orgId}/groups`).doc(hashKey("group:"+normalizedName).slice(0,40));
      newGroupData = {
        name, normalizedName: reqData.normalizedName, status: "active",
        ownerTeacherUid: request.auth!.uid, teacherUids: [request.auth!.uid],
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
      };
    }
  }
  await db.runTransaction(async (tx) => {
    const fresh = await tx.get(reqRef);
    const duplicateGroups = targetRef && newGroupData ? await tx.get(db.collection(`orgs/${orgId}/groups`).where("normalizedName","==",String(newGroupData.normalizedName)).limit(1)) : null;
    if (!fresh.exists || fresh.data()?.status !== "pending") throw new HttpsError("aborted", "Заявка уже обработана.");
    if (duplicateGroups && !duplicateGroups.empty) throw new HttpsError("already-exists", "Группа с таким названием уже создана. Одобрите заявку в существующую группу.");
    if (targetRef && newGroupData) tx.create(targetRef, newGroupData);
    tx.update(reqRef, {
      status: action === "approve" ? "approved" : "rejected",
      reviewedBy: request.auth!.uid, reviewedAt: FieldValue.serverTimestamp(),
      reviewNote: note || null, ...(targetRef ? { targetGroupId: targetRef.id } : {})
    });
    if (targetRef && action === "approve") {
      const studentUid = String(reqData.studentUid);
      tx.set(targetRef.collection("members").doc(studentUid), {
        status: "active", joinedAt: FieldValue.serverTimestamp(), source: "approval"
      });
      tx.set(db.doc(`orgs/${orgId}/students/${studentUid}`), {
        groupIds: FieldValue.arrayUnion(targetRef.id), updatedAt: FieldValue.serverTimestamp()
      }, { merge: true });
    }
    tx.create(db.collection(`orgs/${orgId}/audit`).doc(), {
      actorUid: request.auth!.uid, action: `group-request.${action}d`,
      entityType: "groupRequest", entityId: requestId, timestamp: FieldValue.serverTimestamp()
    });
  });
  return { status: action === "approve" ? "approved" : "rejected", groupId: targetRef?.id ?? null };
});


export const listGroups = onCall(async (request) => {
  const orgId = inputOrg(request.data);
  const uid = request.auth?.uid;
  const member = await requireMember(orgId, uid);
  const snap = await db.collection(`orgs/${orgId}/groups`).where("status", "==", "active").get();
  const profile=member.role==="student"?await db.doc(`orgs/${orgId}/students/${uid}`).get():null;
  const joinedIds=(profile?.data()?.groupIds as string[]|undefined)??[];
  return { groups: snap.docs
    .filter((d) => member.role !== "teacher" || (d.data().teacherUids as string[] | undefined)?.includes(uid!) === true)
    .map((d) => ({ groupId: d.id, name: d.data().name as string, teacherUids: d.data().teacherUids ?? [], joined: joinedIds.includes(d.id) })) };
});

export const removeStudentFromGroup = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const actor=await requireTeacher(orgId,uid);
  const groupId=clean(request.data?.groupId,120),studentUid=clean(request.data?.studentUid,128);
  if(!groupId||!studentUid)throw new HttpsError("invalid-argument","Выберите группу и учащегося.");
  const scoped=await requireGroupScope(orgId,groupId,uid!,String(actor.role));
  const membershipRef=scoped.ref.collection("members").doc(studentUid);
  const profileRef=db.doc("orgs/"+orgId+"/students/"+studentUid);
  const auditRef=db.collection("orgs/"+orgId+"/audit").doc();
  await db.runTransaction(async tx=>{
    const [group,membership,profile]=await Promise.all([tx.get(scoped.ref),tx.get(membershipRef),tx.get(profileRef)]);
    if(!group.exists)throw new HttpsError("not-found","Группа не найдена.");
    if(actor.role==="teacher"&&!(group.data()?.teacherUids as string[]|undefined)?.includes(uid!))
      throw new HttpsError("permission-denied","Группа больше не назначена преподавателю.");
    if(!membership.exists||membership.data()?.status!=="active")throw new HttpsError("not-found","Активное членство учащегося не найдено.");
    tx.update(membershipRef,{status:"removed",removedAt:FieldValue.serverTimestamp(),removedBy:uid});
    if(profile.exists)tx.update(profileRef,{groupIds:FieldValue.arrayRemove(groupId),updatedAt:FieldValue.serverTimestamp()});
    tx.create(auditRef,{actorUid:uid,action:"group.student-removed",entityType:"group",entityId:groupId,
      timestamp:FieldValue.serverTimestamp(),metadata:{studentUid}});
  });
  return {groupId,studentUid,removed:true};
});

export const listStudents = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireTeacher(orgId,uid);
  const groupId=clean(request.data?.groupId,120);
  if(!groupId)throw new HttpsError("invalid-argument","Выберите группу.");
  const scoped=await requireGroupScope(orgId,groupId,uid!,String(member.role));
  if(scoped.group.status!=="active")throw new HttpsError("failed-precondition","Группа архивирована.");
  const groupMembers=await db.collection("orgs/"+orgId+"/groups/"+groupId+"/members")
    .where("status","==","active").limit(500).get();
  const profiles=await Promise.all(groupMembers.docs.map(d=>db.doc("orgs/"+orgId+"/students/"+d.id).get()));
  const students=groupMembers.docs.map((d,i)=>{
    const profile=profiles[i].data()??{};
    return {studentUid:d.id,displayName:clean(profile.displayName,120)||"Без имени",
      email:clean(profile.email,254),externalId:clean(profile.externalId,100),
      joinedAt:d.data().joinedAt?.toDate?.().toISOString?.()??null};
  }).sort((x,y)=>x.displayName.localeCompare(y.displayName,"ru"));
  return {groupId,students,truncated:groupMembers.size===500};
});

export const listGroupRequests = onCall(async (request) => {
  const orgId = inputOrg(request.data);
  const uid = request.auth?.uid;
  const member = await requireMember(orgId, uid);
  const col = db.collection(`orgs/${orgId}/groupRequests`);
  const query = member.role === "student"
    ? col.where("studentUid", "==", uid)
    : ["owner", "admin"].includes(String(member.role))
      ? col.where("status", "==", "pending")
      : col.where("reviewerTeacherUid", "==", uid).where("status", "==", "pending");
  const snap = await query.limit(100).get();
  return { requests: snap.docs.map((d) => ({
    requestId: d.id, proposedName: d.data().proposedName,
    status: d.data().status, studentUid: d.data().studentUid,
    reviewerTeacherUid: d.data().reviewerTeacherUid
  })) };
});


export const listMembers = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const actor=await requireTeacher(orgId,uid);
  if(!["owner","admin"].includes(String(actor.role)))throw new HttpsError("permission-denied","Управлять ролями могут владелец и администратор.");
  const snap=await db.collection("orgs/"+orgId+"/members").where("status","==","active").limit(500).get();
  const members=snap.docs.map(d=>({uid:d.id,displayName:clean(d.data().displayName,120)||d.id.slice(0,10),role:String(d.data().role)}))
    .sort((a,b)=>a.displayName.localeCompare(b.displayName,"ru"));
  return {members,truncated:snap.size===500};
});

export const setMemberRole = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const actor=await requireTeacher(orgId,uid);
  const targetUid=clean(request.data?.targetUid,128),role=clean(request.data?.role,20);
  if(!["owner","admin"].includes(String(actor.role)))throw new HttpsError("permission-denied","Назначать роли могут владелец и администратор.");
  if(!targetUid||targetUid===uid||!["student","teacher","admin"].includes(role))
    throw new HttpsError("invalid-argument","Некорректная цель или роль.");
  if(actor.role==="admin"&&role==="admin")
    throw new HttpsError("permission-denied","Администратор не может назначать роль администратора.");
  const targetRef=db.doc("orgs/"+orgId+"/members/"+targetUid);
  const auditRef=db.collection("orgs/"+orgId+"/audit").doc();
  await db.runTransaction(async tx=>{
    const target=await tx.get(targetRef);
    if(!target.exists||target.data()?.status!=="active")throw new HttpsError("not-found","Активный участник не найден.");
    const oldRole=String(target.data()?.role);
    if(oldRole==="owner")throw new HttpsError("permission-denied","Роль владельца нельзя изменить.");
    if(actor.role==="admin"&&oldRole==="admin")
      throw new HttpsError("permission-denied","Администратор не может изменять роль другого администратора.");
    tx.update(targetRef,{role,updatedAt:FieldValue.serverTimestamp()});
    tx.create(auditRef,{actorUid:uid,action:"member.role-changed",entityType:"member",entityId:targetUid,
      timestamp:FieldValue.serverTimestamp(),metadata:{from:oldRole,to:role}});
  });
  return {targetUid,role};
});

export const listTeachers = onCall(async (request) => {
  const orgId = inputOrg(request.data);
  await requireMember(orgId, request.auth?.uid);
  const snap = await db.collection(`orgs/${orgId}/members`).where("status", "==", "active").get();
  return { teachers: snap.docs
    .filter((d) => ["owner", "admin", "teacher"].includes(String(d.data().role)))
    .map((d) => ({ uid: d.id, displayName: clean(d.data().displayName, 100) || d.id, role: d.data().role })) };
});


import { createHash } from "node:crypto";

type Question = {
  id: string | number; type: string; points?: number; question?: string;
  options?: string[]; pairs?: Array<{left:string;right:string}>;
  correct?: number | number[]; correctValues?: string[]; explanation?: string;
};
function hashKey(value: string) { return createHash("sha256").update(value).digest("hex"); }
function safeQuestion(q: Question) {
  return { id: q.id, type: q.type, points: q.points ?? 1, question: q.question ?? "",
    ...(q.options ? { options: q.options } : {}), ...(q.pairs ? { pairs: q.pairs.map(p=>({left:p.left})), options: q.pairs.map(p=>p.right).sort(()=>Math.random()-0.5) } : {}) };
}
function scoreAnswers(questions: Question[], answers: Record<string, unknown>) {
  let score = 0, maxScore = 0;
  const details: Array<{questionId:string;correct:boolean;points:number;answer:unknown}> = [];
  for (const q of questions) {
    const points = Math.max(0, Math.min(100, Number(q.points) || 1)); maxScore += points;
    const answer = answers[String(q.id)];
    let correct = false;
    if (q.type === "single") correct = Number(answer) === Number(q.correct);
    else if (q.type === "multiple" || q.type === "case") {
      const got = Array.isArray(answer) ? [...new Set(answer.map(Number))].sort((a,b)=>a-b) : [];
      const key = Array.isArray(q.correct) ? [...new Set(q.correct.map(Number))].sort((a,b)=>a-b) : [];
      correct = got.length === key.length && got.every((v,i)=>v===key[i]);
    } else if (q.type === "input") {
      const got = String(answer ?? "").trim().normalize("NFKC").toLocaleLowerCase("ru-RU");
      correct = (q.correctValues ?? []).some(v=>v.trim().normalize("NFKC").toLocaleLowerCase("ru-RU")===got);
    } else if (q.type === "matching") {
      const got = answer && typeof answer === "object" ? answer as Record<string,string> : {};
      correct = (q.pairs ?? []).length > 0 && (q.pairs ?? []).every((p,i)=>got[String(i)]===p.right);
    }
    if (correct) score += points;
    details.push({questionId:String(q.id),correct,points:correct?points:0,answer:answer ?? null});
  }
  return {score,maxScore,details};
}

export const startAttempt = onCall(async (request) => {
  const orgId = inputOrg(request.data), uid = request.auth?.uid;
  const member = await requireMember(orgId, uid);
  if (member.role !== "student") throw new HttpsError("permission-denied", "Попытку может начать учащийся.");
  const examId = clean(request.data?.examId, 120), groupId = clean(request.data?.groupId, 120);
  const idempotencyKey = clean(request.data?.idempotencyKey, 120);
  if (!examId || !groupId || idempotencyKey.length < 12) throw new HttpsError("invalid-argument", "Не хватает данных для начала попытки.");
  const membershipRef = db.doc(`orgs/${orgId}/groups/${groupId}/members/${uid}`);
  const officialGroupRef = db.doc(`orgs/${orgId}/groups/${groupId}`);
  const examRef = db.doc(`orgs/${orgId}/exams/${examId}`);
  const counterRef = db.doc(`orgs/${orgId}/exams/${examId}/attemptCounters/${uid}`);
  const attemptId = hashKey(`${uid}:${idempotencyKey}`).slice(0, 40);
  const attemptRef = db.doc(`orgs/${orgId}/exams/${examId}/attempts/${attemptId}`);
  const result = await db.runTransaction(async tx => {
    const [existing,groupSnap,officialGroupSnap,examSnap,counterSnap] = await Promise.all([
      tx.get(attemptRef),tx.get(membershipRef),tx.get(officialGroupRef),tx.get(examRef),tx.get(counterRef)
    ]);
    if (existing.exists) return { attemptId, attemptNo: existing.data()?.attemptNo as number, questions: existing.data()?.safeQuestions ?? [], deadlineAt: existing.data()?.deadlineAt?.toDate?.().toISOString?.() ?? null };
    if (!groupSnap.exists || groupSnap.data()?.status!=="active") throw new HttpsError("permission-denied","Учащийся не состоит в выбранной группе.");
    if (!officialGroupSnap.exists || officialGroupSnap.data()?.status!=="active") throw new HttpsError("failed-precondition","Группа архивирована и больше не принимает попытки.");
    if (!(examSnap.data()?.groupIds as string[] | undefined)?.includes(groupId)) throw new HttpsError("permission-denied","Экзамен не назначен выбранной группе.");
    if (!examSnap.exists || examSnap.data()?.status!=="published") throw new HttpsError("failed-precondition","Экзамен сейчас недоступен.");
    const exam=examSnap.data()!, policy=exam.settings?.attemptPolicy ?? {allowed:true,maxAttempts:1,selection:"best"};
    const now=Date.now();
    if (policy.allowed===false || (policy.windowStart && now < Date.parse(policy.windowStart)) || (policy.windowEnd && now > Date.parse(policy.windowEnd)))
      throw new HttpsError("failed-precondition","Сейчас нельзя начать попытку.");
    const attemptNo=Number(counterSnap.data()?.count ?? 0)+1;
    if (Number.isFinite(policy.maxAttempts) && policy.maxAttempts !== null && attemptNo > Number(policy.maxAttempts))
      throw new HttpsError("resource-exhausted","Лимит попыток исчерпан.");
    const revisionId=clean(exam.currentRevisionId,120);
    const revSnap=await tx.get(db.doc(`orgs/${orgId}/exams/${examId}/revisions/${revisionId}`));
    if (!revSnap.exists) throw new HttpsError("failed-precondition","Не найдена опубликованная версия экзамена.");
    const questions=(revSnap.data()?.questionSnapshot ?? []) as Question[];
    if (!questions.length) throw new HttpsError("failed-precondition","В экзамене нет заданий.");
    const safeQuestions=questions.map(safeQuestion);
    const durationMinutes=Math.max(0,Math.min(360,Number(policy.durationMinutes)||0));
    const deadlineMillis=durationMinutes?now+durationMinutes*60_000:null;
    tx.create(attemptRef,{
      orgId,studentUid:uid,groupIdAtStart:groupId,attemptNo,status:"in_progress",
      startedAt:FieldValue.serverTimestamp(),deadlineAt:deadlineMillis?new Date(deadlineMillis):null,examRevisionId:revisionId,
      answers:{},score:null,maxScore:null,counted:false,idempotencyKey,
      questionSnapshot:questions,safeQuestions
    });
    tx.set(counterRef,{count:attemptNo,updatedAt:FieldValue.serverTimestamp()},{merge:true});
    return {attemptId,attemptNo,questions:safeQuestions,deadlineAt:deadlineMillis?new Date(deadlineMillis).toISOString():null};
  });
  return result;
});

export const submitAttempt = onCall(async (request) => {
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireMember(orgId,uid);
  if(member.role!=="student")throw new HttpsError("permission-denied","Отправить ответы может учащийся.");
  const examId=clean(request.data?.examId,120),attemptId=clean(request.data?.attemptId,120);
  const answers=request.data?.answers;
  if(!examId||!attemptId||!answers||typeof answers!=="object"||Array.isArray(answers))
    throw new HttpsError("invalid-argument","Некорректная отправка ответов.");
  const attemptRef=db.doc(`orgs/${orgId}/exams/${examId}/attempts/${attemptId}`);
  const examRef=db.doc(`orgs/${orgId}/exams/${examId}`);
  const response=await db.runTransaction(async tx=>{
    const [a,e]=await Promise.all([tx.get(attemptRef),tx.get(examRef)]);
    if(!a.exists||a.data()?.studentUid!==uid)throw new HttpsError("not-found","Попытка не найдена.");
    if(a.data()?.status==="submitted")return {attemptId,attemptNo:a.data()?.attemptNo,score:a.data()?.score,maxScore:a.data()?.maxScore,counted:a.data()?.counted};
    if(a.data()?.status!=="in_progress")throw new HttpsError("failed-precondition","Попытка закрыта.");
    const policy=e.data()?.settings?.attemptPolicy ?? {selection:"best"};
    const deadlineMillis=a.data()?.deadlineAt?.toMillis?.() as number|undefined;
    const timedOut=Boolean(deadlineMillis&&Date.now()>=deadlineMillis);
    const effectiveAnswers=timedOut?(a.data()?.answers as Record<string,unknown>??{}):answers as Record<string,unknown>;
    const grade=scoreAnswers(a.data()?.questionSnapshot as Question[],effectiveAnswers);
    const submittedAt=FieldValue.serverTimestamp();
    let counted=false;
    if(policy.selection!=="teacher_selected"){
      const all=await tx.get(db.collection(`orgs/${orgId}/exams/${examId}/attempts`).where("studentUid","==",uid).where("status","==","submitted"));
      const candidates=all.docs.filter(d=>d.id!==attemptId).map(d=>({ref:d.ref,data:d.data()}));
      candidates.push({ref:attemptRef,data:{score:grade.score,attemptNo:a.data()?.attemptNo,submittedAt:Date.now()}});
      const chosen=policy.selection==="first"
        ? candidates.sort((x,y)=>Number(x.data.attemptNo)-Number(y.data.attemptNo))[0]
        : policy.selection==="latest"
          ? candidates.sort((x,y)=>Number(y.data.attemptNo)-Number(x.data.attemptNo))[0]
          : candidates.sort((x,y)=>Number(y.data.score)-Number(x.data.score)||Number(y.data.attemptNo)-Number(x.data.attemptNo))[0];
      for(const c of candidates){const selected=c.ref.id===chosen.ref.id;tx.update(c.ref,{counted:selected});}
      counted=chosen.ref.id===attemptId;
    }
    tx.update(attemptRef,{answers:effectiveAnswers,score:grade.score,maxScore:grade.maxScore,questionResults:grade.details,status:"submitted",submittedAt,timedOut});
    return {attemptId,attemptNo:a.data()?.attemptNo,score:grade.score,maxScore:grade.maxScore,counted,timedOut};
  });
  return response;
});

export const selectCountedAttempt = onCall(async (request) => {
  const orgId=inputOrg(request.data);
  const member=await requireTeacher(orgId,request.auth?.uid);
  const examId=clean(request.data?.examId,120),studentUid=clean(request.data?.studentUid,128),attemptId=clean(request.data?.attemptId,120);
  if(!examId||!studentUid||!attemptId)throw new HttpsError("invalid-argument","Укажите учащегося и попытку.");
  const examRef=db.doc(`orgs/${orgId}/exams/${examId}`);
  const attempts=db.collection(`orgs/${orgId}/exams/${examId}/attempts`);
  const candidateRef=attempts.doc(attemptId);
  const candidate=await candidateRef.get();
  if(!candidate.exists||candidate.data()?.studentUid!==studentUid||candidate.data()?.status!=="submitted")
    throw new HttpsError("not-found","Завершённая попытка не найдена.");
  await requireGroupScope(orgId,String(candidate.data()?.groupIdAtStart),request.auth!.uid,String(member.role));
  await db.runTransaction(async tx=>{
    const [examSnap,current,all]=await Promise.all([
      tx.get(examRef),tx.get(candidateRef),tx.get(attempts.where("studentUid","==",studentUid).where("status","==","submitted"))
    ]);
    if(!examSnap.exists||examSnap.data()?.settings?.attemptPolicy?.selection!=="teacher_selected")
      throw new HttpsError("failed-precondition","Для этого экзамена не включён выбор преподавателя.");
    if(!current.exists||current.data()?.studentUid!==studentUid||current.data()?.status!=="submitted")
      throw new HttpsError("not-found","Завершённая попытка не найдена.");
    all.docs.forEach(d=>tx.update(d.ref,{counted:d.id===attemptId}));
    tx.create(db.collection(`orgs/${orgId}/audit`).doc(),{
      actorUid:request.auth!.uid,action:"attempt.counted-selected",entityType:"attempt",
      entityId:attemptId,timestamp:FieldValue.serverTimestamp()
    });
  });
  return {attemptId,counted:true};
});


const allowedQuestionTypes = new Set(["single","multiple","case","input","matching"]);
function validateQuestionSet(input: unknown): Question[] {
  if(!Array.isArray(input)||input.length<1||input.length>100)throw new HttpsError("invalid-argument","В экзамене должно быть от 1 до 100 заданий.");
  return input.map((item,index)=>{
    const q=item as Question;
    if(!q||!allowedQuestionTypes.has(q.type)||!String(q.question??"").trim()||!Number.isFinite(Number(q.points??1)))
      throw new HttpsError("invalid-argument",`Некорректное задание №${index+1}.`);
    if(["single","multiple","case"].includes(q.type)){
      if(!Array.isArray(q.options)||q.options.length<2||q.options.length>30||q.options.some(x=>typeof x!=="string"||!x.trim()))
        throw new HttpsError("invalid-argument",`Проверьте варианты ответа в задании №${index+1}.`);
      const keys=Array.isArray(q.correct)?q.correct:[q.correct];
      if(!keys.length||keys.some(x=>!Number.isInteger(x)||Number(x)<0||Number(x)>=q.options.length)||new Set(keys).size!==keys.length||(q.type==="single"&&keys.length!==1))
        throw new HttpsError("invalid-argument",`Проверьте правильные ответы в задании №${index+1}.`);
      q.correct=q.type==="single"?Number(keys[0]):keys.map(Number);
    }
    if(q.type==="input"&&(!Array.isArray(q.correctValues)||!q.correctValues.length))throw new HttpsError("invalid-argument",`Укажите правильное значение в задании №${index+1}.`);
    if(q.type==="matching"&&(!Array.isArray(q.pairs)||q.pairs.length<2||q.pairs.length>30||q.pairs.some(p=>!String(p.left??"").trim()||!String(p.right??"").trim())))
      throw new HttpsError("invalid-argument",`Проверьте пары в задании №${index+1}.`);
    return {...q,id:String(q.id??index+1),points:Math.max(0,Math.min(100,Number(q.points)||1))};
  });
}

export const createExam = onCall(async(request)=>{
  const orgId=inputOrg(request.data),member=await requireTeacher(orgId,request.auth?.uid);
  const title=clean(request.data?.title,160),groupIds=request.data?.groupIds;
  if(title.length<2||!Array.isArray(groupIds)||!groupIds.length)throw new HttpsError("invalid-argument","Укажите название и хотя бы одну группу.");
  for(const groupId of groupIds)await requireGroupScope(orgId,clean(groupId,120),request.auth!.uid,String(member.role));
  const ref=db.collection(`orgs/${orgId}/exams`).doc();
  await ref.create({title,status:"draft",groupIds:[...new Set(groupIds.map((x:unknown)=>clean(x,120)))],
    settings:{attemptPolicy:{allowed:true,maxAttempts:1,selection:"best"}},
    createdBy:request.auth!.uid,createdAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
  return {examId:ref.id};
});

export const publishExam = onCall(async(request)=>{
  const orgId=inputOrg(request.data),member=await requireTeacher(orgId,request.auth?.uid);
  const examId=clean(request.data?.examId,120),questions=validateQuestionSet(request.data?.questionSnapshot);
  const examRef=db.doc(`orgs/${orgId}/exams/${examId}`),exam=await examRef.get();
  if(!exam.exists||exam.data()?.status!=="draft")throw new HttpsError("failed-precondition","Экзамен не найден или уже опубликован.");
  for(const groupId of exam.data()?.groupIds as string[])await requireGroupScope(orgId,groupId,request.auth!.uid,String(member.role));
  const policy=request.data?.attemptPolicy??{};
  const selection=["first","best","latest","teacher_selected"].includes(policy.selection)?policy.selection:"best";
  const maxAttempts=policy.maxAttempts===null?null:Math.max(1,Math.min(20,Number(policy.maxAttempts)||1));
  const durationMinutes=Math.max(0,Math.min(360,Number(policy.durationMinutes)||0));
  const revisionId=db.collection(`orgs/${orgId}/exams/${examId}/revisions`).doc().id;
  const revisionRef=examRef.collection("revisions").doc(revisionId);
  await db.runTransaction(async tx=>{
    const fresh=await tx.get(examRef);
    if(fresh.data()?.status!=="draft")throw new HttpsError("aborted","Статус экзамена изменился.");
    tx.create(revisionRef,{questionSnapshot:questions,scoringVersion:1,createdAt:FieldValue.serverTimestamp()});
    tx.update(examRef,{status:"published",currentRevisionId:revisionId,
      settings:{...fresh.data()?.settings,attemptPolicy:{allowed:true,maxAttempts,selection,durationMinutes}},
      publishedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
  });
  return {examId,revisionId,questionCount:questions.length};
});

export const listMyResults = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireMember(orgId,uid);
  if(member.role!=="student")throw new HttpsError("permission-denied","История доступна учащемуся.");
  const snap=await db.collectionGroup("attempts").where("orgId","==",orgId)
    .where("studentUid","==",uid).where("status","==","submitted")
    .orderBy("submittedAt","desc").limit(500).get();
  const examRefs=[...new Map(snap.docs.map(d=>[d.ref.parent.parent!.path,d.ref.parent.parent!])).values()];
  const examSnaps=await Promise.all(examRefs.map(ref=>ref.get()));
  const titles=new Map(examRefs.map((ref,i)=>[ref.id,clean(examSnaps[i].data()?.title,160)||"Экзамен"]));
  const results=snap.docs.map(d=>{
    const data=d.data(),examRef=d.ref.parent.parent!;
    return {attemptId:d.id,examId:examRef.id,examTitle:titles.get(examRef.id),
      attemptNo:Number(data.attemptNo)||0,score:Number(data.score)||0,maxScore:Number(data.maxScore)||0,
      counted:data.counted===true,groupIdAtStart:String(data.groupIdAtStart??""),
      submittedAt:data.submittedAt?.toDate?.().toISOString?.()??null};
  });
  return {results,truncated:snap.size===500};
});

export const listExams = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireMember(orgId,uid);
  let allowedGroups:string[]|null=null;
  if(member.role==="student"){
    const profile=await db.doc(`orgs/${orgId}/students/${uid}`).get();
    allowedGroups=(profile.data()?.groupIds as string[]|undefined)??[];
  } else if(member.role==="teacher"){
    const groupSnap=await db.collection(`orgs/${orgId}/groups`).where("teacherUids","array-contains",uid).get();
    allowedGroups=groupSnap.docs.map(d=>d.id);
  }
  const snap=await db.collection(`orgs/${orgId}/exams`).where("status","==","published").get();
  const exams=snap.docs.filter(d=>allowedGroups===null||d.data().groupIds?.some((id:string)=>allowedGroups!.includes(id)))
    .map(d=>({examId:d.id,title:d.data().title,groupIds:d.data().groupIds,attemptPolicy:d.data().settings?.attemptPolicy}));
  return {exams};
});


export const listAttempts = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireTeacher(orgId,uid);
  const examId=clean(request.data?.examId,120),groupId=clean(request.data?.groupId,120);
  if(!examId)throw new HttpsError("invalid-argument","Выберите экзамен.");
  const examSnap=await db.doc("orgs/"+orgId+"/exams/"+examId).get();
  if(!examSnap.exists)throw new HttpsError("not-found","Экзамен не найден.");
  const examGroups=(examSnap.data()?.groupIds as string[]|undefined)??[];
  let allowedGroups:string[];
  if(["owner","admin"].includes(String(member.role)))allowedGroups=examGroups;
  else {
    allowedGroups=[];
    for(const id of examGroups){try{await requireGroupScope(orgId,id,uid!,String(member.role));allowedGroups.push(id);}catch{}}
  }
  if(groupId){
    if(!examGroups.includes(groupId)||!allowedGroups.includes(groupId))
      throw new HttpsError("permission-denied","Экзамен или группа недоступны.");
    allowedGroups=[groupId];
  }
  if(!allowedGroups.length)throw new HttpsError("permission-denied","Нет доступа к группам этого экзамена.");
  if(allowedGroups.length>30)throw new HttpsError("resource-exhausted","Выберите одну группу: в одном запросе можно просмотреть до 30 групп.");
  const attemptsRef=db.collection("orgs/"+orgId+"/exams/"+examId+"/attempts");
  let attemptsQuery=attemptsRef;
  if(allowedGroups.length===1)attemptsQuery=attemptsQuery.where("groupIdAtStart","==",allowedGroups[0]) as typeof attemptsRef;
  else attemptsQuery=attemptsQuery.where("groupIdAtStart","in",allowedGroups) as typeof attemptsRef;
  const snap=await attemptsQuery.orderBy("startedAt","desc").limit(500).get();
  const selected=snap.docs.filter(d=>{
    const data=d.data();
    return allowedGroups.includes(String(data.groupIdAtStart))&&["submitted","in_progress"].includes(String(data.status));
  });
  const uids=[...new Set(selected.map(d=>String(d.data().studentUid)))];
  const profiles=await Promise.all(uids.map(id=>db.doc("orgs/"+orgId+"/students/"+id).get()));
  const names=new Map(uids.map((id,i)=>[id,clean(profiles[i].data()?.displayName,120)||id.slice(0,10)]));
  const attempts=selected.map(d=>{
    const data=d.data(),uid=String(data.studentUid);
    return {attemptId:d.id,studentUid:uid,studentName:names.get(uid),groupId:String(data.groupIdAtStart),
      attemptNo:Number(data.attemptNo)||0,status:data.status,score:data.score??null,maxScore:data.maxScore??null,
      counted:data.counted===true,startedAt:data.startedAt?.toDate?.().toISOString?.()??null,
      submittedAt:data.submittedAt?.toDate?.().toISOString?.()??null};
  });
  return {examId,attempts,truncated:snap.size===500};
});

export const getAnalytics = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireMember(orgId,uid);
  const scope=clean(request.data?.scope,20);
  if(!["overall","group","student","question"].includes(scope))throw new HttpsError("invalid-argument","Некорректный срез аналитики.");
  const examId=clean(request.data?.examId,120);
  if(!examId)throw new HttpsError("invalid-argument","Выберите экзамен.");
  const examSnap=await db.doc("orgs/"+orgId+"/exams/"+examId).get();
  if(!examSnap.exists)throw new HttpsError("not-found","Экзамен не найден.");
  const exam=examSnap.data()!;
  const examGroups=(exam.groupIds as string[]|undefined)??[];
  let groupId=clean(request.data?.groupId,120),studentUid=clean(request.data?.studentUid,128);
  let allowedGroups:string[]|null=null;

  if(member.role==="student"){
    if(scope!=="student")throw new HttpsError("permission-denied","Учащийся может видеть только собственные результаты.");
    studentUid=uid!;
    const profile=await db.doc("orgs/"+orgId+"/students/"+uid).get();
    const studentGroups=(profile.data()?.groupIds as string[]|undefined)??[];
    allowedGroups=examGroups.filter(id=>studentGroups.includes(id));
  } else if(member.role==="teacher"){
    if(scope==="overall"){
      allowedGroups=[];
      for(const id of examGroups){try{await requireGroupScope(orgId,id,uid!,String(member.role));allowedGroups.push(id);}catch{}}
      if(!allowedGroups.length)throw new HttpsError("permission-denied","У вас нет групп для этого экзамена.");
    } else {
      if(!["group","student","question"].includes(scope)||!groupId)throw new HttpsError("invalid-argument","Выберите группу.");
      if(!examGroups.includes(groupId))throw new HttpsError("permission-denied","Экзамен не назначен этой группе.");
      await requireGroupScope(orgId,groupId,uid!,String(member.role));
      allowedGroups=[groupId];
    }
  } else if(["owner","admin"].includes(String(member.role))){
    if(scope!=="overall"){
      if(!["group","student","question"].includes(scope)||!groupId)throw new HttpsError("invalid-argument","Выберите группу.");
      if(!examGroups.includes(groupId))throw new HttpsError("permission-denied","Экзамен не назначен этой группе.");
      allowedGroups=[groupId];
    }
  } else {
    throw new HttpsError("permission-denied","Недостаточно прав.");
  }
  if(scope==="student"&&!studentUid)throw new HttpsError("invalid-argument","Не указан учащийся.");
  if(scope==="question"&&!clean(request.data?.questionId,120))throw new HttpsError("invalid-argument","Не указан вопрос.");

  const dateStart=clean(request.data?.dateStart,10),dateEnd=clean(request.data?.dateEnd,10);
  const datePattern=/^\d{4}-\d{2}-\d{2}$/;
  if((dateStart&&!datePattern.test(dateStart))||(dateEnd&&!datePattern.test(dateEnd)))
    throw new HttpsError("invalid-argument","Укажите корректный период.");
  const from=dateStart?new Date(dateStart+"T00:00:00.000Z"):null;
  const to=dateEnd?new Date(dateEnd+"T23:59:59.999Z"):null;
  if((from&&(!Number.isFinite(from.getTime())||from.toISOString().slice(0,10)!==dateStart))||(to&&(!Number.isFinite(to.getTime())||to.toISOString().slice(0,10)!==dateEnd))||(from&&to&&from>to))
    throw new HttpsError("invalid-argument","Начало периода должно быть не позже конца.");
  if(allowedGroups&&allowedGroups.length>30)
    throw new HttpsError("resource-exhausted","Уточните группу: общая аналитика поддерживает до 30 назначенных групп за запрос.");

  const attemptsRef=db.collection("orgs/"+orgId+"/exams/"+examId+"/attempts");
  let query=attemptsRef.where("status","==","submitted");
  if(allowedGroups){
    if(allowedGroups.length===1)query=query.where("groupIdAtStart","==",allowedGroups[0]);
    else if(allowedGroups.length>1)query=query.where("groupIdAtStart","in",allowedGroups);
    else return {examId,title:exam.title,scope,selection:exam.settings?.attemptPolicy?.selection??"best",attempts:0,students:0,averageScore:0,medianScore:0,passRate:0,truncated:false,period:{from:dateStart||null,to:dateEnd||null}};
  }
  if(from)query=query.where("submittedAt",">=",Timestamp.fromDate(from));
  if(to)query=query.where("submittedAt","<=",Timestamp.fromDate(to));
  const snapshot=await query.orderBy("submittedAt","desc").limit(1000).get();
  let attempts=snapshot.docs.map(d=>({id:d.id,...d.data()})).filter((a:any)=>a.counted===true);
  if(scope==="student")attempts=attempts.filter((a:any)=>a.studentUid===studentUid);
  const scores=attempts.map((a:any)=>Number(a.score)||0).sort((a,b)=>a-b);
  const avg=scores.length?scores.reduce((a,b)=>a+b,0)/scores.length:0;
  const median=scores.length?(scores.length%2?scores[(scores.length-1)/2]:(scores[scores.length/2-1]+scores[scores.length/2])/2):0;
  const passRatio=Math.max(0,Math.min(1,Number(exam.settings?.passRatio??0.6)));
  const passed=attempts.filter((a:any)=>Number(a.maxScore)>0&&Number(a.score)/Number(a.maxScore)>=passRatio).length;
  const base={examId,title:exam.title,scope,selection:exam.settings?.attemptPolicy?.selection??"best",attempts:attempts.length,students:new Set(attempts.map((a:any)=>a.studentUid)).size,
    averageScore:Number(avg.toFixed(2)),medianScore:Number(median.toFixed(2)),passRate:attempts.length?Number((passed/attempts.length*100).toFixed(1)):0,
    truncated:snapshot.size===1000,period:{from:dateStart||null,to:dateEnd||null}};
  if(scope==="student"){
    return {...base,history:attempts.sort((a:any,b:any)=>Number(a.attemptNo)-Number(b.attemptNo)).map((a:any)=>({
      attemptId:a.id,attemptNo:a.attemptNo,score:a.score,maxScore:a.maxScore,counted:a.counted,
      submittedAt:a.submittedAt?.toDate?.().toISOString?.()??null,questionResults:a.questionResults??[]
    }))};
  }
  if(scope==="question"){
    const questionId=clean(request.data?.questionId,120);
    const question=(attempts.flatMap((a:any)=>a.questionSnapshot??[]).find((q:any)=>String(q.id)===questionId)) as Question|undefined;
    const answers=attempts.flatMap((a:any)=>(a.questionResults??[]).filter((q:any)=>String(q.questionId)===questionId));
    const distribution=new Map<string,number>();
    for(const row of answers){const key=JSON.stringify(row.answer);distribution.set(key,(distribution.get(key)??0)+1);}
    return {...base,question:question?{id:questionId,prompt:question.question,type:question.type}:null,
      questionAttempts:answers.length,correct:answers.filter((a:any)=>a.correct).length,
      correctRate:answers.length?Number((answers.filter((a:any)=>a.correct).length/answers.length*100).toFixed(1)):0,
      responseDistribution:[...distribution].map(([answer,count])=>({answer:JSON.parse(answer),count}))};
  }
  if(scope==="group"){
    return {...base,studentsList:[...new Set(attempts.map((a:any)=>a.studentUid))].map(studentUid=>({
      studentUid,attempts:attempts.filter((a:any)=>a.studentUid===studentUid).length,
      bestScore:Math.max(...attempts.filter((a:any)=>a.studentUid===studentUid).map((a:any)=>Number(a.score)||0))
    }))};
  }
  return base;
});

export const importStudents = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireTeacher(orgId,uid);
  const rows=request.data?.rows;
  const idempotencyKey=clean(request.data?.idempotencyKey,120);
  if(!Array.isArray(rows)||rows.length<1||rows.length>200||idempotencyKey.length<12)
    throw new HttpsError("invalid-argument","Импортируйте от 1 до 200 строк и передайте ключ операции.");
  const importId=hashKey(`${uid}:${idempotencyKey}`).slice(0,40);
  const importRef=db.doc(`orgs/${orgId}/imports/${importId}`);
  const payloadHash=hashKey(JSON.stringify(rows));
  const filename=clean(request.data?.filename,120)||"import.xlsx";
  const claim=await db.runTransaction(async tx=>{
    const previous=await tx.get(importRef),now=Date.now();
    if(previous.exists){
      const data=previous.data()!;
      if(data.payloadHash&&data.payloadHash!==payloadHash)
        throw new HttpsError("already-exists","Ключ операции уже использован для другого файла.");
      if(data.summary&&data.status!=="processing")return {completed:true,summary:data.summary};
      const leaseUntil=data.leaseUntil?.toMillis?.() as number|undefined;
      if(data.status==="processing"&&leaseUntil&&leaseUntil>now)
        throw new HttpsError("aborted","Этот импорт уже выполняется. Повторите позже.");
      tx.update(importRef,{createdBy:uid,filename,payloadHash,status:"processing",
        leaseUntil:new Date(now+60*60*1000),updatedAt:FieldValue.serverTimestamp()});
      return {completed:false,summary:null};
    }
    tx.create(importRef,{createdBy:uid,filename,payloadHash,status:"processing",
      leaseUntil:new Date(now+60*60*1000),createdAt:FieldValue.serverTimestamp()});
    return {completed:false,summary:null};
  });
  if(claim.completed)return claim.summary;
  const seen=new Set<string>(),report:Array<{row:number;status:"created"|"updated"|"skipped"|"error";studentUid?:string;message?:string}>=[];
  let created=0,updated=0,skipped=0,errors=0;
  for(let i=0;i<rows.length;i++){
    const raw=rows[i] as {displayName?:unknown;email?:unknown;externalId?:unknown;groupId?:unknown};
    const displayName=clean(raw?.displayName,120),email=clean(raw?.email,254).toLocaleLowerCase("en-US");
    const externalId=clean(raw?.externalId,100),groupId=clean(raw?.groupId,120);
    if(!displayName){report.push({row:i+2,status:"error",message:"Не указано ФИО."});errors++;continue;}
    if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){report.push({row:i+2,status:"error",message:"Некорректный email."});errors++;continue;}
    if(!email&&!externalId){report.push({row:i+2,status:"error",message:"Укажите email или внешний ID для защиты от дублей."});errors++;continue;}
    if(groupId){try{const scoped=await requireGroupScope(orgId,groupId,uid!,String(member.role));if(scoped.group.status!=="active")throw new HttpsError("failed-precondition","Группа архивирована.");}catch{report.push({row:i+2,status:"error",message:"Группа недоступна или архивирована."});errors++;continue;}}
    const keys=[email?hashKey(`email:${email}`):"",externalId?hashKey(`external:${externalId}`):""].filter(Boolean);
    if(keys.some(key=>seen.has(key))){report.push({row:i+2,status:"skipped",message:"Повтор этой записи в файле."});skipped++;continue;}
    keys.forEach(key=>seen.add(key));
    const emailRef=email?db.doc(`orgs/${orgId}/identities/${hashKey(`email:${email}`)}`):null;
    const externalRef=externalId?db.doc(`orgs/${orgId}/identities/${hashKey(`external:${externalId}`)}`):null;
    const studentRef=db.collection(`orgs/${orgId}/students`).doc();
    try{
      const outcome=await db.runTransaction(async tx=>{
        const refs=[emailRef,externalRef].filter(Boolean) as NonNullable<typeof emailRef>[];
        const identitySnaps=await Promise.all(refs.map(ref=>tx.get(ref)));
        const ids=[...new Set(identitySnaps.filter(s=>s.exists).map(s=>String(s.data()?.studentUid)))];
        if(ids.length>1)throw new Error("Email и внешний ID уже связаны с разными учащимися.");
        const existingUid=ids[0];
        const targetRef=existingUid?db.doc(`orgs/${orgId}/students/${existingUid}`):studentRef;
        const existing=existingUid?await tx.get(targetRef):null;
        const currentGroups=(existing?.data()?.groupIds as string[]|undefined)??[];
        tx.set(targetRef,{displayName,email:email||existing?.data()?.email||null,
          externalId:externalId||existing?.data()?.externalId||null,
          groupIds:groupId?[...new Set([...currentGroups,groupId])]:currentGroups,
          status:"active",updatedAt:FieldValue.serverTimestamp(),...(existingUid?{}:{createdAt:FieldValue.serverTimestamp()})},{merge:true});
        for(const ref of refs)tx.set(ref,{studentUid:targetRef.id,updatedAt:FieldValue.serverTimestamp()},{merge:true});
        if(groupId)tx.set(db.doc(`orgs/${orgId}/groups/${groupId}/members/${targetRef.id}`),{
          status:"active",joinedAt:FieldValue.serverTimestamp(),source:"import"
        },{merge:true});
        return {studentUid:targetRef.id,updated:Boolean(existingUid)};
      });
      if(outcome.updated){updated++;report.push({row:i+2,status:"updated",studentUid:outcome.studentUid});}
      else{created++;report.push({row:i+2,status:"created",studentUid:outcome.studentUid});}
    }catch(e){errors++;report.push({row:i+2,status:"error",message:e instanceof Error?e.message:"Не удалось обработать строку."});}
  }
  const summary={importId,total:rows.length,created,updated,skipped,errors,rows:report};
  await importRef.update({
    status:errors?"completed_with_errors":"completed",counts:{total:rows.length,created,updated,skipped,errors},
    summary,leaseUntil:null,completedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()});
  await db.collection(`orgs/${orgId}/audit`).add({actorUid:uid,action:"students.imported",entityType:"import",entityId:importId,timestamp:FieldValue.serverTimestamp(),metadata:{total:rows.length,created,updated,skipped,errors}});
  return summary;
});


export const registerStudent = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  if(!uid)throw new HttpsError("unauthenticated","Войдите в подтверждённую учётную запись.");
  if(request.auth?.token.email_verified!==true)throw new HttpsError("failed-precondition","Сначала подтвердите email.");
  const email=clean(request.auth.token.email,254).toLocaleLowerCase("en-US");
  if(!email)throw new HttpsError("failed-precondition","В аккаунте не задан email.");
  const identityRef=db.doc(`orgs/${orgId}/identities/${hashKey(`email:${email}`)}`);
  const [identitySnap,orgSnap]=await Promise.all([identityRef.get(),db.doc(`orgs/${orgId}`).get()]);
  const importedUid=identitySnap.exists?clean(identitySnap.data()?.studentUid,128):"";
  const importedRef=importedUid?db.doc(`orgs/${orgId}/students/${importedUid}`):null;
  const profileRef=db.doc(`orgs/${orgId}/students/${uid}`);
  const memberRef=db.doc(`orgs/${orgId}/members/${uid}`);
  const displayName=clean(request.data?.displayName,120);
  const groupIds=importedRef&&importedUid!==uid?(await importedRef.get()).data()?.groupIds as string[]|undefined:[];
  if(importedUid&&importedUid!==uid&&(groupIds?.length??0)>20)throw new HttpsError("resource-exhausted","Обратитесь к преподавателю: у профиля слишком много групп для автоматической привязки.");
  if(!importedUid&&orgSnap.data()?.settings?.allowSelfRegistration!==true)
    throw new HttpsError("permission-denied","Самостоятельная регистрация отключена. Попросите преподавателя импортировать ваш email.");
  const groupRefs=(groupIds??[]).map(id=>db.doc(`orgs/${orgId}/groups/${id}/members/${importedUid}`));
  const newGroupRefs=(groupIds??[]).map(id=>db.doc(`orgs/${orgId}/groups/${id}/members/${uid}`));
  await db.runTransaction(async tx=>{
    const [memberSnap,profileSnap,identityCurrent,oldProfile,...oldMemberships]=await Promise.all([
      tx.get(memberRef),tx.get(profileRef),tx.get(identityRef),importedRef?tx.get(importedRef):Promise.resolve(null),...groupRefs.map(ref=>tx.get(ref))
    ]);
    const currentIdentityUid=identityCurrent.exists?clean(identityCurrent.data()?.studentUid,128):"";
    if(currentIdentityUid&&importedUid&&currentIdentityUid!==importedUid&&currentIdentityUid!==uid)
      throw new HttpsError("already-exists","Этот email уже связан с другим профилем.");
    if(memberSnap.exists){
      if(memberSnap.data()?.role==="student"&&memberSnap.data()?.status==="active")return;
      throw new HttpsError("permission-denied","Эта учётная запись уже имеет другую роль.");
    }
    const name=displayName||clean(oldProfile?.data()?.displayName,120)||clean(request.auth?.token.name,120);
    if(name.length<2)throw new HttpsError("invalid-argument","Укажите ФИО.");
    tx.set(profileRef,{displayName:name,email,status:"active",groupIds:oldProfile?.data()?.groupIds??[],
      createdAt:oldProfile?.data()?.createdAt??FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp()},{merge:true});
    tx.create(memberRef,{role:"student",status:"active",displayName:name,createdAt:FieldValue.serverTimestamp()});
    tx.set(identityRef,{studentUid:uid,linkedAt:FieldValue.serverTimestamp()},{merge:true});
    for(let i=0;i<(oldMemberships.length);i++){
      const old=oldMemberships[i]; if(old?.exists){
        tx.set(newGroupRefs[i],{...old.data(),status:"active",joinedAt:FieldValue.serverTimestamp()},{merge:true});
        tx.update(groupRefs[i],{status:"removed",movedToUid:uid});
      }
    }
    if(importedRef&&importedUid!==uid&&oldProfile?.exists)tx.update(importedRef,{status:"linked",linkedToUid:uid,updatedAt:FieldValue.serverTimestamp()});
  });
  return {registered:true,displayName:displayName||clean((await profileRef.get()).data()?.displayName,120)};
});

export const joinGroup = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireMember(orgId,uid);
  if(member.role!=="student")throw new HttpsError("permission-denied","В группу может вступить учащийся.");
  const groupId=clean(request.data?.groupId,120);
  const groupRef=db.doc(`orgs/${orgId}/groups/${groupId}`);
  const profileRef=db.doc(`orgs/${orgId}/students/${uid}`);
  const memberRef=groupRef.collection("members").doc(uid);
  await db.runTransaction(async tx=>{
    const [g,p]=await Promise.all([tx.get(groupRef),tx.get(profileRef)]);
    if(!g.exists||g.data()?.status!=="active")throw new HttpsError("not-found","Активная группа не найдена.");
    tx.set(memberRef,{status:"active",joinedAt:FieldValue.serverTimestamp(),source:"self"},{merge:true});
    tx.set(profileRef,{groupIds:FieldValue.arrayUnion(groupId),updatedAt:FieldValue.serverTimestamp()},{merge:true});

  });
  return {groupId,joined:true};
});


export const assignGroupTeachers = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const actor=await requireTeacher(orgId,uid);
  if(!["owner","admin"].includes(String(actor.role)))throw new HttpsError("permission-denied","Назначать преподавателей может владелец или администратор.");
  const groupId=clean(request.data?.groupId,120),requested=request.data?.teacherUids;
  if(!groupId||!Array.isArray(requested)||requested.length>20)throw new HttpsError("invalid-argument","Некорректный список преподавателей.");
  const groupRef=db.doc(`orgs/${orgId}/groups/${groupId}`);
  const groupSnap=await groupRef.get();
  if(!groupSnap.exists||groupSnap.data()?.status!=="active")throw new HttpsError("not-found","Активная группа не найдена.");
  const group=groupSnap.data()!,ownerUid=String(group.ownerTeacherUid??"");
  const teacherUids=[...new Set([ownerUid,...requested.map((x:unknown)=>clean(x,128)).filter(Boolean)])];
  if(!ownerUid||teacherUids.length>20)throw new HttpsError("failed-precondition","Сначала назначьте владельца группы.");
  const memberRefs=teacherUids.map(id=>db.doc(`orgs/${orgId}/members/${id}`));
  await db.runTransaction(async tx=>{
    const members=await Promise.all(memberRefs.map(ref=>tx.get(ref)));
    if(members.some(s=>!s.exists||s.data()?.status!=="active"||!["owner","admin","teacher"].includes(String(s.data()?.role))))
      throw new HttpsError("invalid-argument","В списке есть пользователь без активной роли преподавателя.");
    tx.update(groupRef,{teacherUids,updatedAt:FieldValue.serverTimestamp()});
    tx.create(db.collection(`orgs/${orgId}/audit`).doc(),{
      actorUid:uid,action:"group.teachers-assigned",entityType:"group",entityId:groupId,
      timestamp:FieldValue.serverTimestamp(),metadata:{teacherUids}
    });
  });
  return {groupId,teacherUids};
});


export const listQuestionBank = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireTeacher(orgId,uid);
  const allowedGroupIds=new Set<string>();
  if(member.role==="teacher"){
    const assigned=await db.collection("orgs/"+orgId+"/groups").where("teacherUids","array-contains",uid).get();
    assigned.docs.filter(d=>d.data().status==="active").forEach(d=>allowedGroupIds.add(d.id));
  }
  const snap=await db.collection("orgs/"+orgId+"/questionBank").orderBy("updatedAt","desc").limit(200).get();
  const visible=snap.docs.filter(d=>{
    if(["owner","admin"].includes(String(member.role)))return true;
    const data=d.data(),shared=(data.groupIds as string[]|undefined)??[];
    return data.createdBy===uid||shared.some(id=>allowedGroupIds.has(id));
  }).map(d=>({questionId:d.id,...d.data()}));
  return {questions:visible};
});

export const saveQuestionToBank = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireTeacher(orgId,uid);
  const question=request.data?.question as Question|undefined;
  const groupIds=[...new Set((Array.isArray(request.data?.groupIds)?request.data.groupIds:[])
    .map((x:unknown)=>clean(x,120)).filter(Boolean))] as string[];
  if(!question||!question.id||!question.type||!clean(question.question,2000)||groupIds.length>20)
    throw new HttpsError("invalid-argument","Проверьте текст задания и область доступа.");
  for(const groupId of groupIds){const scoped=await requireGroupScope(orgId,groupId,uid!,String(member.role));if(scoped.group.status!=="active")throw new HttpsError("failed-precondition","Нельзя делиться заданием через архивную группу.");}
  const id=hashKey(uid+":"+JSON.stringify(question)).slice(0,40);
  const ref=db.doc("orgs/"+orgId+"/questionBank/"+id);
  const teacherGroups=await Promise.all(groupIds.map(async groupId=>{
    const snap=await db.doc("orgs/"+orgId+"/groups/"+groupId).get();
    return (snap.data()?.teacherUids??[]) as string[];
  }));
  await ref.set({
    question,createdBy:uid,groupIds,teacherUids:groupIds.length
      ? [...new Set(teacherGroups.flat())] : [uid],
    updatedAt:FieldValue.serverTimestamp(),createdAt:FieldValue.serverTimestamp()
  },{merge:true});
  await db.collection("orgs/"+orgId+"/audit").add({
    actorUid:uid,action:"question-bank.saved",entityType:"question",entityId:id,
    timestamp:FieldValue.serverTimestamp(),metadata:{groupIds}
  });
  return {questionId:id};
});

export const listExamQuestions = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireTeacher(orgId,uid);
  const examId=clean(request.data?.examId,120);
  const examRef=db.doc(`orgs/${orgId}/exams/${examId}`);
  const exam=await examRef.get();
  if(!exam.exists||exam.data()?.status!=="published")throw new HttpsError("not-found","Экзамен не найден.");
  if(member.role==="teacher"){
    const groupIds=exam.data()?.groupIds as string[]|undefined;
    if(!groupIds?.length)throw new HttpsError("permission-denied","У экзамена нет назначенных групп.");
    let allowed=false;for(const groupId of groupIds){try{await requireGroupScope(orgId,groupId,uid!,String(member.role));allowed=true;break;}catch{}}
    if(!allowed)throw new HttpsError("permission-denied","Экзамен не назначен вашим группам.");
  }
  const revision=await examRef.collection("revisions").doc(String(exam.data()?.currentRevisionId)).get();
  const questions=(revision.data()?.questionSnapshot??[]) as Question[];
  return {questions:questions.map(q=>({id:String(q.id),prompt:q.question??"",type:q.type,points:q.points??1}))};
});


export const saveAttemptProgress = onCall(async(request)=>{
  const orgId=inputOrg(request.data),uid=request.auth?.uid;
  const member=await requireMember(orgId,uid);
  if(member.role!=="student")throw new HttpsError("permission-denied","Сохранять ответы может учащийся.");
  const examId=clean(request.data?.examId,120),attemptId=clean(request.data?.attemptId,120),answers=request.data?.answers;
  if(!examId||!attemptId||!answers||typeof answers!=="object"||Array.isArray(answers)||JSON.stringify(answers).length>50000)
    throw new HttpsError("invalid-argument","Некорректные ответы.");
  const ref=db.doc(`orgs/${orgId}/exams/${examId}/attempts/${attemptId}`);
  await db.runTransaction(async tx=>{
    const snap=await tx.get(ref);
    if(!snap.exists||snap.data()?.studentUid!==uid)throw new HttpsError("not-found","Попытка не найдена.");
    if(snap.data()?.status!=="in_progress")throw new HttpsError("failed-precondition","Попытка уже завершена.");
    const deadline=snap.data()?.deadlineAt?.toMillis?.() as number|undefined;
    if(deadline&&Date.now()>=deadline)throw new HttpsError("deadline-exceeded","Время попытки истекло.");
    tx.update(ref,{answers,updatedAt:FieldValue.serverTimestamp()});
  });
  return {saved:true};
});
