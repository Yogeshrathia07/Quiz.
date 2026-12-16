# ADR 0001: Store uploaded files in GridFS, behind a narrow interface

- **Status:** accepted
- **Date:** 2026-11-28

## Context

Students now hand in files to assignments and to file-upload test questions. At full use that's an estimated 120 GB per semester, with deadline rushes of about 5 files a second.

The site runs on one machine, with a local standalone MongoDB and PM2 workers that may be clustered. Classroom materials are already stored in GridFS.

## Decision

Uploaded files go into GridFS buckets in the existing database: `submissionFiles`, `answerFiles` and `assignmentFiles`. They're always streamed in, chunk by chunk, through `src/lib/upload-stream.js`, and never held whole in memory.

The rest of the code only stores, reads and removes a file by its id, through the `receiveIntoBucket`, `openDownloadStream` and `removeFromBucket` calls. The data model keeps just `files[].id`.

## Consequences

**What we get**
- No new service or account.
- Every PM2 worker reaches the files through the database it already uses.
- Deleting an assignment or a test finds its files by metadata.

**What it costs**
- The database grows with the files.
- `npm run db:backup`, which loads each collection whole into memory, can't carry them. It now leaves the chunk collections out and says so in its manifest. Those get backed up with `mongodump`.

**When to move**
- Revisit this at about 50 GB of files, or when moving to Atlas, where database storage costs more.
- The move would be to S3-compatible object storage (Cloudflare R2, S3 or MinIO) with pre-signed upload links. The browser would send files straight to the bucket, and the server would only create the links and check the bytes afterwards (a range read of the head and tail).
- The data model doesn't change. Only the store does.

## Rejected

| Option | Why not |
|---|---|
| Object storage now | A new service and account for a single-machine deployment that doesn't need it yet |
| The server's own disk | Not shared across machines, and not in any database backup |
| Files encoded as text inside documents | The 16 MB document limit, a third more bytes, and every read gets heavier |
