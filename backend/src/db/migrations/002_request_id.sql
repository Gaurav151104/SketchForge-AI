-- Client-chosen key for POST /jobs. A client that lost the response can resend the
-- same request without creating a second job.
ALTER TABLE jobs ADD COLUMN request_id TEXT CHECK (request_id IS NULL OR length(request_id) BETWEEN 8 AND 100);
CREATE UNIQUE INDEX jobs_request ON jobs (request_id) WHERE request_id IS NOT NULL;
