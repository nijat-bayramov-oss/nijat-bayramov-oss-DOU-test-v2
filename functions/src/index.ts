import { initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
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
  const ref = db.collection(`orgs/${orgId}/groups`).doc();
  const uid = request.auth!.uid;
  await ref.create({
    name, normalizedName, status: "active", ownerTeacherUid: uid, teacherUids: [uid],
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
  });
  await db.collection(`orgs/${orgId}/audit`).add({
    actorUid: uid, action: "group.created", entityType: "group", entityId: ref.id,
    timestamp: FieldValue.serverTimestamp()
  });
  return { groupId: ref.id, name, role: member.role };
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
      targetRef = db.collection(`orgs/${orgId}/groups`).doc();
      newGroupData = {
        name, normalizedName: reqData.normalizedName, status: "active",
        ownerTeacherUid: request.auth!.uid, teacherUids: [request.auth!.uid],
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
      };
    }
  }
  await db.runTransaction(async (tx) => {
    const fresh = await tx.get(reqRef);
    if (!fresh.exists || fresh.data()?.status !== "pending") throw new HttpsError("aborted", "Заявка уже обработана.");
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
  return { groups: snap.docs
    .filter((d) => member.role !== "teacher" || (d.data().teacherUids as string[] | undefined)?.includes(uid!) === true)
    .map((d) => ({ groupId: d.id, name: d.data().name as string, teacherUids: d.data().teacherUids ?? [] })) };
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


export const listTeachers = onCall(async (request) => {
  const orgId = inputOrg(request.data);
  await requireMember(orgId, request.auth?.uid);
  const snap = await db.collection(`orgs/${orgId}/members`).where("status", "==", "active").get();
  return { teachers: snap.docs
    .filter((d) => ["owner", "admin", "teacher"].includes(String(d.data().role)))
    .map((d) => ({ uid: d.id, displayName: clean(d.data().displayName, 100) || d.id, role: d.data().role })) };
});
