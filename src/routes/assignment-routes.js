import { requireAccount, requireAdmin } from '../auth/portal-auth.js';
import { limitPerAddress } from '../lib/security.js';
import { uploadRoute } from './upload-route.js';
import {
  addPeople, archiveAssignment, assignmentForStudent, assignmentForTeacher, assignmentPreview, assignmentQrSvg, attachmentFile, createAssignment,
  decidePeople, deleteAssignment, duplicateAssignment, giveToClass, handInFileForTeacher, handInForTeacher, handInsArchive, handInsForTeacher,
  listAssignments, markHandIn, myAssignments, myHandInFile, peopleForTeacher, removeAttachment, removeFromClass, removeHandInFile, requestAccess,
  setDone, setLocationException, submitHandIn, unsubmitHandIn, updateAssignment, uploadAttachment, uploadHandInFile
} from '../services/assignment-service.js';
import {
  addToMyGroup, approveAllGroups, askToJoin, cancelJoinRequest, changeMyGroup, createGroup, createGroupAsTeacher, decideGroup, decideJoinRequest, deleteGroupAsTeacher,
  deleteMyGroup, freezeMyGroup, groupCandidates, groupsForStudent, groupsForTeacher, leaveGroup,
  randomGroups, updateGroupAsTeacher
} from '../services/assignment-groups.js';
import { sendStoredFile } from './file-response.js';

/*
 * Assignments over HTTP (services/assignment-service.js, assignment-groups.js).
 * A file arrives as the request's body - its name in X-File-Name, its type
 * in X-File-Type - and is streamed into storage (routes/upload-route.js).
 */

const route = (handler) => async (req, res, next) => {
  try { await handler(req, res, next); } catch (error) { next(error); }
};

export function addAssignmentRoutes(router, { baseUrl }) {
  const assignmentLink = (req) => (code) => `${baseUrl(req)}/?assignment=${encodeURIComponent(code)}`;
  const withLink = (req, reply) => ({ ...reply, link: assignmentLink(req)(reply.assignment.code) });
  const codeLimit = limitPerAddress({ windowMs: 10 * 60_000, max: 120, message: 'Too many assignment codes tried from this network.' });

  /* ----------------------------------------------------------- teacher */
  router.get('/api/admin/assignments', requireAdmin, route(async (req, res) => res.json(await listAssignments(req))));
  router.post('/api/admin/assignments', requireAdmin, route(async (req, res) => res.status(201).json(withLink(req, await createAssignment(req, req.body || {})))));
  router.get('/api/admin/assignments/:code', requireAdmin, route(async (req, res) => res.json(withLink(req, await assignmentForTeacher(req, req.params.code)))));
  router.patch('/api/admin/assignments/:code', requireAdmin, route(async (req, res) => res.json(withLink(req, await updateAssignment(req, req.params.code, req.body || {})))));
  router.delete('/api/admin/assignments/:code', requireAdmin, route(async (req, res) => res.json(await deleteAssignment(req, req.params.code))));
  router.post('/api/admin/assignments/:code/archive', requireAdmin, route(async (req, res) => res.json(withLink(req, await archiveAssignment(req, req.params.code, req.body || {})))));
  router.post('/api/admin/assignments/:code/duplicate', requireAdmin, route(async (req, res) => res.status(201).json(withLink(req, await duplicateAssignment(req, req.params.code, req.body || {})))));
  router.get('/api/admin/assignments/:code/qr.svg', requireAdmin, route(async (req, res) => {
    res.type('image/svg+xml').set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:")
      .send(await assignmentQrSvg(req, req.params.code, assignmentLink(req)));
  }));
  router.post('/api/admin/assignments/:code/attachments', requireAdmin, uploadRoute('attachment', async (req) => withLink(req, await uploadAttachment(req, req.params.code))));
  router.delete('/api/admin/assignments/:code/attachments/:fileId', requireAdmin, route(async (req, res) => res.json(withLink(req, await removeAttachment(req, req.params.code, req.params.fileId)))));
  router.get('/api/admin/assignments/:code/people', requireAdmin, route(async (req, res) => res.json(await peopleForTeacher(req, req.params.code))));
  router.post('/api/admin/assignments/:code/people', requireAdmin, route(async (req, res) => res.json(await addPeople(req, req.params.code, req.body || {}))));
  router.post('/api/admin/assignments/:code/people/decision', requireAdmin, route(async (req, res) => res.json(await decidePeople(req, req.params.code, req.body || {}))));
  router.post('/api/admin/assignments/:code/location-exceptions', requireAdmin, route(async (req, res) => res.json(withLink(req, await setLocationException(req, req.params.code, req.body || {})))));
  router.get('/api/admin/assignments/:code/hand-ins', requireAdmin, route(async (req, res) => res.json(await handInsForTeacher(req, req.params.code, req.query))));
  // Every file handed in, as one ZIP: a folder per student or group, streamed as it is made.
  router.get('/api/admin/assignments/:code/hand-ins.zip', requireAdmin, route(async (req, res) => {
    const { assignment } = await assignmentForTeacher(req, req.params.code);
    const { default: archiver } = await import('archiver');
    // Stored, not squeezed: handed-in files (PDFs, photos, Office files) are compressed already.
    const archive = archiver('zip', { store: true });
    archive.on('warning', (error) => console.error('Hand-ins ZIP:', error?.message));
    archive.on('error', (error) => { console.error('Hand-ins ZIP:', error?.message); res.destroy(); });
    res.type('application/zip').attachment(`${assignment.code}-hand-ins.zip`).set('Cache-Control', 'private, no-store');
    archive.pipe(res);
    try {
      await handInsArchive(req, assignment.code, archive);
      await archive.finalize();
    } catch (error) {
      console.error('Hand-ins ZIP:', error?.message);
      archive.abort();
      res.destroy();
    }
  }));
  router.get('/api/admin/assignments/:code/hand-ins/:id', requireAdmin, route(async (req, res) => res.json(await handInForTeacher(req, req.params.code, req.params.id))));
  router.patch('/api/admin/assignments/:code/hand-ins/:id', requireAdmin, route(async (req, res) => res.json(await markHandIn(req, req.params.code, req.params.id, req.body || {}))));
  router.get('/api/admin/assignments/:code/hand-ins/:id/files/:fileId', requireAdmin, route(async (req, res) => {
    sendStoredFile(req, res, await handInFileForTeacher(req, req.params.code, req.params.id, req.params.fileId), { label: 'Hand-in file' });
  }));
  router.get('/api/admin/assignments/:code/groups', requireAdmin, route(async (req, res) => res.json(await groupsForTeacher(req, req.params.code))));
  router.post('/api/admin/assignments/:code/groups', requireAdmin, route(async (req, res) => res.status(201).json(await createGroupAsTeacher(req, req.params.code, req.body || {}))));
  router.post('/api/admin/assignments/:code/groups/random', requireAdmin, route(async (req, res) => res.json(await randomGroups(req, req.params.code, req.body || {}))));
  router.post('/api/admin/assignments/:code/groups/approve-all', requireAdmin, route(async (req, res) => res.json(await approveAllGroups(req, req.params.code))));
  router.patch('/api/admin/assignments/:code/groups/:groupId', requireAdmin, route(async (req, res) => res.json(await updateGroupAsTeacher(req, req.params.code, req.params.groupId, req.body || {}))));
  router.post('/api/admin/assignments/:code/groups/:groupId/decision', requireAdmin, route(async (req, res) => res.json(await decideGroup(req, req.params.code, req.params.groupId, req.body || {}))));
  router.delete('/api/admin/assignments/:code/groups/:groupId', requireAdmin, route(async (req, res) => res.json(await deleteGroupAsTeacher(req, req.params.code, req.params.groupId))));
  // A classroom's assignments: given to it, or taken out of it.
  router.post('/api/admin/classrooms/:code/assignments', requireAdmin, route(async (req, res) => res.json(await giveToClass(req, req.params.code, req.body || {}))));
  router.delete('/api/admin/classrooms/:code/assignments/:assignment', requireAdmin, route(async (req, res) => res.json(await removeFromClass(req, req.params.code, req.params.assignment))));

  /* ----------------------------------------------------------- students */
  // What a link opens on - the assignment's name - before signing in too.
  router.get('/api/assignment-preview/:code', codeLimit, route(async (req, res) => res.json(await assignmentPreview(req, req.params.code))));
  router.get('/api/assignments', requireAccount, route(async (req, res) => {
    res.json(req.portalUser?.role === 'student' ? await myAssignments(req) : { assignments: [] });
  }));
  router.get('/api/assignments/:code', requireAccount, route(async (req, res) => res.json(await assignmentForStudent(req, req.params.code))));
  router.post('/api/assignments/:code/join', requireAccount, codeLimit, route(async (req, res) => res.json(await requestAccess(req, req.params.code))));
  // One file: its bytes as the body; the browser's own id for it in the address, so a retry is the same file.
  router.put('/api/assignments/:code/files/:uploadId', requireAccount, uploadRoute('hand-in', (req) => uploadHandInFile(req, req.params.code, req.params.uploadId)));
  router.delete('/api/assignments/:code/files/:fileId', requireAccount, route(async (req, res) => res.json(await removeHandInFile(req, req.params.code, req.params.fileId))));
  router.get('/api/assignments/:code/files/:fileId', requireAccount, route(async (req, res) => {
    sendStoredFile(req, res, await myHandInFile(req, req.params.code, req.params.fileId), { label: 'Hand-in file' });
  }));
  router.get('/api/assignments/:code/attachments/:fileId', requireAccount, route(async (req, res) => {
    sendStoredFile(req, res, await attachmentFile(req, req.params.code, req.params.fileId), { label: 'Assignment file' });
  }));
  router.post('/api/assignments/:code/done', requireAccount, route(async (req, res) => res.json(await setDone(req, req.params.code, req.body || {}))));
  router.post('/api/assignments/:code/submit', requireAccount, route(async (req, res) => res.json(await submitHandIn(req, req.params.code, req.body || {}))));
  router.post('/api/assignments/:code/unsubmit', requireAccount, route(async (req, res) => res.json(await unsubmitHandIn(req, req.params.code))));
  // Groups, for students: the list to choose from, asking to join, and - for a group's admin - running it.
  router.get('/api/assignments/:code/groups', requireAccount, route(async (req, res) => res.json(await groupsForStudent(req, req.params.code))));
  router.post('/api/assignments/:code/group-request', requireAccount, route(async (req, res) => res.json(await askToJoin(req, req.params.code, req.body || {}))));
  router.delete('/api/assignments/:code/group-request', requireAccount, route(async (req, res) => res.json(await cancelJoinRequest(req, req.params.code))));
  router.post('/api/assignments/:code/group', requireAccount, route(async (req, res) => res.status(201).json(await createGroup(req, req.params.code, req.body || {}))));
  router.patch('/api/assignments/:code/group', requireAccount, route(async (req, res) => res.json(await changeMyGroup(req, req.params.code, req.body || {}))));
  router.delete('/api/assignments/:code/group', requireAccount, route(async (req, res) => res.json(await deleteMyGroup(req, req.params.code))));
  router.post('/api/assignments/:code/group/leave', requireAccount, route(async (req, res) => res.json(await leaveGroup(req, req.params.code))));
  router.post('/api/assignments/:code/group/freeze', requireAccount, route(async (req, res) => res.json(await freezeMyGroup(req, req.params.code))));
  router.get('/api/assignments/:code/group/candidates', requireAccount, route(async (req, res) => res.json(await groupCandidates(req, req.params.code, req.query.q))));
  router.post('/api/assignments/:code/group/members', requireAccount, route(async (req, res) => res.json(await addToMyGroup(req, req.params.code, req.body || {}))));
  router.post('/api/assignments/:code/group/requests/decision', requireAccount, route(async (req, res) => res.json(await decideJoinRequest(req, req.params.code, req.body || {}))));
}
