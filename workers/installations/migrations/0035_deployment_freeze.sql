-- The deployment-wide freeze while every Ship moves to another deployment. While
-- its row exists, Accounts answers `frozen` for each active or provisioning
-- installation without changing the state recorded for it, so deleting the row
-- thaws every installation at once. The operator audit records who froze and thawed.
CREATE TABLE deployment_freeze (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  frozen_at INTEGER NOT NULL
);
