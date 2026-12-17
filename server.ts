import express, { NextFunction, Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, Type } from '@google/genai';
import { initializeApp as initializeAdminApp, getApps as getAdminApps } from 'firebase-admin/app';
import { DecodedIdToken, getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import {
  AppNotification,
  AssignedOfficerInfo,
  Complaint,
  ComplaintStatus,
  EmailDeliveryLog,
  EmailEventType,
  IssueCategory,
  MUNICIPAL_DEPARTMENTS,
  MunicipalDepartment,
  MunicipalOfficer,
  PriorityLevel,
  PriorityOverride,
  RegisteredUserSummary,
  ResolutionDetails,
  StatusHistoryEntry,
} from './src/types/index.ts';
import { calculateIntelligentPriority } from './src/services/prioritizationEngine.ts';
import {
  buildPriorityOverrideNotification,
  buildStatusUpdateNotifications,
  buildSubmissionNotification,
} from './src/services/notifications.ts';
import {
  dispatchComplaintEmails,
  EmailRecipientTarget,
  FirestoreLogAdapter,
  getEmailProviderConfigStatus,
  isValidEmailAddress,
  parseAdminNotificationEmails,
  recordUnaddressedAdminAlertLog,
  resolveAppBaseUrl,
  sendAdminTestEmail,
} from './server/emailService.ts';

import {
  answerWithStrictRag,
  calibrateRagThreshold,
  deleteRagDocument,
  ingestRagDocument,
  listRagDocumentsForAdmin,
  RagFirestoreConfig,
  runRagE2eValidationSuite,
  sanitizeRagQuery,
  toggleRagDocumentActive,
} from './server/ragService.ts';
import {
  buildChatAssistantErrorResponse,
  classifyGeminiError,
  FRIENDLY_GENERIC_UNAVAILABLE_MESSAGES,
  FRIENDLY_QUOTA_MESSAGES,
  getActiveChatQuotaCooldown,
  logGeminiErrorSecurely,
  normalizeAssistantLanguage,
  recordChatQuotaExhaustion,
} from './server/geminiErrorHandler.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfigRaw = fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8');
const firebaseConfig: {
  projectId: string;
  firestoreDatabaseId: string;
  apiKey: string;
} = JSON.parse(firebaseConfigRaw);

const RAG_FIRESTORE_CONFIG: RagFirestoreConfig = {
  projectId: firebaseConfig.projectId,
  firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
  apiKey: firebaseConfig.apiKey,
};

const adminApp =
  getAdminApps().length > 0
    ? getAdminApps()[0]
    : initializeAdminApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAdminAuth(adminApp);
const adminDb = getAdminFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

const FIRESTORE_BASE_URL = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
  firebaseConfig.projectId
)}/databases/${encodeURIComponent(firebaseConfig.firestoreDatabaseId)}/documents`;

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

app.use(express.json({ limit: '25mb' }));

// Return clean JSON error if request payload exceeds Express JSON body limit
app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({
      success: false,
      error: 'Uploaded image exceeds the 15 MB upload limit. Please select a smaller image.',
    });
  }
  return next(err);
});

// Initialize Gemini SDK with telemetry header
const geminiApiKey = process.env.GEMINI_API_KEY || '';
const ai = geminiApiKey
  ? new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

// Category metadata helper
const CATEGORY_NAMES: Record<IssueCategory, string> = {
  pothole_roads: 'Potholes & Damaged Roads',
  garbage_sanitation: 'Overflowing Garbage & Sanitation',
  broken_streetlights: 'Broken Streetlights & Electrical',
  water_leakage: 'Water Pipeline Leakage',
  blocked_drainage: 'Blocked Drainage & Manholes',
  other: 'Other Civic Infrastructure',
};

const DEPARTMENT_NAMES: Record<IssueCategory, MunicipalDepartment> = {
  pothole_roads: 'Roads and Engineering',
  garbage_sanitation: 'Sanitation and Solid Waste Management',
  broken_streetlights: 'Streetlights and Electrical',
  water_leakage: 'Water Supply',
  blocked_drainage: 'Drainage and Sewerage',
  other: 'Other Civic Services',
};

// ==========================================
// Firestore REST Helpers (Caller-Token Scoped)
// ==========================================
function toFirestoreValue(val: any): any {
  if (val === null) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { integerValue: String(val) };
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    return { mapValue: { fields: toFirestoreFields(val) } };
  }
  return { stringValue: String(val) };
}

function toFirestoreFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return fields;
}

function fromFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return val.stringValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map((v: any) => fromFirestoreValue(v));
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function fromFirestoreDoc<T = Record<string, any>>(docObj: any): T {
  const fields = docObj?.fields || {};
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out as T;
}

async function firestoreGetDoc<T = Record<string, any>>(
  docPath: string,
  idToken: string
): Promise<{ exists: boolean; status: number; data: T | null }> {
  const res = await fetch(`${FIRESTORE_BASE_URL}/${docPath}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (res.status === 404) {
    return { exists: false, status: 404, data: null };
  }
  if (!res.ok) {
    return { exists: false, status: res.status, data: null };
  }
  const json = await res.json();
  return { exists: true, status: res.status, data: fromFirestoreDoc<T>(json) };
}

async function firestoreListCollection<T = Record<string, any>>(
  collectionPath: string,
  idToken: string
): Promise<T[]> {
  const res = await fetch(`${FIRESTORE_BASE_URL}/${collectionPath}?pageSize=200`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Firestore ${collectionPath} list failed (${res.status}): ${errBody}`);
  }
  const json = await res.json();
  const docs = Array.isArray(json.documents) ? json.documents : [];
  return docs.map((d: any) => fromFirestoreDoc<T>(d));
}

async function firestoreListComplaints(
  uid: string,
  role: 'admin' | 'officer' | 'citizen',
  idToken: string
): Promise<Complaint[]> {
  if (role === 'admin') {
    return await firestoreListCollection<Complaint>('complaints', idToken);
  }

  const filterField = role === 'officer' ? 'assignedOfficer.uid' : 'citizenId';
  const res = await fetch(`${FIRESTORE_BASE_URL}:runQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'complaints' }],
        where: {
          fieldFilter: {
            field: { fieldPath: filterField },
            op: 'EQUAL',
            value: { stringValue: uid },
          },
        },
        limit: 200,
      },
    }),
  });
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Firestore complaints query failed (${res.status}): ${errBody}`);
  }
  const rows = await res.json();
  if (!Array.isArray(rows)) return [];
  return rows.filter((r) => r.document).map((r) => fromFirestoreDoc<Complaint>(r.document));
}

async function firestoreListNotifications(uid: string, idToken: string): Promise<AppNotification[]> {
  const res = await fetch(`${FIRESTORE_BASE_URL}:runQuery`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: 'notifications' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'recipientId' },
            op: 'EQUAL',
            value: { stringValue: uid },
          },
        },
        limit: 100,
      },
    }),
  });
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Firestore notifications query failed (${res.status}): ${errBody}`);
  }
  const rows = await res.json();
  if (!Array.isArray(rows)) return [];
  const items = rows.filter((r) => r.document).map((r) => fromFirestoreDoc<AppNotification>(r.document));
  items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  return items;
}

async function firestoreCreateDoc(
  collectionPath: string,
  documentId: string,
  data: Record<string, any>,
  idToken: string
): Promise<void> {
  const res = await fetch(
    `${FIRESTORE_BASE_URL}/${collectionPath}?documentId=${encodeURIComponent(documentId)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields: toFirestoreFields(data) }),
    }
  );
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Firestore create failed (${res.status}): ${errBody}`);
  }
}

async function firestorePatchDoc(
  docPath: string,
  data: Record<string, any>,
  updateMaskFields: string[],
  idToken: string
): Promise<void> {
  const params = new URLSearchParams();
  updateMaskFields.forEach((f) => params.append('updateMask.fieldPaths', f));
  const res = await fetch(`${FIRESTORE_BASE_URL}/${docPath}?${params.toString()}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: toFirestoreFields(data) }),
  });
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Firestore patch failed (${res.status}): ${errBody}`);
  }
}

async function firestoreSetDoc(
  docPath: string,
  data: Record<string, any>,
  idToken: string
): Promise<void> {
  const res = await fetch(`${FIRESTORE_BASE_URL}/${docPath}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: toFirestoreFields(data) }),
  });
  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Firestore set failed (${res.status}): ${errBody}`);
  }
}

async function firestoreDeleteDoc(docPath: string, idToken: string): Promise<void> {
  const res = await fetch(`${FIRESTORE_BASE_URL}/${docPath}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok && res.status !== 404) {
    const errBody = await res.text();
    throw new Error(`Firestore delete failed (${res.status}): ${errBody}`);
  }
}

// ==========================================
// Firebase Auth & RBAC Middleware
// ==========================================
interface AuthenticatedRequest extends Request {
  authUser?: DecodedIdToken;
  idToken?: string;
  isAdmin?: boolean;
  officerProfile?: MunicipalOfficer | null;
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing Firebase Bearer token.' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: Empty Firebase Bearer token.' });
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email_verified) {
      return res.status(403).json({ error: 'Forbidden: Verified Google email address is required.' });
    }
    req.authUser = decoded;
    req.idToken = token;
    return next();
  } catch {
    return res.status(401).json({ error: 'Unauthorized: Invalid or expired Firebase ID token.' });
  }
}

async function verifyAdminRegistry(uid: string, idToken: string): Promise<boolean> {
  try {
    const adminDoc = await firestoreGetDoc<{ role?: string }>(`admins/${encodeURIComponent(uid)}`, idToken);
    return adminDoc.exists && adminDoc.data?.role === 'admin';
  } catch {
    return false;
  }
}

async function verifyOfficerRegistry(uid: string, idToken: string): Promise<MunicipalOfficer | null> {
  try {
    const officerDoc = await firestoreGetDoc<MunicipalOfficer>(`officers/${encodeURIComponent(uid)}`, idToken);
    if (
      officerDoc.exists &&
      officerDoc.data &&
      officerDoc.data.active === true &&
      officerDoc.data.emailVerified === true &&
      MUNICIPAL_DEPARTMENTS.includes(officerDoc.data.department)
    ) {
      return officerDoc.data;
    }
    return null;
  } catch {
    return null;
  }
}

async function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.authUser || !req.idToken) {
    return res.status(401).json({ error: 'Unauthorized: Authentication required.' });
  }

  const isVerifiedAdmin = await verifyAdminRegistry(req.authUser.uid, req.idToken);
  if (!isVerifiedAdmin) {
    return res.status(403).json({
      error: 'Forbidden: Verified municipal administrator privileges (/admins registry) required.',
    });
  }

  req.isAdmin = true;
  return next();
}

async function requireOfficerOrAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.authUser || !req.idToken) {
    return res.status(401).json({ error: 'Unauthorized: Authentication required.' });
  }

  const isVerifiedAdmin = await verifyAdminRegistry(req.authUser.uid, req.idToken);
  if (isVerifiedAdmin) {
    req.isAdmin = true;
    return next();
  }

  const officerProfile = await verifyOfficerRegistry(req.authUser.uid, req.idToken);
  if (!officerProfile) {
    return res.status(403).json({
      error: 'Forbidden: Verified municipal field officer or administrator privileges required.',
    });
  }

  req.isAdmin = false;
  req.officerProfile = officerProfile;
  return next();
}

// ==========================================
// Transactional Email Dispatch Helpers
// ==========================================
const firestoreEmailAdapter: FirestoreLogAdapter = {
  getDoc: firestoreGetDoc,
  createDoc: firestoreCreateDoc,
  patchDoc: firestorePatchDoc,
};

function getRequestOrigin(req: Request): string {
  const host = req.get('x-forwarded-host') || req.get('host');
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  return host ? `${proto}://${host}` : 'http://localhost:3000';
}

async function resolveAdminRecipientTargets(
  idToken: string,
  callerIsAdmin: boolean
): Promise<EmailRecipientTarget[]> {
  const targets = new Map<string, EmailRecipientTarget>();

  // 1. Environment-configured GHMC admin alert address(es)
  for (const email of parseAdminNotificationEmails()) {
    targets.set(email, { email, role: 'admin', name: 'GHMC Administrator' });
  }

  // 2. If caller is admin, read /admins directly with caller's token
  if (callerIsAdmin) {
    try {
      const admins = await firestoreListCollection<{ uid?: string; email?: string; name?: string }>(
        'admins',
        idToken
      );
      for (const a of admins) {
        const clean = (a.email || '').trim().toLowerCase();
        if (isValidEmailAddress(clean)) {
          targets.set(clean, {
            email: clean,
            role: 'admin',
            uid: a.uid,
            name: a.name || 'GHMC Administrator',
          });
        }
      }
    } catch {
      // Non-blocking fallback
    }
  } else {
    // 3. Best-effort backend Admin SDK lookup of /admins collection (never leaks to client)
    try {
      const snap = await adminDb.collection('admins').get();
      snap.forEach((docSnap) => {
        const d = docSnap.data() as { uid?: string; email?: string; name?: string };
        const clean = (d.email || '').trim().toLowerCase();
        if (isValidEmailAddress(clean)) {
          targets.set(clean, {
            email: clean,
            role: 'admin',
            uid: d.uid || docSnap.id,
            name: d.name || 'GHMC Administrator',
          });
        }
      });
    } catch {
      // ADC may not be provisioned locally; ADMIN_NOTIFICATION_EMAIL handles this cleanly
    }
  }

  return Array.from(targets.values());
}

async function resolveOfficerRecipientTarget(
  complaint: Complaint,
  idToken: string
): Promise<EmailRecipientTarget | null> {
  const officer = complaint.assignedOfficer;
  if (!officer) return null;

  let email = (officer.email || '').trim().toLowerCase();
  let name = officer.name || 'Assigned Field Officer';
  const uid = officer.uid?.trim();

  if (!isValidEmailAddress(email) && uid) {
    try {
      const docRes = await firestoreGetDoc<MunicipalOfficer>(`officers/${encodeURIComponent(uid)}`, idToken);
      if (docRes.exists && docRes.data) {
        email = (docRes.data.email || '').trim().toLowerCase();
        name = docRes.data.name || name;
      }
    } catch {
      // Try Firebase Auth fallback
    }
  }

  if (!isValidEmailAddress(email) && uid) {
    try {
      const fbUser = await adminAuth.getUser(uid);
      if (fbUser.email && isValidEmailAddress(fbUser.email)) {
        email = fbUser.email.trim().toLowerCase();
        name = fbUser.displayName || name;
      }
    } catch {
      // No Auth fallback available
    }
  }

  if (!isValidEmailAddress(email)) {
    return null;
  }

  return {
    email,
    role: 'officer',
    uid,
    name,
  };
}

async function resolveCitizenRecipientTarget(
  complaint: Complaint,
  idToken: string
): Promise<EmailRecipientTarget | null> {
  let email = (complaint.citizenEmail || '').trim().toLowerCase();
  let name = complaint.citizenName || 'Verified Citizen';
  const uid = complaint.citizenId;

  if (!isValidEmailAddress(email) && uid) {
    try {
      const userRes = await firestoreGetDoc<{ email?: string; name?: string }>(
        `users/${encodeURIComponent(uid)}`,
        idToken
      );
      if (userRes.exists && userRes.data?.email) {
        email = userRes.data.email.trim().toLowerCase();
        name = userRes.data.name || name;
      }
    } catch {
      // Fallback below
    }
  }

  if (!isValidEmailAddress(email) && uid) {
    try {
      const fbUser = await adminAuth.getUser(uid);
      if (fbUser.email && isValidEmailAddress(fbUser.email)) {
        email = fbUser.email.trim().toLowerCase();
      }
    } catch {
      // Fallback unavailable
    }
  }

  if (!isValidEmailAddress(email)) {
    return null;
  }

  return {
    email,
    role: 'citizen',
    uid,
    name,
  };
}

async function executeEmailDispatchLifecycle(params: {
  action: 'submission' | 'admin_status_update' | 'officer_work_status';
  complaint: Complaint;
  isReassignment?: boolean;
  transitionKey: string;
  notes?: string;
  triggeredByUid: string;
  idToken: string;
  callerIsAdmin: boolean;
  appBaseUrl: string;
}): Promise<{
  configured: boolean;
  provider: string;
  message: string;
  results: EmailDeliveryLog[];
}> {
  const {
    action,
    complaint,
    isReassignment,
    transitionKey,
    notes,
    triggeredByUid,
    idToken,
    callerIsAdmin,
    appBaseUrl,
  } = params;

  const statusInfo = getEmailProviderConfigStatus(appBaseUrl);
  const allResults: EmailDeliveryLog[] = [];

  if (action === 'submission') {
    const adminTargets = await resolveAdminRecipientTargets(idToken, callerIsAdmin);
    if (adminTargets.length === 0) {
      const log = await recordUnaddressedAdminAlertLog({
        complaint,
        triggeredByUid,
        idToken,
        appBaseUrl,
        firestore: firestoreEmailAdapter,
      });
      allResults.push(log);
    } else {
      const res = await dispatchComplaintEmails({
        eventType: 'complaint_submitted',
        complaint,
        recipients: adminTargets,
        triggeredByUid,
        idToken,
        appBaseUrl,
        transitionKey: complaint.createdAt || transitionKey,
        firestore: firestoreEmailAdapter,
      });
      allResults.push(...res.results);
    }
  } else if (action === 'admin_status_update' || action === 'officer_work_status') {
    // 1. Officer Email Dispatch on Assignment / Reassignment
    if (action === 'admin_status_update' && complaint.assignedOfficer) {
      const officerTarget = await resolveOfficerRecipientTarget(complaint, idToken);
      if (officerTarget) {
        const officerEvent: EmailEventType = isReassignment ? 'officer_reassigned' : 'officer_assigned';
        const offRes = await dispatchComplaintEmails({
          eventType: officerEvent,
          complaint,
          recipients: [officerTarget],
          triggeredByUid,
          idToken,
          appBaseUrl,
          transitionKey: `${complaint.assignedOfficer.uid || complaint.assignedOfficer.name}|${complaint.assignedOfficer.assignedAt || transitionKey}`,
          notes,
          firestore: firestoreEmailAdapter,
        });
        allResults.push(...offRes.results);
      }
    }

    // 2. Citizen Email Lifecycle Updates (Assigned, In Progress, Resolved)
    let citizenEvent: 'citizen_assigned' | 'citizen_in_progress' | 'citizen_resolved' | null = null;
    if (complaint.status === 'Assigned') citizenEvent = 'citizen_assigned';
    else if (complaint.status === 'In Progress') citizenEvent = 'citizen_in_progress';
    else if (complaint.status === 'Resolved') citizenEvent = 'citizen_resolved';

    if (citizenEvent) {
      const citizenTarget = await resolveCitizenRecipientTarget(complaint, idToken);
      if (citizenTarget) {
        const citRes = await dispatchComplaintEmails({
          eventType: citizenEvent,
          complaint,
          recipients: [citizenTarget],
          triggeredByUid,
          idToken,
          appBaseUrl,
          transitionKey: `${complaint.status}|${transitionKey}`,
          notes,
          firestore: firestoreEmailAdapter,
        });
        allResults.push(...citRes.results);
      }
    }
  }

  const anySent = allResults.some((r) => r.deliveryStatus === 'sent');
  const anySkipped = allResults.some((r) => r.deliveryStatus === 'skipped_duplicate');
  const anyRequiresConfig = allResults.some((r) => r.deliveryStatus === 'requires_configuration');
  const anyFailed = allResults.some((r) => r.deliveryStatus === 'failed');

  let summaryMsg = statusInfo.message;
  if (anyRequiresConfig) {
    summaryMsg =
      allResults.find((r) => r.deliveryStatus === 'requires_configuration')?.failureReason ||
      'Email delivery requires configuration.';
  } else if (anyFailed && !anySent) {
    summaryMsg = allResults.find((r) => r.deliveryStatus === 'failed')?.failureReason || 'Email delivery failed.';
  } else if (anySent) {
    summaryMsg = `Delivered ${allResults.filter((r) => r.deliveryStatus === 'sent').length} email notification(s) via ${statusInfo.provider.toUpperCase()}.`;
  } else if (anySkipped) {
    summaryMsg = 'Duplicate email dispatch skipped (already sent for this event).';
  }

  return {
    configured: statusInfo.configured,
    provider: statusInfo.provider,
    message: summaryMsg,
    results: allResults,
  };
}

// ==========================================
// 1. AI Civic Issue Detection (Authenticated)
// ==========================================
const MAX_IMAGE_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB binary limit

const DETECTED_ISSUE_LABELS: Record<string, string> = {
  pothole: 'Pothole (Road Surface)',
  damaged_road: 'Damaged Road Surface',
  garbage: 'Overflowing Garbage & Sanitation',
  broken_streetlight: 'Broken Streetlight & Electrical',
  water_leakage: 'Water Pipeline Leakage',
  blocked_drainage: 'Blocked Drainage & Manholes',
  unrelated: 'Unrelated / Non-Civic Image',
};

function normalizeCategory(cat: string): IssueCategory {
  const c = (cat || '').toLowerCase().trim();
  if (c === 'pothole' || c === 'damaged_road' || c.includes('pothole') || c === 'pothole_roads' || c.includes('damaged road') || c.includes('road')) {
    return 'pothole_roads';
  }
  if (c === 'garbage' || c.includes('garbage') || c.includes('sanitation') || c.includes('trash') || c.includes('overflowing')) {
    return 'garbage_sanitation';
  }
  if (c === 'broken_streetlight' || c.includes('light') || c.includes('pole') || c.includes('electrical') || c.includes('streetlight')) {
    return 'broken_streetlights';
  }
  if (c === 'water_leakage' || c.includes('water') || c.includes('pipe') || c.includes('leak')) {
    return 'water_leakage';
  }
  if (c === 'blocked_drainage' || c.includes('drain') || c.includes('sewer') || c.includes('manhole') || c.includes('drainage')) {
    return 'blocked_drainage';
  }
  return 'other';
}

app.post('/api/ai/analyze-issue', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { imageBase64, mimeType = 'image/jpeg', citizenNotes = '' } = req.body ?? {};

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'Image base64 data is required for civic issue detection.',
      });
    }

    let resolvedMimeType = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : 'image/jpeg';
    let cleanBase64 = imageBase64.trim();

    const dataUrlMatch = cleanBase64.match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUrlMatch) {
      resolvedMimeType = dataUrlMatch[1].trim().toLowerCase();
      cleanBase64 = dataUrlMatch[2].replace(/\s+/g, '');
    } else {
      cleanBase64 = cleanBase64.replace(/\s+/g, '');
    }

    if (!resolvedMimeType.startsWith('image/')) {
      return res.status(400).json({
        success: false,
        error: `Unsupported file type "${resolvedMimeType}". Please upload a valid image (JPG, PNG, WebP).`,
      });
    }

    const decodedBuffer = Buffer.from(cleanBase64, 'base64');
    if (!cleanBase64 || decodedBuffer.byteLength === 0) {
      return res.status(400).json({
        success: false,
        error: 'Uploaded image payload is empty or invalid base64.',
      });
    }

    if (decodedBuffer.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
      return res.status(413).json({
        success: false,
        error: `Image size (${(decodedBuffer.byteLength / (1024 * 1024)).toFixed(1)} MB) exceeds the 15 MB upload limit.`,
      });
    }

    if (!ai) {
      return res.status(503).json({
        success: false,
        error: 'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets to enable AI image detection.',
      });
    }

    const prompt = `You are UrbanEye AI, an expert civic infrastructure visual inspector for Hyderabad Municipal Corporation (GHMC / HMDA).
Analyze this photograph strictly based on what is actually visible in the pixels.

TASK & CLASSIFICATION RULES:
1. Determine whether this photograph depicts a real public civic infrastructure problem (set isCivicIssue to true or false).
   - If the image is unrelated to public civic infrastructure (e.g., selfie, portrait, indoor room, pet, food, meme, screenshot, vehicle interior, landscape with no defect), you MUST set isCivicIssue: false and category: "unrelated".
2. Classify the image into EXACTLY ONE of these 7 categories:
   - "pothole": Asphalt cavity, road crater, or deep pothole
   - "damaged_road": Cracked pavement, road surface erosion, broken curb, sunken asphalt, or cave-in
   - "garbage": Overflowing garbage bin, roadside trash dump, uncollected waste pile, or scattered litter
   - "broken_streetlight": Damaged lamp post, fallen or hanging light fixture, exposed streetlight wiring, or non-functional dark streetlamp
   - "water_leakage": Burst water pipeline, leaking municipal valve/meter, or gushing/pooling clean water on street
   - "blocked_drainage": Clogged storm drain, choked sewer grate, overflowing manhole, or stagnant sewage/blackwater
   - "unrelated": Any non-civic or unrelated photograph where no civic defect is visible
3. Write a factual description grounded strictly in what is visible in the image (do not invent location, street names, or details not in the photo).
4. Evaluate severity strictly as "Low", "Medium", "High", or "Critical" based on observable physical risk (set "Low" if unrelated).
5. Provide a genuine confidence score between 0.0 and 1.0 reflecting your actual certainty from the visual evidence.
6. Provide visualEvidence: 2-5 specific factual visual observations directly visible in the photograph.
7. Provide recommendations: 2-3 actionable municipal field recommendations (or if unrelated, advise uploading a clear outdoor photo of a civic issue).

Citizen notes provided: "${typeof citizenNotes === 'string' && citizenNotes.trim() ? citizenNotes.trim().slice(0, 500) : 'None'}"`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: resolvedMimeType,
              data: cleanBase64,
            },
          },
          { text: prompt },
        ],
      },
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            isCivicIssue: {
              type: Type.BOOLEAN,
              description: 'True only if the photo depicts a real civic infrastructure issue; false if unrelated or non-civic',
            },
            category: {
              type: Type.STRING,
              enum: [
                'pothole',
                'damaged_road',
                'garbage',
                'broken_streetlight',
                'water_leakage',
                'blocked_drainage',
                'unrelated',
              ],
              description: 'Detected classification from the 7 supported classes',
            },
            description: {
              type: Type.STRING,
              description: 'Factual visual description of what is visible in the photograph',
            },
            severity: {
              type: Type.STRING,
              enum: ['Low', 'Medium', 'High', 'Critical'],
              description: 'Estimated physical severity: Low, Medium, High, or Critical',
            },
            confidence: {
              type: Type.NUMBER,
              description: 'Genuine confidence score from 0.0 to 1.0',
            },
            uncertaintyExplanation: {
              type: Type.STRING,
              description: 'Explanation of confidence level and any visual ambiguity',
            },
            isUnclearOrInsufficient: {
              type: Type.BOOLEAN,
              description: 'True if the photo is blurry, dark, obstructed, or lacks sufficient detail',
            },
            clarityNotes: {
              type: Type.STRING,
              description: 'Notes on photographic clarity, lighting, framing, and resolution',
            },
            visualEvidence: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '2-5 concrete visual observations grounded in the image pixels',
            },
            recommendations: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: '2-3 actionable municipal response or safety recommendations',
            },
            detectedHazards: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Specific public safety hazards observable in the image',
            },
            suggestedDepartment: {
              type: Type.STRING,
              description: 'Responsible municipal department',
            },
            estimatedRepairEffort: {
              type: Type.STRING,
              description: 'Estimated crew action and repair timeline',
            },
            summary: {
              type: Type.STRING,
              description: 'Concise 1-2 sentence municipal summary',
            },
            safetyRiskScore: {
              type: Type.INTEGER,
              description: 'Safety risk score 0 to 100',
            },
            trafficDisruptionScore: {
              type: Type.INTEGER,
              description: 'Traffic disruption score 0 to 100',
            },
            healthSanitationRiskScore: {
              type: Type.INTEGER,
              description: 'Health and sanitation risk score 0 to 100',
            },
            priorityReasoning: {
              type: Type.STRING,
              description: 'Transparent reasoning for the priority factors',
            },
          },
          required: [
            'isCivicIssue',
            'category',
            'description',
            'severity',
            'confidence',
            'visualEvidence',
            'recommendations',
          ],
        },
      },
    });

    const rawText = (response.text || '').trim();
    if (!rawText) {
      return res.status(502).json({
        success: false,
        error: 'Gemini Vision returned an empty response. Please retry.',
      });
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return res.status(502).json({
        success: false,
        error: 'Gemini Vision returned malformed JSON that could not be parsed. Please retry.',
      });
    }

    const validDetectedClasses = [
      'pothole',
      'damaged_road',
      'garbage',
      'broken_streetlight',
      'water_leakage',
      'blocked_drainage',
      'unrelated',
    ];
    const detectedIssueType = typeof parsed.category === 'string' ? parsed.category.trim().toLowerCase() : '';
    if (
      typeof parsed.isCivicIssue !== 'boolean' ||
      !validDetectedClasses.includes(detectedIssueType) ||
      typeof parsed.description !== 'string' ||
      !parsed.description.trim() ||
      !['Low', 'Medium', 'High', 'Critical'].includes(parsed.severity) ||
      typeof parsed.confidence !== 'number' ||
      !Number.isFinite(parsed.confidence) ||
      !Array.isArray(parsed.visualEvidence) ||
      parsed.visualEvidence.length === 0 ||
      !Array.isArray(parsed.recommendations) ||
      parsed.recommendations.length === 0
    ) {
      return res.status(502).json({
        success: false,
        error: 'Gemini Vision returned an incomplete analysis structure. Please retry with a clearer photo.',
      });
    }

    const isCivicIssue = parsed.isCivicIssue && detectedIssueType !== 'unrelated';
    const normalizedCat: IssueCategory = isCivicIssue ? normalizeCategory(detectedIssueType) : 'other';
    const validSeverity = parsed.severity as PriorityLevel;
    const confidenceVal = Math.min(1.0, Math.max(0.0, parsed.confidence));

    const evidence = parsed.visualEvidence
      .map((item: unknown) => String(item || '').trim())
      .filter(Boolean);
    const recommendations = parsed.recommendations
      .map((item: unknown) => String(item || '').trim())
      .filter(Boolean);

    const detectedHazards = Array.isArray(parsed.detectedHazards)
      ? parsed.detectedHazards.map((item: unknown) => String(item || '').trim()).filter(Boolean)
      : [];

    const result = {
      isCivicIssue,
      detectedIssueType,
      category: normalizedCat,
      categoryLabel: isCivicIssue
        ? DETECTED_ISSUE_LABELS[detectedIssueType] || CATEGORY_NAMES[normalizedCat]
        : DETECTED_ISSUE_LABELS.unrelated,
      description: parsed.description.trim(),
      severity: validSeverity,
      suggestedSeverity: validSeverity,
      confidence: confidenceVal,
      uncertaintyExplanation:
        typeof parsed.uncertaintyExplanation === 'string' ? parsed.uncertaintyExplanation.trim() : '',
      isUnclearOrInsufficient: Boolean(parsed.isUnclearOrInsufficient),
      clarityNotes: typeof parsed.clarityNotes === 'string' ? parsed.clarityNotes.trim() : '',
      visualEvidence: evidence,
      visualObservations: evidence,
      recommendations,
      detectedHazards:
        detectedHazards.length > 0
          ? detectedHazards
          : isCivicIssue
          ? ['Public right-of-way defect']
          : ['No civic infrastructure hazard detected'],
      suggestedDepartment:
        typeof parsed.suggestedDepartment === 'string' && parsed.suggestedDepartment.trim()
          ? parsed.suggestedDepartment.trim()
          : isCivicIssue
          ? DEPARTMENT_NAMES[normalizedCat]
          : 'Not Applicable (Non-Civic Image)',
      estimatedRepairEffort:
        typeof parsed.estimatedRepairEffort === 'string' && parsed.estimatedRepairEffort.trim()
          ? parsed.estimatedRepairEffort.trim()
          : isCivicIssue
          ? 'Field inspection recommended'
          : 'No municipal dispatch required',
      summary:
        typeof parsed.summary === 'string' && parsed.summary.trim()
          ? parsed.summary.trim()
          : parsed.description.trim(),
      priorityFactors: {
        publicSafetyRisk:
          typeof parsed.safetyRiskScore === 'number' ? Math.min(100, Math.max(0, Math.round(parsed.safetyRiskScore))) : 0,
        trafficDisruption:
          typeof parsed.trafficDisruptionScore === 'number'
            ? Math.min(100, Math.max(0, Math.round(parsed.trafficDisruptionScore)))
            : 0,
        affectedRadiusMeters: validSeverity === 'Critical' ? 600 : validSeverity === 'High' ? 400 : 200,
        healthSanitationRisk:
          typeof parsed.healthSanitationRiskScore === 'number'
            ? Math.min(100, Math.max(0, Math.round(parsed.healthSanitationRiskScore)))
            : 0,
      },
      priorityReasoning:
        typeof parsed.priorityReasoning === 'string' ? parsed.priorityReasoning.trim() : '',
    };

    return res.json({ success: true, analysis: result, model: 'gemini-4-hydrogen' });
  } catch (err: any) {
    const classification = classifyGeminiError(err, process.env.GEMINI_API_KEY);
    logGeminiErrorSecurely({ route: '/api/ai/analyze-issue', classification, err });
    if (classification.isQuotaError) {
      return res.status(503).json({
        success: false,
        errorCode: 'GEMINI_QUOTA_EXHAUSTED',
        quotaExceeded: true,
        error:
          'AI photo analysis is temporarily unavailable due to high usage. You can still select the issue category, add details, and submit your complaint normally.',
      });
    }
    return res.status(503).json({
      success: false,
      errorCode: 'AI_SERVICE_UNAVAILABLE',
      error:
        'AI photo analysis is temporarily unavailable. You can still select the issue category and submit your complaint normally.',
    });
  }
});

// ==========================================
// 2. AI Complaint Assistant (Authenticated)
// ==========================================
app.post('/api/ai/assist-complaint', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { rawDescription, category, locationAddress } = req.body ?? {};

    if (!rawDescription || typeof rawDescription !== 'string' || !rawDescription.trim()) {
      return res.status(400).json({ success: false, error: 'Raw description is required.' });
    }

    if (!ai) {
      return res.status(503).json({
        success: false,
        error: 'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets to use the AI Complaint Assistant.',
      });
    }

    const prompt = `You are the UrbanEye AI Complaint Assistant for Hyderabad Municipal governance.
Transform this citizen grievance into a precise, professional municipal work order summary.
Generate multilingual versions in English, Hindi (हिन्दी), and Telugu (తెలుగు) so local ward engineers and citizens can both understand clearly.

User Input: "${rawDescription.trim().slice(0, 2000)}"
Category: "${category || 'Civic infrastructure'}"
Location: "${locationAddress || 'Hyderabad, Telangana'}"

Respond in JSON with:
1. polishedTitle: Concise, actionable title (e.g. "Severe Pothole Cluster on KPHB Main Road")
2. structuredSummary: 1-2 clear professional sentences summarizing the defect, location, and safety impact
3. summaries:
   - en: English summary
   - hi: Hindi summary in Devanagari script
   - te: Telugu summary in Telugu script
4. recommendedPriority: "Low", "Medium", "High", or "Critical"
5. priorityRationale: 1 sentence justification
6. keyActionItems: Array of 2-3 specific action items for the field team`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            polishedTitle: { type: Type.STRING },
            structuredSummary: { type: Type.STRING },
            summaries: {
              type: Type.OBJECT,
              properties: {
                en: { type: Type.STRING },
                hi: { type: Type.STRING },
                te: { type: Type.STRING },
              },
              required: ['en', 'hi', 'te'],
            },
            recommendedPriority: { type: Type.STRING },
            priorityRationale: { type: Type.STRING },
            keyActionItems: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['polishedTitle', 'structuredSummary', 'summaries', 'recommendedPriority', 'keyActionItems'],
        },
      },
    });

    const parsed = JSON.parse((response.text || '').trim());
    return res.json({ success: true, result: parsed, model: 'gemini-4-hydrogen' });
  } catch (err: any) {
    const classification = classifyGeminiError(err, process.env.GEMINI_API_KEY);
    logGeminiErrorSecurely({ route: '/api/ai/assist-complaint', classification, err });
    if (classification.isQuotaError) {
      return res.status(503).json({
        success: false,
        errorCode: 'GEMINI_QUOTA_EXHAUSTED',
        quotaExceeded: true,
        error:
          'AI writing assistance is temporarily unavailable due to high usage. You can still submit your complaint with your own description.',
      });
    }
    return res.status(503).json({
      success: false,
      errorCode: 'AI_SERVICE_UNAVAILABLE',
      error:
        'AI writing assistance is temporarily unavailable. You can still submit your complaint with your own description.',
    });
  }
});

// ==========================================
// 3. AI Civic Chat Assistant (Strict Grounded RAG + Rate Limiting)
// ==========================================
const chatRateLimitMap = new Map<string, { count: number; resetAt: number }>();
const CHAT_RATE_LIMIT_MAX = 15;
const CHAT_RATE_LIMIT_WINDOW_MS = 60 * 1000;

function checkChatRateLimit(ip: string): {
  allowed: boolean;
  remaining: number;
  retryAfterSec?: number;
} {
  const now = Date.now();

  // Prune stale buckets to prevent unbounded memory growth
  if (chatRateLimitMap.size > 500) {
    for (const [key, val] of chatRateLimitMap.entries()) {
      if (now > val.resetAt) {
        chatRateLimitMap.delete(key);
      }
    }
  }

  const entry = chatRateLimitMap.get(ip);

  if (!entry || now > entry.resetAt) {
    chatRateLimitMap.set(ip, { count: 1, resetAt: now + CHAT_RATE_LIMIT_WINDOW_MS });
    return { allowed: true, remaining: CHAT_RATE_LIMIT_MAX - 1 };
  }

  if (entry.count >= CHAT_RATE_LIMIT_MAX) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  entry.count += 1;
  return { allowed: true, remaining: Math.max(0, CHAT_RATE_LIMIT_MAX - entry.count) };
}

app.post('/api/ai/chat-assistant', async (req: Request, res: Response) => {
  try {
    const clientIp =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket?.remoteAddress ||
      req.ip ||
      'unknown';
    const rateCheck = checkChatRateLimit(clientIp);
    res.setHeader('X-RateLimit-Limit', String(CHAT_RATE_LIMIT_MAX));
    res.setHeader('X-RateLimit-Remaining', String(rateCheck.remaining));

    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSec));
      return res.status(429).json({
        success: false,
        errorCode: 'CHAT_RATE_LIMIT',
        error: `Rate limit exceeded. Please wait ${rateCheck.retryAfterSec}s before sending another message.`,
      });
    }

    const { message, language = 'en' } = req.body ?? {};
    if (typeof message !== 'string') {
      return res.status(400).json({ success: false, error: 'Message must be a text string.' });
    }

    const sanitizedMessage = sanitizeRagQuery(message);
    if (!sanitizedMessage) {
      return res.status(400).json({ success: false, error: 'Message cannot be empty.' });
    }
    if (sanitizedMessage.length > 2000) {
      return res.status(400).json({
        success: false,
        error: 'Message is too long. Please keep your question under 2000 characters.',
      });
    }

    const safeLang = normalizeAssistantLanguage(language);

    if (!ai) {
      console.error('[UrbanEye Gemini API Error] Assistant unavailable: GEMINI_API_KEY is not configured.');
      return res.status(503).json({
        success: false,
        error: FRIENDLY_GENERIC_UNAVAILABLE_MESSAGES[safeLang],
        errorCode: 'AI_ASSISTANT_UNAVAILABLE',
        quotaExceeded: false,
        dailyQuotaExhausted: false,
        language: safeLang,
        localizedMessages: { ...FRIENDLY_GENERIC_UNAVAILABLE_MESSAGES },
      });
    }

    const activeCooldown = getActiveChatQuotaCooldown(process.env.GEMINI_API_KEY);
    if (activeCooldown.active) {
      console.warn('[UrbanEye Quota Guard] Skipping repeated Gemini call while quota cooldown is active.', {
        route: '/api/ai/chat-assistant',
        language: safeLang,
        dailyQuotaExhausted: activeCooldown.isDailyQuota,
        cooldownRemainingSec: activeCooldown.remainingSec,
      });
      return res.status(503).json({
        success: false,
        error: FRIENDLY_QUOTA_MESSAGES[safeLang],
        errorCode: 'GEMINI_QUOTA_EXHAUSTED',
        quotaExceeded: true,
        dailyQuotaExhausted: activeCooldown.isDailyQuota,
        language: safeLang,
        localizedMessages: { ...FRIENDLY_QUOTA_MESSAGES },
      });
    }

    const ragResult = await answerWithStrictRag({
      config: RAG_FIRESTORE_CONFIG,
      ai,
      message: sanitizedMessage,
      language: safeLang,
    });

    return res.json(ragResult);
  } catch (err: any) {
    const safeLang = normalizeAssistantLanguage(req.body?.language);
    const { classification, httpResponse } = buildChatAssistantErrorResponse(
      err,
      safeLang,
      process.env.GEMINI_API_KEY
    );
    logGeminiErrorSecurely({
      route: '/api/ai/chat-assistant',
      language: safeLang,
      classification,
      err,
    });
    if (classification.isQuotaError) {
      recordChatQuotaExhaustion(classification, process.env.GEMINI_API_KEY);
    }
    return res.status(httpResponse.httpStatus).json(httpResponse.body);
  }
});

// ==========================================
// 3b. Admin RAG Knowledge Base Management (Verified Admin Only)
// ==========================================
app.get('/api/admin/rag/documents', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const data = await listRagDocumentsForAdmin(RAG_FIRESTORE_CONFIG, req.idToken!, req.authUser!.uid);
    return res.json({ success: true, ...data });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load RAG knowledge base documents.' });
  }
});

app.post('/api/admin/rag/documents', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!ai) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server. Backend Gemini embedding access is required to ingest knowledge documents.',
      });
    }

    const { title, category, department, source, summary, content, active } = req.body ?? {};
    const result = await ingestRagDocument({
      config: RAG_FIRESTORE_CONFIG,
      ai,
      input: { title, category, department, source, summary, content, active },
      adminUser: {
        uid: req.authUser!.uid,
        name: req.authUser!.name,
        email: req.authUser!.email,
      },
      idToken: req.idToken!,
    });

    return res.status(201).json({ success: true, ...result });
  } catch (err: any) {
    const msg = err?.message || 'Failed to ingest knowledge document.';
    const isValidationError =
      msg.includes('must be') ||
      msg.includes('Invalid') ||
      msg.includes('detected') ||
      msg.includes('exceeds');
    return res.status(isValidationError ? 400 : 500).json({ error: msg });
  }
});

app.patch('/api/admin/rag/documents/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid knowledge document ID format.' });
    }
    const { active } = req.body ?? {};
    if (typeof active !== 'boolean') {
      return res.status(400).json({ error: 'Boolean "active" status is required.' });
    }

    const result = await toggleRagDocumentActive({
      config: RAG_FIRESTORE_CONFIG,
      docId: id,
      active,
      idToken: req.idToken!,
    });
    return res.json({ success: true, ...result });
  } catch (err: any) {
    const msg = err?.message || 'Failed to update knowledge document.';
    return res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

app.delete('/api/admin/rag/documents/:id', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid knowledge document ID format.' });
    }

    const result = await deleteRagDocument({
      config: RAG_FIRESTORE_CONFIG,
      docId: id,
      idToken: req.idToken!,
    });
    return res.json({ success: true, ...result });
  } catch (err: any) {
    const msg = err?.message || 'Failed to delete knowledge document.';
    return res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

app.post('/api/admin/rag/calibrate', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { relevantQueries, irrelevantQueries, applyThreshold, manualThreshold } = req.body ?? {};
    if (typeof manualThreshold !== 'number' && !ai) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server. Live embedding calibration requires Gemini backend access.',
      });
    }

    const report = await calibrateRagThreshold({
      config: RAG_FIRESTORE_CONFIG,
      ai: ai as GoogleGenAI,
      relevantQueries,
      irrelevantQueries,
      applyThreshold: applyThreshold !== false,
      manualThreshold,
      adminUser: {
        uid: req.authUser!.uid,
        name: req.authUser!.name,
        email: req.authUser!.email,
      },
      idToken: req.idToken!,
    });
    return res.json({ success: true, data: report });
  } catch (err: any) {
    const msg = err?.message || 'Failed to calibrate RAG similarity threshold.';
    return res.status(msg.includes('Cannot calibrate') ? 400 : 500).json({ error: msg });
  }
});

app.post('/api/admin/rag/e2e-suite', requireAuth, requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    if (!ai) {
      return res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server. Live E2E RAG validation requires Gemini backend access.',
      });
    }

    const report = await runRagE2eValidationSuite({
      config: RAG_FIRESTORE_CONFIG,
      ai,
    });
    return res.json({ success: true, data: report });
  } catch (err: any) {
    const msg = err?.message || 'Failed to execute end-to-end RAG validation suite.';
    return res.status(msg.includes('Cannot run E2E') ? 400 : 500).json({ error: msg });
  }
});

// ==========================================
// 4. Complaints REST API (Firestore-Backed, Firebase Auth & RBAC Enforced)
// ==========================================

// GET /api/complaints (Authenticated: Admins get all, Officers get strictly assigned, Citizens get strictly own)
app.get('/api/complaints', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const uid = req.authUser!.uid;
    const idToken = req.idToken!;
    const isVerifiedAdmin = await verifyAdminRegistry(uid, idToken);
    const officerProfile = !isVerifiedAdmin ? await verifyOfficerRegistry(uid, idToken) : null;
    const scopedRole: 'admin' | 'officer' | 'citizen' = isVerifiedAdmin
      ? 'admin'
      : officerProfile
      ? 'officer'
      : 'citizen';

    let results = await firestoreListComplaints(uid, scopedRole, idToken);

    const { category, status, severity, zone, search } = req.query;

    if (category && typeof category === 'string' && category !== 'all') {
      results = results.filter((c) => c.category === category);
    }

    if (status && typeof status === 'string' && status !== 'all') {
      results = results.filter((c) => c.status === status);
    }

    if (severity && typeof severity === 'string' && severity !== 'all') {
      results = results.filter((c) => c.priorityScore?.level === severity);
    }

    if (zone && typeof zone === 'string' && zone !== 'all') {
      results = results.filter((c) => c.location?.wardZone?.includes(zone));
    }

    if (search && typeof search === 'string') {
      const q = search.toLowerCase();
      results = results.filter(
        (c) =>
          c.id?.toLowerCase().includes(q) ||
          c.title?.toLowerCase().includes(q) ||
          c.description?.toLowerCase().includes(q) ||
          c.location?.address?.toLowerCase().includes(q) ||
          c.location?.wardZone?.toLowerCase().includes(q)
      );
    }

    results.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return res.json({ success: true, count: results.length, data: results });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load complaints from Firestore.' });
  }
});

// GET /api/complaints/:id (Authenticated: Citizen owner, Assigned Officer, or Verified Admin only)
app.get('/api/complaints/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid complaint ID format.' });
    }

    const uid = req.authUser!.uid;
    const idToken = req.idToken!;
    const result = await firestoreGetDoc<Complaint>(`complaints/${encodeURIComponent(id)}`, idToken);

    if (result.status === 403) {
      return res.status(403).json({ error: 'Forbidden: You do not have permission to access this complaint.' });
    }
    if (!result.exists || !result.data) {
      return res.status(404).json({ error: 'Complaint not found with ID ' + id });
    }

    const isVerifiedAdmin = await verifyAdminRegistry(uid, idToken);
    const officerProfile = !isVerifiedAdmin ? await verifyOfficerRegistry(uid, idToken) : null;
    const isAssignedOfficer = Boolean(officerProfile && result.data.assignedOfficer?.uid === uid);

    if (!isVerifiedAdmin && !isAssignedOfficer && result.data.citizenId !== uid) {
      return res.status(403).json({ error: 'Forbidden: You do not have permission to view this complaint.' });
    }

    return res.json({ success: true, data: result.data });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load complaint details.' });
  }
});

// POST /api/complaints (Authenticated Citizen: writes directly to Firestore under caller UID)
app.post('/api/complaints', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const uid = req.authUser!.uid;
    const idToken = req.idToken!;
    const body = req.body ?? {};

    if (!body.title || !body.category || !body.location || !body.imageUrl) {
      return res.status(400).json({ error: 'Missing required complaint fields (title, category, location, imageUrl).' });
    }

    if (typeof body.imageUrl !== 'string' || body.imageUrl.startsWith('data:') || body.imageUrl.length > 1024) {
      return res.status(400).json({
        error: 'Invalid imageUrl. Base64 images cannot be stored in Firestore; upload image to Firebase Storage first.',
      });
    }

    const loc = body.location;
    if (
      !loc ||
      typeof loc !== 'object' ||
      typeof loc.lat !== 'number' ||
      typeof loc.lng !== 'number' ||
      !Number.isFinite(loc.lat) ||
      !Number.isFinite(loc.lng) ||
      typeof loc.address !== 'string' ||
      !loc.address.trim() ||
      typeof loc.wardZone !== 'string' ||
      !loc.wardZone.trim()
    ) {
      return res.status(400).json({
        error: 'Valid location details (lat, lng, address, wardZone) are required.',
      });
    }

    const cleanLocation = {
      lat: loc.lat,
      lng: loc.lng,
      address: loc.address.trim().slice(0, 300),
      wardZone: loc.wardZone.trim().slice(0, 150),
      ...(typeof loc.landmark === 'string' && loc.landmark.trim()
        ? { landmark: loc.landmark.trim().slice(0, 150) }
        : {}),
    };

    const year = new Date().getFullYear();
    const uniqueSuffix = globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase();
    const newId = `HYD-${year}-${uniqueSuffix}`;
    const now = new Date().toISOString();
    const actorName = (req.authUser!.name || body.citizenName || 'Verified Citizen').slice(0, 128);

    if (
      !body.aiAnalysis ||
      body.aiAnalysis.isCivicIssue !== true ||
      typeof body.aiAnalysis.confidence !== 'number'
    ) {
      return res.status(400).json({
        error: 'Verified Gemini AI visual analysis of a civic issue is required before submitting a complaint.',
      });
    }

    const newComplaint: Complaint = {
      id: newId,
      title: String(body.title).trim().slice(0, 200),
      category: body.category,
      description: String(body.description || body.title).slice(0, 2000),
      aiSummary: String(body.aiSummary || body.description || body.title).slice(0, 1000),
      multilingualSummaries: body.multilingualSummaries || {
        en: String(body.aiSummary || body.description || body.title).slice(0, 1000),
      },
      imageUrl: body.imageUrl,
      location: cleanLocation,
      aiAnalysis: body.aiAnalysis,
      priorityScore:
        body.priorityScore ||
        calculateIntelligentPriority({
          complaintId: newId,
          category: body.category as IssueCategory,
          physicalSeverity: (body.aiAnalysis?.suggestedSeverity || body.aiAnalysis?.severity || 'Medium') as PriorityLevel,
          hazards: body.aiAnalysis?.detectedHazards || ['Public safety transit disruption'],
          location: cleanLocation,
          aiAnalysis: body.aiAnalysis,
        }),
      status: 'Submitted',
      statusHistory: [
        {
          status: 'Submitted',
          timestamp: now,
          updatedBy: actorName,
          notes: 'Complaint registered successfully on UrbanEye AI platform.',
        },
      ],
      citizenId: uid,
      citizenName: actorName,
      ...(req.authUser!.email ? { citizenEmail: String(req.authUser!.email).slice(0, 128) } : {}),
      createdAt: now,
      updatedAt: now,
      isSampleData: false,
    };

    await firestoreCreateDoc('complaints', newId, newComplaint, idToken);
    await firestoreCreateDoc(
      `complaints/${encodeURIComponent(newId)}/status_history`,
      'initial',
      {
        status: 'Submitted',
        timestamp: now,
        updatedBy: actorName,
        notes: 'Complaint registered successfully.',
      },
      idToken
    );

    await firestoreCreateDoc(
      'complaint_geo_index',
      newId,
      {
        id: newId,
        title: newComplaint.title,
        category: newComplaint.category,
        status: 'Submitted',
        lat: cleanLocation.lat,
        lng: cleanLocation.lng,
        address: cleanLocation.address,
        wardZone: cleanLocation.wardZone,
        createdAt: now,
        updatedAt: now,
      },
      idToken
    );

    const submissionNotif = buildSubmissionNotification(newComplaint, now);
    if (submissionNotif) {
      await firestoreCreateDoc('notifications', submissionNotif.id, submissionNotif, idToken);
    }

    const emailDispatch = await executeEmailDispatchLifecycle({
      action: 'submission',
      complaint: newComplaint,
      transitionKey: now,
      triggeredByUid: uid,
      idToken,
      callerIsAdmin: false,
      appBaseUrl: resolveAppBaseUrl(getRequestOrigin(req)),
    }).catch((err: any) => ({
      configured: false,
      provider: 'unconfigured',
      message: err?.message || 'Email dispatch failed.',
      results: [],
    }));

    return res.status(201).json({ success: true, data: newComplaint, emailDispatch });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to register complaint in Firestore.' });
  }
});

// PATCH /api/complaints/:id/override-priority (Verified Admin Only)
app.patch(
  '/api/complaints/:id/override-priority',
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
        return res.status(400).json({ error: 'Invalid complaint ID format.' });
      }

      const { newPriority, reason, adminName } = req.body ?? {};
      if (!newPriority || !['Low', 'Medium', 'High', 'Critical'].includes(newPriority)) {
        return res.status(400).json({ error: 'Valid priority (Low, Medium, High, Critical) is required.' });
      }
      if (!reason || typeof reason !== 'string' || reason.trim().length < 5) {
        return res.status(400).json({
          error: 'A recorded administrative reason (at least 5 characters) is mandatory for priority override.',
        });
      }

      const idToken = req.idToken!;
      const docPath = `complaints/${encodeURIComponent(id)}`;
      const existingRes = await firestoreGetDoc<Complaint>(docPath, idToken);
      if (!existingRes.exists || !existingRes.data) {
        return res.status(404).json({ error: 'Complaint not found with ID ' + id });
      }

      const existing = existingRes.data;
      const now = new Date().toISOString();
      const actorName = String(adminName || req.authUser!.name || 'Municipal Administrator').slice(0, 128);
      const cleanReason = reason.trim().slice(0, 1000);

      const originalPriority = existing.priorityScore.override
        ? existing.priorityScore.override.originalPriority
        : existing.priorityScore.level;
      const originalScore = existing.priorityScore.override
        ? existing.priorityScore.override.originalScore
        : existing.priorityScore.score;

      const overrideData: PriorityOverride = {
        overridden: true,
        originalPriority,
        originalScore,
        newPriority: newPriority as PriorityLevel,
        reason: cleanReason,
        overriddenBy: actorName,
        overriddenAt: now,
      };

      const updatedPriorityScore = {
        ...existing.priorityScore,
        level: newPriority as PriorityLevel,
        override: overrideData,
      };

      const historyEntry = {
        status: existing.status,
        timestamp: now,
        updatedBy: actorName,
        notes: `Priority overridden from ${originalPriority} to ${newPriority}. Justification: ${cleanReason}`.slice(0, 1000),
      };
      const updatedHistory = [...(existing.statusHistory || []), historyEntry];

      await firestorePatchDoc(
        docPath,
        {
          priorityScore: updatedPriorityScore,
          priorityOverride: overrideData,
          statusHistory: updatedHistory,
          updatedAt: now,
        },
        ['priorityScore', 'priorityOverride', 'statusHistory', 'updatedAt'],
        idToken
      );

      const historyId = `hist_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      await firestoreCreateDoc(`${docPath}/status_history`, historyId, historyEntry, idToken);

      const priorityNotif = buildPriorityOverrideNotification({
        existing,
        newPriority: newPriority as PriorityLevel,
        reason: cleanReason,
        actorName,
        updatedAt: now,
      });
      if (priorityNotif) {
        await firestoreCreateDoc('notifications', priorityNotif.id, priorityNotif, idToken);
      }

      const updated: Complaint = {
        ...existing,
        priorityScore: updatedPriorityScore,
        priorityOverride: overrideData,
        statusHistory: updatedHistory,
        updatedAt: now,
      };

      return res.json({ success: true, data: updated });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to override priority.' });
    }
  }
);

// PATCH /api/complaints/:id/status (Verified Admin Only - Dispatch, Reassignment & Status Transitions)
app.patch(
  '/api/complaints/:id/status',
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
        return res.status(400).json({ error: 'Invalid complaint ID format.' });
      }

      const { status, notes, updatedBy, assignedOfficer } = req.body ?? {};
      const validStatuses: ComplaintStatus[] = ['Submitted', 'Under Review', 'Assigned', 'In Progress', 'Resolved'];
      if (!status || !validStatuses.includes(status)) {
        return res.status(400).json({
          error: 'Valid status (Submitted, Under Review, Assigned, In Progress, Resolved) is required.',
        });
      }

      const idToken = req.idToken!;
      const docPath = `complaints/${encodeURIComponent(id)}`;
      const existingRes = await firestoreGetDoc<Complaint>(docPath, idToken);
      if (!existingRes.exists || !existingRes.data) {
        return res.status(404).json({ error: 'Complaint not found.' });
      }

      const existing = existingRes.data;
      const now = new Date().toISOString();
      const actorName = String(updatedBy || req.authUser!.name || 'Municipal Authority Officer').slice(0, 128);
      const cleanNotes = String(notes || `Status transitioned to ${status}`).slice(0, 1000);

      let normalizedOfficer: AssignedOfficerInfo | undefined;
      if (assignedOfficer && typeof assignedOfficer === 'object') {
        normalizedOfficer = {
          ...(typeof assignedOfficer.uid === 'string' && assignedOfficer.uid.trim()
            ? { uid: assignedOfficer.uid.trim().slice(0, 128) }
            : {}),
          name: String(assignedOfficer.name || 'Assigned Field Officer').trim().slice(0, 128),
          ...(typeof assignedOfficer.email === 'string' && assignedOfficer.email.trim()
            ? { email: assignedOfficer.email.trim().toLowerCase().slice(0, 128) }
            : {}),
          department: String(assignedOfficer.department || 'Other Civic Services').trim().slice(0, 150),
          designation: String(assignedOfficer.designation || 'Municipal Field Officer').trim().slice(0, 128),
          assignedAt: now,
          assignedBy: actorName,
        };
      }

      const isReassignment = Boolean(
        normalizedOfficer &&
          (normalizedOfficer.uid !== existing.assignedOfficer?.uid ||
            normalizedOfficer.name !== existing.assignedOfficer?.name ||
            normalizedOfficer.department !== existing.assignedOfficer?.department)
      );

      const historyEntry: StatusHistoryEntry = {
        status: status as ComplaintStatus,
        timestamp: now,
        updatedBy: actorName,
        notes: cleanNotes,
        ...(normalizedOfficer?.department ? { department: normalizedOfficer.department } : {}),
        ...(normalizedOfficer?.name ? { assignedOfficerName: normalizedOfficer.name } : {}),
        actionType: isReassignment || status === 'Assigned' ? 'assignment' : 'status_change',
      };
      const updatedHistory = [...(existing.statusHistory || []), historyEntry];

      const patchPayload: Record<string, any> = {
        status,
        statusHistory: updatedHistory,
        updatedAt: now,
      };
      const updateMask = ['status', 'statusHistory', 'updatedAt'];

      if (normalizedOfficer) {
        patchPayload.assignedOfficer = normalizedOfficer;
        updateMask.push('assignedOfficer');
      }

      await firestorePatchDoc(docPath, patchPayload, updateMask, idToken);

      const historyId = `hist_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      await firestoreCreateDoc(`${docPath}/status_history`, historyId, historyEntry, idToken);

      try {
        const geoRes = await firestoreGetDoc(`complaint_geo_index/${encodeURIComponent(id)}`, idToken);
        if (geoRes.exists) {
          await firestorePatchDoc(
            `complaint_geo_index/${encodeURIComponent(id)}`,
            { status, updatedAt: now },
            ['status', 'updatedAt'],
            idToken
          );
        }
      } catch {
        // Non-blocking geo index update
      }

      const lifecycleNotifs = buildStatusUpdateNotifications({
        existing,
        newStatus: status as ComplaintStatus,
        assignedOfficer: normalizedOfficer || existing.assignedOfficer,
        notes: cleanNotes,
        updatedAt: now,
      });
      if (lifecycleNotifs.length > 0) {
        await Promise.all(
          lifecycleNotifs.map((notif) => firestoreCreateDoc('notifications', notif.id, notif, idToken))
        );
      }

      const updated: Complaint = {
        ...existing,
        status,
        statusHistory: updatedHistory,
        assignedOfficer: normalizedOfficer || existing.assignedOfficer,
        updatedAt: now,
      };

      const emailDispatch = await executeEmailDispatchLifecycle({
        action: 'admin_status_update',
        complaint: updated,
        isReassignment: isReassignment && Boolean(existing.assignedOfficer),
        transitionKey: now,
        notes: cleanNotes,
        triggeredByUid: req.authUser!.uid,
        idToken,
        callerIsAdmin: true,
        appBaseUrl: resolveAppBaseUrl(getRequestOrigin(req)),
      }).catch((err: any) => ({
        configured: false,
        provider: 'unconfigured',
        message: err?.message || 'Email dispatch failed.',
        results: [],
      }));

      return res.json({ success: true, data: updated, emailDispatch });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update complaint status.' });
    }
  }
);

// PATCH /api/complaints/:id/officer-status (Assigned Verified Officer OR Admin - Field Progress & Resolution)
app.patch(
  '/api/complaints/:id/officer-status',
  requireAuth,
  requireOfficerOrAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { id } = req.params;
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
        return res.status(400).json({ error: 'Invalid complaint ID format.' });
      }

      const { status, notes, completionPhotoUrl } = req.body ?? {};
      if (!status || !['Assigned', 'In Progress', 'Resolved'].includes(status)) {
        return res.status(400).json({ error: 'Valid officer status (Assigned, In Progress, Resolved) is required.' });
      }

      const cleanNotes = typeof notes === 'string' ? notes.trim().slice(0, 1000) : '';
      if (status === 'Resolved' && cleanNotes.length < 5) {
        return res.status(400).json({
          error: 'Resolution notes (at least 5 characters) are mandatory when marking a complaint Resolved.',
        });
      }

      if (completionPhotoUrl !== undefined && completionPhotoUrl !== null && completionPhotoUrl !== '') {
        if (
          typeof completionPhotoUrl !== 'string' ||
          completionPhotoUrl.startsWith('data:') ||
          completionPhotoUrl.length > 1024
        ) {
          return res.status(400).json({
            error: 'Completion photo must be stored in Firebase Storage (HTTPS URL only; base64 is not allowed).',
          });
        }
      }

      const uid = req.authUser!.uid;
      const idToken = req.idToken!;
      const docPath = `complaints/${encodeURIComponent(id)}`;
      const existingRes = await firestoreGetDoc<Complaint>(docPath, idToken);
      if (existingRes.status === 403) {
        return res.status(403).json({ error: 'Forbidden: You do not have access to this complaint.' });
      }
      if (!existingRes.exists || !existingRes.data) {
        return res.status(404).json({ error: 'Complaint not found.' });
      }

      const existing = existingRes.data;
      if (!req.isAdmin && existing.assignedOfficer?.uid !== uid) {
        return res.status(403).json({
          error: 'Forbidden: Officers can only update complaints assigned directly to their verified account.',
        });
      }

      const now = new Date().toISOString();
      const actorName = String(
        req.officerProfile?.name || req.authUser!.name || 'Municipal Field Officer'
      ).slice(0, 128);
      const effectiveNotes = cleanNotes || `Field work status updated to ${status} by ${actorName}`;
      const cleanPhotoUrl =
        typeof completionPhotoUrl === 'string' && completionPhotoUrl.trim() ? completionPhotoUrl.trim() : undefined;

      const resolutionDetails: ResolutionDetails | undefined =
        status === 'Resolved'
          ? {
              notes: cleanNotes,
              ...(cleanPhotoUrl ? { photoUrl: cleanPhotoUrl } : {}),
              resolvedBy: actorName,
              resolvedByUid: uid,
              resolvedAt: now,
            }
          : existing.resolutionDetails;

      const historyEntry: StatusHistoryEntry = {
        status,
        timestamp: now,
        updatedBy: actorName,
        notes: effectiveNotes,
        ...(cleanPhotoUrl ? { photoUrl: cleanPhotoUrl } : {}),
        ...(existing.assignedOfficer?.department ? { department: existing.assignedOfficer.department } : {}),
        ...(existing.assignedOfficer?.name ? { assignedOfficerName: existing.assignedOfficer.name } : {}),
        actionType: 'status_change',
      };
      const updatedHistory = [...(existing.statusHistory || []), historyEntry];

      const patchPayload: Record<string, any> = {
        status,
        statusHistory: updatedHistory,
        updatedAt: now,
      };
      const updateMask = ['status', 'statusHistory', 'updatedAt'];
      if (resolutionDetails) {
        patchPayload.resolutionDetails = resolutionDetails;
        updateMask.push('resolutionDetails');
      }

      await firestorePatchDoc(docPath, patchPayload, updateMask, idToken);

      const historyId = `hist_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
      await firestoreCreateDoc(`${docPath}/status_history`, historyId, historyEntry, idToken);

      try {
        const geoRes = await firestoreGetDoc(`complaint_geo_index/${encodeURIComponent(id)}`, idToken);
        if (geoRes.exists) {
          await firestorePatchDoc(
            `complaint_geo_index/${encodeURIComponent(id)}`,
            { status, updatedAt: now },
            ['status', 'updatedAt'],
            idToken
          );
        }
      } catch {
        // Non-blocking geo index sync
      }

      const lifecycleNotifs = buildStatusUpdateNotifications({
        existing,
        newStatus: status,
        assignedOfficer: existing.assignedOfficer,
        notes: effectiveNotes,
        updatedAt: now,
      });
      if (lifecycleNotifs.length > 0) {
        await Promise.all(
          lifecycleNotifs.map((notif) => firestoreCreateDoc('notifications', notif.id, notif, idToken))
        );
      }

      const updated: Complaint = {
        ...existing,
        status,
        statusHistory: updatedHistory,
        ...(resolutionDetails ? { resolutionDetails } : {}),
        updatedAt: now,
      };

      const emailDispatch = await executeEmailDispatchLifecycle({
        action: 'officer_work_status',
        complaint: updated,
        transitionKey: now,
        notes: effectiveNotes,
        triggeredByUid: uid,
        idToken,
        callerIsAdmin: Boolean(req.isAdmin),
        appBaseUrl: resolveAppBaseUrl(getRequestOrigin(req)),
      }).catch((err: any) => ({
        configured: false,
        provider: 'unconfigured',
        message: err?.message || 'Email dispatch failed.',
        results: [],
      }));

      return res.json({ success: true, data: updated, emailDispatch });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to update officer work status.' });
    }
  }
);

// ==========================================
// 4b. In-App Notifications API (Authenticated, Recipient-Scoped)
// ==========================================
app.get('/api/notifications', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const items = await firestoreListNotifications(req.authUser!.uid, req.idToken!);
    return res.json({ success: true, count: items.length, data: items });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load notifications from Firestore.' });
  }
});

app.patch('/api/notifications/:id/read', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      return res.status(400).json({ error: 'Invalid notification ID format.' });
    }

    const uid = req.authUser!.uid;
    const idToken = req.idToken!;
    const docPath = `notifications/${encodeURIComponent(id)}`;
    const existingRes = await firestoreGetDoc<AppNotification>(docPath, idToken);
    if (existingRes.status === 403) {
      return res.status(403).json({ error: 'Forbidden: You cannot modify another user’s notification.' });
    }
    if (!existingRes.exists || !existingRes.data) {
      return res.status(404).json({ error: 'Notification not found.' });
    }

    const isVerifiedAdmin = await verifyAdminRegistry(uid, idToken);
    if (!isVerifiedAdmin && existingRes.data.recipientId !== uid) {
      return res.status(403).json({ error: 'Forbidden: You cannot modify another user’s notification.' });
    }

    await firestorePatchDoc(docPath, { read: true }, ['read'], idToken);
    return res.json({ success: true, data: { ...existingRes.data, read: true } });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to mark notification as read.' });
  }
});

// ==========================================
// 4b-ii. Transactional Email Dispatch & Admin Audit API
// ==========================================
app.post(
  '/api/notifications/email/dispatch',
  requireAuth,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { complaintId, action, isReassignment, transitionKey, notes } = req.body ?? {};
      if (!complaintId || typeof complaintId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(complaintId)) {
        return res.status(400).json({ error: 'Valid complaintId is required.' });
      }
      if (!['submission', 'admin_status_update', 'officer_work_status'].includes(action)) {
        return res.status(400).json({ error: 'Valid email dispatch action is required.' });
      }

      const uid = req.authUser!.uid;
      const idToken = req.idToken!;
      const docPath = `complaints/${encodeURIComponent(complaintId)}`;
      const complaintRes = await firestoreGetDoc<Complaint>(docPath, idToken);
      if (complaintRes.status === 403) {
        return res.status(403).json({ error: 'Forbidden: You do not have permission to access this complaint.' });
      }
      if (!complaintRes.exists || !complaintRes.data) {
        return res.status(404).json({ error: 'Complaint record not found in Cloud Firestore.' });
      }

      const complaint = complaintRes.data;
      const isVerifiedAdmin = await verifyAdminRegistry(uid, idToken);

      if (action === 'submission') {
        if (!isVerifiedAdmin && complaint.citizenId !== uid) {
          return res.status(403).json({ error: 'Forbidden: Only the submitting citizen can dispatch submission alerts.' });
        }
      } else if (action === 'admin_status_update') {
        if (!isVerifiedAdmin) {
          return res.status(403).json({ error: 'Forbidden: Only verified administrators can dispatch assignment alerts.' });
        }
      } else if (action === 'officer_work_status') {
        if (!isVerifiedAdmin) {
          const officer = await verifyOfficerRegistry(uid, idToken);
          if (!officer || complaint.assignedOfficer?.uid !== uid) {
            return res.status(403).json({ error: 'Forbidden: Only the assigned field officer can dispatch work progress alerts.' });
          }
        }
      }

      const latestHistory =
        Array.isArray(complaint.statusHistory) && complaint.statusHistory.length > 0
          ? complaint.statusHistory[complaint.statusHistory.length - 1]
          : undefined;
      const cleanTransitionKey =
        typeof transitionKey === 'string' && transitionKey.trim()
          ? transitionKey.trim().slice(0, 80)
          : latestHistory?.timestamp || complaint.updatedAt || complaint.createdAt;

      const outcome = await executeEmailDispatchLifecycle({
        action,
        complaint,
        isReassignment: Boolean(isReassignment),
        transitionKey: cleanTransitionKey,
        notes: typeof notes === 'string' ? notes.trim().slice(0, 1000) : latestHistory?.notes,
        triggeredByUid: uid,
        idToken,
        callerIsAdmin: isVerifiedAdmin,
        appBaseUrl: resolveAppBaseUrl(getRequestOrigin(req)),
      });

      return res.json({
        success: true,
        configured: outcome.configured,
        provider: outcome.provider,
        message: outcome.message,
        results: outcome.results,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to dispatch transactional email.' });
    }
  }
);

app.get(
  '/api/admin/email-status',
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const adminTargets = await resolveAdminRecipientTargets(req.idToken!, true);
      const status = getEmailProviderConfigStatus(
        resolveAppBaseUrl(getRequestOrigin(req)),
        adminTargets.map((t) => t.email)
      );
      return res.json({ success: true, data: status });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to inspect email provider status.' });
    }
  }
);

app.get(
  '/api/admin/email-logs',
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const logs = await firestoreListCollection<EmailDeliveryLog>('email_logs', req.idToken!);
      logs.sort(
        (a, b) =>
          new Date(b.updatedAt || b.timestamp).getTime() -
          new Date(a.updatedAt || a.timestamp).getTime()
      );
      return res.json({ success: true, count: logs.length, data: logs });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load email delivery logs from Firestore.' });
    }
  }
);

app.post(
  '/api/admin/email-test',
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const rawTarget =
        typeof req.body?.recipientEmail === 'string' && req.body.recipientEmail.trim()
          ? req.body.recipientEmail.trim()
          : req.authUser!.email || '';

      if (!isValidEmailAddress(rawTarget)) {
        return res.status(400).json({ error: 'A valid recipient email address is required.' });
      }

      const outcome = await sendAdminTestEmail({
        recipientEmail: rawTarget,
        adminUser: req.authUser!,
        idToken: req.idToken!,
        appBaseUrl: resolveAppBaseUrl(getRequestOrigin(req)),
        firestore: firestoreEmailAdapter,
      });

      return res.json({
        success: outcome.log.deliveryStatus === 'sent',
        configured: outcome.configured,
        provider: outcome.provider,
        message: outcome.message,
        data: outcome.log,
      });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to execute test email check.' });
    }
  }
);

// ==========================================
// 4c. Municipal Staff Directory API (Verified Admin Only)
// ==========================================
app.get('/api/admin/users', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const users = await firestoreListCollection<RegisteredUserSummary>('users', req.idToken!);
    return res.json({ success: true, count: users.length, data: users });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load verified user accounts.' });
  }
});

app.get('/api/admin/officers', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const officers = await firestoreListCollection<MunicipalOfficer>('officers', req.idToken!);
    return res.json({ success: true, count: officers.length, data: officers });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to load municipal staff directory.' });
  }
});

app.post(
  '/api/admin/officers/resolve-account',
  requireAuth,
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      if (!email) {
        return res.status(400).json({ error: 'Email address is required.' });
      }

      const users = await firestoreListCollection<RegisteredUserSummary>('users', req.idToken!);
      const fsUser = users.find((u) => (u.email || '').trim().toLowerCase() === email);
      if (fsUser) {
        return res.json({
          success: true,
          data: {
            uid: fsUser.id,
            email: fsUser.email.toLowerCase(),
            name: fsUser.name,
            emailVerified: true,
          },
        });
      }

      try {
        const fbUser = await adminAuth.getUserByEmail(email);
        if (!fbUser.emailVerified) {
          return res.status(400).json({
            error: 'That account email is not verified. Field officers must have a verified Google account.',
          });
        }
        return res.json({
          success: true,
          data: {
            uid: fbUser.uid,
            email: (fbUser.email || email).toLowerCase(),
            name: fbUser.displayName || email,
            emailVerified: true,
          },
        });
      } catch {
        return res.status(404).json({
          error: `No verified Google account found for "${email}". Ask the officer to sign in once on UrbanEye AI first.`,
        });
      }
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to verify officer account.' });
    }
  }
);

app.post('/api/admin/officers', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { uid, email, name, department, designation, wardZone, phone } = req.body ?? {};
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const cleanName = typeof name === 'string' ? name.trim().slice(0, 100) : '';
    const cleanDesignation = typeof designation === 'string' ? designation.trim().slice(0, 128) : '';

    if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: 'A valid verified email address is required.' });
    }
    if (cleanName.length < 2) {
      return res.status(400).json({ error: 'Officer full name (at least 2 characters) is required.' });
    }
    if (!department || !MUNICIPAL_DEPARTMENTS.includes(department)) {
      return res.status(400).json({ error: 'A valid municipal department is required.' });
    }
    if (!cleanDesignation) {
      return res.status(400).json({ error: 'Officer designation is required.' });
    }

    let resolvedUid = typeof uid === 'string' ? uid.trim() : '';
    if (!resolvedUid) {
      const users = await firestoreListCollection<RegisteredUserSummary>('users', req.idToken!);
      const matched = users.find((u) => (u.email || '').trim().toLowerCase() === normalizedEmail);
      if (matched) {
        resolvedUid = matched.id;
      } else {
        try {
          const fbUser = await adminAuth.getUserByEmail(normalizedEmail);
          if (fbUser.emailVerified) {
            resolvedUid = fbUser.uid;
          }
        } catch {
          // Resolved below
        }
      }
    }

    if (!resolvedUid) {
      return res.status(400).json({
        error: `No verified Google account found for "${normalizedEmail}". Have the officer sign in with Google once first.`,
      });
    }

    const now = new Date().toISOString();
    const existingRes = await firestoreGetDoc<MunicipalOfficer>(
      `officers/${encodeURIComponent(resolvedUid)}`,
      req.idToken!
    );
    const existingData = existingRes.exists ? existingRes.data : null;

    const record: MunicipalOfficer = {
      uid: resolvedUid,
      email: normalizedEmail.slice(0, 128),
      emailVerified: true,
      name: cleanName,
      department: department as MunicipalDepartment,
      designation: cleanDesignation,
      ...(typeof wardZone === 'string' && wardZone.trim() ? { wardZone: wardZone.trim().slice(0, 150) } : {}),
      ...(typeof phone === 'string' && phone.trim() ? { phone: phone.trim().slice(0, 30) } : {}),
      active: existingData ? existingData.active : true,
      registeredBy: String(req.authUser!.name || req.authUser!.email || 'Municipal Admin').slice(0, 128),
      registeredByUid: req.authUser!.uid,
      createdAt: existingData?.createdAt || now,
      updatedAt: now,
    };

    await firestoreSetDoc(`officers/${encodeURIComponent(resolvedUid)}`, record, req.idToken!);
    return res.status(existingData ? 200 : 201).json({ success: true, data: record });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to register field officer.' });
  }
});

app.patch('/api/admin/officers/:uid', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { uid } = req.params;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      return res.status(400).json({ error: 'Invalid officer UID.' });
    }

    const docPath = `officers/${encodeURIComponent(uid)}`;
    const existingRes = await firestoreGetDoc<MunicipalOfficer>(docPath, req.idToken!);
    if (!existingRes.exists || !existingRes.data) {
      return res.status(404).json({ error: 'Officer record not found.' });
    }

    const existing = existingRes.data;
    const { name, department, designation, wardZone, phone, active } = req.body ?? {};
    const nextDept = department ?? existing.department;
    if (!MUNICIPAL_DEPARTMENTS.includes(nextDept)) {
      return res.status(400).json({ error: 'Invalid municipal department.' });
    }

    const now = new Date().toISOString();
    const updated: MunicipalOfficer = {
      ...existing,
      name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : existing.name,
      department: nextDept,
      designation:
        typeof designation === 'string' && designation.trim() ? designation.trim().slice(0, 128) : existing.designation,
      ...(typeof wardZone === 'string' && wardZone.trim()
        ? { wardZone: wardZone.trim().slice(0, 150) }
        : existing.wardZone
        ? { wardZone: existing.wardZone }
        : {}),
      ...(typeof phone === 'string' && phone.trim()
        ? { phone: phone.trim().slice(0, 30) }
        : existing.phone
        ? { phone: existing.phone }
        : {}),
      active: typeof active === 'boolean' ? active : existing.active,
      updatedAt: now,
    };

    await firestoreSetDoc(docPath, updated, req.idToken!);
    return res.json({ success: true, data: updated });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to update officer.' });
  }
});

app.delete('/api/admin/officers/:uid', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { uid } = req.params;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
      return res.status(400).json({ error: 'Invalid officer UID.' });
    }

    await firestoreDeleteDoc(`officers/${encodeURIComponent(uid)}`, req.idToken!);
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to remove officer.' });
  }
});

// ==========================================
// 5. Analytics & Hotspots API (Verified Admin Only, Real Firestore Data)
// ==========================================
app.get('/api/analytics', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const allRecords = await firestoreListComplaints(req.authUser!.uid, 'admin', req.idToken!);
    const records = allRecords.filter((c) => c.isSampleData !== true);
    const sampleRecordsExcluded = allRecords.length - records.length;

    const total = records.length;
    const submitted = records.filter((c) => c.status === 'Submitted').length;
    const underReview = records.filter((c) => c.status === 'Under Review').length;
    const inProgress = records.filter((c) => c.status === 'In Progress').length;
    const resolved = records.filter((c) => c.status === 'Resolved').length;
    const pending = submitted + underReview;

    const categoryMap: Record<string, number> = {};
    records.forEach((c) => {
      categoryMap[c.category] = (categoryMap[c.category] || 0) + 1;
    });

    const categoryDistribution = Object.entries(CATEGORY_NAMES).map(([key, label]) => ({
      category: key,
      label,
      count: categoryMap[key] || 0,
    }));

    const priorityDistribution = [
      { priority: 'Critical', count: records.filter((c) => c.priorityScore?.level === 'Critical').length, color: '#ef4444' },
      { priority: 'High', count: records.filter((c) => c.priorityScore?.level === 'High').length, color: '#f97316' },
      { priority: 'Medium', count: records.filter((c) => c.priorityScore?.level === 'Medium').length, color: '#eab308' },
      { priority: 'Low', count: records.filter((c) => c.priorityScore?.level === 'Low').length, color: '#10b981' },
    ];

    const resolvedHours: number[] = [];
    records.forEach((c) => {
      if (c.status === 'Resolved' && c.createdAt) {
        const resolvedEntry = Array.isArray(c.statusHistory)
          ? c.statusHistory.find((h) => h.status === 'Resolved')
          : undefined;
        const endIso = resolvedEntry?.timestamp || c.updatedAt;
        if (!endIso) return;
        const diffHrs = (new Date(endIso).getTime() - new Date(c.createdAt).getTime()) / (1000 * 60 * 60);
        if (Number.isFinite(diffHrs) && diffHrs >= 0) {
          resolvedHours.push(diffHrs);
        }
      }
    });
    const avgResolutionHours =
      resolvedHours.length > 0
        ? Math.round((resolvedHours.reduce((a, b) => a + b, 0) / resolvedHours.length) * 10) / 10
        : null;

    // Group hotspots strictly from stored live records with valid coordinates
    const zoneGroups = new Map<string, Complaint[]>();
    records.forEach((c) => {
      const zone = c.location?.wardZone;
      if (!zone) return;
      const arr = zoneGroups.get(zone) || [];
      arr.push(c);
      zoneGroups.set(zone, arr);
    });

    const hotspotClusters = Array.from(zoneGroups.entries())
      .map(([wardZone, group]) => {
        const coords = group.filter(
          (c) =>
            typeof c.location?.lat === 'number' &&
            typeof c.location?.lng === 'number' &&
            Number.isFinite(c.location.lat) &&
            Number.isFinite(c.location.lng)
        );
        if (coords.length === 0) return null;
        const centerLat = coords.reduce((s, c) => s + c.location.lat, 0) / coords.length;
        const centerLng = coords.reduce((s, c) => s + c.location.lng, 0) / coords.length;
        const catCounts: Record<string, number> = {};
        group.forEach((c) => {
          catCounts[c.category] = (catCounts[c.category] || 0) + 1;
        });
        const dominantCategory = (Object.entries(catCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'other') as IssueCategory;
        return {
          wardZone,
          category: dominantCategory,
          count: group.length,
          criticalCount: group.filter((c) => c.priorityScore?.level === 'High' || c.priorityScore?.level === 'Critical').length,
          centerLat,
          centerLng,
        };
      })
      .filter((cluster): cluster is NonNullable<typeof cluster> => cluster !== null);

    return res.json({
      success: true,
      data: {
        total,
        pending,
        inProgress,
        resolved,
        resolutionRate: total > 0 ? Math.round((resolved / total) * 100) : null,
        avgResolutionHours,
        criticalSlaCount: records.filter((c) => c.priorityScore?.level === 'Critical' && c.status !== 'Resolved').length,
        categoryDistribution,
        priorityDistribution,
        hotspotClusters,
        sampleRecordsExcluded,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Failed to compute analytics from Firestore.' });
  }
});

// ==========================================
// Vite Middleware / Static Server
// ==========================================
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`UrbanEye AI Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
