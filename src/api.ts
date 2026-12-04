export type AdminUser = {
  uid: string;
  firstname?: string;
  lastname?: string;
  email?: string;
  adminType: string;
  profilePic?: string[] | string;
  isVerified?: boolean;
  lastAccessed?: string;
  schoolCode?: string | null;
  /** Department reps only. */
  department?: string | null;
  [key: string]: unknown;
};

export type AdminSession = {
  accessToken: string;
  refreshToken?: string;
  admin: AdminUser;
};

export type Attachment = { url: string; type?: 'image' | 'file' | string; fileName?: string };

export type SupportTicket = {
  ticketRefId: string;
  status?: string;
  source?: string;
  guestEmail?: string;
  userId?: string;
  summary?: string;
  category?: string;
  severity?: string;
  originalMessage?: string;
  createdAt?: string;
  updatedAt?: string;
  thread?: Array<{
    message?: string;
    sender?: string;
    timestamp?: string;
    attachments?: Attachment[];
  }>;
  [key: string]: unknown;
};

const SESSION_KEY = 'icampus-admin-session';

export const backendUrl = () => {
  const configuredUrl = process.env.EXPO_PUBLIC_BACKEND_URL?.trim();
  if (!configuredUrl) {
    throw new Error('Set EXPO_PUBLIC_BACKEND_URL in your .env file.');
  }
  return configuredUrl.endsWith('/') ? configuredUrl : `${configuredUrl}/`;
};

export const readSession = (): AdminSession | null => {
  if (typeof localStorage === 'undefined') return null;
  const value = localStorage.getItem(SESSION_KEY);
  if (!value) return null;
  try {
    return JSON.parse(value) as AdminSession;
  } catch {
    localStorage.removeItem(SESSION_KEY);
    return null;
  }
};

export const writeSession = (session: AdminSession) => {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
};

export const SESSION_EXPIRED_EVENT = 'icampus-admin-session-expired';

/**
 * Socket.IO `auth` option: the server rejects handshakes without a valid
 * access token. Called on every (re)connect so a refreshed token is used.
 */
export const socketAuth = (cb: (data: object) => void) => {
  cb({ token: readSession()?.accessToken ?? null });
};

/** After an "unauthorized" handshake error: refresh once, then reconnect. */
export const refreshSocketSession = async () => {
  const session = readSession();
  if (!session) return false;
  const refreshed = await refreshAccessToken(session).catch(() => null);
  if (!refreshed) {
    expireSession();
    return false;
  }
  return true;
};

export const clearSession = () => {
  if (typeof localStorage !== 'undefined') localStorage.removeItem(SESSION_KEY);
};

const expireSession = () => {
  clearSession();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
};

const json = async (response: Response) => {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    throw new Error('The server returned an invalid response.');
  }
};

const refreshAccessToken = async (session: AdminSession) => {
  if (!session.refreshToken) return null;
  const response = await fetch(`${backendUrl()}users/refresh-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: session.refreshToken }),
  });
  const result = await json(response);
  if (!response.ok || !result.accessToken) return null;

  const refreshed = {
    ...session,
    accessToken: result.accessToken as string,
    refreshToken: (result.refreshToken as string | undefined) ?? session.refreshToken,
  };
  writeSession(refreshed);
  return refreshed;
};

const request = async <T>(
  path: string,
  options: RequestInit = {},
): Promise<T> => {
  const session = readSession();
  const send = (accessToken?: string) =>
    fetch(`${backendUrl()}${path.replace(/^\/+/, '')}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers as Record<string, string> | undefined),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
    });

  let response = await send(session?.accessToken);
  if (response.status === 401 && session) {
    const refreshed = await refreshAccessToken(session);
    if (!refreshed) {
      expireSession();
      throw new Error('Your session expired. Please sign in again.');
    }
    response = await send(refreshed.accessToken);
  }

  const result = await json(response);
  if (!response.ok || result.success === false) {
    throw new Error(
      result.message || result.error || `Request failed (${response.status}).`,
    );
  }
  return result as T;
};

const idempotencyKey = () =>
  `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export const loginAdmin = async (identifier: string, password: string) => {
  const deviceId =
    typeof localStorage !== 'undefined'
      ? localStorage.getItem('icampus-admin-device-id') ??
        idempotencyKey()
      : idempotencyKey();
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem('icampus-admin-device-id', deviceId);
  }

  const response = await fetch(`${backendUrl()}users/admin-login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey(),
    },
    body: JSON.stringify({
      credentials: {
        identifier: identifier.trim().toLowerCase(),
        password,
        socialProvider: 'password',
        deviceId,
        deviceName:
          typeof navigator === 'undefined' ? 'Web browser' : navigator.userAgent,
      },
    }),
  });
  const result = await json(response);
  if (!response.ok || !result.accessToken || !result.admin) {
    throw new Error(
      result.message || result.error || 'Unable to sign in with those credentials.',
    );
  }
  return {
    accessToken: result.accessToken as string,
    refreshToken: result.refreshToken as string | undefined,
    admin: result.admin as AdminUser,
  };
};

export const getAdminMetrics = (department?: string | null, session?: string | null, level?: string | null) => {
  const params = new URLSearchParams();
  if (department) params.set('department', department);
  if (session) params.set('session', session);
  if (level) params.set('level', level);
  const query = params.toString();
  return request<Record<string, any>>(`admins/get-overview${query ? `?${query}` : ''}`);
};

// ---------------------------------------------------------------------------
// School administrators. The server pins department reps to their own
// department, so `department` here only narrows an institution rep's view.
// ---------------------------------------------------------------------------

export type SchoolRep = {
  uid: string;
  firstname: string;
  lastname: string;
  email: string;
  adminType: 'school_admin_a' | 'school_admin_b';
  level: 'a' | 'b';
  department: string | null;
  schoolName: string;
  profilePic?: string[] | string;
  isVerified?: boolean;
  lastAccessed?: unknown;
  createdAt?: unknown;
};

export type Seats = { used: number; limit: number | null };

export type SchoolRepsResult = {
  reps: SchoolRep[];
  schoolName: string;
  tier: string;
  tierLabel: string;
  seats: { a: Seats; b: Seats };
  canManage: boolean;
  canInviteA: boolean;
  domainWhitelist: string[];
};

export type Page<T> = { items: T[]; total: number; page: number; totalPages: number };

export type AtRiskSort = 'risk' | 'department' | 'level';

/** At-risk students grouped by department or level. */
export type AtRiskGroup = {
  key: string;
  count: number;
  lowAttendance: number;
  lowScore: number;
  averageAttendancePct: number | null;
  averageScorePct: number | null;
};

export const getSchoolSection = (
  section: string,
  options: {
    department?: string | null;
    level?: string | null;
    page?: number;
    q?: string;
    filter?: string;
    session?: string | null;
    /** At-risk only: 'risk' (default), 'department' or 'level'. */
    sort?: AtRiskSort;
  } = {},
) => {
  const params = new URLSearchParams({ page: String(options.page ?? 1), limit: String(LIST_PAGE_SIZE) });
  if (options.department) params.set('department', options.department);
  if (options.level) params.set('level', options.level);
  if (options.session) params.set('session', options.session);
  if (options.sort) params.set('sort', options.sort);
  if (options.q) params.set('q', options.q);
  if (options.filter) params.set('filter', options.filter);
  return request<Page<Record<string, any>> & Record<string, any>>(
    `admins/school/sections/${encodeURIComponent(section)}?${params}`,
  );
};

/** Ids of the classes in progress; cheap enough to poll. */
export const getSchoolOngoing = (department?: string | null, level?: string | null) => {
  const params = new URLSearchParams();
  if (department) params.set('department', department);
  if (level) params.set('level', level);
  return request<{ ids: string[] }>(`admins/school/ongoing?${params}`);
};

export const getSchoolReps = () => request<SchoolRepsResult>('admins/school/reps');

// ---------------------------------------------------------------------------
// Academic calendar. The institution rep (A) sets when sessions start and end;
// uploads of registration/allocation forms only suggest a new session.
// Super admins pass `schoolCode` to manage any school's calendar.
// ---------------------------------------------------------------------------

export type CalendarSession = { label: string; startsAt: string | null; endsAt: string | null; plannedEndsAt?: string | null; setAt?: string | null };

/** Where the session analytics use came from. */
export type SessionSource = 'admin' | 'detected' | 'legacy' | 'courses' | 'default';

export type CalendarStatus = {
  isSet: boolean;
  source: SessionSource;
  overdue: boolean;
  suggestion: { label: string; reporters: number; lecturers: number; lastSeenAt: string | null } | null;
  defaultStartMonth: number;
};

export type AcademicCalendar = {
  schoolCode: string;
  schoolName: string;
  canManage: boolean;
  current: CalendarSession | null;
  history: CalendarSession[];
  defaultStartMonth: number;
  inUse: CalendarSession & { source: SessionSource };
  status: CalendarStatus;
  detected: Array<{ label: string; reporters: number; lecturers: number; lastSeenAt: string | null; matchesCurrent: boolean; dismissed: boolean }>;
  thresholds: { reporters: number; lecturers: number };
  message?: string;
};

const calendarQuery = (schoolCode?: string) => (schoolCode ? `?${new URLSearchParams({ schoolCode })}` : '');
const calendarWrite = (path: string, method: string, body: Record<string, unknown>, schoolCode?: string) =>
  request<AcademicCalendar>(`admins/school/calendar${path}`, {
    method,
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(schoolCode ? { ...body, schoolCode } : body),
  });

export const getAcademicCalendar = (schoolCode?: string) =>
  request<AcademicCalendar>(`admins/school/calendar${calendarQuery(schoolCode)}`);

/** Starts a new session; the current one closes when it starts. Dates are ISO strings. */
export const startAcademicSession = (session: { label: string; startsAt: string; endsAt?: string | null }, schoolCode?: string) =>
  calendarWrite('/sessions', 'POST', session, schoolCode);

export const updateAcademicSession = (session: { label?: string; startsAt?: string; endsAt?: string | null }, schoolCode?: string) =>
  calendarWrite('/current', 'PATCH', session, schoolCode);

/** Removes the current session and makes the previous one current again. */
export const undoAcademicSession = (schoolCode?: string) => calendarWrite('/current', 'DELETE', {}, schoolCode);

export const updateCalendarSettings = (settings: { defaultStartMonth: number }, schoolCode?: string) =>
  calendarWrite('/settings', 'PATCH', settings, schoolCode);

export const dismissSessionSuggestion = (label: string, schoolCode?: string) =>
  calendarWrite('/dismiss-suggestion', 'POST', { label }, schoolCode);

export const inviteSchoolRep = (rep: {
  firstname: string;
  lastname: string;
  email: string;
  department?: string;
  level: 'a' | 'b';
}) =>
  request<{ message: string; rep: SchoolRep }>('admins/school/reps', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(rep),
  });

export const updateSchoolRep = (uid: string, rep: { firstname?: string; lastname?: string; department?: string }) =>
  request<{ message: string; rep: SchoolRep }>(`admins/school/reps/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(rep),
  });

export const removeSchoolRep = (uid: string) =>
  request<{ message: string }>(`admins/school/reps/${encodeURIComponent(uid)}`, {
    method: 'DELETE',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
  });

export type SchoolAudience = 'students' | 'lecturers' | 'reps';

export const sendSchoolNotification = (notification: {
  title: string;
  message: string;
  audiences: SchoolAudience[];
  department?: string | null;
  attachments?: Attachment[];
}) =>
  request<{ message: string; announcement: Record<string, any> }>('admins/school/notifications', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(notification),
  });

export const getSchoolNotifications = (page = 1) =>
  request<{
    sent: Page<Record<string, any>>;
    inbox: Array<Record<string, any>>;
    audiences: SchoolAudience[];
    department: string | null;
    departments: string[];
  }>(`admins/school/notifications?page=${page}&limit=${LIST_PAGE_SIZE}`);

export const getSchoolAuditLog = (page = 1) =>
  request<Page<Record<string, any>>>(`admins/school/audit-log?page=${page}&limit=${LIST_PAGE_SIZE}`);

export const fetchTickets = async (limit = 20, cursor = '') => {
  const params = new URLSearchParams({ limit: String(limit), cursor });
  const result = await request<any>(`support/tickets/fetch-all?${params}`);
  return {
    tickets: (result.tickets ?? result.data ?? []) as SupportTicket[],
    nextCursor: (result.nextCursor as string | null) ?? null,
  };
};

export const fetchTicket = async (ticketRefId: string) => {
  const result = await request<any>(
    `admins/support-tickets/${encodeURIComponent(ticketRefId)}/fetch`,
  );
  return (result.ticket ?? result.data ?? result) as SupportTicket;
};

export const replyToTicket = (
  ticketRefId: string,
  message: string,
  attachments: Attachment[] = [],
) =>
  request<any>(
    `admins/support-tickets/${encodeURIComponent(ticketRefId)}/reply`,
    {
      method: 'POST',
      headers: { 'X-Idempotency-Key': idempotencyKey() },
      body: JSON.stringify({ message, attachments }),
    },
  );

// The iCampus app sent this one as `Idempotency-Key` (not the X- variant).
export const updateTicketStatus = (ticketRefId: string, status: string) =>
  request<any>(
    `support/tickets/${encodeURIComponent(ticketRefId)}/status`,
    {
      method: 'PATCH',
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: JSON.stringify({ status }),
    },
  );

export const sendSystemNotification = (notification: {
  ticketRefId: string;
  recipientId?: string;
  title: string;
  message: string;
  category: string;
}) =>
  request<any>('admins/support/send-notification', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(notification),
  });

export const fetchUserDetails = async (uid: string) => {
  const result = await request<any>(`admins/fetch-user/${encodeURIComponent(uid)}`);
  return (result.user ?? result) as Record<string, any>;
};

export const fetchUserNotifications = async (uid: string, limit = 10) => {
  const result = await request<any>(
    `admins/fetch-notifications/${encodeURIComponent(uid)}?limit=${limit}`,
  );
  const list = Array.isArray(result) ? result : result.notifications ?? result.data;
  return Array.isArray(list) ? list : [];
};

export const NOTIFICATIONS_PAGE_SIZE = 20;

export const getNotifications = (category: string, page = 1) =>
  request<any>(
    `admins/get-notifications?${new URLSearchParams({
      category,
      page: String(page),
      limit: String(NOTIFICATIONS_PAGE_SIZE),
    })}`,
  ).then(result => {
    const list = Array.isArray(result) ? result : result.data;
    return Array.isArray(list) ? list : [];
  });

export const searchUsers = async (query: string, viewerTier: string) => {
  const params = new URLSearchParams({ q: query, viewerTier, viewerRole: 'admin' });
  const result = await request<any>(`users/search?${params}`);
  return (result.data ?? []) as Array<Record<string, any>>;
};

export const searchPosts = async (query: string) => {
  const params = new URLSearchParams({ q: query });
  const result = await request<any>(`posts/search?${params}`);
  return (result.posts ?? []) as Array<Record<string, any>>;
};

export const searchCourses = async (query: string) => {
  const params = new URLSearchParams({ q: query });
  const result = await request<any>(`users/courses/search?${params}`);
  return (result.courses ?? []) as Array<Record<string, any>>;
};

export const searchAcademicResources = async (query: string) => {
  const params = new URLSearchParams({ q: query });
  const result = await request<any>(`users/courses/resources/search?${params}`);
  return (result.resources ?? []) as Array<Record<string, any>>;
};

// The iCampus app searched its locally synced catalogue; the web portal has no
// local database, so it loads the same catalogue once and filters in memory.
let productCatalog: Promise<Array<Record<string, any>>> | null = null;
export const searchStore = async (query: string) => {
  productCatalog ??= request<any>('store/fetch-all-products')
    .then(result => (Array.isArray(result.products) ? result.products : []))
    .catch(error => {
      productCatalog = null;
      throw error;
    });
  const term = query.toLowerCase().trim();
  return (await productCatalog)
    .filter(product =>
      [product.title, product.description, product.niche].some(
        value => typeof value === 'string' && value.toLowerCase().includes(term),
      ),
    )
    .sort((a, b) => String(a.title).localeCompare(String(b.title)));
};

export const updateUser = (
  uid: string,
  user: Record<string, unknown>,
) =>
  request<any>(`admins/edit-users/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(user),
  });

const listFrom = (result: any) => {
  const candidates = [
    result,
    result?.data,
    result?.items,
    result?.data?.items,
    result?.institutions,
    result?.stations,
    result?.ads,
  ];
  return (
    (candidates.find(Array.isArray) as
      | Array<Record<string, any>>
      | undefined) ?? []
  );
};

export const LIST_PAGE_SIZE = 20;

export const getInstitutions = async (page = 1) =>
  listFrom(await request<any>(`admins/get-institutions?page=${page}&limit=${LIST_PAGE_SIZE}`));

export const getStations = async (page = 1) =>
  listFrom(await request<any>(`admins/get-drop-off-stations?page=${page}&limit=${LIST_PAGE_SIZE}`));

export const getSchoolDetails = (id: string) =>
  request<Record<string, any>>(`admins/institutions/${encodeURIComponent(id)}/get-details`);

export const getStationDetails = (id: string) =>
  request<Record<string, any>>(`admins/stations/${encodeURIComponent(id)}/details`);

export const getAds = async () =>
  listFrom(await request<any>('users/ads/fetch-active'));

export const getTaxEntries = async (page = 1, limit = 10) => {
  const result = await request<any>(`admins/tax-entries/fetch?page=${page}&limit=${limit}`);
  return {
    items: listFrom(result),
    totalPages: Number(result.totalPages) || 1,
  };
};

export const requestTaxReport = (month: string, year: string) =>
  request<any>(
    `admins/tax-entries/download?${new URLSearchParams({ month, year })}`,
  );

export const saveInstitution = (
  item: Record<string, any>,
  id?: string,
) =>
  request<any>(
    id
      ? `admins/institutions/${encodeURIComponent(id)}/update`
      : 'admins/institutions/create',
    {
      method: id ? 'PATCH' : 'POST',
      headers: { 'X-Idempotency-Key': idempotencyKey() },
      body: JSON.stringify(item),
    },
  );

export const deleteInstitution = (id: string) =>
  request<any>(`admins/institutions/${encodeURIComponent(id)}/delete`, {
    method: 'DELETE',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
  });

export const saveStation = (item: Record<string, any>, id?: string) =>
  request<any>(
    id
      ? `admins/stations/${encodeURIComponent(id)}/update`
      : 'admins/stations/create',
    {
      method: id ? 'PATCH' : 'POST',
      headers: { 'X-Idempotency-Key': idempotencyKey() },
      body: JSON.stringify(item),
    },
  );

export const deleteStation = (id: string) =>
  request<any>(`admins/stations/${encodeURIComponent(id)}/delete`, {
    method: 'DELETE',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
  });

export const saveAd = (item: Record<string, any>, id?: string | number) =>
  request<any>(
    id === undefined ? 'admins/ads/create' : `admins/ads/${id}/update`,
    {
      method: id === undefined ? 'POST' : 'PATCH',
      headers: { 'X-Idempotency-Key': idempotencyKey() },
      body: JSON.stringify(item),
    },
  );

export const deleteAd = (id: string | number) =>
  request<any>(`admins/ads/${id}/delete`, {
    method: 'DELETE',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
  });

export const createAdmin = (admin: {
  firstname: string;
  lastname: string;
  email: string;
  adminType: string;
  schoolCode?: string;
  department?: string;
}) =>
  request<any>('admins/create', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(admin),
  });

export const updateAdmin = (
  uid: string,
  admin: { firstname: string; lastname: string; adminType: string },
) =>
  request<any>(`admins/${encodeURIComponent(uid)}/update`, {
    method: 'PUT',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(admin),
  });

export const deleteAdmin = (uid: string) =>
  request<any>(`admins/${encodeURIComponent(uid)}/delete`, {
    method: 'DELETE',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
  });

/**
 * Signed Cloudinary upload. The backend returns a short-lived signature that
 * fixes the folder, file name and allowed formats, so no upload preset or
 * key in this bundle can be reused to upload anything else.
 */
export const uploadAttachment = async (file: File) => {
  const sig = await request<{
    cloudName: string;
    apiKey: string;
    signature: string;
    timestamp: number;
    folder: string;
    public_id: string;
    allowed_formats: string;
    upload_preset?: string;
  }>('v1/secure/uploads/cloudinary-signature', {
    method: 'POST',
    body: JSON.stringify({ folder: 'chat-attachments', resourceType: 'auto' }),
  });
  const form = new FormData();
  form.append('file', file);
  form.append('api_key', sig.apiKey);
  form.append('timestamp', String(sig.timestamp));
  form.append('signature', sig.signature);
  form.append('folder', sig.folder);
  form.append('public_id', sig.public_id);
  form.append('allowed_formats', sig.allowed_formats);
  if (sig.upload_preset) form.append('upload_preset', sig.upload_preset);
  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${sig.cloudName}/auto/upload`,
    { method: 'POST', body: form },
  );
  const result = await json(response);
  if (!response.ok || !result.secure_url) {
    throw new Error(result.error?.message || 'The attachment could not be uploaded.');
  }
  return result.secure_url as string;
};

// ---------------------------------------------------------------------------
// Exports. The server emails a branded Excel workbook to the signed-in admin's own address.
// ---------------------------------------------------------------------------

export type ExportResult = { message: string; rows: number; sentTo: string };

export const exportSchoolData = (options: {
  section: string;
  department?: string | null;
  level?: string | null;
  session?: string | null;
  sort?: AtRiskSort;
}) =>
  request<ExportResult>('admins/school/exports', { method: 'POST', body: JSON.stringify(options) });

export const exportFinanceData = (options: {
  sections: string[];
  year?: number;
  period?: number | 'all';
  status?: string;
  /** Adds an "Amount in <currency>" column to the money sheets. */
  currency?: string;
}) => request<ExportResult>('admins/finance/export', { method: 'POST', body: JSON.stringify(options) });

// ---------------------------------------------------------------------------
// School users (students and lecturers by department and level)
// ---------------------------------------------------------------------------

export type SchoolUsersResult = Page<Record<string, any>> & {
  role: 'students' | 'lecturers';
  level: string | null;
  scope: { department: string | null; departments: string[]; locked: boolean };
  breakdown: {
    totals: { students: number; lecturers: number; verified: number; suspended: number };
    byDepartment: Array<{ department: string; students: number; lecturers: number }>;
    byLevel: Array<{ level: string; students: number }>;
  };
};

export const getSchoolUsers = (options: {
  role: 'students' | 'lecturers';
  department?: string | null;
  level?: string | null;
  q?: string;
  page?: number;
}) => {
  const params = new URLSearchParams({ role: options.role, page: String(options.page ?? 1), limit: String(LIST_PAGE_SIZE) });
  if (options.department) params.set('department', options.department);
  if (options.level) params.set('level', options.level);
  if (options.q) params.set('q', options.q);
  return request<SchoolUsersResult>(`admins/school/users?${params}`);
};

// ---------------------------------------------------------------------------
// Courses (school reps): one course's people, lectures and activity
// ---------------------------------------------------------------------------

export type CourseTimelineEvent = { kind: string; title: string; detail: string; at: string };

export type CourseDetail = {
  /** Test scores are part of the Professional plan and up. */
  access: { assessments: boolean };
  course: {
    courseId: string;
    courseCode: string;
    courseTitle: string;
    department: string;
    level: string | null;
    semester: string | null;
    session: string | null;
    credits: number | null;
    description: string | null;
    isActive: boolean;
    contents: string[];
  };
  summary: {
    enrolled: number;
    lecturers: number;
    lecturesScheduled: number;
    lecturesHeld: number;
    lecturesCancelled: number;
    attendanceRatePct: number | null;
    materials: number;
    assignments: number;
    exceptionsPending: number;
    exceptionsApproved: number;
    assessments?: number;
    submissions?: number;
    averageScorePct?: number | null;
  };
  lecturers: Array<{ uid: string; name: string; staffId: string | null; department: string | null; profilePic: string[] | string; isVerified: boolean; lecturesHeld: number }>;
  students: Array<{
    uid: string;
    name: string;
    matricNumber: string | null;
    department: string | null;
    level: string | null;
    profilePic: string[] | string;
    isSuspended: boolean;
    lecturesAttended: number;
    attendancePct: number | null;
    averageScorePct?: number | null;
    testsTaken?: number;
  }>;
  lectures: Array<{ id: string; topicName: string; host: string; lectureType: string; location: string | null; status: string; startsAt: string | null; endsAt: string | null; checkIns: number }>;
  assessments: Array<{ id: string; title: string; totalMarks: number; isPublished: boolean; dueDate: string | null; createdAt: string | null; submissions: number; averageScorePct: number | null; flagged: number }>;
  materials: Array<{ title: string; uploadedAt: string | null }>;
  assignments: Array<{ title: string; dueDate: string | null; submissions: number }>;
  timeline: CourseTimelineEvent[];
};

export const getSchoolCourseDetail = (courseId: string) =>
  request<CourseDetail>(`admins/school/courses/${encodeURIComponent(courseId)}`);

// ---------------------------------------------------------------------------
// User lookup (every admin role; the server decides scope and edit rights)
// ---------------------------------------------------------------------------

export type UserSearchRow = {
  uid: string;
  firstname: string;
  lastname: string;
  username: string;
  usertype: string | null;
  tier: string | null;
  isVerified: boolean;
  isSuspended: boolean;
  profilePic: string[] | string;
  organizationName: string;
  department: string | null;
  idNumber: string | null;
  /** Staff only; school reps don't get contact details. */
  email?: string | null;
  schoolName?: string | null;
};

export const adminSearchUsers = (q: string) =>
  request<{ results: UserSearchRow[]; total: number; exactUid: string | null }>(
    `admins/users/search?${new URLSearchParams({ q })}`,
  );

export type ProfileSection = 'academics' | 'posts' | 'store' | 'transactions' | 'tickets' | 'security' | 'notifications';
export type Feed<T> = { data?: T; error?: string };

export type AcademicTimelineEvent = { kind: string; title: string; course: string; detail: string; at: string };
export type AcademicCourse = {
  courseId: string;
  courseCode: string;
  courseTitle: string;
  department: string;
  level: string | null;
  semester: string | null;
  session: string | null;
  enrolled: number;
  lecturesHeld: number;
  lecturesAttended?: number;
  attendancePct?: number | null;
  averageScorePct?: number | null;
  hostedByUser?: number;
};

export type UserProfile = {
  access: { canEdit: boolean; canDelete: boolean; sections: ProfileSection[] };
  user: Record<string, any>;
  activity: {
    academics?: Feed<{ role: 'student' | 'lecturer'; courses: AcademicCourse[]; summary: Record<string, number | null>; timeline: AcademicTimelineEvent[] }>;
    posts?: Feed<{ total: number | null; items: Array<Record<string, any>> }>;
    store?: Feed<{ orders: Array<Record<string, any>>; products: Array<Record<string, any>> }>;
    transactions?: Feed<Array<Record<string, any>>>;
    tickets?: Feed<Array<Record<string, any>>>;
    security?: Feed<{
      twoFactorEnabled: boolean;
      sessions: Array<{ deviceName: string; location: string | null; ipAddress: string | null; lastUsed: string | null }>;
      suspiciousActivity: Array<{ type: string; at: string | null; detail: string | null }>;
      recoveryEmails: Array<{ email: string; isVerified: boolean }>;
      phoneNumbers: Array<{ number: string; isVerified: boolean }>;
    }>;
    notifications?: Feed<Array<Record<string, any>>>;
  };
};

export const getUserProfile = (uid: string) => request<UserProfile>(`admins/users/${encodeURIComponent(uid)}/profile`);

export const deleteUserAccount = (uid: string, body: { reason: string; confirm: string }) =>
  request<{ success: boolean; message: string }>(`admins/users/${encodeURIComponent(uid)}`, {
    method: 'DELETE',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(body),
  });

// ---------------------------------------------------------------------------
// Finance
// ---------------------------------------------------------------------------

export type FinancePeriod = number | 'all';

/** Every finance figure is converted into one of these before it's shown. */
export const DISPLAY_CURRENCIES = ['NGN', 'USD'] as const;
export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number];
export type FinanceSectionId = 'transactions' | 'orders' | 'sellers' | 'products' | 'subscribers' | 'payments' | 'schools';

const periodParams = (options: { year?: number; period?: FinancePeriod; currency?: string }) => {
  const params = new URLSearchParams();
  if (options.year) params.set('year', String(options.year));
  if (options.period) params.set('period', String(options.period));
  if (options.currency) params.set('currency', options.currency);
  return params;
};

export const getFinanceOverview = (options: { year?: number; period?: FinancePeriod; currency?: string } = {}) =>
  request<Record<string, any>>(`admins/finance/overview?${periodParams(options)}`);

export const getFinanceSection = (
  section: FinanceSectionId,
  options: { year?: number; period?: FinancePeriod; status?: string; q?: string; page?: number; currency?: string } = {},
) => {
  const params = periodParams(options);
  params.set('page', String(options.page ?? 1));
  params.set('limit', String(LIST_PAGE_SIZE));
  if (options.status) params.set('status', options.status);
  if (options.q) params.set('q', options.q);
  return request<Page<Record<string, any>> & { period: Record<string, any> | null }>(
    `admins/finance/sections/${section}?${params}`,
  );
};

export const updateSchoolBilling = (
  id: string,
  billing: { amount?: number; currency?: string; cycle?: string; nextPaymentDue?: string | null; note?: string; markPaid?: boolean },
) =>
  request<{ message: string; school: Record<string, any> }>(`admins/finance/schools/${encodeURIComponent(id)}/billing`, {
    method: 'PATCH',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(billing),
  });

// ---------------------------------------------------------------------------
// Super admin and support
// ---------------------------------------------------------------------------

export const getPlatformOverview = () => request<Record<string, any>>('admins/platform/overview');
export const getSupportOverview = () => request<Record<string, any>>('admins/support/overview');

export type DirectoryAdmin = AdminUser & {
  schoolName?: string;
  schoolLogo?: string | null;
  tier?: string;
  tierLabel?: string;
  bRepsAdded?: number;
  bRepsLimit?: number | null;
  billingStatus?: string;
};

export type AdminDirectory = {
  /** Every iCampus staff admin. */
  admins: DirectoryAdmin[];
  /** One page of A-level institution reps. */
  schoolAdmins: Page<DirectoryAdmin>;
  totals: { schoolAdmins: number; departmentReps: number; activeThisWeek: number };
};

export const getAdminDirectory = (options: { page?: number; q?: string } = {}) => {
  const params = new URLSearchParams({ page: String(options.page ?? 1), limit: String(LIST_PAGE_SIZE) });
  if (options.q) params.set('q', options.q);
  return request<AdminDirectory>(`admins/platform/directory?${params}`);
};

export const getAdminProfile = (uid: string) =>
  request<Record<string, any>>(`admins/platform/admins/${encodeURIComponent(uid)}`);

export const getAdminActivity = (options: { actorUid?: string; role?: string; page?: number } = {}) => {
  const params = new URLSearchParams({ page: String(options.page ?? 1), limit: String(LIST_PAGE_SIZE) });
  if (options.actorUid) params.set('actorUid', options.actorUid);
  if (options.role) params.set('role', options.role);
  return request<Page<Record<string, any>>>(`admins/platform/activity?${params}`);
};

export type OutgoingMessage = { title: string; message: string; attachments?: Attachment[] };

export const notifyAdmins = (message: OutgoingMessage & { uids?: string[]; roles?: string[] }) =>
  request<{ message: string; delivered: number }>('admins/platform/notify-admins', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(message),
  });

export type UserAudience = 'users' | 'school' | 'usertype' | 'all';

export const notifyUsers = (
  message: OutgoingMessage & { target: UserAudience; uids?: string[]; schoolCode?: string; usertype?: string },
) =>
  request<{ message: string; broadcast: Record<string, any> }>('admins/notify-users', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': idempotencyKey() },
    body: JSON.stringify(message),
  });

export const getBroadcasts = (page = 1) =>
  request<Page<Record<string, any>>>(`admins/support/broadcasts?page=${page}&limit=${LIST_PAGE_SIZE}`);

export const getAdminInbox = (page = 1) =>
  request<Page<Record<string, any>>>(`admins/inbox?page=${page}&limit=${LIST_PAGE_SIZE}`);

// ---------------------------------------------------------------------------
// Social media (daily snapshots of the iCampus accounts)
// ---------------------------------------------------------------------------

export const getSocialOverview = (days = 90) => request<Record<string, any>>(`admins/social/overview?days=${days}`);

export const refreshSocialStats = () =>
  request<{ message: string; results: Array<{ platform: string; ok: boolean; error?: string }> }>('admins/social/refresh', { method: 'POST' });

export const exportSocialData = (days: number) =>
  request<ExportResult>('admins/social/export', { method: 'POST', body: JSON.stringify({ days }) });
