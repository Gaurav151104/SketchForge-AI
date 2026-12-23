-- requestIds cancelled before any job existed for them. A POST /jobs that arrives
-- late with one of these creates nothing, so a client that lost track of a
-- request can cancel it safely.
CREATE TABLE canceled_requests (
  request_id  TEXT PRIMARY KEY CHECK (length(request_id) BETWEEN 8 AND 100),
  created_at  INTEGER NOT NULL
);
