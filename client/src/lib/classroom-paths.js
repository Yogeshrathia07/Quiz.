/**
 * Classroom addresses (screens/classroom). One list for faculty and students:
 * `?page=classrooms`; one class from inside: `?classroom=CLS-...&tab=...`;
 * the link and QR a class is joined with: `?join=CODE`.
 */
export const CLASSROOMS_URL = '/?page=classrooms';
export const classroomUrl = (code, tab = '') => `/?classroom=${encodeURIComponent(code)}${tab ? `&tab=${encodeURIComponent(tab)}` : ''}`;
export const joinPageUrl = (joinCode) => `/?join=${encodeURIComponent(joinCode)}`;

/** The server's replies for a class: the teacher's side, and what both sides read. */
export const teacherClassPath = (code) => `/api/admin/classrooms/${encodeURIComponent(code)}`;
export const studentClassPath = (code) => `/api/classrooms/${encodeURIComponent(code)}`;
export const materialsPath = (code) => `${studentClassPath(code)}/materials`;
export const materialFileUrl = (code, id, { download = false } = {}) => `${materialsPath(code)}/${encodeURIComponent(id)}/file${download ? '?download=1' : ''}`;

/**
 * The lists of classes, forgotten on their own (lib/cache.js drops an address
 * and everything under it - and a class page open beside a list lives under it).
 */
export const exactly = (address) => (url) => url === address;
export const TEACHER_CLASSES = exactly('/api/admin/classrooms');
export const STUDENT_CLASSES = exactly('/api/classrooms');

export const plural = (count, word, words = `${word}s`) => `${count} ${count === 1 ? word : words}`;

/** "2.4 MB", "830 KB" - the number and its unit kept on one line. */
export function fileSize(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(value >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(value / 1024))} KB`;
}
